import type { GeoLocation } from "./config.ts";
import { localDateTime } from "./time.ts";

/** Minutes since midnight. */
export interface SunTimes {
  sunrise: number;
  sunset: number;
  solarNoon: number;
}

const wrap = (minutes: number) => ((minutes % 1440) + 1440) % 1440;

/** NOAA solar calculator, in UTC. Null during polar day or night. */
export function sunTimesUtc(dayOfYear: number, { latitude, longitude }: GeoLocation): SunTimes | null {
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const declination =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const latRad = (latitude * Math.PI) / 180;
  const zenith = (90.833 * Math.PI) / 180;
  const cosHourAngle =
    Math.cos(zenith) / (Math.cos(latRad) * Math.cos(declination)) - Math.tan(latRad) * Math.tan(declination);
  if (cosHourAngle < -1 || cosHourAngle > 1) return null;
  const hourAngle = (Math.acos(cosHourAngle) * 180) / Math.PI;
  const noon = 720 - 4 * longitude - eqTime;
  return {
    sunrise: wrap(Math.round(noon - hourAngle * 4)),
    sunset: wrap(Math.round(noon + hourAngle * 4)),
    solarNoon: wrap(Math.round(noon)),
  };
}

/** Sun times for the local date of `instant`, as local wall-clock minutes. */
export function sunTimesAt(instant: Date, location: GeoLocation, timeZone: string): SunTimes | null {
  const local = localDateTime(instant, timeZone);
  const utc = sunTimesUtc(local.dayOfYear, location);
  if (!utc) return null;
  return {
    sunrise: wrap(utc.sunrise + local.offsetMinutes),
    sunset: wrap(utc.sunset + local.offsetMinutes),
    solarNoon: wrap(utc.solarNoon + local.offsetMinutes),
  };
}
