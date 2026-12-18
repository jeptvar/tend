import type { Orm } from "../db/client.ts";
import { entryPath } from "./address.ts";
import { type DueResult, nextScheduledAt, publishDue } from "./entries.ts";

/**
 * The longest the timer waits before looking again. A computer that slept, or a clock that
 * was put right, would otherwise leave it waiting for a time that has already come.
 */
const LOOK_AGAIN_MS = 60_000;

export interface SchedulesOptions {
  orm: Orm;
  now: () => number;
  /** After something went on the site, with where it is now. */
  onPublished: (path: string) => void;
  /** Whether to keep a timer. Tests move their own clock and turn it off. */
  timer: boolean;
  /** True while a backup becomes the site, when nothing else may change it. */
  paused: () => boolean;
}

/**
 * Puts scheduled posts and pages on the site when their time comes (PLAN.md §5, v0.3). A timer
 * wakes at the next one's time, and anything asked of the server after it does the same first,
 * so a visitor at that minute never gets the page from before it.
 */
export class Schedules {
  readonly #options: SchedulesOptions;
  /** When the next one goes on the site: null if nothing is scheduled. */
  #next: number | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SchedulesOptions) {
    this.#options = options;
    this.changed();
  }

  /** Something was scheduled, unscheduled, published, or the site restored: look again. */
  changed(): void {
    try {
      this.#next = nextScheduledAt(this.#options.orm);
    } catch (error) {
      // A site that isn't set up yet, or a database that can't be read: look again soon.
      console.error(`Couldn't read what's scheduled: ${(error as Error).message}`);
      this.#next = this.#options.now() + LOOK_AGAIN_MS;
    }
    this.#arm();
  }

  /** Publishes what's due, if anything is. When nothing is, it only compares two numbers. */
  catchUp(): void {
    if (this.#next === null || this.#next > this.#options.now()) return;
    if (this.#options.paused()) return;
    const result = this.#publish();
    if (!result) return;
    for (const entry of result.published) {
      const path = entryPath({ ...entry, slug: entry.liveSlug ?? entry.slug });
      console.log(`Put ${path} on the site, at the time it was set for.`);
      this.#options.onPublished(path);
    }
    for (const { entry, problem } of result.missed) {
      console.warn(
        `Couldn't put ${entryPath(entry)} on the site at the time it was set for, so it's a draft again: ${problem.message}`,
      );
    }
    if (result.busy) {
      // Not again for every request in the meantime.
      console.warn("The database was busy, so what's scheduled waits a minute more.");
      this.#next = this.#options.now() + LOOK_AGAIN_MS;
      this.#arm();
      return;
    }
    this.changed();
  }

  /** Stops the timer, for a server that's closing. */
  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #publish(): DueResult | undefined {
    try {
      return publishDue(this.#options.orm, this.#options.now());
    } catch (error) {
      // Not again for every request in the meantime: once a minute is enough to try.
      console.error(
        `Couldn't put scheduled posts and pages on the site: ${(error as Error).message}`,
      );
      this.#next = this.#options.now() + LOOK_AGAIN_MS;
      this.#arm();
      return undefined;
    }
  }

  #arm(): void {
    this.stop();
    if (!this.#options.timer || this.#next === null) return;
    // A restore says when it's done, by changing the site: until then, only now and then.
    const wait = this.#options.paused()
      ? LOOK_AGAIN_MS
      : Math.min(Math.max(this.#next - this.#options.now(), 0), LOOK_AGAIN_MS);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.catchUp();
      // Still waiting: paused by a restore, or woken early by a clock that moved.
      if (this.#timer === undefined) this.#arm();
    }, wait);
    // Waiting for a time is no reason to keep Tend running.
    this.#timer.unref?.();
  }
}
