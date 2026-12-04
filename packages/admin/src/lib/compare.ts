import { cleanDoc, type Doc, type DocLine, docLines } from "./doc.ts";
import type { EditorDraft } from "./held-drafts.ts";

// Comparing a version in History with what's in the editor now (PLAN.md §5, v0.3): what
// Restore would bring back, and what it would take out. It's worked out here, from the two
// versions the admin already has, so the server needn't know how anything is shown.

/** Words the same in both, only in what's there now, or only in the version. */
export interface Piece {
  /** "gone" is only there now, so Restore takes it out. "back" is what Restore brings back. */
  kind: "same" | "gone" | "back";
  text: string;
}

export type LineChange =
  | { kind: "same" | "gone" | "back"; line: DocLine }
  /** A line that's there in both, with some words changed. */
  | { kind: "changed"; pieces: Piece[] };

/** The fields Restore brings back that are words. The address isn't: it stays as it is. */
export const WORD_FIELDS = ["title", "summary", "seoTitle", "seoDescription"] as const;
export type WordField = (typeof WORD_FIELDS)[number];

/** The rest it brings back, which differences are said about in a sentence. */
export type OtherField = "featured" | "tags" | "noindex";

export interface Differences {
  fields: { field: WordField; pieces: Piece[] }[];
  others: OtherField[];
  lines: LineChange[];
  same: boolean;
}

type Step<T> = { op: "same"; a: T; b: T } | { op: "gone"; a: T } | { op: "back"; b: T };

/**
 * The most a comparison works through at once. Past it, what differs between the parts that
 * are the same at the start and the end is shown taken out and brought back whole: a slower
 * way could keep a phone busy for seconds on a very long page.
 */
const MOST_CELLS = 2_000_000;

/** How to go from a to b, keeping the longest run of things they share, in order. */
function steps<T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): Step<T>[] {
  let start = 0;
  while (start < a.length && start < b.length && same(a[start] as T, b[start] as T)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && same(a[endA - 1] as T, b[endB - 1] as T)) {
    endA--;
    endB--;
  }
  const kept = (from: number, to: number, offset: number): Step<T>[] =>
    a.slice(from, to).map((x, i) => ({ op: "same", a: x, b: b[from + offset + i] as T }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  const middle: Step<T>[] = [];
  if ((n + 1) * (m + 1) > MOST_CELLS) {
    for (const x of midA) middle.push({ op: "gone", a: x });
    for (const y of midB) middle.push({ op: "back", b: y });
  } else {
    // How long a shared run is from each place in both onwards.
    const width = m + 1;
    const runs = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        runs[i * width + j] = same(midA[i] as T, midB[j] as T)
          ? (runs[(i + 1) * width + j + 1] as number) + 1
          : Math.max(runs[(i + 1) * width + j] as number, runs[i * width + j + 1] as number);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (same(midA[i] as T, midB[j] as T)) {
        middle.push({ op: "same", a: midA[i] as T, b: midB[j] as T });
        i++;
        j++;
      } else if ((runs[(i + 1) * width + j] as number) >= (runs[i * width + j + 1] as number)) {
        middle.push({ op: "gone", a: midA[i] as T });
        i++;
      } else {
        middle.push({ op: "back", b: midB[j] as T });
        j++;
      }
    }
    for (; i < n; i++) middle.push({ op: "gone", a: midA[i] as T });
    for (; j < m; j++) middle.push({ op: "back", b: midB[j] as T });
  }
  return [...kept(0, start, 0), ...middle, ...kept(endA, a.length, endB - endA)];
}

/** Words and the spaces between them, so a change of one word shows as that word. */
function tokens(text: string): string[] {
  return text.split(/(\s+)/).filter((token) => token !== "");
}

/**
 * What's there now against the version, word by word. Words changed one after another are one
 * change, spaces and all, rather than a word taken out, a space kept, a word brought back.
 */
export function compareWords(now: string, version: string): Piece[] {
  const pieces: Piece[] = [];
  const add = (kind: Piece["kind"], text: string) => {
    if (text === "") return;
    const last = pieces.at(-1);
    if (last?.kind === kind) last.text += text;
    else pieces.push({ kind, text });
  };
  let gone = "";
  let back = "";
  let changing = false;
  // A space after a change, until it's known whether another change follows it.
  let space = "";
  const settle = () => {
    if (gone === "" || back === "") {
      // Words only taken out, or only brought back: the spaces around them are just where
      // they were, so they aren't marked as part of them.
      const kind = gone === "" ? "back" : "gone";
      const text = gone || back;
      const before = /^\s*/.exec(text)?.[0] ?? "";
      const after = /\s*$/.exec(text.slice(before.length))?.[0] ?? "";
      add("same", before);
      add(kind, text.slice(before.length, text.length - after.length));
      add("same", after);
    } else {
      add("gone", gone);
      add("back", back);
    }
    gone = "";
    back = "";
    changing = false;
  };
  for (const step of steps(tokens(now), tokens(version), (x, y) => x === y)) {
    if (step.op === "same") {
      if (changing && /^\s+$/.test(step.a)) {
        space += step.a;
        continue;
      }
      if (changing) settle();
      add("same", space + step.a);
      space = "";
      continue;
    }
    gone += space;
    back += space;
    space = "";
    changing = true;
    if (step.op === "gone") gone += step.a;
    else back += step.b;
  }
  settle();
  add("same", space);
  return pieces;
}

/** How much of two lines' words they share, from 0 to 1. */
function shared(a: string, b: string): number {
  const wordsA = a.split(/\s+/).filter(Boolean);
  const wordsB = b.split(/\s+/).filter(Boolean);
  if (wordsA.length === 0 || wordsB.length === 0) return 0;
  const same = steps(wordsA, wordsB, (x, y) => x === y).filter((step) => step.op === "same");
  return same.length / Math.max(wordsA.length, wordsB.length);
}

/**
 * Less alike than this, and two lines are shown as one taken out and another brought back:
 * word by word, they'd be a jumble of pieces of each.
 */
const ALIKE = 0.3;

/** The lines of what's there now against the version's. */
export function compareLines(now: DocLine[], version: DocLine[]): LineChange[] {
  const changes: LineChange[] = [];
  let gone: DocLine[] = [];
  let back: DocLine[] = [];
  // Lines taken out and brought back in the same place are paired in order, while they're
  // alike: that's a line someone changed, not one they swapped for another.
  const settle = () => {
    const pairs = Math.min(gone.length, back.length);
    for (let i = 0; i < pairs; i++) {
      const was = gone[i] as DocLine;
      const is = back[i] as DocLine;
      if (!was.picture && !is.picture && shared(was.text, is.text) >= ALIKE) {
        changes.push({ kind: "changed", pieces: compareWords(was.text, is.text) });
      } else {
        changes.push({ kind: "gone", line: was }, { kind: "back", line: is });
      }
    }
    for (const line of gone.slice(pairs)) changes.push({ kind: "gone", line });
    for (const line of back.slice(pairs)) changes.push({ kind: "back", line });
    gone = [];
    back = [];
  };
  for (const step of steps(now, version, (x, y) => x.key === y.key)) {
    if (step.op === "same") {
      settle();
      changes.push({ kind: "same", line: step.a });
    } else if (step.op === "gone") {
      gone.push(step.a);
    } else {
      back.push(step.b);
    }
  }
  settle();
  return changes;
}

/** A version as the editor holds one, from what the server sends about it. */
export function versionDraft(version: {
  title: string;
  slug: string;
  data: {
    doc: Doc;
    summary?: string | null;
    featuredImage?: { mediaId: string } | null;
    seo?: { title?: string | null; description?: string | null; noindex?: boolean };
    tagIds?: string[];
  };
}): EditorDraft {
  const { data } = version;
  return {
    title: version.title,
    slug: version.slug,
    summary: data.summary ?? "",
    featuredImageId: data.featuredImage?.mediaId ?? null,
    seoTitle: data.seo?.title ?? "",
    seoDescription: data.seo?.description ?? "",
    noindex: data.seo?.noindex ?? false,
    tagIds: data.tagIds ?? [],
    doc: cleanDoc(data.doc),
  };
}

/**
 * Everything Restore would change, going from what's in the editor now to the version. An empty
 * field is said in words, so it shows as something taken out or brought back.
 */
export function differences(
  now: EditorDraft,
  version: EditorDraft,
  empty: Record<WordField, string>,
): Differences {
  const fields: Differences["fields"] = [];
  for (const field of WORD_FIELDS) {
    const was = now[field].trim() || empty[field];
    const is = version[field].trim() || empty[field];
    if (was !== is) fields.push({ field, pieces: compareWords(was, is) });
  }
  const others: OtherField[] = [];
  if (now.featuredImageId !== version.featuredImageId) others.push("featured");
  const tags = (draft: EditorDraft) => JSON.stringify([...draft.tagIds].sort());
  if (tags(now) !== tags(version)) others.push("tags");
  if (now.noindex !== version.noindex) others.push("noindex");
  const lines = compareLines(docLines(cleanDoc(now.doc)), docLines(version.doc));
  const same =
    fields.length === 0 && others.length === 0 && lines.every((line) => line.kind === "same");
  return { fields, others, lines, same };
}
