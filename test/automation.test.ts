import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LampSchedule } from "../src/shared/api.ts";
import { ALL_DAYS } from "../src/shared/schedule.ts";
import { type AutomationHue, AutomationManager } from "../src/server/automation.ts";
import { SettingsStore } from "../src/server/db.ts";
import type { HueLight, HueLightStateUpdate } from "../src/server/hue-client.ts";
import { desiredState } from "../src/server/schedule-state.ts";
import { localDateTime } from "../src/server/time.ts";

const config = { region: { latitude: 52.52, longitude: 13.405 }, timezone: "Europe/Berlin", pseudoSunset: "21:05" };
const plant: LampSchedule = {
  lampId: "plant",
  enabled: true,
  intervals: [["00:00", "12:00"], ["12:00", "00:00"]].map(([start, end]) => ({
    days: ALL_DAYS, start: start!, end: end!, brightness: 100, temperatureKelvin: null, hue: null, saturation: null,
  })),
};

let directory: string;
let store: SettingsStore;
let manager: AutomationManager;
let lights: Record<string, HueLight>;
let writes: [string, HueLightStateUpdate][];
let entertainment: string[];
const now = new Date("2026-10-05T10:00:00Z");

const hue: AutomationHue = {
  getLights: () => ({ ...lights }),
  getLight: (id) => lights[id],
  getEntertainmentLampIds: () => new Set(entertainment),
  forceRefresh: async () => {},
  setLightState: async (id, state) => {
    writes.push([id, state]);
    const light = lights[id]!;
    const colormode = state.ct !== undefined ? "ct" : state.hue !== undefined ? "hs" : light.state.colormode;
    lights[id] = { ...light, state: { ...light.state, ...state, colormode } };
    return true;
  },
};

const open = () => {
  store = new SettingsStore(join(directory, "hue.db"));
  manager = new AutomationManager(config, hue, store, () => now);
};
const patch = (id: string, state: Partial<HueLight["state"]>) =>
  (lights[id] = { ...lights[id]!, state: { ...lights[id]!.state, ...state } });

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hue-"));
  const light: HueLight = {
    state: { on: false, bri: 100, ct: 350, colormode: "ct", reachable: true },
    type: "Color temperature light",
    name: "Plant",
  };
  lights = { plant: light, room: { ...light, name: "Room" } };
  writes = [];
  entertainment = [];
  open();
});

afterEach(() => {
  manager.close();
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("individual schedules", () => {
  test("plant schedule works while asleep and sleep only changes day night lamps", async () => {
    await manager.setLampSchedules([plant]);
    expect([...manager.getAutomatedLampIds()]).toEqual(["room"]);
    expect(manager.getUserState()).toBe("ASLEEP");
    expect(writes).toEqual([["plant", desiredState(plant, localDateTime(now, config.timezone))]]);
    writes = [];
    await manager.wakeUp();
    await manager.goToSleep();
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every(([id]) => id === "room")).toBe(true);
  });

  test("restart reloads schedule and reapplies it while asleep", async () => {
    await manager.setLampSchedules([plant]);
    manager.close();
    store.close();
    patch("plant", { on: true, bri: 20 });
    writes = [];
    open();
    expect(manager.getLampSchedules()).toEqual([plant]);
    await manager.resumeFromPersistedState();
    expect(writes[0]?.[0]).toBe("plant");
    expect(writes).toHaveLength(1);
  });

  test("manual override is respected and clearing it restores schedule even during pending operation", async () => {
    await manager.setLampSchedules([plant]);
    manager.addLampOverride("plant");
    patch("plant", { on: true, bri: 20 });
    writes = [];
    await manager.resumeFromPersistedState();
    expect(writes).toEqual([]);
    manager.addPendingOperations(["plant"]);
    await manager.clearLampOverride("plant");
    expect(writes.map(([id]) => id)).toEqual(["plant"]);
  });

  test("Hue Sync and unreachable lamps are skipped then restored when available", async () => {
    entertainment = ["plant"];
    await manager.setLampSchedules([plant]);
    expect(writes).toEqual([]);
    entertainment = [];
    patch("plant", { reachable: false });
    await manager.resumeFromPersistedState();
    expect(writes).toEqual([]);
    patch("plant", { reachable: true });
    await manager.resumeFromPersistedState();
    expect(writes.map(([id]) => id)).toEqual(["plant"]);
  });

  test("disabling returns lamp to normal cycle and preserves explicit exclusion", async () => {
    await manager.setLampSchedules([plant]);
    writes = [];
    await manager.setLampSchedules([{ ...plant, enabled: false }]);
    expect([...manager.getAutomatedLampIds()].sort()).toEqual(["plant", "room"]);
    expect(writes).toEqual([["plant", { on: false }]]);
    await manager.setLampSchedules([plant]);
    manager.setExcludedLamps(["plant"]);
    writes = [];
    await manager.setLampSchedules([]);
    expect([...manager.getAutomatedLampIds()]).toEqual(["room"]);
    expect(writes).toEqual([]);
  });

  test("invalid schedules are rejected before persistence or writes", async () => {
    const rgb = { ...plant.intervals[0]!, hue: 0, saturation: 254 };
    for (const invalid of [[plant, plant], [{ ...plant, lampId: "unknown" }], [{ ...plant, intervals: [rgb] }]]) {
      await expect(manager.setLampSchedules(invalid)).rejects.toThrow();
    }
    expect(manager.getLampSchedules()).toEqual([]);
    expect(store.get("lamp_schedules")).toBeNull();
    expect(writes).toEqual([]);
  });

  test("switching among individual manual and day night selects one controller immediately", async () => {
    await manager.setLampSchedules([plant]);
    writes = [];
    await manager.setLampSchedules([{ ...plant, enabled: false }], ["plant"]);
    expect([...manager.getAutomatedLampIds()]).toEqual(["room"]);
    expect(manager.getScheduledLampIds().size).toBe(0);
    expect(writes).toEqual([]);
    await manager.setLampSchedules([{ ...plant, enabled: false }], []);
    expect([...manager.getAutomatedLampIds()].sort()).toEqual(["plant", "room"]);
    expect(writes).toEqual([["plant", { on: false }]]);
    await manager.setLampSchedules([plant], []);
    expect([...manager.getScheduledLampIds()]).toEqual(["plant"]);
    expect([...manager.getAutomatedLampIds()]).toEqual(["room"]);
  });
});

test("the smart button toggles on a new event only", async () => {
  manager.setToggleButtonSensorId("7");
  const press = (lastupdated: string) =>
    manager.onSensorsRefreshed({ "7": { name: "Button", type: "ZLLSwitch", state: { lastupdated } } });
  await press("2026-10-05T09:00:00");
  await press("2026-10-05T09:00:00");
  expect(manager.getUserState()).toBe("ASLEEP");
  await press("2026-10-05T09:01:00");
  expect(manager.getUserState()).toBe("AWAKE");
});
