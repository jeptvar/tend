import type { IntlShape } from "react-intl";

// Times on the site's own clocks (PLAN.md §5, v0.3). A post set to go on the site at 9:00
// goes on at 9:00 where the site is, whatever the clock says where it's being written.

const FORMATS = new Map<string, Intl.DateTimeFormat>();

/** The year, month, day, hour, minute and second the clocks in a time zone show at a moment. */
function clockParts(at: number, timeZone: string): Record<string, number> {
  let format = FORMATS.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    FORMATS.set(timeZone, format);
  }
  const parts: Record<string, number> = {};
  for (const part of format.formatToParts(at)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return parts;
}

const two = (value: number | undefined) => String(value ?? 0).padStart(2, "0");

/** The date and time the clocks in a time zone show at a moment, as a form's fields hold them. */
export function clockAt(at: number, timeZone: string): { date: string; time: string } {
  const parts = clockParts(at, timeZone);
  return {
    date: `${parts.year}-${two(parts.month)}-${two(parts.day)}`,
    time: `${two(parts.hour)}:${two(parts.minute)}`,
  };
}

/** How far ahead of UTC a time zone's clocks are at a moment. */
function aheadOfUtc(at: number, timeZone: string): number {
  const parts = clockParts(at, timeZone);
  const shown = Date.UTC(
    parts.year ?? 1970,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  );
  return shown - Math.floor(at / 1000) * 1000;
}

/**
 * The moment the clocks in a time zone show a date ("2026-11-28") and a time ("09:00"), or
 * null if either can't be read. Where the clocks jump forward, a time they never show is
 * taken as the one an hour on. Where they go back and show it twice, it's the first.
 */
export function momentAt(date: string, time: string, timeZone: string): number | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const clock = /^(\d{2}):(\d{2})$/.exec(time);
  if (!day || !clock) return null;
  const asIfUtc = Date.UTC(
    Number(day[1]),
    Number(day[2]) - 1,
    Number(day[3]),
    Number(clock[1]),
    Number(clock[2]),
  );
  if (Number.isNaN(asIfUtc)) return null;
  const guess = asIfUtc - aheadOfUtc(asIfUtc, timeZone);
  const better = asIfUtc - aheadOfUtc(guess, timeZone);
  for (const moment of [better, guess]) {
    const shown = clockAt(moment, timeZone);
    if (shown.date === date && shown.time === time) return moment;
  }
  // The clocks never show it: they jump from before it to after it.
  return Math.max(guess, better);
}

/** The time zone of the device this is open on. */
function deviceTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * A moment as the site's clocks show it, in words: "Saturday, November 28 at 9:00 AM", or
 * "Sat, Nov 28, 9:00 AM" where there's less room. The time zone is said too, when the clocks
 * where it's being read show a different time.
 */
export function siteTimeText(
  intl: IntlShape,
  at: number,
  timeZone: string,
  length: "long" | "short" = "long",
): string {
  const elsewhere = aheadOfUtc(at, timeZone) !== aheadOfUtc(at, deviceTimeZone());
  return intl.formatDate(at, {
    timeZone,
    weekday: length,
    month: length,
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(elsewhere ? { timeZoneName: "short" } : {}),
  });
}

/** A time zone's name as people read it: "America/New York". */
export function timeZoneName(timeZone: string): string {
  return timeZone.replaceAll("_", " ");
}
