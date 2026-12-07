import { z } from "zod";
import { ALL_DAYS } from "../shared/schedule.ts";
import type { ColorConfig, LampSchedule } from "../shared/api.ts";

const int = z.number().int();
const optionalInt = int.nullish();

export const colorConfigSchema = z.object({
  hue: optionalInt,
  saturation: optionalInt,
  colorTemperature: optionalInt,
  brightness: int,
}) satisfies z.ZodType<ColorConfig>;

// The Kotlin server persisted these without default-valued fields, so every default matters here.
const intervalSchema = z.object({
  days: z.array(int).default(ALL_DAYS),
  start: z.string().default(""),
  end: z.string().default(""),
  brightness: int.default(100),
  temperatureKelvin: int.nullable().default(null),
  hue: int.nullable().default(null),
  saturation: int.nullable().default(null),
});

export const lampScheduleSchema = z.object({
  lampId: z.string(),
  enabled: z.boolean().default(true),
  intervals: z.array(intervalSchema).default([]),
}) satisfies z.ZodType<LampSchedule>;

export const authRequestSchema = z.object({ password: z.string(), turnstileToken: z.string().optional() });

export const lampUpdateSchema = z.object({
  on: z.boolean().nullish(),
  brightness: optionalInt,
  hue: optionalInt,
  saturation: optionalInt,
  colorTemperature: optionalInt,
  transitionTime: optionalInt,
});

export const allLampsUpdateSchema = z.object({ on: z.boolean().nullish(), brightness: optionalInt });

export const pendingSchema = z.object({ lampIds: z.array(z.string()) });

export const settingsUpdateSchema = z.object({
  pseudoSunset: z.string().nullish(),
  nightTime: z.string().nullish(),
  excludedLampIds: z.array(z.string()).nullish(),
  daylightColor: colorConfigSchema.nullish(),
  eveningColor: colorConfigSchema.nullish(),
  nightColor: colorConfigSchema.nullish(),
  toggleButtonSensorId: z.string().nullish(),
  lampSchedules: z.array(lampScheduleSchema).nullish(),
});
