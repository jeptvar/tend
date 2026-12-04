import { createHmac, timingSafeEqual } from "node:crypto";

// One password for everyone the site's owner gives it to (PLAN.md v0.3): who can see the site
// is then anyone who has it. A visitor types it once, and keeps a pass for having done so. The
// pass names the password it's for, so a new password ends every pass given for the old one,
// and it's signed with the server's own key, so nobody can make one or make one last longer.

/** How long a visitor goes without being asked again. */
export const PASS_LASTS_MS = 30 * 24 * 60 * 60 * 1000;
export const PASS_MAX_AGE_SECONDS = PASS_LASTS_MS / 1000;
/**
 * Short enough to say over the phone. It's one password that's passed on, and may be a word,
 * so what keeps it from being guessed is how few tries anyone gets, not its length.
 */
export const MIN_SITE_PASSWORD_LENGTH = 8;
/** Hashing work shouldn't be unbounded, and nobody passes on a password longer than this. */
export const MAX_SITE_PASSWORD_LENGTH = 200;

const UNTIL = /^\d{1,15}$/;

/** __Host- makes browsers refuse a cookie unless it's Secure, host-only and on /. */
export function passCookieName(secure: boolean): string {
  return secure ? "__Host-tend_pass" : "tend_pass";
}

function signature(secretKey: Buffer, passwordId: string, until: number): Buffer {
  return createHmac("sha256", secretKey).update(`tend:site-pass:${passwordId}:${until}`).digest();
}

/** What a visitor keeps for having typed the site's password: good for a while, for that password. */
export function createPass(secretKey: Buffer, passwordId: string, now: number): string {
  const until = now + PASS_LASTS_MS;
  return `${until}.${signature(secretKey, passwordId, until).toString("base64url")}`;
}

/** Whether a pass was given by this server, for the password the site has now, and still lasts. */
export function passIsGood(
  secretKey: Buffer,
  passwordId: string,
  pass: string | undefined,
  now: number,
): boolean {
  const parts = pass?.split(".");
  if (parts?.length !== 2) return false;
  const [until, signed] = parts as [string, string];
  if (!UNTIL.test(until) || Number(until) <= now) return false;
  const expected = signature(secretKey, passwordId, Number(until));
  const actual = Buffer.from(signed, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * The password as it's kept and checked: without the spaces at its ends, which get there when
 * one is copied out of a message, and which nobody would know to type.
 */
export function cleanSitePassword(typed: string): string {
  return typed.trim();
}
