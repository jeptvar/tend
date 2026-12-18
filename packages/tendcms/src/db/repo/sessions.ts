import { createHash, randomBytes } from "node:crypto";
import { and, eq, lt, or } from "drizzle-orm";
import type { Orm } from "../client.ts";
import { passkeys, sessions, users } from "../schema.ts";
import type { User } from "./users.ts";

const SLIDING_MS = 14 * 24 * 60 * 60 * 1000;
export const ABSOLUTE_MS = 60 * 24 * 60 * 60 * 1000;
// Extending on every request would mean a database write per request.
const EXTEND_AFTER_MS = 60 * 60 * 1000;
/**
 * How long the password, once typed, holds for what asks for it again (sudo mode, PLAN.md
 * §12). A few changes in a row ask once, and a device left signed in can't be used for them.
 */
export const RECENT_PASSWORD_MS = 10 * 60 * 1000;

/** The ID a session is stored under: the hash of its token, which only its cookie holds. */
export function storedSessionId(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const tokenId = storedSessionId;

/**
 * Starts a session, but only if the password is still the one just checked. Checking
 * takes a moment, and a reset landing in that gap has to win: it promises to sign the
 * account out everywhere, so no session may appear after it. Returns null if it lost.
 */
export async function createSessionIfPasswordUnchanged(
  orm: Orm,
  input: {
    userId: string;
    verifiedHash: string;
    userAgent: string | null;
    ipPrefix: string | null;
    now: number;
  },
): Promise<string | null> {
  return orm.transaction(
    (tx) => {
      const user = tx
        .select({ passwordHash: users.passwordHash, disabledAt: users.disabledAt })
        .from(users)
        .where(eq(users.id, input.userId))
        .get();
      if (user?.passwordHash !== input.verifiedHash || user.disabledAt !== null) return null;
      return insertSession(tx, input);
    },
    { behavior: "immediate" },
  );
}

/**
 * Starts a session for someone a passkey of theirs just signed in, unless the passkey was
 * taken away or they can't sign in any more, since it was checked.
 */
export async function createSessionWithPasskey(
  orm: Orm,
  input: {
    userId: string;
    passkeyId: string;
    userAgent: string | null;
    ipPrefix: string | null;
    now: number;
  },
): Promise<string | null> {
  return orm.transaction(
    (tx) => {
      const found = tx
        .select({ disabledAt: users.disabledAt })
        .from(passkeys)
        .innerJoin(users, eq(users.id, passkeys.userId))
        .where(and(eq(passkeys.id, input.passkeyId), eq(passkeys.userId, input.userId)))
        .get();
      if (!found || found.disabledAt !== null) return null;
      return insertSession(tx, input);
    },
    { behavior: "immediate" },
  );
}

function insertSession(
  tx: Pick<Orm, "delete" | "insert">,
  input: { userId: string; userAgent: string | null; ipPrefix: string | null; now: number },
): string {
  const token = randomBytes(32).toString("base64url");
  tx.delete(sessions)
    .where(and(eq(sessions.userId, input.userId), lt(sessions.expiresAt, input.now)))
    .run();
  tx.insert(sessions)
    .values({
      id: tokenId(token),
      userId: input.userId,
      createdAt: input.now,
      lastUsedAt: input.now,
      expiresAt: input.now + SLIDING_MS,
      userAgent: input.userAgent,
      ipPrefix: input.ipPrefix,
      // Signing in is typing the password, or using a passkey, which is at least as good.
      confirmedAt: input.now,
    })
    .run();
  return token;
}

/** The signed-in person for a token, extending the session if it's in use. */
export async function findSessionUser(
  orm: Orm,
  token: string,
  now: number,
): Promise<User | undefined> {
  const id = tokenId(token);
  const row = orm
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, id))
    .get();
  if (!row || row.session.expiresAt <= now || row.user.disabledAt !== null) return undefined;

  if (now - row.session.lastUsedAt > EXTEND_AFTER_MS) {
    const expiresAt = Math.min(now + SLIDING_MS, row.session.createdAt + ABSOLUTE_MS);
    orm.update(sessions).set({ lastUsedAt: now, expiresAt }).where(eq(sessions.id, id)).run();
  }
  return row.user;
}

/** Whether the password was typed in this session in the last 10 minutes. */
export function passwordIsRecent(orm: Orm, token: string, now: number): boolean {
  const row = orm
    .select({ confirmedAt: sessions.confirmedAt })
    .from(sessions)
    .where(eq(sessions.id, tokenId(token)))
    .get();
  return row?.confirmedAt != null && now - row.confirmedAt <= RECENT_PASSWORD_MS;
}

/** The password was just typed again in this session. */
export function notePasswordTyped(orm: Orm, token: string, now: number): void {
  orm
    .update(sessions)
    .set({ confirmedAt: now })
    .where(eq(sessions.id, tokenId(token)))
    .run();
}

export async function deleteSession(orm: Orm, token: string): Promise<void> {
  orm
    .delete(sessions)
    .where(eq(sessions.id, tokenId(token)))
    .run();
}

export async function deleteUserSessions(orm: Orm, userId: string): Promise<void> {
  orm.delete(sessions).where(eq(sessions.userId, userId)).run();
}

/** Removes sessions that have ended. Nothing looks at them again, and they hold who was where. */
export function removeEndedSessions(orm: Orm, now: number): void {
  orm
    .delete(sessions)
    .where(or(lt(sessions.expiresAt, now), lt(sessions.createdAt, now - ABSOLUTE_MS)))
    .run();
}
