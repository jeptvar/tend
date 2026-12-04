import { FormattedMessage, useIntl } from "react-intl";
import type { Differences, LineChange, OtherField, Piece, WordField } from "../lib/compare.ts";
import type { DocLine } from "../lib/doc.ts";

// What's different between a version in History and what's in the editor now, from the side
// of Restore: what it would bring back is underlined, and what it would take out is struck
// through. Neither is shown by colour alone, and a screen reader says each in words.

const GONE =
  "rounded-sm bg-danger-soft px-0.5 text-danger line-through decoration-2 [box-decoration-break:clone]";
const BACK =
  "rounded-sm bg-mint px-0.5 text-ink underline decoration-brand decoration-2 underline-offset-3 [box-decoration-break:clone]";

/** How many lines the same are shown on each side of a change, to say where it is. */
const AROUND = 1;

const FIELD_LABELS: Record<WordField, string> = {
  title: "editor.titleLabel",
  summary: "editor.summaryLabel",
  seoTitle: "search.title",
  seoDescription: "search.description",
};

const OTHER_WORDS: Record<OtherField, string> = {
  featured: "history.compare.featured",
  tags: "history.compare.tags",
  noindex: "history.compare.noindex",
};

function Gone({ children }: { children: string }) {
  const intl = useIntl();
  return (
    <del className={GONE}>
      <span className="sr-only">{intl.formatMessage({ id: "history.compare.goneSays" })} </span>
      {children}
    </del>
  );
}

function Back({ children }: { children: string }) {
  const intl = useIntl();
  return (
    <ins className={BACK}>
      <span className="sr-only">{intl.formatMessage({ id: "history.compare.backSays" })} </span>
      {children}
    </ins>
  );
}

function Pieces({ pieces }: { pieces: Piece[] }) {
  return pieces.map((piece, at) =>
    piece.kind === "gone" ? (
      // Pieces are in a fixed order that never changes while they're shown.
      // biome-ignore lint/suspicious/noArrayIndexKey: their place is what they are
      <Gone key={at}>{piece.text}</Gone>
    ) : piece.kind === "back" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: their place is what they are
      <Back key={at}>{piece.text}</Back>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: their place is what they are
      <span key={at}>{piece.text}</span>
    ),
  );
}

/** A line's words, or for a picture, that it's a picture and its caption. */
function useLineText(): (line: DocLine) => string {
  const intl = useIntl();
  return (line) =>
    !line.picture
      ? line.text
      : line.text.trim()
        ? intl.formatMessage({ id: "history.compare.pictureCaption" }, { caption: line.text })
        : intl.formatMessage({ id: "history.compare.picture" });
}

function Lines({ lines }: { lines: LineChange[] }) {
  const textOf = useLineText();
  const near = (at: number) =>
    lines.slice(Math.max(0, at - AROUND), at + AROUND + 1).some((line) => line.kind !== "same");
  const shown: ({ at: number; change: LineChange } | { hidden: number })[] = [];
  lines.forEach((change, at) => {
    if (change.kind !== "same" || near(at)) {
      shown.push({ at, change });
      return;
    }
    const last = shown.at(-1);
    if (last && "hidden" in last) last.hidden++;
    else shown.push({ hidden: 1 });
  });
  return (
    <div className="grid gap-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
      {shown.map((item, index) => {
        if ("hidden" in item) {
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a gap is only where it is
            <p key={`gap-${index}`} className="text-sm text-muted italic">
              <FormattedMessage id="history.compare.unchanged" values={{ count: item.hidden }} />
            </p>
          );
        }
        const { at, change } = item;
        return (
          <p key={at} className={change.kind === "same" ? "text-muted" : ""}>
            {change.kind === "changed" ? (
              <Pieces pieces={change.pieces} />
            ) : change.kind === "gone" ? (
              <Gone>{textOf(change.line)}</Gone>
            ) : change.kind === "back" ? (
              <Back>{textOf(change.line)}</Back>
            ) : (
              textOf(change.line)
            )}
          </p>
        );
      })}
    </div>
  );
}

/** Everything Restore would change, or that nothing would. */
export function CompareView({ differences }: { differences: Differences }) {
  const intl = useIntl();
  if (differences.same) {
    return (
      <p className="rounded-2xl border border-line bg-surface p-4 sm:p-6">
        <FormattedMessage id="history.compare.same" />
      </p>
    );
  }
  const { fields, others, lines } = differences;
  return (
    <section
      // Scrolled by keyboard too, which it can only be if it can have focus.
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to take focus
      tabIndex={0}
      aria-label={intl.formatMessage({ id: "history.compare.region" })}
      className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto rounded-2xl border border-line bg-surface p-4 focus-visible:outline-3 focus-visible:outline-brand sm:p-6"
    >
      <p className="text-sm text-muted">
        <FormattedMessage id="history.compare.intro" />
      </p>
      {fields.length > 0 && (
        <dl className="grid gap-3 [overflow-wrap:anywhere]">
          {fields.map(({ field, pieces }) => (
            <div key={field} className="grid gap-0.5">
              <dt className="font-semibold">
                <FormattedMessage id={FIELD_LABELS[field]} />
              </dt>
              <dd>
                <Pieces pieces={pieces} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {others.length > 0 && (
        <ul className="grid gap-1">
          {others.map((other) => (
            <li key={other}>
              <FormattedMessage id={OTHER_WORDS[other]} />
            </li>
          ))}
        </ul>
      )}
      {lines.some((line) => line.kind !== "same") && (
        <div className="grid gap-2">
          <h3 className="font-semibold">
            <FormattedMessage id="history.compare.text" />
          </h3>
          <Lines lines={lines} />
        </div>
      )}
    </section>
  );
}
