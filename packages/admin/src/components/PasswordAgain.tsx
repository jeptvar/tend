import { type FormEvent, useId, useRef, useState, useSyncExternalStore } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { ApiError, api, errorText } from "../lib/api.ts";
import { primaryButtonClass, secondaryButtonClass } from "./AuthLayout.tsx";
import { Dialog } from "./Dialog.tsx";
import { PasswordField } from "./fields.tsx";
import { Problem } from "./Problem.tsx";

// Sudo mode (PLAN.md §12): what could let someone else in, or take the site's secrets away,
// asks for the password again when it hasn't been typed on this device for 10 minutes.

let answer: ((typed: boolean) => void) | null = null;
let asking: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

function publish(next: ((typed: boolean) => void) | null): void {
  answer = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Asks for the password, once however many things want it. True once it's been typed. */
export function askForPassword(): Promise<boolean> {
  asking ??= new Promise<boolean>((resolve) => {
    publish((typed) => {
      asking = null;
      publish(null);
      resolve(typed);
    });
  });
  return asking;
}

/**
 * Does it, and if the server wants the password again first, asks for it and does it again.
 * Not typed, and it fails with the server's own words, which say why it didn't happen.
 */
export async function withPassword<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof ApiError && error.code === "password_again")) throw error;
    if (!(await askForPassword())) throw error;
    return action();
  }
}

/**
 * A download that takes the site's secrets away, as a link's click: the password first, if
 * it's needed. Asked before, because a download can't say afterwards that it didn't happen.
 */
export function downloadWithPassword(event: { preventDefault(): void }, url: string): void {
  event.preventDefault();
  void api<{ recent: boolean }>("/auth/confirm")
    .then(async ({ recent }) => recent || (await askForPassword()))
    .then((typed) => {
      if (typed) window.location.assign(url);
    })
    // Offline, or signed out: going there anyway lets the browser say what it says.
    .catch(() => window.location.assign(url));
}

/** Where the question is asked: once, at the root of the admin. */
export function PasswordAgain() {
  const current = useSyncExternalStore(
    subscribe,
    () => answer,
    () => null,
  );
  return current ? <PasswordDialog onDone={current} /> : null;
}

function PasswordDialog({ onDone }: { onDone: (typed: boolean) => void }) {
  const intl = useIntl();
  const headingId = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const fieldError =
    problem instanceof ApiError && problem.field === "password"
      ? errorText(problem, "")
      : undefined;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await api("/auth/confirm", { method: "POST", body: { password } });
      onDone(true);
    } catch (error) {
      setBusy(false);
      setProblem(error);
      fieldRef.current?.focus();
    }
  }

  return (
    <Dialog labelledBy={headingId} onClose={() => onDone(false)}>
      <form noValidate onSubmit={(event) => void submit(event)} className="grid gap-4">
        <h2 id={headingId} className="text-xl font-bold">
          <FormattedMessage id="again.heading" />
        </h2>
        <p>
          <FormattedMessage id="again.why" />
        </p>
        <PasswordField
          ref={fieldRef}
          label={intl.formatMessage({ id: "again.password" })}
          value={password}
          error={fieldError}
          autoComplete="current-password"
          onChange={(event) => {
            setPassword(event.target.value);
            setProblem(null);
          }}
        />
        <p role="alert" className="font-medium text-danger empty:sr-only">
          {problem && !fieldError ? <Problem error={problem} /> : null}
        </p>
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            aria-disabled={busy}
            className={`${primaryButtonClass} aria-disabled:opacity-60`}
          >
            <FormattedMessage id={busy ? "again.checking" : "again.carryOn"} />
          </button>
          <button type="button" className={secondaryButtonClass} onClick={() => onDone(false)}>
            <FormattedMessage id="common.cancel" />
          </button>
        </div>
      </form>
    </Dialog>
  );
}
