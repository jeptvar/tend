import { createHash, timingSafeEqual } from "node:crypto";
import { normalizeCrockford, randomCrockford } from "./crockford.ts";

// The last resort for an Owner who's locked out with nothing left (PLAN.md J7): TEND_RECOVERY
// makes Tend print a code as it starts, where only whoever runs the site can read it.

const LENGTH = 15;

/** Fifteen Crockford characters, about 75 bits, shown as XXXXX-XXXXX-XXXXX. */
export function newLastResortCode(): string {
  const code = randomCrockford(LENGTH);
  return `${code.slice(0, 5)}-${code.slice(5, 10)}-${code.slice(10)}`;
}

function digest(code: string): Buffer {
  return createHash("sha256").update(normalizeCrockford(code)).digest();
}

/** The code, held only while Tend runs, and good for one use. */
export class LastResort {
  #code: Buffer | null;

  constructor(code: string) {
    this.#code = digest(code);
  }

  /** Whether this is the code, forgiving the usual retyping slips. If it is, it's used up. */
  take(typed: string): boolean {
    if (this.#code === null || !timingSafeEqual(digest(typed), this.#code)) return false;
    this.#code = null;
    return true;
  }
}
