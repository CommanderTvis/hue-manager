/** Wall-clock fields of an instant in an IANA time zone. */
export interface LocalDateTime {
  /** 1 = Monday … 7 = Sunday. */
  weekday: number;
  dayOfYear: number;
  /** Minutes since local midnight. */
  minute: number;
  offsetMinutes: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let result = formatters.get(timeZone);
  if (!result) {
    result = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, result);
  }
  return result;
}

export function localDateTime(instant: Date, timeZone: string): LocalDateTime {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of formatter(timeZone).formatToParts(instant)) parts[part.type] = Number(part.value);
  const { year, month, day, hour, minute, second } = parts as Record<string, number>;
  const date = Date.UTC(year!, month! - 1, day!);
  const wall = date + ((hour! * 60 + minute!) * 60 + second!) * 1000;
  return {
    weekday: ((new Date(date).getUTCDay() + 6) % 7) + 1,
    dayOfYear: (date - Date.UTC(year!, 0, 1)) / 86_400_000 + 1,
    minute: hour! * 60 + minute!,
    offsetMinutes: Math.round((wall - Math.floor(instant.getTime() / 1000) * 1000) / 60_000),
  };
}

export const formatMinute = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
