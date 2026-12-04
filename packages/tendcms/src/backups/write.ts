import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Writable } from "node:stream";
import Database from "better-sqlite3";
import { secretKeyText } from "../config.ts";
import type { SqliteDatabase } from "../db/client.ts";
import { quickCheck, readSchemaVersion, SNAPSHOT_TMP_PREFIX } from "../db/migrate.ts";
import {
  BACKUP_FORMAT,
  type BackupFile,
  type BackupManifest,
  DATABASE_ENTRY,
  isBackupEntry,
  KEY_ENTRY,
  MANIFEST_ENTRY,
  ORIGINALS_PREFIX,
} from "./format.ts";
import { ZipWriter } from "./zip-writer.ts";

export interface BackupSource {
  db: SqliteDatabase;
  backupsDir: string;
  uploadsDir: string;
  secretKey: Buffer;
  appVersion: string;
  site: string;
}

/**
 * Writes a backup zip to `out` (PLAN.md §13). The database is copied with SQLite's backup
 * API, so the site keeps running while it's made, and the copy must pass quick_check before
 * it's used. Files go in 64 KB at a time, and writing waits whenever `out` is behind, a slow
 * download say, so the zip is never held in memory.
 *
 * Originals are stored as they are, at deflate level 0: they're photos and PDFs, already
 * compressed. Deflate's own framing still marks where each ends, so a reader never has to
 * search a photo for the bytes that would end a plain stored entry.
 */
export async function writeBackup(
  source: BackupSource,
  out: Writable,
  now = new Date(),
): Promise<BackupManifest> {
  const stamp = now.toISOString().replace(/[-:.]/g, "");
  const copy = join(source.backupsDir, `${SNAPSHOT_TMP_PREFIX}backup-${stamp}.db`);
  const zip = new ZipWriter(out);
  try {
    writeFileSync(copy, "");
    await source.db.backup(copy);
    const schemaVersion = checkCopy(copy);
    const database = await zip.addFile(DATABASE_ENTRY, copy, 6);
    if (!database) throw new Error("The copy of the site's data went missing.");
    const key = Buffer.from(secretKeyText(source.secretKey));
    const files: BackupFile[] = [database, await zip.addData(KEY_ENTRY, key)];
    for (const name of originalsIn(source.uploadsDir)) {
      const path = join(source.uploadsDir, "originals", name);
      // One deleted forever since the list was made is no longer part of the site.
      const added = await zip.addFile(`${ORIGINALS_PREFIX}${name}`, path, 0);
      if (added) files.push(added);
    }
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      createdAt: now.toISOString(),
      appVersion: source.appVersion,
      schemaVersion,
      site: source.site,
      files,
    };
    await zip.addData(MANIFEST_ENTRY, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
    await zip.end();
    return manifest;
  } catch (error) {
    zip.abort(error as Error);
    throw error;
  } finally {
    for (const path of [copy, `${copy}-journal`, `${copy}-wal`, `${copy}-shm`]) {
      rmSync(path, { force: true });
    }
  }
}

/** The copy's schema version, once it has passed quick_check. */
function checkCopy(path: string): number {
  quickCheck(path);
  const copy = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return readSchemaVersion(copy);
  } finally {
    copy.close();
  }
}

/** Every original in the media store as <folder>/<file>, in a steady order. */
function originalsIn(uploadsDir: string): string[] {
  const root = join(uploadsDir, "originals");
  const names: string[] = [];
  let folders: string[];
  try {
    folders = readdirSync(root).sort();
  } catch {
    return names;
  }
  for (const folder of folders) {
    let files: string[];
    try {
      files = readdirSync(join(root, folder)).sort();
    } catch {
      continue;
    }
    // A write still under way has a temporary name, and isn't part of the site yet.
    for (const file of files) {
      if (isBackupEntry(`${ORIGINALS_PREFIX}${folder}/${file}`)) names.push(`${folder}/${file}`);
    }
  }
  return names;
}
