import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { FormattedDate, FormattedMessage, useIntl } from "react-intl";
import { Link, Redirect, useLocation } from "wouter";
import {
  AuthLayout,
  CannotReachTend,
  Loading,
  primaryButtonClass,
  secondaryButtonClass,
  textLinkClass,
} from "../components/AuthLayout.tsx";
import { Field, PasswordField } from "../components/fields.tsx";
import { PasskeyProblem } from "../components/PasskeyProblem.tsx";
import { ApiError, api } from "../lib/api.ts";
import { nextPath } from "../lib/next-path.ts";
import { passkeySupport, signInWithPasskey } from "../lib/passkeys.ts";
import { confirmSignedIn, useMe, useSetupStatus } from "../lib/queries.ts";
import { useSetup } from "../lib/setup-state.tsx";

// Survives the trip to the Forgot password page and back. Passwords are never kept here.
let rememberedEmail = "";

export function Login() {
  const intl = useIntl();
  const me = useMe();
  const status = useSetupStatus();
  const setup = useSetup();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState(rememberedEmail);
  const [password, setPassword] = useState("");
  const [missing, setMissing] = useState<"email" | "password" | null>(null);

  function signedIn() {
    rememberedEmail = "";
    setup.setClosedElsewhere(false);
    // A Private site sends visitors here from the page they wanted, so that's where they
    // go back to. It's outside the admin, so it's a whole new page, not a route in here.
    const next = nextPath(window.location.search, window.location.origin);
    if (next) window.location.assign(next);
    else navigate("/", { replace: true });
  }

  const signIn = useMutation({
    mutationFn: async () => {
      await api("/auth/login", { method: "POST", body: { email, password } });
      await confirmSignedIn(queryClient, intl.formatMessage({ id: "auth.cookieRefused" }));
    },
    onSuccess: signedIn,
    onError: (error) => {
      // Only a password that was judged wrong is worth clearing. After a dropped
      // connection, it would just mean typing a long one again on a phone.
      if (error instanceof ApiError && error.code === "login_failed") setPassword("");
      passwordRef.current?.focus();
    },
  });

  // A passkey says whose it is, so there's nothing to type (PLAN.md §12, v0.3).
  const withPasskey = useMutation({
    mutationFn: async () => {
      await signInWithPasskey();
      await confirmSignedIn(queryClient, intl.formatMessage({ id: "auth.cookieRefused" }));
    },
    onSuccess: signedIn,
  });
  const problem = signIn.error ?? withPasskey.error;

  if ((me.isPending && !me.data) || status.isPending) return <Loading />;
  if (status.isError && !status.data) {
    return (
      <CannotReachTend
        error={status.error}
        retrying={status.isFetching}
        onRetry={() => status.refetch()}
      />
    );
  }
  if (me.data) return <Redirect to="/" replace />;
  if (status.data?.needsSetup) return <Redirect to="/setup" replace />;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (signIn.isPending) return;
    if (email.trim() === "") {
      setMissing("email");
      emailRef.current?.focus();
    } else if (password === "") {
      setMissing("password");
      passwordRef.current?.focus();
    } else {
      setMissing(null);
      withPasskey.reset();
      signIn.mutate();
    }
  }

  return (
    <AuthLayout screen="login" focusHeading={false}>
      {setup.closedElsewhere && (
        <p className="mt-3 text-muted">
          <FormattedMessage id="login.closedElsewhere" />
        </p>
      )}
      {setup.restored && (
        <p className="mt-3 text-lg text-muted">
          {setup.restored.savedAt ? (
            <FormattedMessage
              id="login.restoredHere"
              values={{
                site: setup.restored.site,
                date: <FormattedDate value={setup.restored.savedAt} dateStyle="long" />,
              }}
            />
          ) : setup.restored.site ? (
            <FormattedMessage id="login.restored" values={{ site: setup.restored.site }} />
          ) : (
            <FormattedMessage id="login.restoredUnnamed" />
          )}
        </p>
      )}
      <form onSubmit={onSubmit} noValidate className="mt-8 grid gap-6">
        <Field
          ref={emailRef}
          label={intl.formatMessage({ id: "login.email" })}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            rememberedEmail = event.target.value;
            signIn.reset();
          }}
          error={
            missing === "email" ? intl.formatMessage({ id: "login.emailRequired" }) : undefined
          }
          type="email"
          autoComplete="username"
          autoCapitalize="none"
          required
          autoFocus
        />
        <PasswordField
          ref={passwordRef}
          label={intl.formatMessage({ id: "login.password" })}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            signIn.reset();
          }}
          error={
            missing === "password"
              ? intl.formatMessage({ id: "login.passwordRequired" })
              : undefined
          }
          autoComplete="current-password"
          required
        />
        {/* Always mounted: screen readers can miss a live region added along with its text. */}
        <p role="alert" className="font-medium text-danger empty:sr-only">
          {problem ? <PasskeyProblem error={problem} doing="use" /> : null}
        </p>
        <div className="flex items-center justify-between gap-4">
          <Link href="/login/forgot" className={textLinkClass}>
            <FormattedMessage id="login.forgot" />
          </Link>
          <button type="submit" disabled={signIn.isPending} className={primaryButtonClass}>
            <FormattedMessage id={signIn.isPending ? "login.signingIn" : "login.submit"} />
          </button>
        </div>
        {passkeySupport() === "works" && (
          <div className="border-t border-line pt-6">
            <button
              type="button"
              aria-disabled={withPasskey.isPending}
              onClick={() => {
                if (withPasskey.isPending) return;
                signIn.reset();
                withPasskey.mutate();
              }}
              className={`${secondaryButtonClass} w-full aria-disabled:opacity-60`}
            >
              <FormattedMessage
                id={withPasskey.isPending ? "login.passkeyWaiting" : "login.passkey"}
              />
            </button>
          </div>
        )}
      </form>
    </AuthLayout>
  );
}

/** For whoever looks after the server, however Tend was put on it. */
const COMMANDS = [
  { id: "forgot.npm", command: "npx tendcms reset-password you@example.com" },
  {
    id: "forgot.docker",
    command: "docker compose exec tend tendcms reset-password you@example.com",
  },
];

/** J7: the ways back in, the one that needs nobody else first. */
export function ForgotPassword() {
  return (
    <AuthLayout screen="forgot">
      <ol className="mt-6 grid gap-4">
        <li className="card p-5">
          <Link href="/recover" className={`${textLinkClass} text-lg font-semibold underline`}>
            <FormattedMessage id="forgot.code" />
          </Link>
          <p className="text-muted">
            <FormattedMessage id="forgot.codeHint" />
          </p>
        </li>
        <li className="card p-5">
          <span className="text-lg font-semibold">
            <FormattedMessage id="forgot.someone" />
          </span>
          <p className="mt-1 text-muted">
            <FormattedMessage id="forgot.someoneHint" />
          </p>
        </li>
        <li className="card p-5">
          <span className="text-lg font-semibold">
            <FormattedMessage id="forgot.developer" />
          </span>
          <p className="mt-1 text-muted">
            <FormattedMessage id="forgot.developerHint" />
          </p>
          {COMMANDS.map(({ id, command }) => (
            <div key={id} className="mt-3">
              <p className="text-sm">
                <FormattedMessage id={id} />
              </p>
              <pre className="mt-1 rounded-xl bg-sunken p-3 text-sm break-all whitespace-pre-wrap">
                <code>{command}</code>
              </pre>
            </div>
          ))}
        </li>
      </ol>
      <div className="mt-8">
        <Link href="/login" className={textLinkClass}>
          <FormattedMessage id="forgot.back" />
        </Link>
      </div>
    </AuthLayout>
  );
}
