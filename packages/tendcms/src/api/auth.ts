import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { clientIp, networkKey, rateLimitKey, storedIpPrefix } from "../auth/client-ip.ts";
import {
  cookieOptions,
  currentUser,
  deviceCookieName,
  SESSION_COOKIE_MAX_AGE_SECONDS,
  sessionCookieName,
} from "../auth/current-user.ts";
import {
  createDeviceCookie,
  DEVICE_COOKIE_MAX_AGE_SECONDS,
  deviceCookieIsValid,
} from "../auth/device-cookie.ts";
import { LastResort } from "../auth/last-resort.ts";
import {
  hashPassword,
  MAX_PASSWORD_LENGTH,
  needsRehash,
  passwordProblem,
  spendVerifyTime,
  verifyPassword,
} from "../auth/passwords.ts";
import { can } from "../auth/policy.ts";
import { AccountBackoff, TokenBuckets, WorkGate } from "../auth/ratelimit.ts";
import { completeSetup, SetupClosedError } from "../auth/setup.ts";
import { type SetupCodeSource, setupCodeMatches } from "../auth/setup-code.ts";
import type { RestoreTarget } from "../backups/restore.ts";
import type { Platform } from "../config.ts";
import { countEntries } from "../content/entries.ts";
import { isLocale, settingValue } from "../content/settings.ts";
import { keepPictures, loadStarter, removePictures } from "../content/starters.ts";
import type { Orm } from "../db/client.ts";
import type { Passkey } from "../db/repo/passkeys.ts";
import {
  createSessionIfPasswordUnchanged,
  createSessionWithPasskey,
  deleteSession,
  deleteUserSessions,
  notePasswordTyped,
  passwordIsRecent,
  storedSessionId,
} from "../db/repo/sessions.ts";
import { getSetting } from "../db/repo/settings.ts";
import { replaceRecoveryKit } from "../db/repo/tokens.ts";
import {
  findUserByEmail,
  findUserById,
  ownerExists,
  touchLastSeen,
  type User,
  upgradePasswordHash,
} from "../db/repo/users.ts";
import { pictureError } from "../media/process.ts";
import type { MediaStore } from "../media/store.ts";
import type { SiteAddress } from "../site-address.ts";
import type { DataRiskDetails } from "../volume.ts";
import { registerAccountRoutes } from "./accounts.ts";
import { ApiError, type ApiErrorDetails, tendIsBusy, tooManyTries } from "./errors.ts";
import { registerPasskeyRoutes } from "./passkeys.ts";
import { type Restoring, registerRestoreRoutes } from "./restores.ts";

export interface AuthOptions extends SetupCodeSource {
  orm: Orm;
  address: SiteAddress;
  trustProxy: number;
  now?: () => number;
  /** How many made-up emails to remember. Only tests change this. */
  unknownEmailKeys?: number;
  themeDir: string;
  /** Where the pictures a starting point comes with are kept. */
  store: MediaStore;
  onSiteChanged: () => void;
  /** Where Tend runs, which decides how to give the site a domain. */
  platform?: Platform | undefined;
  /** Why this site could be lost with its container, if it could. See volume.ts. */
  dataRisk?: DataRiskDetails | undefined;
  /** TEND_RECOVERY's code, made as Tend started, for the Owner alone (PLAN.md J7). */
  lastResortCode?: string | undefined;
  /** The data folder, which a backup is restored into. Absent in some tests. */
  dataFolder?: RestoreTarget | undefined;
  /** Whether a backup is being restored, which the admin's routes ask too. */
  restoring?: Restoring | undefined;
  /** Waits before a restore changes anything. Only tests use it, to see what happens meanwhile. */
  beforeRestore?: (() => Promise<void>) | undefined;
}

const SETUP_CODE_ATTEMPTS_PER_MINUTE = 5;
const LOGIN_ATTEMPTS_PER_MINUTE_PER_ACCOUNT = 5;
const LOGIN_ATTEMPTS_PER_MINUTE_PER_ADDRESS = 20;
const LOGIN_ATTEMPTS_PER_MINUTE_PER_NETWORK = 120;
// Argon2 runs on a small thread pool, so a short queue is all that's useful.
const PASSWORD_CHECKS_AT_ONCE = 6;
const PASSWORD_CHECKS_RESERVED_FOR_KNOWN_DEVICES = 2;
// A generated password can't be guessed, so for a while after a reset it's safe to
// ignore lockouts. Otherwise someone guessing could keep the real owner out for good.
const LOCKOUT_LIFTED_AFTER_RESET_MS = 24 * 60 * 60 * 1000;

const codeSchema = z.object({
  code: z.string({ error: "Type your setup code." }).min(1, "Type your setup code.").max(256),
});

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const setupSchema = z.object({
  site: z.object({
    name: z
      .string({ error: "Type a name for your site." })
      .trim()
      .min(1, "Type a name for your site.")
      .max(100, "Use 100 characters or fewer for your site's name."),
    tagline: z
      .string()
      .trim()
      .max(200, "Use 200 characters or fewer for your tagline.")
      .default(""),
    // These come from the browser, so if they're unusable, fall back rather than stop setup.
    locale: z.string().max(64).refine(isLocale).catch("en"),
    timezone: z.string().max(64).refine(isTimeZone).catch("UTC"),
  }),
  owner: z.object({
    name: z
      .string({ error: "Type your name." })
      .trim()
      .min(1, "Type your name.")
      .max(100, "Use 100 characters or fewer for your name."),
    email: z
      .string({ error: "Type your email address." })
      .trim()
      .toLowerCase()
      .max(254, "That email address is too long.")
      .pipe(
        z.email("That doesn't look like an email address. It should look like you@example.com."),
      ),
    password: z.string({ error: "Choose a password." }),
  }),
  starter: z.enum(["blog", "business", "portfolio", "blank"], {
    error: "Pick a starting point.",
  }),
});

const loginSchema = z.object({
  email: z
    .string({ error: "Type your email address." })
    .trim()
    .min(1, "Type your email address.")
    .max(254, "That email and password don't match."),
  password: z
    .string({ error: "Type your password." })
    .min(1, "Type your password.")
    .max(MAX_PASSWORD_LENGTH * 4, "That email and password don't match."),
});

/** Someone's own password, typed again before something that matters. */
const confirmSchema = z.object({
  password: z
    .string({ error: "Type your password." })
    .min(1, "Type your password.")
    .max(MAX_PASSWORD_LENGTH * 4, "That isn't your password."),
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new ApiError(400, "needs_fixing", issue?.message ?? "Something's missing.", {
    field: issue?.path.join("."),
    fix: issue?.message ? undefined : "Check what you typed and try again.",
  } as ApiErrorDetails);
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new ApiError(400, "unreadable_request", "Tend couldn't read that request.", {
      fix: "Try again.",
    });
  }
}

function publicUser(user: User) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isOwner: user.isOwner === 1,
  };
}

/** Sessions, sign-in and first-run setup: everything under /api/auth. */
export function createAuthRoutes(options: AuthOptions): Hono {
  const { orm, address, trustProxy, secretKey } = options;
  const now = options.now ?? Date.now;
  const clock = { now };

  // Asked for each time, since confirming the site's address can change them.
  const sessionCookie = () => sessionCookieName(address.secure);
  const deviceCookie = () => deviceCookieName(address.secure);
  const cookieBase = () => cookieOptions(address.secure);

  const setupCodeAttempts = new TokenBuckets({
    perMinute: SETUP_CODE_ATTEMPTS_PER_MINUTE,
    ...clock,
  });
  const loginAttemptsPerAccount = new TokenBuckets({
    perMinute: LOGIN_ATTEMPTS_PER_MINUTE_PER_ACCOUNT,
    ...clock,
  });
  const loginAttemptsPerAddress = new TokenBuckets({
    perMinute: LOGIN_ATTEMPTS_PER_MINUTE_PER_ADDRESS,
    ...clock,
  });
  const loginAttemptsPerNetwork = new TokenBuckets({
    perMinute: LOGIN_ATTEMPTS_PER_MINUTE_PER_NETWORK,
    ...clock,
  });
  // Real accounts have their own map, never trimmed (the users table bounds it), so a
  // flood of made-up emails can't push an account's lockout out of memory.
  const accountGuesses = new AccountBackoff({ maxKeys: Number.POSITIVE_INFINITY, ...clock });
  const unknownEmailGuesses = new AccountBackoff({ maxKeys: options.unknownEmailKeys, ...clock });
  // A known device skips the account lockout, but not without limit: one copied from a
  // shared computer shouldn't get endless guesses. There's no reset, because every
  // successful sign-in hands out a new cookie, which starts from zero.
  const knownDeviceGuesses = new AccountBackoff(clock);
  const passwordChecks = new WorkGate({
    limit: PASSWORD_CHECKS_AT_ONCE,
    reservedForPriority: PASSWORD_CHECKS_RESERVED_FOR_KNOWN_DEVICES,
  });

  function loginFailed(): ApiError {
    // The same words every time, so this doesn't reveal which emails have accounts.
    return new ApiError(401, "login_failed", "That email and password don't match.", {
      fix: "Check them and try again, or use Forgot password.",
    });
  }

  /** Signs someone in, unless the password changed since `verifiedHash` was checked. */
  async function startSession(
    c: Context,
    user: Pick<User, "id" | "email">,
    verifiedHash: string,
  ): Promise<void> {
    const ip = clientIp(c, trustProxy);
    const token = await createSessionIfPasswordUnchanged(orm, {
      userId: user.id,
      verifiedHash,
      userAgent: c.req.header("user-agent")?.slice(0, 200) ?? null,
      ipPrefix: storedIpPrefix(ip),
      now: now(),
    });
    if (!token) throw loginFailed();
    setCookie(c, sessionCookie(), token, {
      ...cookieBase(),
      maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
    });
    setCookie(c, deviceCookie(), createDeviceCookie(secretKey, user.email.toLowerCase(), now()), {
      ...cookieBase(),
      maxAge: DEVICE_COOKIE_MAX_AGE_SECONDS,
    });
  }

  /**
   * Signs in someone a passkey of theirs just did, as a password does: a new token, the old
   * one ended, and this device noted as theirs. False if the passkey went meanwhile.
   */
  async function startPasskeySession(c: Context, user: User, passkey: Passkey): Promise<boolean> {
    const token = await createSessionWithPasskey(orm, {
      userId: user.id,
      passkeyId: passkey.id,
      userAgent: c.req.header("user-agent")?.slice(0, 200) ?? null,
      ipPrefix: storedIpPrefix(clientIp(c, trustProxy)),
      now: now(),
    });
    if (!token) return false;
    const previous = getCookie(c, sessionCookie());
    if (previous) await deleteSession(orm, previous);
    setCookie(c, sessionCookie(), token, {
      ...cookieBase(),
      maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
    });
    setCookie(c, deviceCookie(), createDeviceCookie(secretKey, user.email.toLowerCase(), now()), {
      ...cookieBase(),
      maxAge: DEVICE_COOKIE_MAX_AGE_SECONDS,
    });
    await touchLastSeen(orm, user.id, now());
    return true;
  }

  async function requireUser(c: Context): Promise<User> {
    const user = await currentUser(c, orm, address.secure, now());
    if (!user) {
      throw new ApiError(401, "not_signed_in", "You're not signed in.", {
        fix: "Sign in again. What you've typed stays in this tab.",
      });
    }
    return user;
  }

  /**
   * A signed-in person's own password, asked for again before something that matters. It's
   * counted like a sign-in, so a session someone else got hold of can't be used to guess it.
   */
  async function confirmPassword(c: Context, user: User, password: string): Promise<void> {
    const addressKey = rateLimitKey(clientIp(c, trustProxy));
    const accountKey = `${addressKey}|${user.email.toLowerCase()}`;
    const perAddress = loginAttemptsPerAddress.take(addressKey);
    if (!perAddress.allowed) throw tooManyTries(perAddress.retryAfterSeconds);
    const perAccount = loginAttemptsPerAccount.take(accountKey);
    if (!perAccount.allowed) throw tooManyTries(perAccount.retryAfterSeconds);
    if (!passwordChecks.tryEnter(false)) throw tendIsBusy();
    let matches = false;
    try {
      if (user.passwordHash) matches = await verifyPassword(user.passwordHash, password);
      else await spendVerifyTime(password);
    } finally {
      passwordChecks.leave();
    }
    if (!matches) {
      throw new ApiError(400, "password_wrong", "That isn't your password.", {
        field: "password",
        fix: "Type the password you sign in with.",
      });
    }
    loginAttemptsPerAddress.refund(addressKey);
    loginAttemptsPerAccount.refund(accountKey);
    // Typed on this device just now, so what asks for it again won't for a while.
    const token = getCookie(c, sessionCookie());
    if (token) notePasswordTyped(orm, token, now());
  }

  /** Checks the setup code, counting only wrong guesses against the visitor's address. */
  function requireSetupCode(c: Context, code: string): void {
    const key = rateLimitKey(clientIp(c, trustProxy));
    const limit = setupCodeAttempts.take(key);
    if (!limit.allowed) throw tooManyTries(limit.retryAfterSeconds);
    if (!setupCodeMatches(code, options)) {
      if (options.setupPassword !== undefined) {
        throw new ApiError(401, "setup_code_wrong", "That setup password doesn't match.", {
          field: "code",
          fix: "Use the one you chose when you created this copy of Tend.",
        });
      }
      throw new ApiError(401, "setup_code_wrong", "That setup code doesn't match.", {
        field: "code",
        fix: "It's shown where Tend is running: in its window, or in your host's logs.",
      });
    }
    setupCodeAttempts.refund(key);
  }

  async function requireSetupOpen(): Promise<void> {
    // A backup being restored is about to become the site, so nothing is set up meanwhile.
    setupBackup.requireNotRestoring();
    if (await ownerExists(orm)) {
      throw new ApiError(409, "setup_closed", "This site is already set up.", {
        fix: "Sign in instead.",
      });
    }
  }

  const app = new Hono();

  app.get("/setup/status", async (c) =>
    c.json({
      needsSetup: !(await ownerExists(orm)),
      codeKind: options.setupPassword === undefined ? "code" : "password",
    }),
  );

  app.post("/setup/check-code", async (c) => {
    await requireSetupOpen();
    requireSetupCode(c, parse(codeSchema, await readJson(c)).code);
    return c.body(null, 204);
  });

  app.post("/setup", async (c) => {
    await requireSetupOpen();
    const body = await readJson(c);
    // The code comes first, so nothing else is revealed or hashed without it.
    requireSetupCode(c, parse(codeSchema, body).code);

    const { site, owner, starter } = parse(setupSchema, body);
    const problem = passwordProblem(owner.password, {
      email: owner.email,
      name: owner.name,
      siteName: site.name,
    });
    if (problem) throw new ApiError(400, "needs_fixing", problem, { field: "owner.password" });

    const passwordHash = await hashPassword(owner.password);
    const start = { themeDir: options.themeDir, starter, siteName: site.name, now: now() };
    let content = loadStarter({ ...start, pictures: true });
    if (!keepPictures(options.store, content.pictures)) {
      content = loadStarter({ ...start, pictures: false });
    }
    let userId: string;
    try {
      userId = completeSetup(orm, {
        site,
        owner: { name: owner.name, email: owner.email, passwordHash },
        starter,
        content,
        now: now(),
      });
    } catch (error) {
      removePictures(options.store, content.pictures);
      if (error instanceof SetupClosedError) await requireSetupOpen();
      throw error;
    }

    // The Owner's recovery kit, shown once at the end of setup (J7).
    const recoveryCodes = orm.transaction((tx) =>
      replaceRecoveryKit(tx, secretKey, { userId, now: now() }),
    );
    options.onSiteChanged();
    await startSession(c, { id: userId, email: owner.email }, passwordHash);
    const user = await findUserByEmail(orm, owner.email);
    return c.json({ user: user && publicUser(user), recoveryCodes }, 201);
  });

  registerAccountRoutes(app, {
    orm,
    secretKey,
    trustProxy,
    now,
    startSession,
    endSession: async (c) => {
      const token = getCookie(c, sessionCookie());
      if (token) await deleteSession(orm, token);
    },
    isKnownDevice: (c, email) => {
      const device = getCookie(c, deviceCookie());
      return device !== undefined && deviceCookieIsValid(secretKey, device, email, now());
    },
    requireUser,
    lastResort: options.lastResortCode ? new LastResort(options.lastResortCode) : undefined,
    currentSessionId: (c) => {
      const token = getCookie(c, sessionCookie());
      return token ? storedSessionId(token) : undefined;
    },
    confirmPassword,
    publicUser,
  });

  registerPasskeyRoutes(app, {
    orm,
    trustProxy,
    now,
    requireUser,
    sessionCookie,
    startSession: startPasskeySession,
    publicUser,
    findUser: (id) => findUserById(orm, id),
  });

  const setupBackup = registerRestoreRoutes(app, {
    orm,
    secretKey,
    dataFolder: options.dataFolder,
    restoring: options.restoring ?? { now: false },
    onSiteChanged: options.onSiteChanged,
    requireSetupOpen,
    requireSetupCode,
    requireUser,
    confirmPassword,
    beforeRestore: options.beforeRestore,
  });

  app.post("/login", async (c) => {
    const { email: typedEmail, password } = parse(loginSchema, await readJson(c));
    const email = typedEmail.toLowerCase();
    const ip = clientIp(c, trustProxy);
    const addressKey = rateLimitKey(ip);
    const accountKey = `${addressKey}|${email}`;

    const perAddress = loginAttemptsPerAddress.take(addressKey);
    if (!perAddress.allowed) throw tooManyTries(perAddress.retryAfterSeconds);
    const perAccount = loginAttemptsPerAccount.take(accountKey);
    if (!perAccount.allowed) throw tooManyTries(perAccount.retryAfterSeconds);
    const network = networkKey(ip);
    if (network) {
      const perNetwork = loginAttemptsPerNetwork.take(network);
      if (!perNetwork.allowed) throw tooManyTries(perNetwork.retryAfterSeconds);
    }

    const user = await findUserByEmail(orm, email);
    const device = getCookie(c, deviceCookie());
    const knownDevice =
      device !== undefined &&
      deviceCookieIsValid(secretKey, device, email, now()) &&
      knownDeviceGuesses.retryAfterSeconds(device) === 0;
    const justReset =
      user?.passwordResetAt != null && now() - user.passwordResetAt < LOCKOUT_LIFTED_AFTER_RESET_MS;
    const guesses = user ? accountGuesses : unknownEmailGuesses;
    const guessKey = user?.id ?? email;

    const skipLockout = knownDevice || justReset;
    if (!skipLockout) {
      const wait = guesses.retryAfterSeconds(guessKey);
      if (wait > 0) throw tooManyTries(wait);
    }
    if (!passwordChecks.tryEnter(knownDevice)) throw tendIsBusy();

    // Counted before checking and undone on success. Checking takes a while, so counting
    // afterwards would let a burst of parallel guesses all past the lock.
    if (knownDevice) knownDeviceGuesses.recordFailure(device);
    else if (!skipLockout) guesses.recordFailure(guessKey);

    let matches = false;
    try {
      if (user?.passwordHash && user.disabledAt === null) {
        matches = await verifyPassword(user.passwordHash, password);
      } else {
        await spendVerifyTime(password);
      }
    } finally {
      passwordChecks.leave();
    }
    if (!user?.passwordHash || !matches) throw loginFailed();
    const verifiedHash = user.passwordHash;

    // A new token at every sign-in, so one planted before signing in is worthless after.
    await startSession(c, user, verifiedHash);
    const previous = getCookie(c, sessionCookie());
    if (previous) await deleteSession(orm, previous);

    loginAttemptsPerAddress.refund(addressKey);
    loginAttemptsPerAccount.refund(accountKey);
    if (network) loginAttemptsPerNetwork.refund(network);
    guesses.reset(guessKey);

    if (needsRehash(verifiedHash)) {
      await upgradePasswordHash(orm, user.id, verifiedHash, await hashPassword(password));
    }
    await touchLastSeen(orm, user.id, now());
    return c.json({ user: publicUser(user) });
  });

  app.post("/logout", async (c) => {
    const token = getCookie(c, sessionCookie());
    if (token) await deleteSession(orm, token);
    deleteCookie(c, sessionCookie(), cookieBase());
    return c.body(null, 204);
  });

  app.post("/logout-all", async (c) => {
    const user = await requireUser(c);
    await deleteUserSessions(orm, user.id);
    deleteCookie(c, sessionCookie(), cookieBase());
    return c.body(null, 204);
  });

  // Sudo mode (PLAN.md §12): the password again, before what could let someone else in or
  // take the site's secrets away. Once typed, it holds on this device for 10 minutes.
  app.get("/confirm", async (c) => {
    await requireUser(c);
    const token = getCookie(c, sessionCookie());
    return c.json({ recent: token !== undefined && passwordIsRecent(orm, token, now()) });
  });

  app.post("/confirm", async (c) => {
    const user = await requireUser(c);
    const { password } = parse(confirmSchema, await readJson(c));
    await confirmPassword(c, user, password);
    return c.body(null, 204);
  });

  app.get("/me", async (c) => {
    const user = await requireUser(c);
    const site = await getSetting(orm, "site");
    const setup = await getSetting(orm, "setup");
    return c.json({
      user: publicUser(user),
      site: {
        name: site?.name ?? "",
        tagline: site?.tagline ?? "",
        // Until it's known, Overview asks whether the address in the browser is the site's.
        address: address.url ?? null,
        addressFrom: address.source,
        addressIsPublic: address.isPublic,
        visibility: (await settingValue(orm, "visibility")).mode,
        // Times something is set to go on the site at are on the site's clocks.
        timezone: site?.timezone ?? "UTC",
      },
      starter: setup?.starter ?? null,
      platform: options.platform ?? "local",
      picturesWork: pictureError === undefined,
      // For whoever can do something about it.
      dataRisk: user.role === "admin" ? (options.dataRisk ?? null) : null,
      // What Writers have asked to have published, for whoever can: the menu says how many.
      waitingForReview: can(user, "entry:publish")
        ? (await countEntries(orm, { authorId: undefined })).review
        : 0,
    });
  });

  return app;
}
