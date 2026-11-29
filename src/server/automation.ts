import { z } from "zod";
import type { AutomationColorInfo, AutomationMode, ColorConfig, LampSchedule, UserState } from "../shared/api.ts";
import { lampScheduleError } from "../shared/schedule.ts";
import type { Config } from "./config.ts";
import type { SettingsStore } from "./db.ts";
import type { HueLightState, HueLightStateUpdate, HueSensor } from "./hue-client.ts";
import type { Hue } from "./hue.ts";
import { log } from "./log.ts";
import { desiredState, matchesSchedule } from "./schedule-state.ts";
import { colorConfigSchema, lampScheduleSchema } from "./schemas.ts";
import { sunTimesAt, type SunTimes } from "./sun.ts";
import { formatMinute, localDateTime } from "./time.ts";

export type AutomationHue = Pick<
  Hue,
  "getLights" | "getLight" | "getEntertainmentLampIds" | "setLightState" | "forceRefresh"
>;

/** Rejected user input, reported to the client as 400. */
export class ValidationError extends Error {}

const OVERRIDE_MS = 60 * 60_000;
const RECENT_ON_GRACE_MS = 5000;
const PENDING_TIMEOUT_MS = 5000;
const HEARTBEAT_MS = 10 * 60_000;
const SCHEDULE_TICK_MS = 30_000;
const DEFAULT_SUNRISE_MINUTE = 6 * 60;
const DEFAULT_EVENING_MINUTE = 21 * 60 + 5;

const BRIGHTNESS_TOLERANCE = 25;
const HUE_TOLERANCE = 3000;
const SATURATION_TOLERANCE = 25;
const COLOR_TEMPERATURE_TOLERANCE = 30;

const parseTime = (value: string): number => {
  const match = /^(\d{1,2}):(\d{1,2})(?::|$)/.exec(value);
  const hour = Number(match?.[1]);
  const minute = Number(match?.[2]);
  return match && hour <= 23 && minute <= 59 ? hour * 60 + minute : DEFAULT_EVENING_MINUTE;
};

export class AutomationManager {
  private userState: UserState = "ASLEEP";
  private wakeUpTime: Date | null = null;
  /** Lamp id to expiry timestamp. */
  private readonly overrides = new Map<string, number>();
  /** Lamp id to start timestamp; shared with clients so they show lamps as busy. */
  private readonly pending = new Map<string, number>();
  private excluded = new Set<string>();
  private schedules: LampSchedule[] = [];
  private evening: number;
  private night: number;
  private daylightColor: ColorConfig = { colorTemperature: 350, brightness: 254 };
  private eveningColor: ColorConfig = { hue: 5000, saturation: 254, brightness: 254 };
  private nightColor: ColorConfig = { hue: 5000, saturation: 254, brightness: 1 };
  private toggleButtonSensorId: string | null = null;
  /** Null until the first observation, which is a baseline rather than a button press. */
  private lastButtonUpdate: string | null = null;
  private readonly reachability = new Map<string, boolean>();
  /** Lamp id to power state and the moment it was last seen turning on. */
  private readonly power = new Map<string, { on: boolean; since: number | null }>();
  private syncVersion = 0;
  private heartbeat: Timer | undefined;
  private scheduleTimer: Timer | undefined;
  private scheduleQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly config: Pick<Config, "region" | "timezone" | "pseudoSunset">,
    private readonly hue: AutomationHue,
    private readonly store: SettingsStore,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.evening = parseTime(config.pseudoSunset);
    this.night = (this.evening + 3 * 60) % 1440;
    this.loadPersistedState();
    this.scheduleTimer = setInterval(() => {
      this.applySchedules().catch((error) => log.warn("Lamp schedule update failed", error));
    }, SCHEDULE_TICK_MS);
  }

  private loadPersistedState(): void {
    const read = <T>(key: string, parse: (raw: string) => T, apply: (value: T) => void) => {
      const raw = this.store.get(key);
      if (raw === null) return;
      try {
        apply(parse(raw));
      } catch (error) {
        log.warn(`Cannot load setting ${key}`, error);
      }
    };
    const json = <T>(schema: z.ZodType<T>) => (raw: string) => schema.parse(JSON.parse(raw));

    read("user_state", (raw) => z.enum(["AWAKE", "ASLEEP"]).parse(raw), (value) => (this.userState = value));
    read("pseudo_sunset", parseTime, (value) => (this.evening = value));
    read("night_time", parseTime, (value) => (this.night = value));
    read("excluded_lamp_ids", json(z.array(z.string())), (value) => (this.excluded = new Set(value)));
    read("daylight_color", json(colorConfigSchema), (value) => (this.daylightColor = value));
    read("evening_color", json(colorConfigSchema), (value) => (this.eveningColor = value));
    read("night_color", json(colorConfigSchema), (value) => (this.nightColor = value));
    read("toggle_button_sensor_id", String, (value) => (this.toggleButtonSensorId = value.trim() ? value : null));
    read("lamp_schedules", json(z.array(lampScheduleSchema)), (value) => (this.schedules = value));
    log.info(`Loaded persisted settings: userState=${this.userState}, evening=${formatMinute(this.evening)}`);
  }

  /** Restores schedules after cache initialization, including when the user is asleep. */
  async resumeFromPersistedState(): Promise<void> {
    await this.applySchedules();
    if (this.userState !== "AWAKE") return;
    log.info("Restoring AWAKE state from persistence");
    this.wakeUpTime = this.now();
    await this.applyAutomatedState();
    this.startHeartbeat();
    this.syncVersion++;
  }

  close(): void {
    clearInterval(this.scheduleTimer);
    this.stopHeartbeat();
  }

  getUserState = () => this.userState;
  getWakeUpTime = () => this.wakeUpTime;
  getEveningTime = () => formatMinute(this.evening);
  getNightTime = () => formatMinute(this.night);
  getLampSchedules = () => this.schedules;
  getExcludedLampIds = () => [...this.excluded];
  getDaylightColor = () => this.daylightColor;
  getEveningColor = () => this.eveningColor;
  getNightColor = () => this.nightColor;
  getToggleButtonSensorId = () => this.toggleButtonSensorId;
  getSyncVersion = () => this.syncVersion;

  getScheduledLampIds(): Set<string> {
    return new Set(this.schedules.filter((schedule) => schedule.enabled).map((schedule) => schedule.lampId));
  }

  /** Lamps driven by the day/night cycle: every known lamp unless excluded or individually scheduled. */
  getAutomatedLampIds(): Set<string> {
    const scheduled = this.getScheduledLampIds();
    return new Set(Object.keys(this.hue.getLights()).filter((id) => !this.excluded.has(id) && !scheduled.has(id)));
  }

  /** Manually overridden lamps plus lamps whose state differs from what automation wants. */
  getOverriddenLampIds(): string[] {
    this.cleanExpiredOverrides();
    return [...new Set([...this.overrides.keys(), ...this.getOutOfSyncLamps()])];
  }

  async setLampSchedules(schedules: LampSchedule[], excludedLampIds?: string[] | null): Promise<void> {
    if (new Set(schedules.map((schedule) => schedule.lampId)).size !== schedules.length) {
      throw new ValidationError("Only one schedule per lamp is allowed.");
    }
    for (const schedule of schedules) {
      const error = lampScheduleError(schedule);
      if (error) throw new ValidationError(error);
      const light = this.hue.getLight(schedule.lampId);
      if (!light) {
        if (this.schedules.some((existing) => existing.lampId === schedule.lampId)) continue;
        throw new ValidationError(`Unknown lamp: ${schedule.lampId}`);
      }
      if (schedule.intervals.some((interval) => interval.temperatureKelvin !== null) && light.state.ct == null) {
        throw new ValidationError(`${light.name} does not support white temperature.`);
      }
      if (schedule.intervals.some((interval) => interval.hue !== null) && light.state.hue == null) {
        throw new ValidationError(`${light.name} does not support RGB color.`);
      }
    }
    const released = await this.withScheduleLock(async () => {
      const previouslyAutomated = this.getAutomatedLampIds();
      if (excludedLampIds) this.setExcludedLamps(excludedLampIds);
      this.store.put("lamp_schedules", JSON.stringify(schedules));
      const find = (list: LampSchedule[], id: string) => JSON.stringify(list.find((schedule) => schedule.lampId === id));
      const changed = new Set(
        [...this.schedules, ...schedules]
          .map((schedule) => schedule.lampId)
          .filter((id) => find(this.schedules, id) !== find(schedules, id)),
      );
      const previouslyScheduled = this.getScheduledLampIds();
      this.schedules = [...schedules];
      for (const id of changed) this.overrides.delete(id);
      this.syncVersion++;
      const scheduled = this.getScheduledLampIds();
      return new Set([
        ...[...previouslyScheduled].filter((id) => !scheduled.has(id)),
        ...[...this.getAutomatedLampIds()].filter((id) => !previouslyAutomated.has(id)),
      ]);
    });
    await this.applySchedules();
    for (const id of released) await this.clearLampOverride(id);
  }

  private withScheduleLock<T>(block: () => Promise<T>): Promise<T> {
    const result = this.scheduleQueue.then(block);
    this.scheduleQueue = result.catch(() => {});
    return result;
  }

  private applySchedules(forceLampId?: string): Promise<void> {
    return this.withScheduleLock(async () => {
      this.cleanExpiredOverrides();
      const time = localDateTime(this.now(), this.config.timezone);
      const entertainment = this.hue.getEntertainmentLampIds();
      for (const schedule of this.schedules.filter((candidate) => candidate.enabled)) {
        const id = schedule.lampId;
        if (entertainment.has(id) || this.overrides.has(id)) continue;
        if (id !== forceLampId && this.getPendingLampIds().includes(id)) continue;
        const light = this.hue.getLight(id);
        if (!light || light.state.reachable !== true) continue;
        const desired = desiredState(schedule, time, light.state.bri != null);
        if (matchesSchedule(light.state, desired)) continue;
        this.addPendingOperations([id]);
        try {
          if (await this.hue.setLightState(id, desired)) this.syncVersion++;
        } catch (error) {
          log.warn(`Schedule failed for lamp ${id}`, error);
        } finally {
          this.clearPendingOperations([id]);
        }
      }
    });
  }

  private getOutOfSyncLamps(): string[] {
    const now = this.now();
    const target = this.userState === "AWAKE" ? this.currentDesiredState(now) : null;
    const entertainment = this.hue.getEntertainmentLampIds();
    const outOfSync: string[] = [];
    for (const id of new Set([...this.getAutomatedLampIds(), ...this.getScheduledLampIds()])) {
      const expiry = this.overrides.get(id);
      if (expiry !== undefined && expiry >= now.getTime()) continue;
      const light = this.hue.getLight(id);
      if (!light || light.state.reachable !== true) continue;

      this.updatePowerState(id, light.state.on, now.getTime());
      // Ignore transient mismatches right after a lamp turns on (unless Hue Sync is active).
      if (this.isRecentlyTurnedOn(id, now.getTime()) && !entertainment.has(id)) continue;

      const schedule = this.schedules.find((candidate) => candidate.enabled && candidate.lampId === id);
      if (schedule) {
        const desired = desiredState(schedule, localDateTime(now, this.config.timezone), light.state.bri != null);
        if (!entertainment.has(id) && !matchesSchedule(light.state, desired)) outOfSync.push(id);
      } else if (!target) {
        if (light.state.on) outOfSync.push(id);
      } else if (!isLampInSync(light.state, target)) {
        outOfSync.push(id);
      }
    }
    return outOfSync;
  }

  getCurrentAutomationMode(): AutomationMode {
    const { minute, sun } = this.clock(this.now());
    return this.mode(minute, sun);
  }

  private clock(instant: Date): { minute: number; sun: SunTimes | null } {
    return {
      minute: localDateTime(instant, this.config.timezone).minute,
      sun: sunTimesAt(instant, this.config.region, this.config.timezone),
    };
  }

  private mode(minute: number, sun: SunTimes | null): AutomationMode {
    if (this.userState !== "AWAKE") return "USER_ASLEEP";
    const { evening, night } = this;
    const sunrise = sun?.sunrise ?? DEFAULT_SUNRISE_MINUTE;
    const isEvening = night < evening ? minute >= evening || minute < night : minute >= evening && minute < night;
    if (isEvening) return "EVENING";
    const isNight = night < evening ? minute >= night && minute < sunrise : minute >= night || minute < sunrise;
    return isNight ? "NIGHT" : "AUTO_COMPENSATION";
  }

  getAutomationColor(): AutomationColorInfo {
    const { minute, sun } = this.clock(this.now());
    const info = (color: ColorConfig | null, description: string): AutomationColorInfo => ({
      hue: color?.hue ?? null,
      saturation: color?.saturation ?? null,
      colorTemperature: color?.colorTemperature ?? null,
      brightness: color?.brightness ?? 0,
      description,
    });
    switch (this.mode(minute, sun)) {
      case "AUTO_COMPENSATION":
        return isSunUp(minute, sun) ? info(null, "Off (sun is up)") : info(this.daylightColor, "Warm white");
      case "EVENING":
        return info(this.eveningColor, "Bright orange");
      case "NIGHT":
        return info(this.nightColor, "Dim orange");
      case "USER_ASLEEP":
        return info(null, "Off");
    }
  }

  isEntertainmentActive(): boolean {
    return this.hue.getEntertainmentLampIds().size > 0;
  }

  async wakeUp(): Promise<UserState> {
    this.userState = "AWAKE";
    this.wakeUpTime = this.now();
    this.store.put("user_state", this.userState);
    log.info("Lamps on");
    await this.applyAutomatedState();
    await this.hue.forceRefresh();
    this.startHeartbeat();
    this.syncVersion++;
    return this.userState;
  }

  async goToSleep(): Promise<UserState> {
    this.userState = "ASLEEP";
    this.wakeUpTime = null;
    this.store.put("user_state", this.userState);
    log.info("Lamps off");
    this.stopHeartbeat();
    // Individual schedules and their overrides remain independent of sleep.
    for (const id of this.getAutomatedLampIds()) this.overrides.delete(id);
    for (const id of this.getAutomatedLampIds()) await this.hue.setLightState(id, { on: false });
    await this.hue.forceRefresh();
    this.syncVersion++;
    return this.userState;
  }

  addLampOverride(lampId: string): void {
    this.overrides.set(lampId, this.now().getTime() + OVERRIDE_MS);
    this.syncVersion++;
  }

  async clearLampOverride(lampId: string): Promise<void> {
    this.overrides.delete(lampId);
    this.syncVersion++;
    if (this.getScheduledLampIds().has(lampId)) return this.applySchedules(lampId);
    if (!this.getAutomatedLampIds().has(lampId) || this.hue.getEntertainmentLampIds().has(lampId)) return;
    const state = this.userState === "AWAKE" ? this.currentDesiredState(this.now()) : { on: false };
    await this.hue.setLightState(lampId, state);
  }

  getPendingLampIds(): string[] {
    const cutoff = this.now().getTime() - PENDING_TIMEOUT_MS;
    for (const [id, startedAt] of this.pending) {
      if (startedAt < cutoff) {
        this.pending.delete(id);
        this.syncVersion++;
      }
    }
    return [...this.pending.keys()];
  }

  addPendingOperations(lampIds: string[]): void {
    const now = this.now().getTime();
    for (const id of lampIds) this.pending.set(id, now);
    this.syncVersion++;
  }

  clearPendingOperations(lampIds: string[]): void {
    for (const id of lampIds) this.pending.delete(id);
    this.syncVersion++;
  }

  setToggleButtonSensorId(sensorId: string | null): void {
    this.toggleButtonSensorId = sensorId?.trim() ? sensorId : null;
    this.lastButtonUpdate = null;
    this.store.put("toggle_button_sensor_id", this.toggleButtonSensorId ?? "");
  }

  /** Toggles lamps on/off when the configured smart button reports a new event. */
  async onSensorsRefreshed(sensors: Record<string, HueSensor>): Promise<void> {
    const sensorId = this.toggleButtonSensorId;
    if (sensorId === null) return;
    const updated = sensors[sensorId]?.state?.lastupdated;
    if (!updated || updated === "none") return;
    const previous = this.lastButtonUpdate;
    this.lastButtonUpdate = updated;
    if (previous === null || previous === updated) return;
    log.info(`Smart button press detected on sensor ${sensorId}`);
    if (this.userState === "AWAKE") await this.goToSleep();
    else await this.wakeUp();
  }

  setExcludedLamps(lampIds: string[]): void {
    this.excluded = new Set(lampIds);
    const automated = this.getAutomatedLampIds();
    for (const map of [this.reachability, this.power]) {
      for (const id of map.keys()) if (!automated.has(id)) map.delete(id);
    }
    this.store.put("excluded_lamp_ids", JSON.stringify([...this.excluded]));
    this.syncVersion++;
  }

  setEveningTime(value: string): void {
    this.evening = parseTime(value);
    this.store.put("pseudo_sunset", formatMinute(this.evening));
  }

  setNightTime(value: string): void {
    this.night = parseTime(value);
    this.store.put("night_time", formatMinute(this.night));
  }

  setDaylightColor(color: ColorConfig): void {
    this.daylightColor = color;
    this.store.put("daylight_color", JSON.stringify(color));
  }

  setEveningColor(color: ColorConfig): void {
    this.eveningColor = color;
    this.store.put("evening_color", JSON.stringify(color));
  }

  setNightColor(color: ColorConfig): void {
    this.nightColor = color;
    this.store.put("night_color", JSON.stringify(color));
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeat = setInterval(() => {
      this.cleanExpiredOverrides();
      this.applyAutomatedState().catch((error) => log.warn("Automation heartbeat failed", error));
    }, HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    clearInterval(this.heartbeat);
  }

  private cleanExpiredOverrides(): void {
    const now = this.now().getTime();
    for (const [id, expiry] of this.overrides) {
      if (expiry < now) {
        this.overrides.delete(id);
        this.syncVersion++;
      }
    }
  }

  private async applyAutomatedState(): Promise<void> {
    if (this.userState !== "AWAKE") return;
    const now = this.now();
    const desired = this.currentDesiredState(now);
    const entertainment = this.hue.getEntertainmentLampIds();
    for (const id of this.getAutomatedLampIds()) {
      if (entertainment.has(id)) continue;
      const light = this.hue.getLight(id);
      const reachable = light?.state.reachable === true;
      const becameReachable = this.reachability.get(id) === false && reachable;
      this.reachability.set(id, reachable);
      if (!light || !reachable) continue;
      this.updatePowerState(id, light.state.on, now.getTime());
      // A lamp that was unreachable gets automation at once, overriding any manual override.
      if (becameReachable) this.overrides.delete(id);
      else if (this.overrides.has(id)) continue;
      await this.hue.setLightState(id, desired);
    }
  }

  private currentDesiredState(instant: Date): HueLightStateUpdate {
    const { minute, sun } = this.clock(instant);
    const fromColor = (color: ColorConfig): HueLightStateUpdate => ({
      on: true,
      bri: color.brightness,
      hue: color.hue ?? undefined,
      sat: color.saturation ?? undefined,
      ct: color.colorTemperature ?? undefined,
    });
    switch (this.mode(minute, sun)) {
      case "AUTO_COMPENSATION":
        return isSunUp(minute, sun) ? { on: false } : fromColor(this.daylightColor);
      case "EVENING":
        return fromColor(this.eveningColor);
      case "NIGHT":
        return fromColor(this.nightColor);
      case "USER_ASLEEP":
        return { on: false };
    }
  }

  private updatePowerState(id: string, on: boolean, now: number): void {
    const previous = this.power.get(id);
    // The first observation counts as recent, to avoid false overrides.
    const since = !on ? null : !previous || !previous.on ? now : previous.since;
    this.power.set(id, { on, since });
  }

  private isRecentlyTurnedOn(id: string, now: number): boolean {
    const state = this.power.get(id);
    return state?.on === true && state.since !== null && now - state.since <= RECENT_ON_GRACE_MS;
  }
}

const isSunUp = (minute: number, sun: SunTimes | null) => sun !== null && minute >= sun.sunrise && minute <= sun.sunset;

function isLampInSync(actual: HueLightState, target: HueLightStateUpdate): boolean {
  if (target.on !== undefined && actual.on !== target.on) return false;
  if (!actual.on) return true;
  const differs = (value: number, expected: number, tolerance: number) => Math.abs(value - expected) > tolerance;
  if (target.bri !== undefined && differs(actual.bri ?? 254, target.bri, BRIGHTNESS_TOLERANCE)) return false;
  if (target.hue !== undefined && target.sat !== undefined) {
    return !(
      differs(actual.hue ?? 0, target.hue, HUE_TOLERANCE) || differs(actual.sat ?? 0, target.sat, SATURATION_TOLERANCE)
    );
  }
  return target.ct === undefined || !differs(actual.ct ?? 350, target.ct, COLOR_TEMPERATURE_TOLERANCE);
}
