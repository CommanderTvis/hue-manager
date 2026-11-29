import type { LampSchedule } from "../shared/api.ts";
import { isIntervalActive } from "../shared/schedule.ts";
import type { HueLightState, HueLightStateUpdate } from "./hue-client.ts";
import type { LocalDateTime } from "./time.ts";

export function desiredState(
  schedule: LampSchedule,
  time: Pick<LocalDateTime, "weekday" | "minute">,
  supportsBrightness = true,
): HueLightStateUpdate {
  const interval = schedule.intervals.find((candidate) => isIntervalActive(candidate, time.weekday, time.minute));
  if (!interval) return { on: false };
  const state: HueLightStateUpdate = { on: true };
  if (supportsBrightness) state.bri = Math.min(254, Math.max(1, Math.round((interval.brightness * 254) / 100)));
  if (interval.temperatureKelvin !== null) state.ct = Math.round(1_000_000 / interval.temperatureKelvin);
  if (interval.hue !== null) state.hue = interval.hue;
  if (interval.saturation !== null) state.sat = interval.saturation;
  return state;
}

export function matchesSchedule(actual: HueLightState, target: HueLightStateUpdate): boolean {
  if (actual.on !== target.on) return false;
  if (!actual.on) return true;
  return (
    (target.bri === undefined || actual.bri === target.bri) &&
    (target.ct === undefined || (actual.ct === target.ct && actual.colormode === "ct")) &&
    (target.hue === undefined || (actual.hue === target.hue && actual.sat === target.sat && actual.colormode === "hs"))
  );
}
