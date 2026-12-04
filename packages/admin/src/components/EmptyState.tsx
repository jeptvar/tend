import type { ReactNode } from "react";
import { Icon, type IconName } from "./icons.tsx";

const SHEET = "fill-surface stroke-ink/20";
const WORDS = "fill-ink/25";
const BOLD = "fill-ink/85";

function Words({ x, y, w }: { x: number; y: number; w: number }) {
  return <rect x={x} y={y} width={w} height="3" rx="1.5" className={WORDS} />;
}

/**
 * Drawn like the pictures of sections in the editor: flat, in the admin's own colours, and of
 * the thing the list is for.
 */
const DRAWINGS = {
  // A post, with another behind it, and the sign for a new one.
  posts: (
    <>
      <ellipse cx="80" cy="62" rx="72" ry="44" className="fill-mint" />
      <rect
        x="60"
        y="14"
        width="68"
        height="84"
        rx="8"
        transform="rotate(7 96 56)"
        className={SHEET}
      />
      <rect x="36" y="12" width="68" height="88" rx="8" className={SHEET} />
      <rect x="44" y="20" width="52" height="26" rx="4" className="fill-brand/30" />
      <rect x="44" y="54" width="38" height="6" rx="2" className={BOLD} />
      <Words x={44} y={66} w={52} />
      <Words x={44} y={74} w={46} />
      <Words x={44} y={82} w={30} />
      <circle cx="118" cy="86" r="13" className="fill-brand" />
      <path
        d="M118 80v12M112 86h12"
        className="fill-none stroke-on-brand"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </>
  ),
  // A page of a site: its name and menu, a heading, a button and a picture.
  pages: (
    <>
      <ellipse cx="80" cy="62" rx="72" ry="44" className="fill-mint" />
      <rect x="30" y="16" width="100" height="80" rx="8" className={SHEET} />
      <rect x="40" y="25" width="18" height="4" rx="2" className={BOLD} />
      <Words x={90} y={25.5} w={8} />
      <Words x={102} y={25.5} w={8} />
      <Words x={114} y={25.5} w={7} />
      <path d="M30 37.5h100" className="fill-none stroke-ink/15" />
      <rect x="40" y="48" width="42" height="6" rx="2" className={BOLD} />
      <Words x={40} y={60} w={38} />
      <Words x={40} y={68} w={30} />
      <rect x="40" y="78" width="22" height="8" rx="4" className="fill-brand" />
      <rect x="92" y="47" width="29" height="39" rx="4" className="fill-brand/30" />
    </>
  ),
  // Two photos, one over the other.
  media: (
    <>
      <ellipse cx="80" cy="62" rx="72" ry="44" className="fill-mint" />
      <g transform="rotate(-9 60 56)">
        <rect x="26" y="26" width="68" height="56" rx="7" className={SHEET} />
        <rect x="32" y="32" width="56" height="44" rx="4" className="fill-brand/20" />
      </g>
      <rect x="58" y="30" width="76" height="62" rx="7" className={SHEET} />
      <rect x="64" y="36" width="64" height="50" rx="4" className="fill-brand/25" />
      <circle cx="113" cy="50" r="6" className="fill-surface" />
      <path
        d="M64 73l15-14 14 12 9-8 26 18v1a4 4 0 0 1-4 4H68a4 4 0 0 1-4-4z"
        className="fill-brand/55"
      />
    </>
  ),
} satisfies Record<string, ReactNode>;

/**
 * What a list says when there's nothing in it. With a drawing, it's a list that has never had
 * anything in it, and says how to start. With a small sign, it's a part of a list that's
 * empty just now: a tab, the Trash, or a search that found nothing.
 */
export function EmptyState({
  drawing,
  icon,
  title,
  children,
  action,
  dropZone = false,
}: {
  drawing?: keyof typeof DRAWINGS;
  icon?: IconName;
  title: ReactNode;
  /** A line under the title. */
  children?: ReactNode;
  /** What to press next. */
  action?: ReactNode;
  /** Files can be dropped on it, so its edge is dashed, like everywhere else they can be. */
  dropZone?: boolean;
}) {
  const first = drawing !== undefined;
  return (
    <div
      className={`${dropZone ? "dashed" : "card"} mt-5 grid grid-cols-1 justify-items-center gap-4 px-6 text-center ${
        first ? "py-12 sm:py-16" : "py-10"
      }`}
    >
      {first ? (
        <svg viewBox="0 0 160 112" aria-hidden="true" className="w-40 max-w-full">
          {DRAWINGS[drawing]}
        </svg>
      ) : (
        icon && (
          <span className="grid size-12 place-items-center rounded-full bg-sunken text-muted">
            <Icon name={icon} className="size-6" />
          </span>
        )
      )}
      <div className="grid max-w-md grid-cols-1 gap-1.5 text-balance">
        {first ? (
          <h2 className="text-xl font-bold">{title}</h2>
        ) : (
          <p className="font-medium">{title}</p>
        )}
        {children && <p className={first ? "text-muted" : "text-sm text-muted"}>{children}</p>}
      </div>
      {action}
    </div>
  );
}
