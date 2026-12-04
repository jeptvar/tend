import { ApiError, api } from "./api.ts";
import { sendBackup } from "./backup-upload.ts";

// Your content as a file, and bringing one in (PLAN.md §13, v0.3), from Settings → Backups.
// The file goes a part at a time, as a backup does. Tend then looks at it on its own, which
// can take minutes for one with many photos, while this asks how it's going.

/** Where the browser downloads the site's content from. Admins may. */
export const CONTENT_DOWNLOAD_URL = "/api/admin/exports/download";

const PARTS = { path: "/api/admin/imports/part" };
/** How often to ask how it's going. */
const ASK_EVERY_MS = 500;

/** What bringing a file in would do, or did: see portable/import.ts. */
export interface ImportPlan {
  file: {
    site: string;
    createdAt: string;
    posts: number;
    pages: number;
    media: number;
    tags: number;
    redirects: number;
  };
  added: { posts: number; pages: number; media: number; tags: number; redirects: number };
  kept: { posts: number; pages: number; media: number };
  asDrafts: {
    id: string;
    type: "post" | "page";
    title: string;
    path: string;
    why: "address" | "home";
  }[];
  settings: ("business" | "seo" | "design" | "menus" | "code")[];
  noAuthor: number;
}

type Progress = { state: "working" } | { state: "checked" | "done"; plan: ImportPlan };

function stopped(): DOMException {
  return new DOMException("Bringing in content stopped.", "AbortError");
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(stopped());
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(stopped());
      },
      { once: true },
    );
  });
}

/** Whether anything would come in at all. */
export function addsAnything(plan: ImportPlan): boolean {
  return Object.values(plan.added).some((count) => count > 0) || plan.settings.length > 0;
}

/** Sends the file, a part at a time, reporting how much of it has gone. */
export function sendFile(
  file: File,
  onSent: (fraction: number) => void,
  signal: AbortSignal,
): Promise<void> {
  return sendBackup(file, PARTS, onSent, signal);
}

/**
 * Asks Tend to look at what was sent, changing nothing, or to bring it in. It answers at
 * once, with the ID to ask about it by, which is also what Undo names.
 */
export async function startImport(bytes: number, dryRun: boolean): Promise<string> {
  const { import: id } = await api<{ import: string }>(
    `/admin/imports${dryRun ? "?dryRun=1" : ""}`,
    { method: "POST", body: { bytes } },
  );
  return id;
}

/** Waits until Tend has looked at the file, or brought it in, and says what it found or did. */
export async function importDone(id: string, signal: AbortSignal): Promise<ImportPlan> {
  for (;;) {
    await wait(ASK_EVERY_MS, signal);
    const progress = await api<Progress>(`/admin/imports/${encodeURIComponent(id)}`);
    if (progress.state !== "working") return progress.plan;
  }
}

/** Lets go of a file that was looked at and isn't being brought in. */
export async function forget(): Promise<void> {
  try {
    await api("/admin/imports/upload", { method: "DELETE" });
  } catch (error) {
    // It goes when Tend next starts anyway.
    if (!(error instanceof ApiError)) throw error;
  }
}

/** Takes back out what an import added. How many things stayed, because they changed since. */
export async function undoImport(id: string): Promise<number> {
  const { stayed } = await api<{ stayed: number }>(
    `/admin/imports/${encodeURIComponent(id)}/undo`,
    { method: "POST" },
  );
  return stayed;
}
