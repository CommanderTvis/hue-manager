import { expect, test } from "bun:test";
import { sunTimesAt, sunTimesUtc } from "../src/server/sun.ts";

const berlin = { latitude: 52.52, longitude: 13.405 };
const dayOfYear = (date: string) => (Date.parse(date) - Date.parse(`${date.slice(0, 4)}-01-01`)) / 86_400_000 + 1;

test("summer solstice in Berlin yields an early sunrise and late sunset", () => {
  const times = sunTimesUtc(dayOfYear("2026-06-21"), berlin)!;
  expect(Math.floor(times.sunrise / 60)).toBeWithin(2, 6);
  expect(Math.floor(times.sunset / 60)).toBeWithin(18, 22);
});

test("polar night above the arctic circle returns null", () => {
  expect(sunTimesUtc(dayOfYear("2026-12-21"), { latitude: 80, longitude: 0 })).toBeNull();
});

test("solar noon falls between sunrise and sunset", () => {
  const times = sunTimesUtc(dayOfYear("2026-03-20"), berlin)!;
  expect(times.sunrise).toBeLessThan(times.solarNoon);
  expect(times.solarNoon).toBeLessThan(times.sunset);
});

test("local times apply the zone offset", () => {
  const utc = sunTimesUtc(dayOfYear("2026-06-21"), berlin)!;
  const local = sunTimesAt(new Date("2026-06-21T12:00:00Z"), berlin, "Europe/Berlin")!;
  expect(local.sunrise).toBe(utc.sunrise + 120);
});
