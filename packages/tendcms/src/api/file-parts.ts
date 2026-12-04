import { closeSync, existsSync, openSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { Context } from "hono";
import { diskSpace } from "../disk.ts";
import { ApiError } from "./errors.ts";

// A big file sent a part at a time, so it survives a slow connection and a proxy's limit on
// request size: a backup being restored, or a site's content being brought in. Each part says
// where in the file it goes, and only the next one is taken.

export interface PartsOf {
  /** How much free space the whole file needs, as a multiple of its size. */
  roomNeeded: number;
  /** What's being sent, as it's named in what's said about it: "backup", "file". */
  file: string;
  /** What to do when there isn't room for it. */
  noRoomFix: string;
}

/** Whether the file already ends with `part`, written there by an earlier try. */
function endsWith(path: string, part: Buffer): boolean {
  const fd = openSync(path, "r");
  try {
    const written = Buffer.alloc(part.length);
    const size = statSync(path).size;
    return readSync(fd, written, 0, part.length, size - part.length) === part.length
      ? written.equals(part)
      : false;
  } finally {
    closeSync(fd);
  }
}

/** Puts one part at the end of the file at `path`, in turn, and says how much is there. */
export async function receivePart(c: Context, path: string, of: PartsOf): Promise<Response> {
  const offset = Number(c.req.header("x-offset"));
  // The whole size, when it's sent, so a file too big for this server is refused at the
  // start rather than most of the way through.
  const total = Number(c.req.header("x-backup-bytes") ?? 0);
  const part = Buffer.from(await c.req.arrayBuffer());
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(total) ||
    part.length === 0
  ) {
    throw new ApiError(400, "needs_fixing", `Tend couldn't read that part of the ${of.file}.`, {
      fix: "Choose the file again.",
    });
  }
  // Each part follows the last, so nothing can end up in the file twice or out of order.
  // Starting again from 0 is always allowed.
  const received = offset === 0 || !existsSync(path) ? 0 : statSync(path).size;
  if (offset !== received) {
    // A part sent again because its answer was lost on the way back arrived the first
    // time, so it's taken as it is.
    if (offset + part.length === received && endsWith(path, part)) return c.json({ received });
    throw new ApiError(
      409,
      "upload_out_of_step",
      `Part of the ${of.file} went missing on the way.`,
      { fix: "Choose the file again." },
    );
  }
  if (Math.max(offset + part.length, total) * of.roomNeeded > diskSpace(dirname(path)).free) {
    throw new ApiError(413, "no_room", `There isn't enough free space here for this ${of.file}.`, {
      fix: of.noRoomFix,
    });
  }
  const fd = openSync(path, offset === 0 ? "w" : "a", 0o600);
  try {
    writeSync(fd, part);
  } finally {
    closeSync(fd);
  }
  return c.json({ received: offset + part.length });
}

/** Whether all of the file arrived. What did arrive is removed if not, so the next try starts clean. */
export function requireWhole(path: string, bytes: number, file: string): void {
  if (!existsSync(path) || statSync(path).size !== bytes) {
    rmSync(path, { force: true });
    throw new ApiError(409, "upload_incomplete", `Not all of the ${file} arrived.`, {
      fix: "Choose the file again.",
    });
  }
}
