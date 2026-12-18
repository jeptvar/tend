import { useId, useLayoutEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { secondaryButtonClass } from "./AuthLayout.tsx";

/**
 * A link made just now, to copy and send however suits. Tend keeps only a hash of it, so it
 * can't be shown again: a new one can always be made.
 */
export function OneTimeLink({
  link,
  label,
  children,
}: {
  link: string;
  label: string;
  children: string;
}) {
  const intl = useIntl();
  const inputId = useId();
  const introRef = useRef<HTMLParagraphElement>(null);
  const [status, setStatus] = useState("");
  // It replaces the button that made it, so focus moves here rather than being lost.
  useLayoutEffect(() => {
    introRef.current?.focus();
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setStatus(intl.formatMessage({ id: "people.copied" }));
    } catch {
      setStatus(intl.formatMessage({ id: "people.copyByHand" }));
    }
  }

  return (
    <div className="grid grid-cols-1 gap-3 rounded-2xl bg-mint p-4">
      <p ref={introRef} tabIndex={-1} className="outline-none">
        {children}
      </p>
      <label htmlFor={inputId} className="sr-only">
        {label}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={inputId}
          readOnly
          value={link}
          onFocus={(event) => event.target.select()}
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-edge bg-field px-3 font-mono text-sm"
        />
        <button type="button" onClick={copy} className={secondaryButtonClass}>
          <FormattedMessage id="people.copy" />
        </button>
      </div>
      <p role="status" className="text-sm empty:sr-only">
        {status}
      </p>
    </div>
  );
}
