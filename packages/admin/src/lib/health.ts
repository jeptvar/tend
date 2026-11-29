import { useQuery } from "@tanstack/react-query";
import { api } from "./api.ts";
import { onThisComputer } from "./hosts.ts";
import type { Me } from "./queries.ts";

// Settings → Site Health (PLAN.md v0.3): how the site and the server it's on are doing, from
// GET /api/admin/health, which `tendcms doctor` says much the same as.

/** How much something matters, as `tendcms doctor` says it. */
export type Kind = "OK" | "LOOK" | "FIX";

/** The parts of Site Health, in the order they come in when nothing in them is wrong. */
export const TOPICS = [
  "signin",
  "kept",
  "pictures",
  "disk",
  "backups",
  "theme",
  "address",
  "version",
] as const;
export type Topic = (typeof TOPICS)[number];

export interface Finding {
  kind: Kind;
  topic: Topic;
  text: string;
}

/** A newer Tend this one can update to, from when it last looked (PLAN.md J9). */
export interface Update {
  version: string;
  /** When it came out, as YYYY-MM-DD. */
  date: string | null;
  /** Whether it, or a version on the way to it, has security fixes. */
  security: boolean;
}

export interface Health {
  update: Update | null;
  version: string;
  node: string;
  platform: string;
  system: string;
  runningForSeconds: number;
  memoryBytes: number;
  databaseBytes: number | null;
  findings: Finding[];
}

export const HEALTH_KEY = ["health"];

/** Only for Admins: the server refuses anyone else. */
export function useHealth({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: HEALTH_KEY,
    queryFn: () => api<Health>("/admin/health"),
    // It says how things are now, so it's asked again whenever it's shown.
    staleTime: 0,
    enabled,
  });
}

/**
 * What only the admin can tell about the site's address: whether it's open at the site's own,
 * at another one (PLAN.md J10, J11), at one nobody has said is the site's, or on this computer.
 */
export type AddressState = "here" | "elsewhere" | "unknown" | "computer";

export function addressState(me: Me, here = window.location.origin): AddressState {
  if (onThisComputer()) return "computer";
  if (me.site.address === null) return "unknown";
  return me.site.address === here ? "here" : "elsewhere";
}

/** Not knowing the site's address, or being at another, is worth a look. */
export function addressKind(state: AddressState): Kind {
  return state === "unknown" || state === "elsewhere" ? "LOOK" : "OK";
}

const ORDER: Record<Kind, number> = { FIX: 0, LOOK: 1, OK: 2 };

/** The one that matters most. */
export function worst(kinds: Kind[]): Kind {
  return kinds.reduce<Kind>((most, kind) => (ORDER[kind] < ORDER[most] ? kind : most), "OK");
}

/** Most to fix first, then most to look at, then the rest in TOPICS' order. */
export function byWorst<T extends { kind: Kind; topic: Topic }>(parts: T[]): T[] {
  return [...parts].sort(
    (a, b) => ORDER[a.kind] - ORDER[b.kind] || TOPICS.indexOf(a.topic) - TOPICS.indexOf(b.topic),
  );
}

/** How many things there are to fix, and to look at, the address included. */
export function tally(health: Health, address: AddressState): { fix: number; look: number } {
  const count = (kind: Kind) => health.findings.filter((finding) => finding.kind === kind).length;
  return { fix: count("FIX"), look: count("LOOK") + (addressKind(address) === "LOOK" ? 1 : 0) };
}

/** Which summary says it, with its numbers. */
export function summaryId({ fix, look }: { fix: number; look: number }): string {
  if (fix === 0) return look === 0 ? "health.summary.none" : "health.summary.look";
  return look === 0 ? "health.summary.fix" : "health.summary.both";
}
