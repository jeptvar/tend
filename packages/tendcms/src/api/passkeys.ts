import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
  VerifiedAuthenticationResponse,
  VerifiedRegistrationResponse,
} from "@simplewebauthn/server";
import type { Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { clientIp, rateLimitKey } from "../auth/client-ip.ts";
import { deviceOf } from "../auth/devices.ts";
import { TokenBuckets } from "../auth/ratelimit.ts";
import type { Orm } from "../db/client.ts";
import {
  addPasskey,
  findPasskeyByCredential,
  listPasskeys,
  notePasskeyUsed,
  type Passkey,
  removePasskey,
  restorePasskey,
} from "../db/repo/passkeys.ts";
import { passwordIsRecent } from "../db/repo/sessions.ts";
import { getSetting } from "../db/repo/settings.ts";
import type { User } from "../db/repo/users.ts";
import { parseBody, passwordAgain, readJson } from "./admin/routing.ts";
import { ApiError, tooManyTries } from "./errors.ts";

// Passkeys (PLAN.md §12, v0.3): signing in with what unlocks a device, its fingerprint, face or
// PIN, through SimpleWebAuthn. Each is made for the address the admin is open at, and works
// there only. Adding one asks for the password again, as anything that lets someone in does.
// Signing in with one skips the lockout that guessing a password leads to: there's nothing
// to guess. The device always checks it's them (user verification is required, which
// SimpleWebAuthn's checks also require by default): a passkey counts as typing the password,
// so holding the device can't be enough.

/** How long a device has to answer, from when Tend asked it to. */
const CEREMONY_MS = 5 * 60 * 1000;
/** Challenges waiting for an answer, at most: they're kept in memory. */
const MOST_WAITING = 1000;
/** How long Undo can put a passkey back. */
const UNDO_MS = 10 * 60 * 1000;
const SIGN_INS_PER_MINUTE_PER_ADDRESS = 20;

/**
 * SimpleWebAuthn, loaded the first time a passkey is asked about: it brings readers for the
 * certificates some devices send, which nothing else needs, so Tend starts without them.
 */
const webAuthn = () => import("@simplewebauthn/server");

export interface PasskeyRouteOptions {
  orm: Orm;
  trustProxy: number;
  now: () => number;
  requireUser: (c: Context) => Promise<User>;
  /** The session cookie's name, as it is now. */
  sessionCookie: () => string;
  /** Signs someone in whom a passkey of theirs just did. Null if it couldn't. */
  startSession: (c: Context, user: User, passkey: Passkey) => Promise<boolean>;
  publicUser: (user: User) => unknown;
  findUser: (id: string) => Promise<User | undefined>;
}

/** Challenges Tend has made and not yet seen answered: each answers once, within its time. */
class Challenges {
  readonly #waiting = new Map<string, { until: number; userId: string | null }>();
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  remember(challenge: string, userId: string | null): void {
    const at = this.#now();
    for (const [key, { until }] of this.#waiting) if (until <= at) this.#waiting.delete(key);
    // The oldest go first: a flood of asking can only push out asking.
    while (this.#waiting.size >= MOST_WAITING) {
      const oldest = this.#waiting.keys().next().value;
      if (oldest === undefined) break;
      this.#waiting.delete(oldest);
    }
    this.#waiting.set(challenge, { until: at + CEREMONY_MS, userId });
  }

  /** Whether it's one of ours, for this person, still in time. Either way, it's used up. */
  take(challenge: string, userId: string | null): boolean {
    const found = this.#waiting.get(challenge);
    this.#waiting.delete(challenge);
    return found !== undefined && found.until > this.#now() && found.userId === userId;
  }
}

/**
 * The address the request came from, as the browser named it, which a passkey is bound to.
 * The admin's checks have made sure it's this site's own. WebAuthn needs https, or the
 * computer's own name, and a name rather than a number.
 */
function ceremonyAt(c: Context): { origin: string; rpId: string } {
  const sent = c.req.header("origin");
  let url: URL | undefined;
  try {
    url = sent ? new URL(sent) : undefined;
  } catch {
    url = undefined;
  }
  if (!url) {
    throw new ApiError(400, "passkey_address", "Tend couldn't tell which address this came from.", {
      fix: "Reload this page, then try again.",
    });
  }
  const local = url.hostname === "localhost" || url.hostname.endsWith(".localhost");
  if (isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0) {
    throw new ApiError(
      400,
      "passkey_address",
      "Passkeys don't work at an address made of numbers.",
      {
        fix: "Open the admin at your site's name, or at localhost on your own computer.",
      },
    );
  }
  if (url.protocol !== "https:" && !local) {
    throw new ApiError(400, "passkey_address", "Passkeys need an address that starts with https.", {
      fix: "Open the admin at your site's https address.",
    });
  }
  return { origin: url.origin, rpId: url.hostname };
}

const addSchema = z.object({ response: z.custom<RegistrationResponseJSON>(isAnswer) });
const signInSchema = z.object({ response: z.custom<AuthenticationResponseJSON>(isAnswer) });
const undoSchema = z.object({ undoId: z.string().min(1).max(64) });

function isAnswer(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { id, rawId, response, type } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    id.length <= 1024 &&
    typeof rawId === "string" &&
    type === "public-key" &&
    typeof response === "object" &&
    response !== null
  );
}

function notAdded(): ApiError {
  return new ApiError(400, "passkey_not_added", "Tend couldn't add that passkey.", {
    fix: "Try again. If it keeps happening, try another device or browser.",
  });
}

function didNotSignIn(): ApiError {
  return new ApiError(401, "passkey_failed", "That passkey couldn't sign you in.", {
    fix: "Try again, or sign in with your email and password.",
  });
}

/** What a passkey is called in the list: where it was made, as a session's device is. */
function passkeyJson(passkey: Passkey) {
  return {
    id: passkey.id,
    ...deviceOf(passkey.userAgent),
    synced: passkey.synced === 1,
    createdAt: passkey.createdAt,
    lastUsedAt: passkey.lastUsedAt,
    // The address it works at. The admin says so when that isn't the one it's open at: only
    // the browser knows that for sure, behind a proxy that names the site another way.
    address: passkey.rpId,
  };
}

export function registerPasskeyRoutes(app: Hono, options: PasskeyRouteOptions): void {
  const { orm, now } = options;
  const challenges = new Challenges(now);
  const signIns = new TokenBuckets({ perMinute: SIGN_INS_PER_MINUTE_PER_ADDRESS, now });
  const removed = new Map<string, { passkey: Passkey; until: number }>();

  /** Adding a way in asks for the password again, unless it was typed here just now. */
  function requireRecentPassword(c: Context): void {
    const token = getCookie(c, options.sessionCookie());
    if (!token || !passwordIsRecent(orm, token, now())) throw passwordAgain();
  }

  // Someone's own passkeys, from Account. Taking one away needs no password, as signing a
  // device out doesn't: it takes a way in away, and Undo puts it back.

  app.get("/passkeys", async (c) => {
    const user = await options.requireUser(c);
    return c.json({ passkeys: listPasskeys(orm, user.id).map(passkeyJson) });
  });

  app.post("/passkeys/options", async (c) => {
    const user = await options.requireUser(c);
    requireRecentPassword(c);
    const { rpId } = ceremonyAt(c);
    const site = (await getSetting(orm, "site"))?.name || "Tend";
    const { generateRegistrationOptions } = await webAuthn();
    const made = await generateRegistrationOptions({
      rpName: site,
      rpID: rpId,
      userName: user.email,
      userDisplayName: user.name,
      userID: new TextEncoder().encode(user.id),
      attestationType: "none",
      // A device that has one for this account here is asked not to make another.
      excludeCredentials: listPasskeys(orm, user.id)
        .filter((passkey) => passkey.rpId === rpId)
        .map((passkey) => ({ id: passkey.credentialId, transports: passkey.transports ?? [] })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      timeout: CEREMONY_MS,
    });
    challenges.remember(made.challenge, user.id);
    return c.json(made);
  });

  app.post("/passkeys", async (c) => {
    const user = await options.requireUser(c);
    requireRecentPassword(c);
    const { origin, rpId } = ceremonyAt(c);
    const { response } = parseBody(addSchema, await readJson(c));
    const { verifyRegistrationResponse } = await webAuthn();
    let checked: VerifiedRegistrationResponse;
    try {
      checked = await verifyRegistrationResponse({
        response,
        expectedChallenge: (challenge) => challenges.take(challenge, user.id),
        expectedOrigin: origin,
        expectedRPID: rpId,
      });
    } catch {
      throw notAdded();
    }
    if (!checked.verified) throw notAdded();
    const { credential, credentialDeviceType } = checked.registrationInfo;
    if (findPasskeyByCredential(orm, credential.id)) {
      throw new ApiError(409, "passkey_not_added", "That passkey is added already.", {
        fix: "It's in the list. Add one on another device, or use this one.",
      });
    }
    addPasskey(orm, {
      userId: user.id,
      credentialId: credential.id,
      rpId,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      counter: credential.counter,
      transports: credential.transports ?? response.response.transports ?? null,
      synced: credentialDeviceType === "multiDevice" ? 1 : 0,
      userAgent: c.req.header("user-agent")?.slice(0, 200) ?? null,
      now: now(),
    });
    return c.json({ passkeys: listPasskeys(orm, user.id).map(passkeyJson) }, 201);
  });

  app.delete("/passkeys/:pid", async (c) => {
    const user = await options.requireUser(c);
    const passkey = removePasskey(orm, user.id, c.req.param("pid"));
    if (!passkey) {
      throw new ApiError(404, "not_found", "That passkey is gone already.", {
        fix: "Reload this page to see the ones there are.",
      });
    }
    const at = now();
    for (const [key, { until }] of removed) if (until <= at) removed.delete(key);
    const undoId = randomBytes(16).toString("base64url");
    removed.set(undoId, { passkey, until: at + UNDO_MS });
    return c.json({ undoId });
  });

  app.post("/passkeys/undo", async (c) => {
    const user = await options.requireUser(c);
    const { undoId } = parseBody(undoSchema, await readJson(c));
    const found = removed.get(undoId);
    removed.delete(undoId);
    if (!found || found.until <= now() || found.passkey.userId !== user.id) {
      throw new ApiError(409, "nothing_to_undo", "That passkey can't be put back now.", {
        fix: "Add it again: choose Add a passkey.",
      });
    }
    if (!restorePasskey(orm, found.passkey)) {
      throw new ApiError(409, "nothing_to_undo", "That passkey can't be put back now.", {
        fix: "Add it again: choose Add a passkey.",
      });
    }
    return c.body(null, 204);
  });

  // Signing in with one, from the sign-in page. The device chooses which, so nobody types an
  // email first, and the passkey says whose it is.

  app.post("/passkey/options", async (c) => {
    const key = rateLimitKey(clientIp(c, options.trustProxy));
    const limit = signIns.take(key);
    if (!limit.allowed) throw tooManyTries(limit.retryAfterSeconds);
    const { rpId } = ceremonyAt(c);
    const { generateAuthenticationOptions } = await webAuthn();
    const made = await generateAuthenticationOptions({
      rpID: rpId,
      userVerification: "required",
      timeout: CEREMONY_MS,
    });
    challenges.remember(made.challenge, null);
    return c.json(made);
  });

  app.post("/passkey/login", async (c) => {
    const { origin, rpId } = ceremonyAt(c);
    const { response } = parseBody(signInSchema, await readJson(c));
    const passkey = findPasskeyByCredential(orm, response.id);
    // Made at another address, it was made for another site, as far as the device knows.
    if (!passkey || passkey.rpId !== rpId) {
      throw new ApiError(401, "passkey_unknown", "That passkey isn't one for this site.", {
        fix: "It may have been removed. Sign in with your email and password, then add a passkey in Account.",
      });
    }
    const user = await options.findUser(passkey.userId);
    const owner = Buffer.from(passkey.userId).toString("base64url");
    const handle = response.response.userHandle;
    if (!user || user.disabledAt !== null || (handle && handle !== owner)) throw didNotSignIn();
    const { verifyAuthenticationResponse } = await webAuthn();
    let checked: VerifiedAuthenticationResponse;
    try {
      checked = await verifyAuthenticationResponse({
        response,
        expectedChallenge: (challenge) => challenges.take(challenge, null),
        expectedOrigin: origin,
        expectedRPID: rpId,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")),
          counter: passkey.counter,
          transports: passkey.transports ?? [],
        },
      });
    } catch {
      throw didNotSignIn();
    }
    if (!checked.verified) throw didNotSignIn();
    notePasskeyUsed(orm, passkey.id, checked.authenticationInfo.newCounter, now());
    if (!(await options.startSession(c, user, passkey))) throw didNotSignIn();
    return c.json({ user: options.publicUser(user) });
  });
}
