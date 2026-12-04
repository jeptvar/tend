import { join } from "node:path";
import { type Context, Hono, type Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import { IMPORT_PART_PATH } from "./api/admin/content.ts";
import { createAdminRoutes } from "./api/admin/index.ts";
import { notSignedIn } from "./api/admin/routing.ts";
import { type AuthOptions, createAuthRoutes } from "./api/auth.ts";
import { ApiError } from "./api/errors.ts";
import {
  BACKUP_PART_BYTES,
  BACKUP_PART_PATH,
  OWNER_PART_PATH,
  type Restoring,
  restoringNow,
} from "./api/restores.ts";
import { isForeignRequest } from "./auth/csrf.ts";
import { currentUser } from "./auth/current-user.ts";
import { Schedules } from "./content/schedules.ts";
import { createProofs, type Dns, type Fetch, PROOF_PATH } from "./domain.ts";
import { MAX_UPLOAD_BYTES } from "./media/process.ts";
import { MediaStore } from "./media/store.ts";
import { createSite } from "./site/router.ts";
import { SiteAddress } from "./site-address.ts";
import { resolveInside, StaticFiles } from "./static-files.ts";

export interface AppOptions
  extends Omit<AuthOptions, "onSiteChanged" | "themeDir" | "address" | "store"> {
  version: string;
  adminDir: string;
  adminDevUrl: string | undefined;
  /** TEND_PUBLIC_URL. */
  publicUrl: string | undefined;
  /** The address the hosting platform gave the site, if it said. */
  platformUrl?: string | undefined;
  /** Whether the site is reached over https, until an Admin confirms its address. */
  secureCookies: boolean;
  themeDir: string;
  /** Where themes of people's own are. */
  themeFolders?: string[] | undefined;
  showThemeMistakes?: boolean | undefined;
  uploadsDir: string;
  /** Where Tend keeps copies of the site, for Settings → Backups. */
  backupsDir?: string | undefined;
  /** Whether the data folder is on a volume that's kept when the container is replaced. */
  onVolume?: boolean | undefined;
  /** Whether TEND_RECOVERY is set, which Site Health warns about until it isn't. */
  recoverySet?: boolean | undefined;
  /** TEND_UPDATE_CHECK: whether Tend looks for updates, which Site Health says. */
  updateCheck?: boolean | undefined;
  pageCacheBytes: number;
  watchTheme?: boolean;
  /** How long an upload can send nothing before Tend gives up on it. Tests make it short. */
  uploadIdleMs?: number;
  /** See SiteOptions.onBackgroundWork: tests wait for it rather than for a guessed time. */
  onBackgroundWork?: ((work: Promise<unknown>) => void) | undefined;
  /**
   * Whether a timer puts scheduled posts and pages on the site at their time. Tests move their
   * own clock and turn it off: anything asked of the server still puts on what's due first.
   */
  scheduleTimer?: boolean | undefined;
  /** The DNS, and the way out to the internet, for Connect your domain. Tests have their own. */
  dns?: Dns | undefined;
  domainFetch?: Fetch | undefined;
}

const AUTH_BODY_LIMIT_BYTES = 64 * 1024;
// Far more than any page should need, but small enough that it can't exhaust memory.
const ADMIN_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// A little over the file limit, for the request around it.
const UPLOAD_BODY_LIMIT_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;
const UPLOAD_ROUTE = /^\/api\/admin\/media(?:\/[0-9a-f-]{36}\/replace)?$/;
// Each upload is held whole while it waits its turn to be made ready, and can be 20 MB, so
// only a few at once: enough for a busy afternoon, too few to fill a small server's memory.
const UPLOADS_AT_ONCE = 4;
// One account never holds every place, so one person's dropped connection or busy tabs
// always leave room for someone else's upload.
const UPLOADS_PER_ACCOUNT = UPLOADS_AT_ONCE - 1;
const UPLOAD_RETRY_SECONDS = 2;
// An upload that sends nothing for this long is given up on, and its place freed. A connection
// that drops without closing would otherwise hold it until Node's own timeout, minutes later.
const UPLOAD_IDLE_MS = 30_000;

/** The routes that take a file as it is, rather than JSON. */
function isUpload(method: string, path: string): boolean {
  return method === "POST" && UPLOAD_ROUTE.test(path);
}

/** A part of a backup being restored, or of content being brought in: a file as it is too. */
function isBackupPart(method: string, path: string): boolean {
  return (
    method === "POST" &&
    (path === BACKUP_PART_PATH || path === OWNER_PART_PATH || path === IMPORT_PART_PATH)
  );
}

function needsLength(): ApiError {
  return new ApiError(
    411,
    "needs_length",
    "Tend needs to know how big a file is before it arrives.",
    { fix: "Send its size in a Content-Length header, or upload it from Media instead." },
  );
}

function uploadsBusy(): ApiError {
  return new ApiError(503, "uploads_busy", "Tend is busy with other uploads right now.", {
    fix: "Wait a moment, then try again.",
    retryAfterSeconds: UPLOAD_RETRY_SECONDS,
  });
}

function uploadStalled(): ApiError {
  return new ApiError(
    408,
    "upload_stalled",
    "That file stopped arriving partway through, so it wasn't uploaded.",
    { fix: "Check your connection, then try again." },
  );
}

/** The places for uploads being received, and how many of them each account holds. */
function uploadPlaces(total: number, perAccount: number) {
  let taken = 0;
  const byAccount = new Map<string, number>();
  return {
    /** A place for this account's upload and the way to give it back, or null if there's none. */
    take(accountId: string): (() => void) | null {
      const theirs = byAccount.get(accountId) ?? 0;
      if (taken >= total || theirs >= perAccount) return null;
      taken++;
      byAccount.set(accountId, theirs + 1);
      return () => {
        taken--;
        const left = (byAccount.get(accountId) ?? 1) - 1;
        if (left > 0) byAccount.set(accountId, left);
        else byAccount.delete(accountId);
      };
    },
  };
}

/**
 * Gives up on an upload once nothing more of it has arrived for a while, so that reading it
 * fails with a 408 that says so. Only time spent waiting for more of the file counts, not
 * time Tend spends on what has arrived.
 */
function giveUpWhenStalled(c: Context, idleMs: number) {
  const source = c.req.raw.body;
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (source) {
    const reader = source.getReader();
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          timer = setTimeout(() => {
            stalled = true;
            controller.error(uploadStalled());
          }, idleMs);
          try {
            const { done, value } = await reader.read();
            if (stalled) return;
            if (done) controller.close();
            else controller.enqueue(value);
          } catch (error) {
            if (!stalled) controller.error(error);
          } finally {
            clearTimeout(timer);
          }
        },
        cancel: (reason) => reader.cancel(reason),
      },
      // Nothing is asked for until the route reads the file, so the wait starts then.
      { highWaterMark: 0 },
    );
    c.req.raw = new Request(c.req.raw, { body, duplex: "half" });
  }
  return { stalled: () => stalled, stop: () => clearTimeout(timer) };
}

// PLAN.md §12. The admin loads nothing from anywhere else, and no other site can frame it.
const ADMIN_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "frame-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

// Shown when the admin hasn't been built yet (e.g. running the server alone from source).
const ADMIN_NOT_BUILT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tend</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 36rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5">
<h1>Tend is running</h1>
<p>The admin screens haven't been built yet. Run <code>pnpm dev</code> or <code>pnpm build</code> from the project folder.</p>
</body></html>`;

export function createApp(options: AppOptions): Hono {
  const app = new Hono();
  const now = options.now ?? Date.now;
  const address = new SiteAddress(options.orm, options);
  const restoring: Restoring = { now: false };
  const proofs = createProofs(now);

  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    if (address.secure) {
      c.res.headers.set("Strict-Transport-Security", "max-age=31536000");
    }
    if (c.req.path === "/admin" || c.req.path.startsWith("/admin/")) {
      c.res.headers.set("Content-Security-Policy", ADMIN_CSP);
      c.res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
      c.res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    } else if (!c.req.path.startsWith("/api/")) {
      c.res.headers.set("Content-Security-Policy", "frame-ancestors 'self'");
    }
  });

  let warnedAboutProxy = false;

  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (options.trustProxy === 0 && !warnedAboutProxy && c.req.header("x-forwarded-for")) {
      warnedAboutProxy = true;
      console.warn(
        "Tend seems to be behind a proxy, so all visitors currently share one sign-in limit. " +
          "Set TEND_TRUST_PROXY=1 to fix that: https://tendcms.dev/docs/proxies",
      );
    }
    if (UNSAFE_METHODS.has(c.req.method)) {
      const foreign = isForeignRequest({
        secFetchSite: c.req.header("sec-fetch-site"),
        origin: c.req.header("origin"),
        host: c.req.header("host"),
        publicUrl: options.publicUrl,
      });
      if (foreign) {
        throw new ApiError(403, "foreign_request", "That request came from another website.", {
          fix: "If Tend is behind a proxy, set TEND_PUBLIC_URL to your site's address.",
        });
      }
      // HTML forms can send neither JSON nor a bare file, and another site's script can't
      // either without asking first, which Tend never allows. So this also stops most
      // cross-site tricks by itself.
      const type = c.req.header("content-type")?.toLowerCase() ?? "";
      if (isUpload(c.req.method, c.req.path) || isBackupPart(c.req.method, c.req.path)) {
        if (!type.startsWith("application/octet-stream")) {
          throw new ApiError(415, "needs_file", "Tend expected a file here.", {
            fix: "Upload it from Media, or send the file itself as application/octet-stream.",
          });
        }
      } else if (!type.startsWith("application/json")) {
        throw new ApiError(415, "needs_json", "Tend only accepts JSON here.", {
          fix: "Send it as application/json.",
        });
      }
    }
    await next();
  });

  function limitBody(maxSize: number, tooLarge?: () => ApiError) {
    return bodyLimit({
      maxSize,
      onError: () => {
        throw (
          tooLarge?.() ??
          new ApiError(413, "too_large", "That's more than Tend can save in one go.", {
            fix: "Split it into two.",
          })
        );
      },
    });
  }
  const adminLimit = limitBody(ADMIN_BODY_LIMIT_BYTES);
  const uploadLimit = limitBody(
    UPLOAD_BODY_LIMIT_BYTES,
    () =>
      new ApiError(
        413,
        "file_too_large",
        "That file is bigger than 20 MB, which is the most Tend can take.",
        {
          fix: "Make it smaller first. For a photo, export it at a smaller size or as a JPEG.",
        },
      ),
  );
  const authLimit = limitBody(AUTH_BODY_LIMIT_BYTES);
  const backupPartLimit = limitBody(BACKUP_PART_BYTES + 64 * 1024);
  app.use("/api/auth/*", (c, next) =>
    isBackupPart(c.req.method, c.req.path) ? backupPartLimit(c, next) : authLimit(c, next),
  );

  const places = uploadPlaces(UPLOADS_AT_ONCE, UPLOADS_PER_ACCOUNT);
  const uploadIdleMs = options.uploadIdleMs ?? UPLOAD_IDLE_MS;

  /** Lets an upload in when there's a place for it, and frees the place once it's answered. */
  async function receiveUpload(c: Context, accountId: string, next: Next): Promise<void> {
    // An upload has to say how big it is before it's sent. Over HTTP/1.1, a body without a
    // Content-Length comes in chunks, and its size is only known once all of it is held.
    if (c.req.header("transfer-encoding") !== undefined) throw needsLength();
    const giveBack = places.take(accountId);
    if (!giveBack) throw uploadsBusy();
    const watch = giveUpWhenStalled(c, uploadIdleMs);
    try {
      await next();
    } finally {
      watch.stop();
      giveBack();
    }
    // The rest of that file is never read, so the connection is closed rather than kept open.
    if (watch.stalled()) c.res.headers.set("Connection", "close");
  }

  // Nothing sent to the admin is read until it's known who sent it. A body can be 20 MB, so
  // reading first would let anyone at all fill the server's memory. Each route checks again.
  app.use("/api/admin/*", async (c, next) => {
    const user = await currentUser(c, options.orm, address.secure, now());
    if (!user) throw notSignedIn();
    // Whatever changed while a backup becomes the site would be lost, or mixed into it.
    if (restoring.now && UNSAFE_METHODS.has(c.req.method)) throw restoringNow();
    if (isUpload(c.req.method, c.req.path)) await receiveUpload(c, user.id, next);
    else await next();
  });

  app.use("/api/admin/*", (c, next) =>
    isUpload(c.req.method, c.req.path)
      ? uploadLimit(c, next)
      : isBackupPart(c.req.method, c.req.path)
        ? backupPartLimit(c, next)
        : adminLimit(c, next),
  );

  const store = new MediaStore(options.uploadsDir, options.backupsDir);
  const site = createSite({
    orm: options.orm,
    store,
    themeDir: options.themeDir,
    themeFolders: options.themeFolders,
    showThemeMistakes: options.showThemeMistakes,
    pageCacheBytes: options.pageCacheBytes,
    address,
    secretKey: options.secretKey,
    trustProxy: options.trustProxy,
    now: options.now,
    version: options.version,
    watchTheme: options.watchTheme ?? false,
    onBackgroundWork: options.onBackgroundWork,
  });
  const onSiteChanged = (path?: string) => {
    address.refresh();
    site.changed(path);
    // Published, taken off, restored: what goes on the site next may have changed too.
    schedules.changed();
  };
  const schedules = new Schedules({
    orm: options.orm,
    now,
    onPublished: (path) => onSiteChanged(path),
    timer: options.scheduleTimer ?? true,
    paused: () => restoring.now,
  });
  // Before anything is answered, so whoever asks just after a post's time gets it.
  app.use("*", async (_c, next) => {
    schedules.catchUp();
    await next();
  });

  app.route(
    "/api/auth",
    createAuthRoutes({ ...options, address, store, onSiteChanged, restoring }),
  );
  app.route(
    "/api/admin",
    createAdminRoutes({
      orm: options.orm,
      store,
      address,
      now: options.now,
      onSiteChanged,
      onScheduleChanged: () => schedules.changed(),
      preview: (input) => site.preview(input),
      themes: site.themes,
      platform: options.platform,
      previewDesign: (design) => site.previewDesign(design),
      homepage: () => site.homepage(),
      siteStyle: () => site.style(),
      fontChoices: (themeId) => site.fontChoices(themeId),
      backupsDir: options.backupsDir,
      uploadsDir: options.uploadsDir,
      dbPath: options.dataFolder?.dbPath,
      dataDir: options.dataFolder?.dataDir,
      secretKey: options.secretKey,
      version: options.version,
      trustProxy: options.trustProxy,
      dataRisk: options.dataRisk,
      onVolume: options.onVolume,
      recoverySet: options.recoverySet,
      updateCheck: options.updateCheck,
      proofs,
      dns: options.dns,
      domainFetch: options.domainFetch,
    }).app,
  );

  // What Check now asks for at a name, to know that the name leads to this server and not to
  // another: a path made a moment ago, with an answer only this server has.
  app.get(`${PROOF_PATH}/:nonce`, (c) => {
    const answer = proofs.answerAt(c.req.param("nonce"));
    if (answer === undefined) {
      throw new ApiError(404, "not_found", "There's nothing at this address.", {
        fix: "Press Check now again: what it asks for only lasts a minute.",
      });
    }
    return c.text(answer);
  });

  app.all("/api/*", () => {
    throw new ApiError(404, "not_found", "There's nothing at this address.", {
      fix: "Reload this page. If it keeps happening, Tend may have been updated since it opened.",
    });
  });

  app.onError((error, c) => {
    // The visitor hung up mid-request, so nobody will read this answer, and it's not
    // worth a stack trace in the window Tend asks people to keep open.
    if ((error as NodeJS.ErrnoException).code === "ECONNRESET") return c.body(null, 400);
    if (error instanceof ApiError) {
      if (error.details.retryAfterSeconds) {
        c.header("Retry-After", String(error.details.retryAfterSeconds));
      }
      return c.json(error.toJSON(), error.status);
    }
    console.error("Tend hit an unexpected error:", error);
    const unexpected = new ApiError(500, "unexpected", "Something went wrong on the server.", {
      fix: "Try again. If it keeps happening, Tend's log has the details.",
    });
    return c.json(unexpected.toJSON(), 500);
  });

  app.get("/healthz", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, version: options.version });
  });

  const adminFiles = new StaticFiles();
  app.get("/admin", (c) => c.redirect("/admin/"));
  // Easier to say over the phone to someone who's locked out (PLAN.md J7).
  app.get("/recover", (c) => c.redirect("/admin/recover"));
  app.get("/admin/*", async (c) => {
    if (options.adminDevUrl) {
      const { pathname, search } = new URL(c.req.url);
      return c.redirect(new URL(pathname + search, options.adminDevUrl).toString());
    }
    return serveAdmin(c, adminFiles, options.adminDir);
  });

  // Last, because the public site answers every address nothing above has claimed.
  app.route("/", site.app);

  return app;
}

const FOREVER = "public, max-age=31536000, immutable";

/** Serves the built admin SPA: real files when they exist, index.html for client routes. */
async function serveAdmin(c: Context, files: StaticFiles, adminDir: string): Promise<Response> {
  const encoded = c.req.path.slice("/admin/".length);
  let relative: string;
  try {
    relative = decodeURIComponent(encoded);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const index = async () =>
    (await files.send(c, join(adminDir, "index.html"), "no-cache")) ??
    new Response(ADMIN_NOT_BUILT, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" },
    });
  const path = resolveInside(adminDir, encoded);
  // Vite puts content hashes in everything under assets/.
  const isAsset = relative.startsWith("assets/");
  const file = path && (await files.send(c, path, isAsset ? FOREVER : "no-cache"));
  if (file) return file;
  return isAsset ? new Response("Not found", { status: 404 }) : index();
}
