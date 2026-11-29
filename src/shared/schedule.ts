import type { LampSchedule, LampScheduleInterval } from "./api.ts";

export const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

/** Minutes since midnight for a strict `HH:MM` string, or null. */
export function scheduleMinute(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour <= 23 && minute <= 59 ? hour * 60 + minute : null;
}

export function isIntervalActive(interval: LampScheduleInterval, day: number, minute: number): boolean {
  const start = scheduleMinute(interval.start);
  const end = scheduleMinute(interval.end);
  if (start === null || end === null) return false;
  if (end > start) return interval.days.includes(day) && minute >= start && minute < end;
  const previousDay = day === 1 ? 7 : day - 1;
  return (interval.days.includes(day) && minute >= start) || (interval.days.includes(previousDay) && minute < end);
}

export type ScheduleField =
  | "SCHEDULE" | "START" | "END" | "DAYS" | "BRIGHTNESS" | "TEMPERATURE" | "COLOR" | "INTERVAL";

export interface ScheduleError {
  intervalIndex: number | null;
  field: ScheduleField;
  message: string;
}

const inRange = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

export function lampScheduleErrors(schedule: LampSchedule): ScheduleError[] {
  const errors: ScheduleError[] = [];
  const general = (message: string) => errors.push({ intervalIndex: null, field: "SCHEDULE", message });
  if (!schedule.lampId.trim()) general("Choose a lamp.");
  if (schedule.intervals.length === 0) general("Add at least one interval.");

  const week = 7 * 24 * 60;
  const occupied = new Uint8Array(week);
  schedule.intervals.forEach((interval, intervalIndex) => {
    const error = (field: ScheduleField, message: string) => errors.push({ intervalIndex, field, message });
    const start = scheduleMinute(interval.start);
    const end = scheduleMinute(interval.end);
    if (start === null) error("START", "Enter a time as HH:MM.");
    if (end === null) error("END", "Enter a time as HH:MM.");
    if (start !== null && start === end) error("END", "End must differ from start.");
    const validDays = interval.days.length > 0 && interval.days.every((day) => inRange(day, 1, 7));
    if (!validDays) error("DAYS", "Choose at least one day.");
    if (!inRange(interval.brightness, 1, 100)) error("BRIGHTNESS", "Brightness must be 1–100%.");
    const { temperatureKelvin: kelvin, hue, saturation } = interval;
    if (kelvin !== null) {
      if (!inRange(kelvin, 2000, 6500)) error("TEMPERATURE", "Temperature must be 2000–6500 K.");
      if (hue !== null || saturation !== null) error("COLOR", "Choose white or color.");
    } else if (hue !== null || saturation !== null) {
      if (hue === null || !inRange(hue, 0, 65535) || saturation === null || !inRange(saturation, 0, 254)) {
        error("COLOR", "Invalid color.");
      }
    }
    if (start === null || end === null || start === end || !validDays) return;
    const duration = (end - start + 1440) % 1440;
    let overlaps = false;
    for (const day of new Set(interval.days)) {
      for (let offset = 0; offset < duration; offset++) {
        const minute = ((day - 1) * 1440 + start + offset) % week;
        if (occupied[minute]) overlaps = true;
        occupied[minute] = 1;
      }
    }
    if (overlaps) error("INTERVAL", "Overlaps another interval. Change the times or days.");
  });
  return errors;
}

export function lampScheduleError(schedule: LampSchedule): string | null {
  const first = lampScheduleErrors(schedule)[0];
  if (!first) return null;
  return first.intervalIndex === null ? first.message : `Interval ${first.intervalIndex + 1}: ${first.message}`;
}
