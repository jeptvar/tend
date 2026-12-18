import { and, asc, eq } from "drizzle-orm";
import { uuidv7 } from "../../ids.ts";
import type { Orm } from "../client.ts";
import { passkeys, users } from "../schema.ts";

// Passkeys (PLAN.md §8 and §12, v0.3): each one's public key, and what it's known by. The
// checking is in api/passkeys.ts; this is only where they're kept.

export type Passkey = typeof passkeys.$inferSelect;

export function listPasskeys(orm: Pick<Orm, "select">, userId: string): Passkey[] {
  return orm
    .select()
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .orderBy(asc(passkeys.createdAt), asc(passkeys.id))
    .all();
}

export function findPasskeyByCredential(orm: Orm, credentialId: string): Passkey | undefined {
  return orm.select().from(passkeys).where(eq(passkeys.credentialId, credentialId)).get();
}

export function addPasskey(
  orm: Orm,
  input: Omit<Passkey, "id" | "lastUsedAt" | "createdAt"> & { now: number },
): Passkey {
  const { now, ...values } = input;
  return orm
    .insert(passkeys)
    .values({ ...values, id: uuidv7(now), createdAt: now, lastUsedAt: null })
    .returning()
    .get();
}

/** Takes one of someone's own passkeys away, and says what it was, for Undo. */
export function removePasskey(orm: Orm, userId: string, id: string): Passkey | undefined {
  return orm
    .delete(passkeys)
    .where(and(eq(passkeys.id, id), eq(passkeys.userId, userId)))
    .returning()
    .get();
}

/**
 * Puts back one that was taken away, as it was: its device still has the key that goes with
 * it. False if that can't be, because its person is gone, or it's been added again since.
 */
export function restorePasskey(orm: Orm, passkey: Passkey): boolean {
  return orm.transaction(
    (tx) => {
      const person = tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, passkey.userId))
        .get();
      const again = tx
        .select({ id: passkeys.id })
        .from(passkeys)
        .where(eq(passkeys.credentialId, passkey.credentialId))
        .get();
      if (!person || again) return false;
      tx.insert(passkeys).values(passkey).run();
      return true;
    },
    { behavior: "immediate" },
  );
}

/** It signed someone in: its count goes up, and the time is noted. */
export function notePasskeyUsed(orm: Orm, id: string, counter: number, now: number): void {
  orm.update(passkeys).set({ counter, lastUsedAt: now }).where(eq(passkeys.id, id)).run();
}
