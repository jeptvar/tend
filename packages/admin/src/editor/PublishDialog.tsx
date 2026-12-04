import { useEffect, useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { primaryButtonClass, secondaryButtonClass } from "../components/AuthLayout.tsx";
import { Dialog } from "../components/Dialog.tsx";
import { Icon } from "../components/icons.tsx";
import { onThisComputer } from "../lib/hosts.ts";
import { useMediaItems } from "../lib/media.ts";
import type { EntryFull, EntryType, Me } from "../lib/queries.ts";
import { clockAt, momentAt, siteTimeText, timeZoneName } from "../lib/zoned-time.ts";
import type { Check, CheckTarget } from "./checks.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Where Later starts, the first time: tomorrow morning on the site's clock. */
const FIRST_TIME = "09:00";

/** Copying only has a modern way to do it on https and localhost, so this falls back. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = document.createElement("textarea");
    box.value = text;
    box.setAttribute("readonly", "");
    box.style.position = "fixed";
    box.style.opacity = "0";
    const active = document.activeElement as HTMLElement | null;
    // Inside the dialog, because everything outside a modal dialog can't be selected.
    (active?.closest("dialog") ?? document.body).append(box);
    box.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      box.remove();
      active?.focus();
    }
  }
}

/** A date or a time to publish at: as tall as a button, and wide enough for the browser's own. */
const timeFieldClass =
  "min-h-11 rounded-xl border border-edge bg-field px-3 text-base focus-visible:outline-3 focus-visible:outline-brand aria-invalid:border-danger";

/** Who can see it once it's published, when that isn't everyone (PLAN.md P15). */
function WhoSees({ me }: { me: Me }) {
  const id = onThisComputer()
    ? "publish.sees.local"
    : me.site.visibility === "public"
      ? null
      : `publish.sees.${me.site.visibility}`;
  return id && <FormattedMessage id={id} />;
}

/** The review before something goes on the site, and the screen after it does (PLAN.md J2). */
export function PublishDialog({
  me,
  entry,
  type,
  checks,
  summary,
  shareTitle,
  sharePicture,
  done,
  busy,
  problem,
  canEditMenu,
  onPublish,
  onKeepDraft,
  onFix,
  onGoTo,
  onClose,
  onWriteAnother,
}: {
  me: Me;
  entry: EntryFull;
  type: EntryType;
  checks: Check[];
  summary: string;
  /** The title shown when it's shared: the one for search results, if there is one. */
  shareTitle?: string;
  /** The picture shown with it, if it has one. */
  sharePicture: string | null;
  done: boolean;
  busy: boolean;
  problem: string | null;
  /** Whether this person can change the site menu. */
  canEditMenu: boolean;
  /** With a time, it goes on the site by itself then. */
  onPublish: (options: { addToMenu: boolean; at?: number }) => void;
  /** It won't go on the site by itself: for something scheduled, or that missed its time. */
  onKeepDraft: () => void;
  onFix: (field: "title" | "slug") => void;
  /** Leads to what a check is about. */
  onGoTo: (target: CheckTarget) => void;
  onClose: () => void;
  onWriteAnother: () => void;
}) {
  const intl = useIntl();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
  // The site's own address, when it has one: the admin may be open at another.
  const origin = me.site.address ?? window.location.origin;
  const fullAddress = new URL(entry.url ?? entry.address.path, origin).href;
  const picture = useMediaItems(sharePicture ? [sharePicture] : []).found.get(sharePicture ?? "");
  const noTitle = entry.title.trim() === "";
  const addressProblem = entry.address.problem;
  // Only a page that isn't linked yet, from a menu someone has set up: an automatic menu
  // has every page already. Ticked while the menu is short (PLAN.md J4).
  const offerMenu =
    canEditMenu &&
    type === "page" &&
    // Only the first time: a page that's been on the site may have been left out on purpose.
    entry.url === null &&
    !entry.isHome &&
    entry.menu !== undefined &&
    !entry.menu.automatic &&
    !entry.menu.inMenu &&
    // A full menu has no room: making some is for the Site menu screen.
    entry.menu.size < 30;
  const [addToMenu, setAddToMenu] = useState(() => (entry.menu?.size ?? 0) < 6);
  const menuHintId = useId();

  // Only what isn't on the site yet can wait for a time (PLAN.md §5). The times are on the
  // site's clock, which is said beside them, wherever this is being written.
  const timeZone = me.site.timezone;
  const canWait = entry.url === null;
  const waitingFor = entry.status === "scheduled" ? entry.publishAt : null;
  const missedAt = entry.status === "draft" ? entry.publishAt : null;
  const [later, setLater] = useState(waitingFor !== null);
  const [date, setDate] = useState(() => clockAt(waitingFor ?? Date.now() + DAY_MS, timeZone).date);
  const [time, setTime] = useState(() =>
    waitingFor === null ? FIRST_TIME : clockAt(waitingFor, timeZone).time,
  );
  const [timeProblem, setTimeProblem] = useState<string | null>(null);
  const whenName = useId();
  const zoneHintId = useId();
  const dateRef = useRef<HTMLInputElement>(null);

  // The button that was just pressed has gone, so the good news gets the focus.
  useEffect(() => {
    if (done) headingRef.current?.focus();
  }, [done]);

  if (done) {
    return (
      <Dialog labelledBy={headingId} onClose={onClose}>
        <div className="grid grid-cols-1 gap-4">
          <span className="grid size-14 place-items-center rounded-full bg-mint text-brand">
            <Icon name={waitingFor === null ? "done" : "clock"} className="size-7" />
          </span>
          <h2
            ref={headingRef}
            id={headingId}
            tabIndex={-1}
            className="text-2xl font-bold outline-none"
          >
            {waitingFor === null ? (
              <FormattedMessage id={type === "post" ? "publish.donePost" : "publish.donePage"} />
            ) : (
              <FormattedMessage
                id={type === "post" ? "publish.scheduledPost" : "publish.scheduledPage"}
                values={{ when: siteTimeText(intl, waitingFor, timeZone) }}
              />
            )}
          </h2>
          <p className="rounded-xl bg-sunken px-4 py-3 font-medium [overflow-wrap:anywhere]">
            {fullAddress}
          </p>
          <p className="text-muted empty:hidden">
            <WhoSees me={me} />
          </p>
          <p role="status" className="empty:sr-only">
            {copied === "failed" ? intl.formatMessage({ id: "publish.copyFailed" }) : ""}
            {copied === "copied" ? intl.formatMessage({ id: "publish.copied" }) : ""}
          </p>
          <p role="alert" className="font-medium text-danger empty:sr-only">
            {problem}
          </p>
          <div className="flex flex-wrap gap-3">
            {/* Until its time, there's nothing at its address to see or pass on. */}
            {waitingFor === null && (
              <>
                <a
                  href={entry.url ?? entry.address.path}
                  target="_blank"
                  rel="noopener"
                  className={primaryButtonClass}
                >
                  <FormattedMessage
                    id={type === "post" ? "publish.viewPost" : "publish.viewPage"}
                  />
                </a>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => {
                    void copyText(fullAddress).then((worked) =>
                      setCopied(worked ? "copied" : "failed"),
                    );
                  }}
                >
                  <FormattedMessage id="publish.copy" />
                </button>
              </>
            )}
            <button type="button" className={secondaryButtonClass} onClick={onWriteAnother}>
              <FormattedMessage
                id={type === "post" ? "publish.anotherPost" : "publish.anotherPage"}
              />
            </button>
            <button
              type="button"
              className={waitingFor === null ? secondaryButtonClass : primaryButtonClass}
              onClick={onClose}
            >
              <FormattedMessage id="publish.keepEditing" />
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  const blocked = noTitle || addressProblem !== null;
  const waiting = canWait && later;

  function publishOrSchedule(): void {
    if (blocked || busy) return;
    if (!waiting) {
      onPublish({ addToMenu: offerMenu && addToMenu });
      return;
    }
    const at = momentAt(date, time, timeZone);
    // Checked again by the server, whose clock is the one that counts.
    const why = at === null ? "publish.needsTime" : at <= Date.now() ? "publish.timePassed" : null;
    if (why !== null || at === null) {
      setTimeProblem(intl.formatMessage({ id: why ?? "publish.needsTime" }));
      dateRef.current?.focus();
      return;
    }
    setTimeProblem(null);
    onPublish({ addToMenu: offerMenu && addToMenu, at });
  }

  return (
    <Dialog labelledBy={headingId} onClose={onClose}>
      <div className="grid grid-cols-1 gap-5">
        <h2 id={headingId} className="text-2xl font-bold">
          <FormattedMessage id="publish.heading" />
        </h2>

        <div>
          <p className="text-sm text-muted">
            <FormattedMessage id="publish.address" />
          </p>
          <p className="text-lg font-semibold [overflow-wrap:anywhere]">
            {new URL(entry.address.path, origin).href}
          </p>
          <p className="text-sm text-muted empty:hidden">
            <WhoSees me={me} />
          </p>
        </div>

        <div>
          <p className="text-sm text-muted">
            <FormattedMessage id="publish.social" />
          </p>
          <div className="mt-2 overflow-hidden rounded-2xl border border-line bg-paper">
            {picture?.previewUrl && picture.trashedAt === null && (
              <img
                src={picture.previewUrl}
                alt={picture.alt ?? ""}
                style={{ backgroundColor: picture.dominantColor ?? undefined }}
                className="aspect-[1.91] w-full object-cover"
              />
            )}
            <div className="px-4 py-3">
              <p className="font-semibold [overflow-wrap:anywhere]">
                {shareTitle || entry.title || intl.formatMessage({ id: "list.untitled" })}
              </p>
              {summary && <p className="mt-1 line-clamp-3 text-sm text-muted">{summary}</p>}
              <p className="mt-1 text-sm [overflow-wrap:anywhere] text-muted">
                {new URL(origin).host}
              </p>
            </div>
          </div>
        </div>

        {missedAt !== null && (
          <p className="rounded-2xl border border-danger bg-danger-soft p-4">
            <FormattedMessage
              id="publish.missed"
              values={{ when: siteTimeText(intl, missedAt, timeZone) }}
            />
          </p>
        )}

        {noTitle && (
          <div className="grid gap-2 rounded-2xl border border-danger bg-danger-soft p-4">
            <p>
              <FormattedMessage id="publish.needsTitle" />
            </p>
            <div>
              <button type="button" className={secondaryButtonClass} onClick={() => onFix("title")}>
                <FormattedMessage id="publish.fix" />
              </button>
            </div>
          </div>
        )}
        {addressProblem && (
          <div className="grid gap-2 rounded-2xl border border-danger bg-danger-soft p-4">
            <p>
              {addressProblem.message} {addressProblem.fix}
            </p>
            <div>
              <button type="button" className={secondaryButtonClass} onClick={() => onFix("slug")}>
                <FormattedMessage id="publish.fix" />
              </button>
            </div>
          </div>
        )}

        {checks.length > 0 && (
          <div className="rounded-2xl border border-wait-line bg-wait-soft p-4">
            <p className="font-semibold">
              <FormattedMessage id="publish.checks" />
            </p>
            <ul className="mt-1 grid gap-2">
              {checks.map((check, index) => {
                const { target } = check;
                const id = `${headingId}-check-${index}`;
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the same check can appear twice
                  <li key={index} className="flex items-start justify-between gap-3">
                    <span id={id} className="min-w-0 py-2 [overflow-wrap:anywhere]">
                      <FormattedMessage
                        id={check.id}
                        {...(check.values ? { values: check.values } : {})}
                      />
                    </span>
                    {target && (
                      <button
                        type="button"
                        aria-describedby={id}
                        onClick={() => onGoTo(target)}
                        className={`${secondaryButtonClass} shrink-0`}
                      >
                        <FormattedMessage id="publish.fixCheck" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {canWait && (
          <fieldset className="grid gap-1">
            <legend className="text-sm text-muted">
              <FormattedMessage id="publish.when" />
            </legend>
            <label className="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name={whenName}
                checked={!later}
                onChange={() => {
                  setLater(false);
                  setTimeProblem(null);
                }}
                className="h-5 w-5 accent-brand"
              />
              <FormattedMessage id="publish.now" />
            </label>
            <label className="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name={whenName}
                checked={later}
                onChange={() => setLater(true)}
                className="h-5 w-5 accent-brand"
              />
              <FormattedMessage id="publish.later" />
            </label>
            {later && (
              <div className="grid gap-2 pl-8">
                <div className="flex flex-wrap gap-3">
                  <label className="grid gap-1">
                    <span className="text-sm font-medium">
                      <FormattedMessage id="publish.date" />
                    </span>
                    <input
                      ref={dateRef}
                      type="date"
                      value={date}
                      min={clockAt(Date.now(), timeZone).date}
                      aria-describedby={zoneHintId}
                      aria-invalid={timeProblem !== null}
                      onChange={(event) => {
                        setDate(event.target.value);
                        setTimeProblem(null);
                      }}
                      className={timeFieldClass}
                    />
                  </label>
                  <label className="grid gap-1">
                    <span className="text-sm font-medium">
                      <FormattedMessage id="publish.time" />
                    </span>
                    <input
                      type="time"
                      value={time}
                      aria-describedby={zoneHintId}
                      aria-invalid={timeProblem !== null}
                      onChange={(event) => {
                        setTime(event.target.value);
                        setTimeProblem(null);
                      }}
                      className={timeFieldClass}
                    />
                  </label>
                </div>
                <p id={zoneHintId} className="text-sm text-muted">
                  <FormattedMessage
                    id="publish.timeZone"
                    values={{ zone: timeZoneName(timeZone) }}
                  />
                </p>
              </div>
            )}
          </fieldset>
        )}

        {offerMenu && (
          <div className="grid gap-1">
            <label className="flex min-h-11 items-center gap-3">
              <input
                type="checkbox"
                checked={addToMenu}
                aria-describedby={menuHintId}
                onChange={(event) => setAddToMenu(event.target.checked)}
                className="h-5 w-5 accent-brand"
              />
              <FormattedMessage id="publish.showInMenu" />
            </label>
            <p id={menuHintId} className="text-sm text-muted">
              <FormattedMessage id="publish.showInMenuHint" />
            </p>
          </div>
        )}

        <p role="alert" className="font-medium text-danger empty:sr-only">
          {timeProblem ?? problem}
        </p>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            aria-disabled={blocked || busy}
            onClick={publishOrSchedule}
            className={`${primaryButtonClass} aria-disabled:opacity-60`}
          >
            <FormattedMessage
              id={
                busy
                  ? waiting
                    ? "editor.scheduling"
                    : "editor.publishing"
                  : entry.url
                    ? "editor.publishChanges"
                    : waiting
                      ? type === "post"
                        ? "publish.schedulePost"
                        : "publish.schedulePage"
                      : type === "post"
                        ? "publish.postNow"
                        : "publish.pageNow"
              }
            />
          </button>
          {(waitingFor !== null || missedAt !== null) && (
            <button
              type="button"
              aria-disabled={busy}
              onClick={() => {
                if (!busy) onKeepDraft();
              }}
              className={`${secondaryButtonClass} aria-disabled:opacity-60`}
            >
              <FormattedMessage id="publish.keepDraft" />
            </button>
          )}
          <button type="button" className={secondaryButtonClass} onClick={onClose}>
            <FormattedMessage id={waitingFor === null ? "publish.notYet" : "common.close"} />
          </button>
        </div>
      </div>
    </Dialog>
  );
}
