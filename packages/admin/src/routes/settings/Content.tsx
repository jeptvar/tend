import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";
import { primaryButtonClass, secondaryButtonClass } from "../../components/AuthLayout.tsx";
import { Dialog } from "../../components/Dialog.tsx";
import { Icon } from "../../components/icons.tsx";
import {
  askForPassword,
  downloadWithPassword,
  withPassword,
} from "../../components/PasswordAgain.tsx";
import { Problem } from "../../components/Problem.tsx";
import { showToast } from "../../components/Toast.tsx";
import { api } from "../../lib/api.ts";
import { looksLikeABackup } from "../../lib/backup-upload.ts";
import {
  addsAnything,
  CONTENT_DOWNLOAD_URL,
  forget,
  type ImportPlan,
  importDone,
  sendFile,
  startImport,
  undoImport,
} from "../../lib/content-files.ts";

// Settings → Backups, Your content (PLAN.md §13, v0.3): the site's content as a file other
// programs can read, and bringing in one another Tend made. Bringing one in only adds, so
// what it would add is shown first, and Undo takes it back out.

const cardClass = "card grid grid-cols-1 gap-4 p-5 sm:p-7";
const smallButtonClass = `${secondaryButtonClass} aria-disabled:opacity-60`;
/** Drafts named one by one. More are counted. */
const DRAFTS_NAMED = 5;

/** "3 posts, 2 pages and 5 photos and files", for what's above nothing. */
function addedText(intl: IntlShape, added: ImportPlan["added"]): string | null {
  const parts = (["posts", "pages", "media", "tags", "redirects"] as const)
    .filter((part) => added[part] > 0)
    .map((part) => intl.formatMessage({ id: `content.import.${part}` }, { count: added[part] }));
  return parts.length > 0 ? intl.formatList(parts, { type: "conjunction" }) : null;
}

export function ContentSection() {
  const intl = useIntl();
  const headingId = useId();
  const importId = useId();
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string>();
  const [looking, setLooking] = useState<File | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const found = !file
      ? "content.import.fileRequired"
      : (await looksLikeABackup(file))
        ? null
        : "content.import.notAZip";
    setProblem(found ? intl.formatMessage({ id: found }) : undefined);
    if (found || !file) {
      inputRef.current?.focus();
      return;
    }
    // Before a big file is sent, rather than once it's gone.
    const { recent } = await api<{ recent: boolean }>("/auth/confirm").catch(() => ({
      recent: true,
    }));
    if (recent || (await askForPassword())) setLooking(file);
  }

  return (
    <section aria-labelledby={headingId} className={cardClass}>
      <h2 id={headingId} className="text-xl font-bold">
        <FormattedMessage id="content.heading" />
      </h2>
      <p>
        <FormattedMessage id="content.body" />
      </p>
      <div>
        <a
          href={CONTENT_DOWNLOAD_URL}
          download
          onClick={(event) => downloadWithPassword(event, CONTENT_DOWNLOAD_URL)}
          className={secondaryButtonClass}
        >
          <Icon name="download" className="size-4.5" />
          <FormattedMessage id="content.download" />
        </a>
      </div>

      <h3 id={importId} className="mt-2 text-lg font-bold">
        <FormattedMessage id="content.import.heading" />
      </h3>
      <p>
        <FormattedMessage id="content.import.body" />
      </p>
      <form
        aria-labelledby={importId}
        onSubmit={(event) => void onSubmit(event)}
        noValidate
        className="grid gap-4"
      >
        <div className="grid gap-2">
          <label htmlFor={inputId} className="font-medium">
            <FormattedMessage id="content.import.file" />
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            accept=".zip,application/zip"
            aria-describedby={`${hintId} ${errorId}`}
            aria-invalid={problem ? true : undefined}
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setProblem(undefined);
            }}
            className="dashed w-full p-4 file:mr-4 file:min-h-11 file:cursor-pointer file:rounded-xl file:border file:border-line file:bg-surface file:px-4 file:font-semibold file:text-ink hover:file:border-brand focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand"
          />
          <p id={hintId} className="text-sm text-muted">
            <FormattedMessage id="content.import.fileHint" />
          </p>
          {/* Always mounted: screen readers can miss a live region added along with its text. */}
          <p id={errorId} role="alert" className="text-sm font-medium text-danger empty:sr-only">
            {problem}
          </p>
        </div>
        <div>
          <button type="submit" className={smallButtonClass}>
            <FormattedMessage id="content.import.look" />
          </button>
        </div>
      </form>
      {looking && (
        <ImportDialog
          file={looking}
          onClose={() => setLooking(null)}
          onDone={() => {
            setLooking(null);
            setFile(null);
            if (inputRef.current) inputRef.current.value = "";
          }}
        />
      )}
    </section>
  );
}

type Stage =
  | { is: "sending"; sent: number }
  | { is: "checking" }
  | { is: "checked"; plan: ImportPlan }
  | { is: "bringing" }
  | { is: "failed"; error: unknown };

/**
 * Sends the file and shows what bringing it in would do, then brings it in. Nothing changes
 * until **Bring it in**, and what came in can be taken back out from the toast that follows.
 */
function ImportDialog({
  file,
  onClose,
  onDone,
}: {
  file: File;
  onClose: () => void;
  onDone: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const headingId = useId();
  const [stage, setStage] = useState<Stage>({ is: "sending", sent: 0 });
  const stopRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    stopRef.current = stop;
    void (async () => {
      try {
        await sendFile(file, (sent) => setStage({ is: "sending", sent }), stop.signal);
        setStage({ is: "checking" });
        const id = await withPassword(() => startImport(file.size, true));
        setStage({ is: "checked", plan: await importDone(id, stop.signal) });
      } catch (error) {
        if (!stop.signal.aborted) setStage({ is: "failed", error });
      }
    })();
    // Closing stops sending, or waiting. Tend lets go of the file when it starts again.
    return () => stop.abort();
  }, [file]);

  const busy = stage.is === "bringing";
  const close = () => {
    if (busy) return;
    if (stage.is === "checked") void forget();
    onClose();
  };

  async function bring(): Promise<void> {
    setStage({ is: "bringing" });
    const signal = stopRef.current?.signal ?? new AbortController().signal;
    try {
      const id = await withPassword(() => startImport(file.size, false));
      const plan = await importDone(id, signal);
      await queryClient.invalidateQueries();
      onDone();
      const added = addedText(intl, plan.added);
      showToast({
        message: intl.formatMessage(
          { id: added ? "content.import.done" : "content.import.doneSettings" },
          { what: added },
        ),
        action: {
          label: intl.formatMessage({ id: "list.undo" }),
          run: () => {
            void undoImport(id)
              .then(async (stayed) => {
                await queryClient.invalidateQueries();
                showToast({
                  message: intl.formatMessage(
                    { id: stayed > 0 ? "content.import.undoneSome" : "content.import.undone" },
                    { count: stayed },
                  ),
                });
              })
              .catch((error: unknown) => {
                showToast({
                  message:
                    error instanceof Error
                      ? error.message
                      : intl.formatMessage({ id: "content.import.undoFailed" }),
                  sticky: true,
                });
              });
          },
        },
      });
    } catch (error) {
      if (!signal.aborted) setStage({ is: "failed", error });
    }
  }

  const working =
    stage.is === "sending"
      ? "content.import.sending"
      : stage.is === "checking"
        ? "content.import.checking"
        : stage.is === "bringing"
          ? "content.import.bringing"
          : null;

  return (
    <Dialog labelledBy={headingId} onClose={close}>
      <div className="grid gap-4">
        <h2 id={headingId} className="text-xl font-bold [overflow-wrap:anywhere]">
          <FormattedMessage id="content.import.lookHeading" values={{ name: file.name }} />
        </h2>
        {working && (
          <div className="grid gap-2">
            <progress
              className="h-2 w-full accent-brand"
              max={1}
              // Without a value, it shows something happening without saying how much.
              value={stage.is === "sending" ? stage.sent : undefined}
              aria-label={intl.formatMessage({ id: working })}
            />
            <p className="text-muted">
              <FormattedMessage
                id={`${working}Body`}
                values={{
                  percent: intl.formatNumber(stage.is === "sending" ? stage.sent : 0, {
                    style: "percent",
                  }),
                }}
              />
            </p>
          </div>
        )}
        {stage.is === "checked" && <PlanText plan={stage.plan} />}
        {/* Always mounted: screen readers can miss a live region added along with its text. */}
        <p role="status" className="sr-only">
          {working && <FormattedMessage id={working} />}
        </p>
        <p role="alert" className="font-medium text-danger empty:sr-only">
          {stage.is === "failed" && <Problem error={stage.error} />}
        </p>
        <div className="flex flex-wrap gap-3">
          {stage.is === "checked" && addsAnything(stage.plan) ? (
            <>
              <button type="button" className={primaryButtonClass} onClick={() => void bring()}>
                <FormattedMessage id="content.import.bring" />
              </button>
              <button type="button" className={secondaryButtonClass} onClick={close}>
                <FormattedMessage id="content.import.dont" />
              </button>
            </>
          ) : (
            <button type="button" disabled={busy} className={secondaryButtonClass} onClick={close}>
              <FormattedMessage
                id={
                  stage.is === "checked" || stage.is === "failed"
                    ? "content.import.close"
                    : "content.import.stop"
                }
              />
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** What bringing the file in would do, in sentences. */
function PlanText({ plan }: { plan: ImportPlan }) {
  const intl = useIntl();
  const added = addedText(intl, plan.added);
  const kept = plan.kept.posts + plan.kept.pages + plan.kept.media;
  const settings = plan.settings.map((name) =>
    intl.formatMessage({ id: `content.import.setting.${name}` }),
  );
  const named = plan.asDrafts.slice(0, DRAFTS_NAMED);
  const more = plan.asDrafts.length - named.length;
  return (
    <>
      <p>
        <FormattedMessage
          id="content.import.from"
          values={{
            site: plan.file.site,
            date: intl.formatDate(plan.file.createdAt, { dateStyle: "long" }),
          }}
        />
      </p>
      {addsAnything(plan) ? (
        <ul className="grid list-disc gap-2 pl-5">
          {added && (
            <li>
              <FormattedMessage id="content.import.adds" values={{ what: added }} />
            </li>
          )}
          {kept > 0 && (
            <li>
              <FormattedMessage id="content.import.kept" values={{ count: kept }} />
            </li>
          )}
          {named.map((draft) => (
            <li key={draft.id} className="[overflow-wrap:anywhere]">
              <FormattedMessage
                id={
                  draft.why === "home" ? "content.import.draftHome" : "content.import.draftAddress"
                }
                values={{
                  title: draft.title.trim() || intl.formatMessage({ id: "list.untitled" }),
                  path: draft.path,
                }}
              />
            </li>
          ))}
          {more > 0 && (
            <li>
              <FormattedMessage id="content.import.moreDrafts" values={{ count: more }} />
            </li>
          )}
          {settings.length > 0 && (
            <li>
              <FormattedMessage
                id="content.import.settings"
                values={{ list: intl.formatList(settings, { type: "conjunction" }) }}
              />
            </li>
          )}
          {plan.noAuthor > 0 && (
            <li>
              <FormattedMessage id="content.import.noAuthor" values={{ count: plan.noAuthor }} />
            </li>
          )}
        </ul>
      ) : (
        <p>
          <FormattedMessage id="content.import.nothing" />
        </p>
      )}
    </>
  );
}
