export function formatDigestDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function parseDateParts(dateText: string): { year: number; month: number; day: number } {
  const [year, month, day] = dateText.split("-").map(Number);
  if (!year || !month || !day) {
    throw new Error(`Invalid date: ${dateText}`);
  }
  return { year, month, day };
}

function formatLocalDateFromUtcMs(value: number): string {
  return new Date(value).toISOString().slice(0, 10);
}

function addDays(dateText: string, days: number): string {
  const { year, month, day } = parseDateParts(dateText);
  return formatLocalDateFromUtcMs(Date.UTC(year, month - 1, day + days));
}

function isoDayOfWeek(dateText: string): number {
  const { year, month, day } = parseDateParts(dateText);
  const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return dayOfWeek === 0 ? 7 : dayOfWeek;
}

function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(byType.get("year")),
    Number(byType.get("month")) - 1,
    Number(byType.get("day")),
    Number(byType.get("hour")),
    Number(byType.get("minute")),
    Number(byType.get("second"))
  );
  return asUtc - date.getTime();
}

export function zonedDateStartToUtcIso(dateText: string, timeZone: string): string {
  const { year, month, day } = parseDateParts(dateText);
  const localAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  const firstGuess = new Date(localAsUtc);
  const secondGuess = new Date(localAsUtc - getTimeZoneOffsetMs(firstGuess, timeZone));
  return new Date(localAsUtc - getTimeZoneOffsetMs(secondGuess, timeZone)).toISOString();
}

export function getDailyDigestPeriod(now: Date, timeZone: string): { digestDate: string; periodStart: string; periodEnd: string } {
  const digestDate = formatDigestDate(now, timeZone);
  return {
    digestDate,
    periodStart: digestDate,
    periodEnd: digestDate
  };
}

export function getPreviousIsoWeekPeriod(now: Date, timeZone: string): { digestDate: string; periodStart: string; periodEnd: string } {
  const today = formatDigestDate(now, timeZone);
  const currentIsoDay = isoDayOfWeek(today);
  const periodEnd = addDays(today, -currentIsoDay);
  const periodStart = addDays(periodEnd, -6);
  return {
    digestDate: periodStart,
    periodStart,
    periodEnd
  };
}

export function formatReadableDateRange(periodStart: string, periodEnd: string): string {
  if (periodStart === periodEnd) {
    return formatReadableDate(periodStart);
  }

  const start = new Date(`${periodStart}T00:00:00Z`);
  const end = new Date(`${periodEnd}T00:00:00Z`);
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  const sameMonth = sameYear && start.getUTCMonth() === end.getUTCMonth();
  if (sameMonth) {
    const month = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(start);
    return `${month} ${start.getUTCDate()}-${end.getUTCDate()}, ${end.getUTCFullYear()}`;
  }
  const startText = new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" })
  }).format(start);
  const endText = new Intl.DateTimeFormat("en-US", {
    ...(sameMonth ? {} : { month: "long" }),
    day: "numeric",
    year: "numeric"
  }).format(end);
  return `${startText}-${endText}`;
}

export function formatReadableDate(digestDate: string): string {
  const date = new Date(`${digestDate}T00:00:00Z`);
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric"
  }).format(date);
}

export function formatReadableTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}
