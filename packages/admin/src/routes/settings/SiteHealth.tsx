import { type ReactNode, useId, useRef, useState } from "react";
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";
import { Link } from "wouter";
import { useConfirmAddress } from "../../components/AddressChoice.tsx";
import { secondaryButtonClass, textLinkClass } from "../../components/AuthLayout.tsx";
import { HowToUpdate } from "../../components/HowToUpdate.tsx";
import { Icon, type IconName } from "../../components/icons.tsx";
import { OutLink } from "../../components/OutLink.tsx";
import { Problem } from "../../components/Problem.tsx";
import { Waiting } from "../../components/Waiting.tsx";
import { bytesText } from "../../lib/bytes.ts";
import { ISSUES_URL } from "../../lib/docs.ts";
import {
  type AddressState,
  addressKind,
  addressState,
  byWorst,
  type Finding,
  type Health,
  type Kind,
  summaryId,
  type Topic,
  tally,
  useHealth,
  worst,
} from "../../lib/health.ts";
import type { Me } from "../../lib/queries.ts";

const cardClass = "card grid grid-cols-1 gap-4 p-5 sm:p-7";

/** The parts that are only there when there's something to say in them. */
const SOMETIMES: Topic[] = ["signin", "kept", "pictures", "disk", "backups", "theme"];

const LOOKS: Record<Kind, { icon: IconName; color: string }> = {
  OK: { icon: "done", color: "text-brand" },
  LOOK: { icon: "eye", color: "text-wait" },
  FIX: { icon: "warning", color: "text-danger" },
};

/** Where to go to do something about it, if that's in the admin. */
const PLACES: Partial<Record<Topic, { href: string; place: string; unless?: Kind }>> = {
  kept: { href: "/settings/backups", place: "settings.backups", unless: "OK" },
  disk: { href: "/media", place: "nav.media", unless: "OK" },
  backups: { href: "/settings/backups", place: "settings.backups" },
  theme: { href: "/design", place: "nav.design" },
};

/** One thing said, with how much it matters in words as well as colour. */
function Line({ kind, children }: { kind: Kind; children: ReactNode }) {
  const { icon, color } = LOOKS[kind];
  return (
    <li className="flex gap-2.5 [overflow-wrap:anywhere]">
      <Icon name={icon} className={`mt-0.5 size-5 ${color}`} />
      <span className="min-w-0">
        <strong className={color}>
          <FormattedMessage id={`health.finding.${kind}`} />
        </strong>{" "}
        {children}
      </span>
    </li>
  );
}

function Part({
  topic,
  findings,
  first,
  before,
  after,
}: {
  topic: Topic;
  findings: Finding[];
  /** What the admin says itself, before what the server says. */
  first?: { kind: Kind; said: ReactNode };
  before?: ReactNode;
  after?: ReactNode;
}) {
  const id = useId();
  const place = PLACES[topic];
  const kind = worst([...(first ? [first.kind] : []), ...findings.map((finding) => finding.kind)]);
  return (
    <section aria-labelledby={id} className={cardClass}>
      <h2 id={id} className="text-xl font-bold">
        <FormattedMessage id={`health.topic.${topic}`} />
      </h2>
      {before}
      {(first || findings.length > 0) && (
        <ul className="grid gap-2">
          {first && <Line kind={first.kind}>{first.said}</Line>}
          {findings.map((finding) => (
            <Line key={finding.text} kind={finding.kind}>
              {finding.text}
            </Line>
          ))}
        </ul>
      )}
      {after}
      {place && place.unless !== kind && (
        <div>
          <Link href={place.href} className={textLinkClass}>
            <FormattedMessage
              id="help.goTo"
              values={{ place: <FormattedMessage id={place.place} /> }}
            />
          </Link>
        </div>
      )}
    </section>
  );
}

/**
 * What only the admin can tell: whether it's open at the site's own address. The server says
 * the rest, such as whether passwords can be read on their way.
 */
function AddressPart({
  me,
  state,
  findings,
}: {
  me: Me;
  state: AddressState;
  findings: Finding[];
}) {
  const statusRef = useRef<HTMLParagraphElement>(null);
  const confirm = useConfirmAddress(() => statusRef.current?.focus());
  const { address, addressFrom } = me.site;
  const here = window.location.origin;
  const strong = (text: string) => <strong className="break-all">{text}</strong>;
  const from = addressFrom && (
    <>
      {" "}
      <FormattedMessage id={`address.from.${addressFrom}`} />
    </>
  );
  const said = {
    here: (
      <>
        <FormattedMessage id="address.is" values={{ address: strong(address ?? "") }} />
        {from}
      </>
    ),
    elsewhere: (
      <>
        <FormattedMessage
          id="health.address.elsewhere"
          values={{ here: strong(here), address: strong(address ?? "") }}
        />
        {from}
      </>
    ),
    unknown: <FormattedMessage id="address.unknown" />,
    computer: <FormattedMessage id="health.address.computer" />,
  }[state];
  const canUse = (state === "elsewhere" || state === "unknown") && addressFrom !== "set";
  return (
    <Part
      topic="address"
      findings={findings}
      first={{ kind: addressKind(state), said }}
      after={
        <>
          {state === "computer" && (
            <div>
              <Link href="/online" className={textLinkClass}>
                <FormattedMessage id="steps.online" />
              </Link>
            </div>
          )}
          {canUse && !confirm.isSuccess && (
            <div>
              <button
                type="button"
                aria-disabled={confirm.isPending}
                onClick={() => {
                  if (!confirm.isPending) confirm.mutate();
                }}
                className={`${secondaryButtonClass} [overflow-wrap:anywhere] aria-disabled:opacity-60`}
              >
                <FormattedMessage id="address.use" values={{ address: here }} />
              </button>
            </div>
          )}
          {/* Always mounted: screen readers can miss a live region added along with its text. */}
          <p ref={statusRef} tabIndex={-1} role="status" className="outline-none empty:sr-only">
            {confirm.isSuccess && (
              <FormattedMessage
                id="overview.address.done"
                values={{ address: confirm.data.address }}
              />
            )}
          </p>
          <p role="alert" className="font-medium text-danger empty:sr-only">
            {confirm.isError && <Problem error={confirm.error} />}
          </p>
        </>
      }
    />
  );
}

/** What to send with a question: what's running, and what's been found, naming nobody. */
function reportText(intl: IntlShape, health: Health): string {
  const lines = [
    `Tend ${health.version}, Node.js ${health.node}, ${health.platform} (${health.system})`,
    intl.formatMessage(
      { id: "health.running" },
      {
        hours: Math.floor(health.runningForSeconds / 3600),
        memory: bytesText(intl, health.memoryBytes),
      },
    ),
  ];
  if (health.databaseBytes !== null) {
    lines.push(
      intl.formatMessage(
        { id: "health.database" },
        { size: bytesText(intl, health.databaseBytes) },
      ),
    );
  }
  return [...lines, ...health.findings.map(({ kind, text }) => `${kind}: ${text}`)].join("\n");
}

function AskPart({ health }: { health: Health }) {
  const intl = useIntl();
  const id = useId();
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const text = reportText(intl, health);
  return (
    <section aria-labelledby={id} className={cardClass}>
      <h2 id={id} className="text-xl font-bold">
        <FormattedMessage id="health.ask" />
      </h2>
      <pre className="w-full rounded-xl bg-sunken p-3 text-sm break-words whitespace-pre-wrap">
        {text.split("\n").slice(0, 3).join("\n")}
      </pre>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => {
            navigator.clipboard
              .writeText(text)
              .then(() => setCopied("yes"))
              .catch(() => setCopied("no"));
          }}
          className={secondaryButtonClass}
        >
          <FormattedMessage id="health.copy" />
        </button>
        <span role="status">
          {copied && (
            <FormattedMessage id={copied === "yes" ? "publish.copied" : "health.copyFailed"} />
          )}
        </span>
      </div>
      <p className="text-sm text-muted">
        <FormattedMessage id="health.copyHint" />
      </p>
      <div>
        <OutLink href={ISSUES_URL}>
          <FormattedMessage id="health.report" />
        </OutLink>
      </div>
    </section>
  );
}

/**
 * Settings → Site Health (PLAN.md v0.3): what's worth knowing about the site and the server it's
 * on, what to fix first, and what to send with a question.
 */
export function SiteHealthSection({ me }: { me: Me }) {
  const health = useHealth();
  if (!health.data) return <Waiting query={health} />;
  const info = health.data;
  const state = addressState(me);
  const counts = tally(info, state);
  const of = (topic: Topic) => info.findings.filter((finding) => finding.topic === topic);
  const kindsOf = (topic: Topic) => of(topic).map((finding) => finding.kind);
  // The address and the version always have something to say.
  const parts = byWorst<{ topic: Topic; kind: Kind }>([
    ...SOMETIMES.filter((topic) => of(topic).length > 0).map((topic) => ({
      topic,
      kind: worst(kindsOf(topic)),
    })),
    { topic: "address", kind: worst([addressKind(state), ...kindsOf("address")]) },
    { topic: "version", kind: worst(kindsOf("version")) },
  ]);
  return (
    <div className="grid grid-cols-1 gap-5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="text-lg font-medium">
          <FormattedMessage id={summaryId(counts)} values={counts} />
        </p>
        <button
          type="button"
          aria-disabled={health.isFetching}
          onClick={() => {
            if (!health.isFetching) void health.refetch();
          }}
          className={`${secondaryButtonClass} aria-disabled:opacity-60`}
        >
          <FormattedMessage id={health.isFetching ? "health.checking" : "health.check"} />
        </button>
      </div>
      {parts.map(({ topic }) => {
        if (topic === "address") {
          return <AddressPart key={topic} me={me} state={state} findings={of("address")} />;
        }
        if (topic === "version") {
          return (
            <Part
              key={topic}
              topic={topic}
              findings={of(topic)}
              before={
                <p>
                  <FormattedMessage
                    id="health.version"
                    values={{ version: info.version, node: info.node }}
                  />
                </p>
              }
              after={
                info.update && (
                  <div>
                    <HowToUpdate
                      update={info.update}
                      current={info.version}
                      platform={info.platform}
                    />
                  </div>
                )
              }
            />
          );
        }
        return <Part key={topic} topic={topic} findings={of(topic)} />;
      })}
      <AskPart health={info} />
    </div>
  );
}
