import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";

// Things to do in order, mostly outside Tend: each is a card with its number beside it.

export function Steps({ children }: { children: ReactNode }) {
  return <ol className="mt-6 grid grid-cols-1 gap-4 [counter-reset:step]">{children}</ol>;
}

export function Step({
  heading,
  values,
  children,
}: {
  /** The id of its heading's words. */
  heading: string;
  values?: Record<string, ReactNode>;
  children: ReactNode;
}) {
  return (
    <li className="card flex gap-4 p-5 [counter-increment:step] before:grid before:size-10 before:shrink-0 before:place-items-center before:rounded-full before:bg-mint before:font-bold before:text-brand-strong before:content-[counter(step)] sm:p-6">
      <div className="min-w-0 flex-1">
        <h2 className="pt-1.5 text-lg font-semibold [overflow-wrap:anywhere]">
          <FormattedMessage id={heading} values={values ?? {}} />
        </h2>
        <div className="mt-1.5 grid grid-cols-1 justify-items-start gap-2">{children}</div>
      </div>
    </li>
  );
}

export function Para({ id, values }: { id: string; values?: Record<string, ReactNode> }) {
  return (
    <p className="[overflow-wrap:anywhere]">
      <FormattedMessage id={id} values={values ?? {}} />
    </p>
  );
}
