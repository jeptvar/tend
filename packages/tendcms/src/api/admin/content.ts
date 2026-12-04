import { randomBytes, timingSafeEqual } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import type { Context } from "hono";
import { z } from "zod";
import { isForeignRequest } from "../../auth/csrf.ts";
import { writeContentOffThread } from "../../backups/off-thread.ts";
import { SNAPSHOT_TMP_PREFIX } from "../../db/migrate.ts";
import { getSetting } from "../../db/repo/settings.ts";
import { contentFileNameFor } from "../../portable/format.ts";
import {
  bringIn,
  type ImportPlan,
  type ImportRecord,
  planImport,
  undoImport,
} from "../../portable/import.ts";
import { ContentFileError, readContentZip } from "../../portable/read.ts";
import type { Themes } from "../../site/themes.ts";
import { ApiError } from "../errors.ts";
import { receivePart, requireWhole } from "../file-parts.ts";
import { type AdminOptions, parseBody, type Routing, readJson } from "./routing.ts";

// Settings → Backups, Your content (PLAN.md §13, v0.3): the site's content as a zip other
// programs can read, and bringing in one another Tend made. See portable/.

export interface ContentRouteOptions extends AdminOptions {
  /** Where the file being brought in waits, and is unpacked. Absent only in some tests. */
  backupsDir?: string | undefined;
  uploadsDir?: string | undefined;
  version?: string | undefined;
  themes: Pick<Themes, "has">;
}

export const IMPORT_PART_PATH = "/api/admin/imports/part";
/** Where the parts are put together. Named so it's removed at boot if it's left behind. */
const UPLOAD = `${SNAPSHOT_TMP_PREFIX}import-content.zip`;
/** The zip, and the zip unpacked beside it. */
const ROOM_NEEDED = 2;

const importSchema = z.object({ bytes: z.number().int().positive() });

/** How looking at a file, or bringing it in, went. */
type Outcome =
  | { state: "working" }
  | { state: "checked"; plan: ImportPlan }
  | { state: "done"; plan: ImportPlan }
  | ApiError;

function sameId(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function importingNow(): ApiError {
  return new ApiError(409, "importing", "Tend is bringing in content right now.", {
    fix: "Wait for it to finish, then try again.",
  });
}

function importUnknown(): ApiError {
  return new ApiError(404, "import_unknown", "Tend isn't bringing in that file.", {
    fix: "Reload this page, then choose the file again.",
  });
}

export function registerContentRoutes(routing: Routing, options: ContentRouteOptions): void {
  const { orm, store } = options;
  const { now, route, routeWithPassword } = routing;
  let latest: { id: string; outcome: Outcome; record?: ImportRecord; undone?: boolean } | null =
    null;
  let working = false;

  function folders() {
    const { backupsDir, uploadsDir } = options;
    if (!backupsDir || !uploadsDir) throw new Error("Content can't be moved here.");
    return { backupsDir, uploadsDir, upload: join(backupsDir, UPLOAD) };
  }

  // Download your content. It has everyone's names and emails, and drafts, so it asks for the
  // password again as a backup does, though it holds nothing anyone could sign in with.
  routeWithPassword("get", "/exports/download", "content:export", async (c) => {
    const foreign = isForeignRequest({
      secFetchSite: c.req.header("sec-fetch-site"),
      origin: c.req.header("origin"),
      host: c.req.header("host"),
      publicUrl: options.address.setUrl,
    });
    if (foreign) {
      throw new ApiError(403, "foreign_request", "That request came from another website.", {
        fix: "Download your content from Settings → Backups.",
      });
    }
    const { uploadsDir } = folders();
    const site = (await getSetting(orm, "site"))?.name ?? "Tend";
    const at = new Date(now());
    const out = new PassThrough();
    writeContentOffThread(
      { db: orm.$client, uploadsDir, appVersion: options.version ?? "unknown" },
      out,
      at,
    ).catch((error: Error) => {
      out.destroy(error);
      if (!/closed before it was done|premature close/i.test(error.message)) {
        console.error(`A download of the site's content stopped: ${error.message}`);
      }
    });
    return new Response(Readable.toWeb(out) as ReadableStream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${contentFileNameFor(site, at)}"`,
        "Cache-Control": "no-store",
      },
    });
  });

  // Bring in content: the file comes in parts, then is looked at, then brought in.

  route("post", "/imports/part", "content:import", async (c) => {
    if (working) throw importingNow();
    return receivePart(c, folders().upload, {
      roomNeeded: ROOM_NEEDED,
      file: "file",
      noRoomFix: "Free some space on this server, then try again.",
    });
  });

  route("delete", "/imports/upload", "content:import", async (c) => {
    if (working) throw importingNow();
    rmSync(folders().upload, { force: true });
    return c.body(null, 204);
  });

  /**
   * Looks at the file sent, or brings it in, on its own: checking every photo of a big one
   * takes longer than a proxy or a browser waits for one answer. What it found, or did, is
   * asked for at the address it answers with. One at a time.
   */
  routeWithPassword("post", "/imports", "content:import", async (c, user) => {
    const dryRun = c.req.query("dryRun") === "1";
    const { bytes } = parseBody(importSchema, await readJson(c));
    if (working) throw importingNow();
    const { backupsDir, upload } = folders();
    requireWhole(upload, bytes, "file");
    working = true;
    const job: NonNullable<typeof latest> = {
      id: randomBytes(16).toString("base64url"),
      outcome: { state: "working" },
    };
    latest = job;
    const unpacked = join(backupsDir, `${SNAPSHOT_TMP_PREFIX}import-${Date.now()}`);
    const context = { themes: options.themes, userId: user.id, now: now() };
    void (async (): Promise<Outcome> => {
      try {
        const file = await readContentZip(upload, unpacked);
        if (dryRun) return { state: "checked", plan: planImport(orm, file, context) };
        const { plan, record } = await bringIn(orm, store, file, context);
        job.record = record;
        options.onSiteChanged();
        return { state: "done", plan };
      } catch (error) {
        if (error instanceof ContentFileError) {
          return new ApiError(400, "content_refused", error.message, {
            fix: "Download the content again from the site it's from, and choose that file.",
          });
        }
        console.error("Tend couldn't bring in that content:", error);
        return new ApiError(500, "import_failed", "Tend couldn't bring in that file.", {
          fix: "Tend's log has the details. Nothing on your site changed, so you can try again.",
        });
      } finally {
        rmSync(unpacked, { recursive: true, force: true });
        // Looked at, it waits to be brought in. Brought in, or not, it's done with.
        if (!dryRun) rmSync(upload, { force: true });
      }
    })()
      .then((outcome) => {
        job.outcome = outcome;
      })
      .finally(() => {
        working = false;
      });
    return c.json({ import: job.id }, 202);
  });

  function job(c: Context): NonNullable<typeof latest> {
    const found = latest;
    // Tend restarted since, or this is someone else's guess.
    if (!found || !sameId(found.id, c.req.param("id") ?? "")) throw importUnknown();
    return found;
  }

  route("get", "/imports/:id", "content:import", async (c) => {
    const { outcome } = job(c);
    if (outcome instanceof ApiError) throw outcome;
    return c.json(outcome);
  });

  // Undo: what that import added goes again, unless it's been changed since.
  route("post", "/imports/:id/undo", "content:import", async (c, user) => {
    const found = job(c);
    if (working) throw importingNow();
    if (!found.record || found.undone) {
      throw new ApiError(409, "nothing_to_undo", "There's nothing to take back out.", {
        fix: "Anything brought in can still go to the Trash, from Posts, Pages and Media.",
      });
    }
    found.undone = true;
    const { stayed } = await undoImport(orm, store, found.record, { userId: user.id, now: now() });
    options.onSiteChanged();
    return c.json({ stayed });
  });
}
