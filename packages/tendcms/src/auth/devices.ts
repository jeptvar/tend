import { createHmac } from "node:crypto";

// Where someone is signed in (PLAN.md §12, Your sessions): each device, named the way its
// owner would name it, and an ID for it that leads nowhere on its own.

/** A browser, and what it runs on, from what it says about itself. Null for what isn't known. */
export function deviceOf(userAgent: string | null): {
  browser: string | null;
  system: string | null;
} {
  if (!userAgent) return { browser: null, system: null };
  const says = (pattern: RegExp) => pattern.test(userAgent);
  // iPads that ask for the desktop site say they're Macs, and are named as one.
  const system = says(/iPhone|iPod/)
    ? "iPhone"
    : says(/iPad/)
      ? "iPad"
      : says(/Android/)
        ? "Android"
        : says(/CrOS/)
          ? "ChromeOS"
          : says(/Windows/)
            ? "Windows"
            : says(/Macintosh|Mac OS X/)
              ? "Mac"
              : says(/Linux/)
                ? "Linux"
                : null;
  // In this order, because each says it's the ones after it as well.
  const browser = says(/\bEdg(?:e|A|iOS)?\//)
    ? "Edge"
    : says(/\bOPR\/|\bOpera\b/)
      ? "Opera"
      : says(/SamsungBrowser\//)
        ? "Samsung Internet"
        : says(/\bFirefox\/|\bFxiOS\//)
          ? "Firefox"
          : says(/\bCriOS\/|\bChrome\//)
            ? "Chrome"
            : says(/\bSafari\//)
              ? "Safari"
              : null;
  return { browser, system };
}

/**
 * The ID a session is known by outside the server. The stored one is the hash of its token,
 * which is nobody's business but the server's, so this is made from it with the site's key.
 */
export function publicSessionId(secretKey: Buffer, storedId: string): string {
  return createHmac("sha256", secretKey)
    .update(`session:${storedId}`)
    .digest("base64url")
    .slice(0, 22);
}
