import { describe, expect, test } from "bun:test";
import type { LampSchedule, LampScheduleInterval } from "../src/shared/api.ts";
import { ALL_DAYS, lampScheduleError, lampScheduleErrors } from "../src/shared/schedule.ts";
import { desiredState, matchesSchedule } from "../src/server/schedule-state.ts";
import { lampScheduleSchema } from "../src/server/schemas.ts";
import { localDateTime } from "../src/server/time.ts";

const interval = (overrides: Partial<LampScheduleInterval> = {}): LampScheduleInterval => ({
  days: ALL_DAYS,
  start: "08:00",
  end: "21:00",
  brightness: 100,
  temperatureKelvin: 5000,
  hue: null,
  saturation: null,
  ...overrides,
});
const schedule = (...intervals: LampScheduleInterval[]): LampSchedule => ({ lampId: "plant", enabled: true, intervals });
/** Weekday 1 = Monday; 2026-10-05 is a Monday. */
const at = (value: string) => localDateTime(new Date(`${value}Z`), "UTC");

describe("lamp schedules", () => {
  test("plant is on at start and off at end with full brightness and white light", () => {
    const plant = schedule(interval());
    expect(desiredState(plant, at("2026-10-05T07:59")).on).toBe(false);
    expect(desiredState(plant, at("2026-10-05T08:00"))).toEqual({ on: true, bri: 254, ct: 200 });
    expect(desiredState(plant, at("2026-10-05T21:00")).on).toBe(false);
  });

  test("overnight interval belongs to starting day and wraps across week", () => {
    const overnight = schedule(interval({ days: [7], start: "22:00", end: "02:00" }));
    expect(desiredState(overnight, at("2026-10-04T01:00")).on).toBe(false);
    expect(desiredState(overnight, at("2026-10-04T22:00")).on).toBe(true);
    expect(desiredState(overnight, at("2026-10-05T01:59")).on).toBe(true);
    expect(desiredState(overnight, at("2026-10-05T02:00")).on).toBe(false);
    expect(desiredState(overnight, at("2026-10-05T22:00")).on).toBe(false);
  });

  test("multiple adjacent intervals change brightness and color and leave gaps off", () => {
    const plant = schedule(
      interval({ start: "08:00", end: "12:00", brightness: 1 }),
      interval({ start: "12:00", end: "16:00", brightness: 50, temperatureKelvin: null, hue: 5000, saturation: 254 }),
    );
    expect(lampScheduleError(plant)).toBeNull();
    expect(desiredState(plant, at("2026-10-05T08:00")).bri).toBe(3);
    expect(desiredState(plant, at("2026-10-05T12:00"))).toEqual({ on: true, bri: 127, hue: 5000, sat: 254 });
    expect(desiredState(plant, at("2026-10-05T17:00")).on).toBe(false);
  });

  test("reject overlaps including Sunday spillover but allow different days", () => {
    const sunday = interval({ days: [7], start: "23:00", end: "02:00" });
    const monday = interval({ days: [1], start: "01:00", end: "03:00" });
    expect(lampScheduleError(schedule(sunday, monday))).not.toBeNull();
    expect(lampScheduleError(schedule(sunday, { ...monday, days: [2] }))).toBeNull();
    expect(lampScheduleError(schedule(interval(), interval()))).not.toBeNull();
  });

  test.each<Partial<LampScheduleInterval>>([
    { start: "24:00" }, { end: "21:60" }, { start: "8:00" }, { end: "08:00" }, { days: [] }, { days: [0] },
    { brightness: 0 }, { brightness: 101 }, { temperatureKelvin: 7000 }, { hue: 5000 },
    { temperatureKelvin: null, hue: 5000 },
  ])("rejects %o", (invalid) => {
    expect(lampScheduleError(schedule(interval(invalid)))).not.toBeNull();
  });

  test("local wall times stay the same through daylight saving changes", () => {
    const plant = schedule(interval());
    const on = (instant: string) => desiredState(plant, localDateTime(new Date(instant), "Europe/Berlin")).on;
    expect(on("2026-10-24T06:00:00Z")).toBe(true);
    expect(on("2026-10-25T07:00:00Z")).toBe(true);
    expect(on("2026-10-25T06:59:00Z")).toBe(false);
  });

  test("schedule matching detects small brightness changes and wrong color mode", () => {
    const desired = desiredState(schedule(interval()), at("2026-10-05T08:00"));
    const actual = { on: true, bri: 254, ct: 200, colormode: "ct" };
    expect(matchesSchedule(actual, desired)).toBe(true);
    expect(matchesSchedule({ ...actual, bri: 240 }, desired)).toBe(false);
    expect(matchesSchedule({ ...actual, colormode: "hs" }, desired)).toBe(false);
  });

  test("decodes the blobs the Kotlin server stored, which omit default values", () => {
    const stored = '{"lampId":"plant","intervals":[{"start":"08:00","end":"21:00","temperatureKelvin":5000},{"days":[1],"start":"22:00","end":"23:00","brightness":5}]}';
    expect(lampScheduleSchema.parse(JSON.parse(stored))).toEqual(
      schedule(interval(), interval({ days: [1], start: "22:00", end: "23:00", brightness: 5, temperatureKelvin: null })),
    );
  });

  test("on off lamps receive only a power command", () => {
    const state = desiredState(schedule(interval({ temperatureKelvin: null })), at("2026-10-05T08:00"), false);
    expect(state).toEqual({ on: true });
    expect(matchesSchedule({ on: true }, state)).toBe(true);
  });

  test("validation identifies both time fields in their own interval", () => {
    const errors = lampScheduleErrors(
      schedule(interval({ start: "", end: "" }), interval({ temperatureKelvin: 7000 })),
    );
    expect(errors.map((error) => [error.intervalIndex, error.field])).toEqual([
      [0, "START"], [0, "END"], [1, "TEMPERATURE"],
    ]);
  });

  test("validation assigns overlap to the conflicting interval", () => {
    const errors = lampScheduleErrors(schedule(interval(), interval()));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ intervalIndex: 1, field: "INTERVAL" });
  });
});
