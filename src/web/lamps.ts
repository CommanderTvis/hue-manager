import { createStore, reconcile, snapshot } from "solid-js";
import type {
  AutomationColorInfo,
  ColorConfig,
  Lamp,
  LampSchedule,
  SensorInfo,
  SettingsResponse,
  UserState,
} from "../shared/api.ts";
import { api, errorMessage } from "./api.ts";

const SYNC_INTERVAL_MS = 500;
const LAMP_INTERVAL_MS = 10_000;

export type SchedulerSettings = Pick<
  SettingsResponse,
  "pseudoSunset" | "nightTime" | "daylightColor" | "eveningColor" | "nightColor"
>;

export type ControlMode = "CYCLE" | "SCHEDULE" | "MANUAL";

export const controlMode = (id: string, schedules: LampSchedule[], excluded: string[]): ControlMode =>
  schedules.some((schedule) => schedule.lampId === id && schedule.enabled)
    ? "SCHEDULE"
    : excluded.includes(id)
      ? "MANUAL"
      : "CYCLE";

/** The excluded lamps and schedules after switching one lamp to another controller. */
export function withControlMode(id: string, mode: ControlMode, schedules: LampSchedule[], excluded: string[]) {
  const others = excluded.filter((candidate) => candidate !== id);
  return {
    excluded: mode === "MANUAL" ? [...others, id] : others,
    schedules: schedules.map((schedule) =>
      schedule.lampId === id ? { ...schedule, enabled: mode === "SCHEDULE" } : schedule,
    ),
  };
}

interface State extends SchedulerSettings {
  loading: boolean;
  loaded: boolean;
  error: string | null;
  lamps: Lamp[];
  userState: UserState;
  automationMode: string;
  automationColor: AutomationColorInfo | null;
  overridden: string[];
  pending: string[];
  excluded: string[];
  sensors: SensorInfo[];
  toggleButtonSensorId: string | null;
  schedules: LampSchedule[];
  timezone: string;
  saving: boolean;
}

const defaultColor = (brightness: number): ColorConfig => ({ hue: 5000, saturation: 254, brightness });

/** Writes only what differs, in place, so that readers of unchanged values do not re-run. */
function assign(draft: State, values: Partial<State>) {
  const target = draft as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(values)) {
    const current = target[key];
    if (JSON.stringify(current) === JSON.stringify(value)) continue;
    if (Array.isArray(current) && Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (JSON.stringify(current[i]) !== JSON.stringify(value[i])) current[i] = value[i];
      }
      if (current.length > value.length) current.splice(value.length);
    } else if (current && value && typeof current === "object" && typeof value === "object") {
      const object = current as Record<string, unknown>;
      for (const name of Object.keys(object)) if (!(name in value)) delete object[name];
      for (const [name, leaf] of Object.entries(value)) if (object[name] !== leaf) object[name] = leaf;
    } else {
      target[key] = value;
    }
  }
}

export function createLamps() {
  const [state, setState] = createStore<State>({
    loading: true,
    loaded: false,
    error: null,
    lamps: [],
    userState: "ASLEEP",
    pseudoSunset: "21:05",
    nightTime: "00:05",
    automationMode: "",
    automationColor: null,
    overridden: [],
    pending: [],
    daylightColor: { colorTemperature: 350, brightness: 254 },
    eveningColor: defaultColor(254),
    nightColor: defaultColor(1),
    excluded: [],
    sensors: [],
    toggleButtonSensorId: null,
    schedules: [],
    timezone: "Europe/Berlin",
    saving: false,
  });
  // The store applies writes in a microtask; polling needs the latest version at once.
  let version = -1;

  const fail = (error: unknown) =>
    setState((s) => {
      s.error = errorMessage(error);
    });

  async function loadLamps() {
    const { lamps } = await api.lamps();
    setState((s) => {
      reconcile(lamps, "id")(s.lamps);
    });
  }

  async function loadSettings(includeScheduler: boolean) {
    const settings = await api.settings();
    const { lampSchedules, timezone, excludedLampIds, latitude: _, longitude: __, ...scheduler } = settings;
    setState((s) => {
      assign(s, { schedules: lampSchedules, timezone, excluded: excludedLampIds, ...(includeScheduler ? scheduler : {}) });
    });
  }

  async function loadSync(): Promise<boolean> {
    const sync = await api.sync();
    const changed = sync.version !== version;
    version = sync.version;
    setState((s) => {
      assign(s, {
        userState: sync.userState,
        automationMode: sync.automationMode,
        automationColor: sync.automationColor,
        overridden: sync.overriddenLamps,
        pending: sync.pendingLampIds,
      });
    });
    return changed;
  }

  /** Wake, sleep, button presses and overrides bump the version: reload lamps at once. */
  async function pollSync() {
    if (await loadSync()) await Promise.all([loadLamps(), loadSettings(false)]);
  }

  async function refresh() {
    try {
      await loadLamps();
    } catch (error) {
      fail(error);
    }
    await Promise.allSettled([loadSync(), loadSettings(true)]);
    setState((s) => {
      s.loading = false;
      s.loaded = true;
    });
  }

  /** Starts loading and polling; returns the function that stops it. */
  function start(): () => void {
    let stopped = false;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    // Polls pause while the app is in the background, and a failed poll is silent.
    const every = (interval: number, poll: () => Promise<void>) => {
      const schedule = () => {
        const timer = setTimeout(async () => {
          timers.delete(timer);
          if (!document.hidden) await poll().catch(() => {});
          if (!stopped) schedule();
        }, interval);
        timers.add(timer);
      };
      schedule();
    };
    void refresh();
    every(SYNC_INTERVAL_MS, pollSync);
    every(LAMP_INTERVAL_MS, loadLamps);
    return () => {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
    };
  }

  /** Marks lamps as busy on every client while `call` runs, then applies its result locally. */
  async function withPending<T>(ids: string[], call: () => Promise<T>, apply: (draft: State, result: T) => void) {
    setState((s) => {
      s.pending = [...new Set([...s.pending, ...ids])];
    });
    try {
      await api.addPending(ids).catch(() => {});
      const result = await call();
      setState((s) => {
        apply(s, result);
      });
    } catch (error) {
      fail(error);
    } finally {
      await api.clearPending(ids).catch(() => {});
      setState((s) => {
        s.pending = s.pending.filter((id) => !ids.includes(id));
      });
    }
  }

  const updateLamp = (id: string, update: Partial<Pick<Lamp, "on" | "brightness" | "hue" | "saturation">>) =>
    withPending([id], () => api.updateLamp(id, update), (s) => {
      const lamp = s.lamps.find((candidate) => candidate.id === id);
      // A hue puts the lamp in color mode; without this it would show its temperature until the next poll.
      if (lamp) Object.assign(lamp, update, update.hue === undefined ? {} : { colorMode: "HS" });
      if (!s.overridden.includes(id)) s.overridden.push(id);
    });

  /** Saves settings and reports whether it worked. */
  async function save(call: () => Promise<unknown>, apply: (draft: State) => void): Promise<boolean> {
    setState((s) => {
      s.saving = true;
    });
    try {
      await call();
      setState((s) => {
        apply(s);
      });
      await loadLamps().catch(() => {});
      return true;
    } catch (error) {
      fail(error);
      return false;
    } finally {
      setState((s) => {
        s.saving = false;
      });
    }
  }

  return {
    state,
    start,
    updateLamp,
    dismissError: () =>
      setState((s) => {
        s.error = null;
      }),
    toggleAll: (wake: boolean) =>
      withPending(
        state.lamps.map((lamp) => lamp.id),
        () => (wake ? api.wakeUp() : api.sleep()),
        (s, result) => {
          s.userState = result.state;
        },
      ).then(() => Promise.all([pollSync(), loadLamps()]).catch(() => {})),
    clearOverride: (id: string) =>
      withPending([id], () => api.clearOverride(id), (s) => {
        s.overridden = s.overridden.filter((candidate) => candidate !== id);
      }),
    saveScheduler: (settings: SchedulerSettings) =>
      save(() => api.updateSettings(settings), (s) => assign(s, settings)),
    saveAutomation: (excluded: string[], schedules: LampSchedule[]) =>
      save(() => api.updateSettings({ excludedLampIds: excluded, lampSchedules: schedules }), (s) => {
        s.excluded = excluded;
        s.schedules = schedules;
      }),
    saveSchedule: (lampId: string, schedule: LampSchedule | null) => {
      const schedules = [
        ...snapshot(state.schedules).filter((candidate) => candidate.lampId !== lampId),
        ...(schedule ? [schedule] : []),
      ];
      return save(() => api.updateSettings({ lampSchedules: schedules }), (s) => {
        s.schedules = schedules;
      });
    },
    loadSensors: () =>
      api.sensors().then(
        ({ sensors }) =>
          setState((s) => {
            s.sensors = sensors;
          }),
        fail,
      ),
    saveToggleButton: (sensorId: string | null) =>
      // The server reads an empty string as "clear" and null as "no change".
      save(() => api.updateSettings({ toggleButtonSensorId: sensorId ?? "" }), (s) => {
        s.toggleButtonSensorId = sensorId;
      }),
  };
}

export type Lamps = ReturnType<typeof createLamps>;
