import type { Node as PmNode } from "@tiptap/pm/model";
import type { ReactNode } from "react";
import type { IconName } from "../components/icons.tsx";

// Every kind of section a page can have (PLAN.md §5): how it's drawn in the picker, what a new
// one holds, and the ways it can be laid out. Where a section has parts, cards side by side or
// questions one under another, each part starts at a Subheading, with the picture straight
// before it when pictures belong to parts. So a part is as long as what's written under its
// heading, and there's no block for one. The server reads them the same way
// (content/render-doc.ts in tendcms).

/** The admin's own words, by their id. */
export type Words = (id: string) => string;

export interface SectionKind {
  /** What it's added by. Its name is the message `insert.<id>`, its hint `sections.<id>`. */
  id: string;
  kind: string;
  icon: IconName;
  /** More words people might type for it, in the "/" menu. */
  keywords: string;
  /** A small drawing of it, for the picker. */
  drawing: ReactNode;
  preset: string;
  tone: string;
  align: string;
  /** What a new one holds: empty lines, or words to type over, in the admin's language. */
  start: (words: Words) => Record<string, unknown>[];
  /** It's a picture beside words, so the picture is chosen first and it's never without one. */
  pictureFirst?: boolean;
  /** What the button that adds another part says, where it has parts. */
  addPart?: string;
}

const text = (value: string) => ({ type: "text", text: value });
const line = (value?: string) =>
  value ? { type: "paragraph", content: [text(value)] } : { type: "paragraph" };
const heading = (level: 2 | 3, value?: string) => ({
  type: "heading",
  attrs: { level },
  ...(value ? { content: [text(value)] } : {}),
});

/** A part to type over: its Subheading, and a line under it. */
export function examplePart(
  kind: string,
  words: Words,
  which = "another",
): Record<string, unknown>[] {
  return [
    heading(3, words(`example.${kind}.${which}`)),
    line(words(`example.${kind}.${which}Words`)),
  ];
}

function Drawing({ children, on = "fill-surface" }: { children: ReactNode; on?: string }) {
  return (
    <svg viewBox="0 0 120 78" aria-hidden="true" className="block w-full rounded-xl">
      <rect width="120" height="78" className={on} />
      {children}
    </svg>
  );
}

function Line({
  x,
  y,
  w,
  h = 3,
  className = "fill-ink/25",
}: {
  x: number;
  y: number;
  w: number;
  h?: number;
  className?: string;
}) {
  return <rect x={x} y={y} width={w} height={h} rx={h / 2} className={className} />;
}

function Bold({
  x,
  y,
  w,
  h = 6,
  className = "fill-ink/85",
}: {
  x: number;
  y: number;
  w: number;
  h?: number;
  className?: string;
}) {
  return <rect x={x} y={y} width={w} height={h} rx="2" className={className} />;
}

const PHOTO = "fill-brand/30";
const CARD = "fill-surface stroke-ink/20";

function CardDrawing({ x }: { x: number }) {
  return (
    <>
      <rect x={x} y="13" width="30" height="52" rx="4" className={CARD} />
      <path d={`M${x} 17a4 4 0 0 1 4-4h22a4 4 0 0 1 4 4v17h-30z`} className={PHOTO} />
      <Bold x={x + 4} y={40} w={18} h={4} />
      <Line x={x + 4} y={48} w={22} h={2.5} />
      <Line x={x + 4} y={53} w={16} h={2.5} />
    </>
  );
}

function FigureDrawing({ x }: { x: number }) {
  return (
    <>
      <rect x={x} y="22" width="24" height="2" className="fill-brand" />
      <rect x={x} y="30" width="20" height="12" rx="2" className="fill-brand" />
      <Line x={x} y={48} w={24} h={2.5} />
      <Line x={x} y={53} w={17} h={2.5} />
    </>
  );
}

function QuestionDrawing({ y }: { y: number }) {
  return (
    <>
      <Bold x={56} y={y} w={34} h={4} />
      <path
        d={`m103 ${y} 3 3 3-3`}
        className="fill-none stroke-brand"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="56" y={y + 9} width="54" height="0.8" className="fill-ink/20" />
    </>
  );
}

const QUOTE_MARK = "M0 9V5.5C0 2.5 1.8.6 4.6 0l.6 1.5C3.7 2 2.9 2.9 2.8 4.2H5V9z";

/** Every kind, in the order the picker shows them: what opens a page first, how to reach you last. */
export const SECTION_KINDS: SectionKind[] = [
  {
    id: "intro",
    kind: "intro",
    icon: "intro",
    keywords: "big intro section hero welcome banner top",
    preset: "1",
    tone: "none",
    align: "left",
    start: () => [heading(2), line()],
    drawing: (
      <Drawing on="fill-side">
        <circle cx="94" cy="44" r="25" className="fill-leaf/35" />
        <circle cx="114" cy="62" r="15" className="fill-leaf/60" />
        <Bold x={12} y={20} w={50} h={7} className="fill-white" />
        <Bold x={12} y={31} w={38} h={7} className="fill-white" />
        <Line x={12} y={44} w={44} className="fill-white/75" />
        <rect x="12" y="54" width="24" height="9" rx="4.5" className="fill-white" />
      </Drawing>
    ),
  },
  {
    id: "pictureText",
    kind: "pictureText",
    icon: "pictureText",
    keywords: "picture text image photo side beside section columns",
    preset: "1",
    tone: "none",
    align: "left",
    pictureFirst: true,
    start: () => [heading(2), line()],
    drawing: (
      <Drawing>
        <rect x="10" y="13" width="46" height="52" rx="5" className={PHOTO} />
        <Bold x={66} y={24} w={40} />
        <Line x={66} y={36} w={44} />
        <Line x={66} y={43} w={38} />
        <rect x="66" y="52" width="22" height="8" rx="4" className="fill-brand" />
      </Drawing>
    ),
  },
  {
    id: "columns",
    kind: "columns",
    icon: "columns",
    keywords: "side by side columns cards services features products team grid three row section",
    preset: "1",
    tone: "none",
    align: "left",
    addPart: "editor.addPart",
    start: (words) => [
      heading(2, words("example.columns.heading")),
      ...examplePart("columns", words, "first"),
      ...examplePart("columns", words, "second"),
      ...examplePart("columns", words, "third"),
    ],
    drawing: (
      <Drawing on="fill-paper">
        <CardDrawing x={10} />
        <CardDrawing x={45} />
        <CardDrawing x={80} />
      </Drawing>
    ),
  },
  {
    id: "numbers",
    kind: "numbers",
    icon: "numbers",
    keywords: "numbers figures stats statistics counts facts years customers big section",
    preset: "1",
    tone: "muted",
    align: "left",
    addPart: "editor.addNumber",
    start: (words) => [
      ...examplePart("numbers", words, "first"),
      ...examplePart("numbers", words, "second"),
      ...examplePart("numbers", words, "third"),
    ],
    drawing: (
      <Drawing on="fill-sunken">
        <FigureDrawing x={12} />
        <FigureDrawing x={48} />
        <FigureDrawing x={84} />
      </Drawing>
    ),
  },
  {
    id: "bigQuote",
    kind: "quote",
    icon: "quote",
    keywords: "big quote testimonial review customer said kind words praise section",
    preset: "1",
    tone: "muted",
    align: "center",
    start: (words) => [
      { type: "blockquote", content: [line(words("example.quote.said"))] },
      line(words("example.quote.name")),
      line(words("example.quote.who")),
    ],
    drawing: (
      <Drawing on="fill-sunken">
        <g transform="translate(54 15)" className="fill-brand">
          <path d={QUOTE_MARK} />
          <path d={QUOTE_MARK} transform="translate(7 0)" />
        </g>
        <Bold x={24} y={32} w={72} h={5} />
        <Bold x={34} y={42} w={52} h={5} />
        <circle cx="45" cy="58" r="4" className={PHOTO} />
        <Line x={53} y={56.5} w={24} h={2.5} />
      </Drawing>
    ),
  },
  {
    id: "questions",
    kind: "questions",
    icon: "help",
    keywords: "questions answers faq frequently asked help open close section",
    preset: "1",
    tone: "none",
    align: "left",
    addPart: "editor.addQuestion",
    start: (words) => [
      heading(2, words("example.questions.heading")),
      ...examplePart("questions", words, "first"),
      ...examplePart("questions", words, "second"),
      ...examplePart("questions", words, "third"),
    ],
    drawing: (
      <Drawing>
        <Bold x={10} y={20} w={30} h={5} />
        <Bold x={10} y={29} w={22} h={5} />
        <Line x={10} y={40} w={30} h={2.5} />
        <QuestionDrawing y={18} />
        <QuestionDrawing y={33} />
        <QuestionDrawing y={48} />
      </Drawing>
    ),
  },
  {
    id: "cta",
    kind: "cta",
    icon: "nextStep",
    keywords: "next step call action cta button banner band book order sign up section",
    preset: "1",
    tone: "accent",
    align: "center",
    // Its button has words and nowhere to go yet, which the editor says until it's given.
    start: (words) => [
      heading(2, words("example.cta.heading")),
      line(words("example.cta.words")),
      { type: "button", attrs: { href: "", label: words("example.cta.button") } },
    ],
    drawing: (
      <Drawing on="fill-brand">
        <Bold x={26} y={24} w={68} className="fill-on-brand" />
        <Line x={38} y={36} w={44} className="fill-on-brand/80" />
        <rect x="46" y="46" width="28" height="10" rx="5" className="fill-on-brand" />
      </Drawing>
    ),
  },
  {
    id: "contact",
    kind: "contact",
    icon: "contact",
    keywords: "contact hours opening address phone email map location business visit find",
    preset: "1",
    tone: "none",
    align: "left",
    start: () => [heading(2), line()],
    drawing: (
      <Drawing on="fill-sunken">
        <Bold x={10} y={20} w={26} h={5} />
        <Line x={10} y={31} w={30} h={2.5} />
        <Line x={10} y={36} w={22} h={2.5} />
        <rect x="50" y="14" width="28" height="22" rx="4" className={CARD} />
        <rect x="50" y="41" width="28" height="22" rx="4" className={CARD} />
        <rect x="83" y="14" width="28" height="49" rx="4" className={CARD} />
        <Line x={54} y={22} w={18} h={2.5} />
        <Line x={54} y={49} w={18} h={2.5} />
        <Line x={87} y={22} w={20} h={2.5} />
        <Line x={87} y={29} w={20} h={2.5} />
        <Line x={87} y={36} w={20} h={2.5} />
        <Line x={87} y={43} w={20} h={2.5} />
      </Drawing>
    ),
  },
];

/** By what's stored in a section, which for a Big quote isn't what it's added by. */
export function kindOf(kind: string): SectionKind {
  return SECTION_KINDS.find((each) => each.kind === kind) ?? (SECTION_KINDS[0] as SectionKind);
}

function Thumb({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 30 20" aria-hidden="true" className="tend-thumb">
      {children}
    </svg>
  );
}

const photo = (x: number, y: number, w: number, h: number) => (
  <rect x={x} y={y} width={w} height={h} rx="2" className="tend-thumb-photo" />
);
const words = (x: number, y = 6, over = false) => (
  <>
    <rect x={x} y={y} width="10" height="2.4" rx="1.2" className={over ? "tend-thumb-over" : ""} />
    <rect
      x={x}
      y={y + 5}
      width="7"
      height="2"
      rx="1"
      className={over ? "tend-thumb-over" : "tend-thumb-faint"}
    />
  </>
);
const rows = (x: number, y: number, w: number) =>
  [0, 4.5, 9].map((down) => (
    <rect
      key={down}
      x={x}
      y={y + down}
      width={w}
      height="1.6"
      rx="0.8"
      className="tend-thumb-faint"
    />
  ));

const THUMBS = {
  pictureLeft: (
    <Thumb>
      {photo(2, 2, 12, 16)}
      {words(18)}
    </Thumb>
  ),
  pictureRight: (
    <Thumb>
      {photo(16, 2, 12, 16)}
      {words(2)}
    </Thumb>
  ),
  introBehind: (
    <Thumb>
      {photo(1, 2, 28, 16)}
      {words(4, 6.5, true)}
    </Thumb>
  ),
  introStandard: (
    <Thumb>
      {photo(1, 5, 28, 10)}
      <rect x="4" y="8.8" width="11" height="2.4" rx="1.2" className="tend-thumb-over" />
    </Thumb>
  ),
  introTall: (
    <Thumb>
      {photo(1, 1, 28, 18)}
      <rect x="4" y="8.8" width="11" height="2.4" rx="1.2" className="tend-thumb-over" />
    </Thumb>
  ),
  contactBelow: (
    <Thumb>
      <rect x="2" y="2.5" width="12" height="2.4" rx="1.2" />
      {photo(2, 8, 12, 10)}
      {photo(16, 8, 12, 10)}
    </Thumb>
  ),
  contactBeside: (
    <Thumb>
      {words(2)}
      {photo(15, 2, 13, 16)}
    </Thumb>
  ),
  columnsCards: (
    <Thumb>
      {[1, 11, 21].map((x) => (
        <g key={x}>
          <rect x={x} y="2.5" width="8" height="15" rx="1.6" className="tend-thumb-card" />
          <rect x={x + 1.5} y="4" width="5" height="4.5" rx="0.8" className="tend-thumb-photo" />
          <rect x={x + 1.5} y="11" width="4" height="1.6" rx="0.8" />
        </g>
      ))}
    </Thumb>
  ),
  columnsOpen: (
    <Thumb>
      {[1, 11, 21].map((x) => (
        <g key={x}>
          <rect x={x} y="3" width="8" height="6.5" rx="1.2" className="tend-thumb-photo" />
          <rect x={x} y="12" width="5.5" height="1.8" rx="0.9" />
          <rect x={x} y="15.4" width="7" height="1.4" rx="0.7" className="tend-thumb-faint" />
        </g>
      ))}
    </Thumb>
  ),
  questionsBeside: (
    <Thumb>
      <rect x="2" y="4" width="9" height="2.4" rx="1.2" />
      <rect x="2" y="8.5" width="6" height="2" rx="1" className="tend-thumb-faint" />
      {rows(15, 4.5, 13)}
    </Thumb>
  ),
  questionsAbove: (
    <Thumb>
      <rect x="9.5" y="2.5" width="11" height="2.4" rx="1.2" />
      {rows(6, 7.5, 18)}
    </Thumb>
  ),
};

export interface Layouts {
  /** What the choice is called. */
  label: string;
  options: { value: "1" | "2"; name: string; drawing: ReactNode }[];
}

/**
 * The two ways a section can be laid out, each with a drawing of it, a Big intro's going by
 * whether it has a photo. Null where there's one way only.
 */
export function layoutsOf(kind: string, hasPhoto: boolean): Layouts | null {
  const two = (
    label: string,
    first: keyof typeof THUMBS,
    second: keyof typeof THUMBS,
  ): Layouts => ({
    label,
    options: [
      { value: "1", name: `editor.${first}`, drawing: THUMBS[first] },
      { value: "2", name: `editor.${second}`, drawing: THUMBS[second] },
    ],
  });
  switch (kind) {
    case "pictureText":
      return two("editor.sectionPicture", "pictureLeft", "pictureRight");
    case "contact":
      return two("editor.sectionLayout", "contactBelow", "contactBeside");
    case "columns":
      return two("editor.sectionLayout", "columnsCards", "columnsOpen");
    case "questions":
      return two("editor.sectionLayout", "questionsBeside", "questionsAbove");
    case "intro":
      return hasPhoto
        ? {
            label: "editor.sectionLayout",
            options: [
              { value: "1", name: "editor.introBeside", drawing: THUMBS.pictureRight },
              { value: "2", name: "editor.introBehind", drawing: THUMBS.introBehind },
            ],
          }
        : two("editor.sectionLayout", "introStandard", "introTall");
    default:
      return null;
  }
}

function isSubheading(node: PmNode | undefined): boolean {
  return node?.type.name === "heading" && node.attrs.level === 3;
}

/** How far into a section's writing its child at `index` starts. */
function offsetOf(section: PmNode, index: number): number {
  let offset = 0;
  for (let at = 0; at < index; at++) offset += section.child(at).nodeSize;
  return offset;
}

/**
 * Where a picture would go in a section, as how far into its writing, or null when there's
 * nowhere for another. A Big intro and a Picture and text section have one, at the start. A Big
 * quote has the face of whoever said it, after their words. Side by side has one to a part,
 * before its Subheading: the part the cursor's in if that has none, or else the first without.
 */
export function photoPlace(section: PmNode, cursorAt: number | null): number | null {
  const kind = section.attrs.kind as string;
  const children = section.children;
  const hasPhoto = children.some((child) => child.type.name === "image");
  if (kind === "intro" || kind === "pictureText") return hasPhoto ? null : 0;
  if (kind === "quote") {
    if (hasPhoto) return null;
    const said = children.findIndex((child) => child.type.name === "blockquote");
    return offsetOf(section, said + 1);
  }
  if (kind !== "columns") return null;
  const parts = children.flatMap((child, index) => (isSubheading(child) ? [index] : []));
  const without = parts.filter((index) => children[index - 1]?.type.name !== "image");
  const mine = cursorAt === null ? undefined : parts.findLast((index) => index <= cursorAt);
  const place = mine !== undefined && without.includes(mine) ? mine : without[0];
  return place === undefined ? null : offsetOf(section, place);
}
