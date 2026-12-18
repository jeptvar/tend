import { useEffect, useId, useRef } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { Dialog, DialogHeading } from "../components/Dialog.tsx";
import { SECTION_KINDS, type SectionKind } from "./sections.tsx";

/**
 * Every kind of section, each with a drawing of how it looks, a name and a line about what
 * it's for. Choosing one adds it. A drawing says more than a name does to someone who has
 * never made a page before.
 */
export function SectionPicker({
  onPick,
  onClose,
}: {
  onPick: (kind: SectionKind) => void;
  onClose: () => void;
}) {
  const intl = useIntl();
  const headingId = useId();
  // A dialog opens with the keyboard on the first thing in it, which is its way out. Here
  // that's the first choice instead, once the dialog is open and can take it.
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <Dialog labelledBy={headingId} onClose={onClose} size="xl">
      <div className="grid grid-cols-1 gap-5">
        <div className="grid gap-1">
          <DialogHeading id={headingId} onClose={onClose}>
            <FormattedMessage id="sections.heading" />
          </DialogHeading>
          <p className="max-w-xl text-muted">
            <FormattedMessage id="sections.about" />
          </p>
        </div>
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(13rem,100%),1fr))] gap-3 sm:gap-4">
          {SECTION_KINDS.map((kind, index) => (
            <li key={kind.id} className="grid">
              <button
                ref={index === 0 ? first : undefined}
                type="button"
                onClick={() => onPick(kind)}
                className="group grid content-start gap-0.5 rounded-2xl border border-line bg-surface p-2.5 pb-3.5 text-start hover:border-brand focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand max-sm:grid-cols-[6.5rem_minmax(0,1fr)] max-sm:items-center max-sm:gap-x-3.5 max-sm:pb-2.5"
              >
                <span className="mb-2.5 block overflow-hidden rounded-xl border border-ink/10 max-sm:row-span-2 max-sm:mb-0">
                  {kind.drawing}
                </span>
                <span className="px-1.5 font-semibold max-sm:self-end max-sm:px-0">
                  {intl.formatMessage({ id: `insert.${kind.id}` })}
                </span>
                <span className="px-1.5 text-[0.9375rem] leading-snug text-muted max-sm:self-start max-sm:px-0">
                  {intl.formatMessage({ id: `sections.${kind.id}` })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}
