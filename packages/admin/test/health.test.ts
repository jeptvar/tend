import { describe, expect, test } from "vitest";
import {
  addressKind,
  byWorst,
  type Finding,
  type Health,
  summaryId,
  tally,
  worst,
} from "../src/lib/health.ts";

// Settings → Site Health (PLAN.md v0.3): what's to fix comes first, and the counts include
// what only the admin can tell, the address it's open at.

function health(findings: Finding[]): Health {
  return {
    update: null,
    version: "1.2.3",
    node: "26.13.1",
    platform: "local",
    system: "linux x64",
    runningForSeconds: 0,
    memoryBytes: 0,
    databaseBytes: null,
    findings,
  };
}

describe("Site Health", () => {
  test("puts what's to fix first, then what's worth a look, then the rest in order", () => {
    const parts = byWorst([
      { topic: "version", kind: "OK" },
      { topic: "backups", kind: "LOOK" },
      { topic: "address", kind: "LOOK" },
      { topic: "disk", kind: "OK" },
      { topic: "signin", kind: "FIX" },
      { topic: "kept", kind: "OK" },
    ] as const);
    expect(parts.map(({ topic }) => topic)).toEqual([
      "signin",
      "backups",
      "address",
      "kept",
      "disk",
      "version",
    ]);
    expect(worst(["OK", "LOOK", "OK"])).toBe("LOOK");
    expect(worst([])).toBe("OK");
  });

  test("counts an address that isn't the site's as worth a look", () => {
    const found = health([
      { kind: "FIX", topic: "signin", text: "TEND_RECOVERY is set." },
      { kind: "LOOK", topic: "backups", text: "Nobody has downloaded a backup." },
      { kind: "OK", topic: "version", text: "Node.js is fine." },
    ]);
    expect(tally(found, "here")).toEqual({ fix: 1, look: 1 });
    expect(tally(found, "computer")).toEqual({ fix: 1, look: 1 });
    expect(tally(found, "elsewhere")).toEqual({ fix: 1, look: 2 });
    expect(tally(found, "unknown")).toEqual({ fix: 1, look: 2 });
    expect(addressKind("unknown")).toBe("LOOK");
  });

  test("says it in the words for those numbers", () => {
    expect(summaryId({ fix: 0, look: 0 })).toBe("health.summary.none");
    expect(summaryId({ fix: 0, look: 2 })).toBe("health.summary.look");
    expect(summaryId({ fix: 1, look: 0 })).toBe("health.summary.fix");
    expect(summaryId({ fix: 1, look: 2 })).toBe("health.summary.both");
  });
});
