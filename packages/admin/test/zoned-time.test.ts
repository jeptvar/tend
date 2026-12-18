import { describe, expect, test } from "vitest";
import { clockAt, momentAt } from "../src/lib/zoned-time.ts";

// Times on the site's clocks, wherever it's being written from (PLAN.md §5, v0.3).

describe("a date and a time on the site's clocks", () => {
  test("is the moment those clocks show it", () => {
    expect(momentAt("2026-11-28", "09:00", "Asia/Manila")).toBe(Date.UTC(2026, 10, 28, 1, 0));
    expect(momentAt("2026-11-28", "09:00", "UTC")).toBe(Date.UTC(2026, 10, 28, 9, 0));
    expect(momentAt("2026-07-01", "09:30", "America/New_York")).toBe(Date.UTC(2026, 6, 1, 13, 30));
    expect(momentAt("2026-12-01", "09:30", "America/New_York")).toBe(Date.UTC(2026, 11, 1, 14, 30));
    // Ahead of UTC by more than a day's hours, and across a date line.
    expect(momentAt("2027-01-01", "00:15", "Pacific/Kiritimati")).toBe(
      Date.UTC(2026, 11, 31, 10, 15),
    );
  });

  test("goes back to the same date and time on those clocks", () => {
    for (const timeZone of [
      "Asia/Manila",
      "Europe/London",
      "America/Los_Angeles",
      "Asia/Kolkata",
    ]) {
      for (const [date, time] of [
        ["2026-03-29", "03:30"],
        ["2026-06-15", "23:59"],
        ["2026-10-25", "00:00"],
        ["2027-02-28", "12:45"],
      ] as const) {
        const moment = momentAt(date, time, timeZone);
        expect(moment, `${timeZone} ${date} ${time}`).not.toBeNull();
        expect(clockAt(moment as number, timeZone)).toEqual({ date, time });
      }
    }
  });

  test("that the clocks skip is the one an hour on, and one they show twice is the first", () => {
    // New York's clocks go from 1:59 to 3:00 on 8 March 2026, and from 1:59 back to 1:00 on 1 November.
    const skipped = momentAt("2026-03-08", "02:30", "America/New_York") as number;
    expect(clockAt(skipped, "America/New_York")).toEqual({ date: "2026-03-08", time: "03:30" });
    expect(momentAt("2026-11-01", "01:30", "America/New_York")).toBe(Date.UTC(2026, 10, 1, 5, 30));
  });

  test("can't be read from what isn't one", () => {
    expect(momentAt("", "09:00", "UTC")).toBeNull();
    expect(momentAt("2026-11-28", "", "UTC")).toBeNull();
    expect(momentAt("28/11/2026", "9am", "UTC")).toBeNull();
  });
});
