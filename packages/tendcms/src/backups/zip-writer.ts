import { createHash } from "node:crypto";
import { type FileHandle, open } from "node:fs/promises";
import type { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { Zip, ZipDeflate } from "fflate";
import type { BackupFile } from "./format.ts";

// A zip written as it's made, for backups and for a site's content: what's added goes out
// as soon as it's compressed, and adding waits while the destination is behind.

/** Read, hashed and compressed this much at a time, so the server answers in between. */
const CHUNK = 64 * 1024;

function destinationClosed(): Error {
  return new Error("The zip's destination closed before it was done.");
}

/** fflate's streaming zip, written to a Node stream that may be slower than it. */
export class ZipWriter {
  readonly #out: Writable;
  readonly #zip: Zip;
  #behind = false;
  #failed: Error | undefined;

  constructor(out: Writable) {
    this.#out = out;
    this.#zip = new Zip((error, chunk, final) => {
      if (error) {
        this.#failed = error;
        return;
      }
      if (!out.write(chunk)) this.#behind = true;
      if (final) out.end();
    });
  }

  /** Adds a file, or nothing if it isn't there. */
  async addFile(name: string, path: string, level: 0 | 6): Promise<BackupFile | undefined> {
    let file: FileHandle;
    try {
      file = await open(path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    try {
      const entry = new ZipDeflate(name, { level });
      this.#zip.add(entry);
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of file.createReadStream({ highWaterMark: CHUNK, autoClose: false })) {
        hash.update(chunk);
        bytes += chunk.length;
        entry.push(chunk);
        await this.#caughtUp();
      }
      entry.push(new Uint8Array(0), true);
      await this.#caughtUp();
      return { path: name, bytes, sha256: hash.digest("hex") };
    } finally {
      await file.close();
    }
  }

  async addData(name: string, data: Buffer): Promise<BackupFile> {
    const entry = new ZipDeflate(name, { level: 6 });
    this.#zip.add(entry);
    entry.push(data, true);
    await this.#caughtUp();
    return {
      path: name,
      bytes: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    };
  }

  async end(): Promise<void> {
    this.#zip.end();
    if (this.#failed) throw this.#failed;
    await finished(this.#out);
  }

  abort(error: Error): void {
    this.#zip.terminate();
    this.#out.destroy(error);
  }

  /** Waits while `out` has more than it can take, and stops if it closed or failed. */
  async #caughtUp(): Promise<void> {
    if (this.#failed) throw this.#failed;
    // One that closed while nothing was waited for would never say so again.
    if (this.#out.destroyed) throw destinationClosed();
    if (!this.#behind) return;
    await new Promise<void>((resolve, reject) => {
      const done = (error?: Error) => {
        this.#out.off("drain", drained);
        this.#out.off("error", done);
        this.#out.off("close", closed);
        if (error) reject(error);
        else resolve();
      };
      const drained = () => done();
      const closed = () => done(destinationClosed());
      this.#out.once("drain", drained);
      this.#out.once("error", done);
      this.#out.once("close", closed);
    });
    this.#behind = false;
  }
}
