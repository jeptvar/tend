import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { Link } from "wouter";
import { AddressChoice } from "../components/AddressChoice.tsx";
import { AdminLayout, SignedIn } from "../components/AdminLayout.tsx";
import {
  primaryButtonClass,
  secondaryButtonClass,
  textLinkClass,
} from "../components/AuthLayout.tsx";
import { Disclosure } from "../components/Disclosure.tsx";
import { Field } from "../components/fields.tsx";
import { Icon, type IconName } from "../components/icons.tsx";
import { OutLink } from "../components/OutLink.tsx";
import { Problem } from "../components/Problem.tsx";
import { Para, Step, Steps } from "../components/Steps.tsx";
import { Waiting } from "../components/Waiting.tsx";
import { ApiError, api, errorText } from "../lib/api.ts";
import { guide } from "../lib/docs.ts";
import { onThisComputer } from "../lib/hosts.ts";
import { ME_KEY, type Me } from "../lib/queries.ts";

// Connecting a domain (PLAN.md J11). Someone types the name they bought, and Tend says where
// its settings are, which address to use, what to add where, and, when asked, what's still
// missing. Most of the doing is at the host and at the domain company: this is the list to
// follow, with a check at the end that it worked.

interface Domain {
  apex: string;
  nameservers: string[];
  company: { id: string; name: string } | null;
  main: string;
  also: string | null;
  alsoBy: "record" | "forward" | "host" | null;
  bareRefused: boolean;
  used_at?: number;
  /** The names as people write them, which only differ for names in other scripts. */
  shown: { apex: string; main: string; also: string | null };
}

interface DomainAnswer {
  domain: Domain | null;
  host: { platform: Me["platform"] };
  address: { url: string | null; source: Me["site"]["addressFrom"] };
}

interface CheckLine {
  id: string;
  kind: "done" | "wait" | "todo";
  values: Record<string, string>;
}

interface CheckAnswer {
  ready: boolean;
  lines: CheckLine[];
}

const DOMAIN_KEY = ["domain"];

const LOOKS: Record<CheckLine["kind"], { icon: IconName; color: string }> = {
  done: { icon: "done", color: "text-brand" },
  wait: { icon: "clock", color: "text-wait" },
  todo: { icon: "warning", color: "text-danger" },
};

/** Hosts that have steps of their own. Anywhere else gets the ones that fit any host. */
const HOSTS_WITH_STEPS = new Set(["railway", "render", "fly"]);

/** Something to type or to look for, set apart from the words around it. */
function Typed({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-md bg-sunken px-1.5 py-0.5 text-[0.95em] [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}

function Name({ children }: { children: ReactNode }) {
  return <strong className="[overflow-wrap:anywhere]">{children}</strong>;
}

function DomainSteps({ me, answer }: { me: Me; answer: DomainAnswer }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const fieldRef = useRef<HTMLInputElement>(null);
  const foundRef = useRef<HTMLParagraphElement>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const [typed, setTyped] = useState("");
  const { domain, host } = answer;
  const place = HOSTS_WITH_STEPS.has(host.platform) ? host.platform : "other";
  const isSites = domain !== null && answer.address.url === `https://${domain.main}`;
  // An address set where Tend runs isn't changed from here, whatever the name leads to.
  const fixed = answer.address.source === "set";

  // Where focus goes after something is done here: to what was found, back to the field, or
  // to what says the domain is connected. Each is only on the page once the page has caught
  // up with the answer, which a frame later isn't always, so it waits for that instead.
  const [focusNext, setFocusNext] = useState<"found" | "field" | "done" | null>(null);
  useEffect(() => {
    const target =
      focusNext === "found" && domain
        ? foundRef
        : focusNext === "field" && !domain
          ? fieldRef
          : focusNext === "done" && isSites
            ? doneRef
            : null;
    if (!target) return;
    target.current?.focus();
    setFocusNext(null);
  }, [focusNext, domain, isSites]);

  const keep = (next: DomainAnswer) => queryClient.setQueryData(DOMAIN_KEY, next);
  const check = useMutation({
    mutationFn: () => api<CheckAnswer>("/admin/domain/check", { method: "POST", body: {} }),
  });
  const lookup = useMutation({
    mutationFn: () =>
      api<DomainAnswer>("/admin/domain/lookup", { method: "POST", body: { domain: typed } }),
    onSuccess: (next) => {
      keep(next);
      check.reset();
      // What was found takes the place of the field, and is what to read next.
      setFocusNext("found");
    },
    onError: () => fieldRef.current?.focus(),
  });
  const forget = useMutation({
    mutationFn: () => api<DomainAnswer>("/admin/domain", { method: "DELETE" }),
    onSuccess: (next) => {
      keep(next);
      setTyped("");
      check.reset();
      use.reset();
      setFocusNext("field");
    },
  });
  const use = useMutation({
    mutationFn: () => api<{ address: string }>("/admin/domain/use", { method: "POST", body: {} }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: DOMAIN_KEY });
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      void queryClient.invalidateQueries({ queryKey: ["overview"] });
      setFocusNext("done");
    },
  });

  function onLookup(event: FormEvent) {
    event.preventDefault();
    if (!lookup.isPending && typed.trim() !== "") lookup.mutate();
  }

  /** A sentence about one company's own pages, or the one that fits any. */
  const about = (what: "where" | "forward") => {
    const own = `domain.${what}.${domain?.company?.id ?? ""}`;
    return own in intl.messages ? own : `domain.${what}.other`;
  };

  const names = domain
    ? {
        apex: <Name>{domain.shown.apex}</Name>,
        main: <Name>{domain.shown.main}</Name>,
        also: <Name>{domain.shown.also ?? ""}</Name>,
        typedMain: <Typed>{domain.main}</Typed>,
        typedAlso: <Typed>{domain.also ?? ""}</Typed>,
        company: domain.company?.name ?? "",
        servers: intl.formatList(domain.nameservers.slice(0, 2), { type: "conjunction" }),
        // The name a record is given: the part before the domain's own, or @ for the domain.
        label: (
          <Typed>
            {domain.main === domain.apex ? "@" : domain.main.slice(0, -domain.apex.length - 1)}
          </Typed>
        ),
      }
    : undefined;

  return (
    <>
      <Steps>
        <Step heading="domain.step.name">
          {domain && names ? (
            <>
              <p ref={foundRef} tabIndex={-1} className="outline-none [overflow-wrap:anywhere]">
                <FormattedMessage
                  id={domain.company ? "domain.at" : "domain.atUnknown"}
                  values={names}
                />
              </p>
              {!isSites && (
                <Para
                  id={
                    domain.also === null
                      ? "domain.advice.one"
                      : domain.bareRefused
                        ? domain.company
                          ? "domain.advice.wwwInstead"
                          : "domain.advice.wwwSafest"
                        : "domain.advice.both"
                  }
                  values={names}
                />
              )}
              <button
                type="button"
                disabled={forget.isPending}
                onClick={() => forget.mutate()}
                className={textLinkClass}
              >
                <FormattedMessage id="domain.another" />
              </button>
              <p role="alert" className="font-medium text-danger empty:sr-only">
                {forget.error && <Problem error={forget.error} />}
              </p>
            </>
          ) : (
            <form onSubmit={onLookup} noValidate className="grid w-full max-w-md grid-cols-1 gap-3">
              <Field
                ref={fieldRef}
                label={intl.formatMessage({ id: "domain.field" })}
                hint={intl.formatMessage({ id: "domain.fieldHint" })}
                value={typed}
                maxLength={300}
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="risebakery.com"
                error={
                  lookup.error instanceof ApiError && lookup.error.field === "domain"
                    ? errorText(lookup.error, "")
                    : undefined
                }
                onChange={(event) => {
                  setTyped(event.target.value);
                  lookup.reset();
                }}
              />
              <div>
                <button
                  type="submit"
                  aria-disabled={lookup.isPending || typed.trim() === ""}
                  className={`${primaryButtonClass} aria-disabled:opacity-60`}
                >
                  <FormattedMessage id={lookup.isPending ? "domain.looking" : "domain.lookUp"} />
                </button>
              </div>
              <p role="alert" className="font-medium text-danger empty:sr-only">
                {lookup.error &&
                  !(lookup.error instanceof ApiError && lookup.error.field === "domain") && (
                    <Problem error={lookup.error} />
                  )}
              </p>
            </form>
          )}
        </Step>

        {domain && names && !isSites && (
          <>
            <Step heading={`domain.step.host.${place}`}>
              <Para id={`domain.hostBody.${place}`} values={names} />
              {domain.alsoBy === "record" && (
                <Para id={`domain.hostAlso.${place}`} values={names} />
              )}
              {domain.alsoBy === "host" && <Para id="domain.hostAdds" values={names} />}
            </Step>
            <Step
              heading={domain.company ? "domain.step.records" : "domain.step.recordsUnknown"}
              values={names}
            >
              <Para id={about("where")} />
              <Para id={`domain.recordsBody.${place}`} values={names} />
              <Para id="domain.recordsOld" />
            </Step>
            {domain.alsoBy === "forward" && (
              <Step heading="domain.step.forward" values={names}>
                <Para id={about("forward")} values={names} />
                <Para id="domain.forwardWhy" values={names} />
              </Step>
            )}
          </>
        )}

        {domain && names && (
          <Step heading={isSites ? "domain.step.checkAgain" : "domain.step.check"}>
            {isSites ? (
              <p ref={doneRef} tabIndex={-1} className="outline-none [overflow-wrap:anywhere]">
                <FormattedMessage id="domain.isSites" values={names} />
              </p>
            ) : (
              <Para id="domain.checkBody" />
            )}
            <button
              type="button"
              aria-disabled={check.isPending}
              onClick={() => {
                if (!check.isPending) check.mutate();
              }}
              className={`${isSites || check.data?.ready ? secondaryButtonClass : primaryButtonClass} aria-disabled:opacity-60`}
            >
              <FormattedMessage id={check.isPending ? "domain.checking" : "domain.checkNow"} />
            </button>
            {/* Always mounted: screen readers can miss a live region added along with its text. */}
            <div role="status" className="grid w-full grid-cols-1 gap-2 empty:sr-only">
              {check.data && !check.isPending && (
                <ul className="grid grid-cols-1 gap-2">
                  {check.data.lines.map((line) => (
                    <li key={line.id} className="flex gap-2.5 [overflow-wrap:anywhere]">
                      <Icon
                        name={LOOKS[line.kind].icon}
                        className={`mt-0.5 size-5 ${LOOKS[line.kind].color}`}
                      />
                      <span className="min-w-0">
                        <strong className={LOOKS[line.kind].color}>
                          <FormattedMessage id={`domain.kind.${line.kind}`} />
                        </strong>{" "}
                        <FormattedMessage
                          id={`domain.check.${line.id}`}
                          values={{
                            ...line.values,
                            host: intl.formatMessage({ id: `domain.hostName.${place}` }),
                          }}
                        />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <p role="alert" className="font-medium text-danger empty:sr-only">
              {check.error && <Problem error={check.error} />}
            </p>
            {check.data?.ready && !isSites && fixed && <Para id="domain.fixed" values={names} />}
            {check.data?.ready && !isSites && !fixed && (
              <>
                <Para id="domain.useIt" values={names} />
                <button
                  type="button"
                  aria-disabled={use.isPending}
                  onClick={() => {
                    if (!use.isPending) use.mutate();
                  }}
                  className={`${primaryButtonClass} [overflow-wrap:anywhere] aria-disabled:opacity-60`}
                >
                  <FormattedMessage id="domain.useButton" values={{ main: domain.shown.main }} />
                </button>
                <p role="alert" className="font-medium text-danger empty:sr-only">
                  {use.error && <Problem error={use.error} />}
                </p>
              </>
            )}
          </Step>
        )}
      </Steps>

      {domain && names && domain.bareRefused && !isSites && (
        <div className="mt-4">
          <Disclosure summary={<FormattedMessage id="domain.bare.summary" values={names} />}>
            <div className="grid grid-cols-1 gap-2">
              <Para id="domain.bare.cloudflare" values={names} />
              <Para id="domain.bare.render" values={names} />
              <p>
                <OutLink href={guide("render")}>
                  <FormattedMessage id="domain.bare.renderGuide" />
                </OutLink>
              </p>
            </div>
          </Disclosure>
        </div>
      )}

      <p className="mt-6 rounded-2xl border border-wait-line bg-wait-soft p-4">
        <FormattedMessage id="domain.email" />
      </p>

      <section
        aria-labelledby="domain-address"
        className="card mt-4 grid grid-cols-1 gap-3 p-5 sm:p-6"
      >
        <h2 id="domain-address" className="text-lg font-semibold">
          <FormattedMessage id="address.heading" />
        </h2>
        <AddressChoice me={me} />
      </section>
    </>
  );
}

function DomainScreen({ me }: { me: Me }) {
  const local = onThisComputer();
  const state = useQuery({
    queryKey: DOMAIN_KEY,
    queryFn: () => api<DomainAnswer>("/admin/domain"),
    // What's on screen is someone's place in a list of things to do, so it isn't swapped.
    refetchOnWindowFocus: false,
    enabled: !local,
  });
  if (local) {
    return (
      <AdminLayout me={me} screen="domain">
        <p className="mt-2 text-lg">
          <FormattedMessage id="domain.localFirst" />
        </p>
        <p className="mt-4">
          <Link href="/online" className={textLinkClass}>
            <FormattedMessage id="steps.online" />
          </Link>
        </p>
      </AdminLayout>
    );
  }
  return (
    <AdminLayout me={me} screen="domain" intro={<FormattedMessage id="domain.intro" />}>
      {state.data ? <DomainSteps me={me} answer={state.data} /> : <Waiting query={state} />}
      <p className="mt-4">
        <OutLink href={guide("connect-your-domain")}>
          <FormattedMessage id="domain.guide" />
        </OutLink>
      </p>
    </AdminLayout>
  );
}

export function ConnectDomain() {
  return <SignedIn roles={["admin"]}>{(me) => <DomainScreen me={me} />}</SignedIn>;
}
