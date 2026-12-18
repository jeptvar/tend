import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { makeApp } from "./auth-helpers.ts";

// The Render Blueprint (render.yaml, PLAN.md §11, v0.3), read line by line: it's a few lines
// of YAML, and nothing else here reads YAML. What it says has to agree with the image a
// release makes, and with what Tend answers.

const REPO = join(import.meta.dirname, "..", "..", "..");

function read(path: string): string {
  return readFileSync(join(REPO, path), "utf8");
}

/** The value on the first line that sets `key`, without its comment or quotes. */
function setting(text: string, key: string): string | undefined {
  const line = new RegExp(`^\\s*(?:- )?${key}:\\s*(.*?)\\s*(?:#.*)?$`);
  for (const each of text.split("\n")) {
    const found = line.exec(each);
    if (found) return found[1]?.replace(/^"(.*)"$/, "$1");
  }
  return undefined;
}

test("the Render Blueprint runs a release's image, with its disk where the image keeps the site", async () => {
  const blueprint = read("render.yaml");
  expect(setting(blueprint, "type")).toBe("web");
  expect(setting(blueprint, "runtime")).toBe("image");
  // The image a release makes, by its major version, as Railway's template has it.
  expect(setting(blueprint, "url")).toBe("ghcr.io/tendcms/tend:0");
  expect(read("deploy/railway/README.md")).toContain("`ghcr.io/tendcms/tend:0`");
  expect(read("docker/Dockerfile")).toMatch(/TEND_DATA_DIR=\/data\b/);
  expect(setting(blueprint, "mountPath")).toBe("/data");
  // The free instance can't have a disk.
  expect(setting(blueprint, "plan")).toMatch(/^\d/);
  expect(blueprint).toMatch(/- key: TEND_SETUP_CODE\n\s+sync: false\n/);

  // What Render waits for before it calls a deploy done is something Tend answers.
  const made = await makeApp();
  const health = await made.app.request(setting(blueprint, "healthCheckPath") as string);
  expect(health.status).toBe(200);
});
