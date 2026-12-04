import { useId, useState } from "react";
import { FormattedDate, FormattedMessage } from "react-intl";
import { guide } from "../lib/docs.ts";
import type { Update } from "../lib/health.ts";
import { primaryButtonClass, secondaryButtonClass } from "./AuthLayout.tsx";
import { Dialog, DialogHeading } from "./Dialog.tsx";
import { Disclosure } from "./Disclosure.tsx";
import { OutLink } from "./OutLink.tsx";

const IMAGE = "ghcr.io/tendcms/tend";
const CHANGELOG_URL = "https://github.com/tendcms/tend/blob/main/CHANGELOG.md";

/** Where Tend runs, for the steps there. Fly has the guide's general ones. */
type Where = "railway" | "render" | "docker" | "local" | "other";

function whereFrom(platform: string): Where {
  return platform === "railway" ||
    platform === "render" ||
    platform === "docker" ||
    platform === "local"
    ? platform
    : "other";
}

interface Step {
  id: string;
  command?: string;
}

function steps(where: Where, version: string): Step[] {
  switch (where) {
    case "railway":
      return [{ id: "update.railway.open" }, { id: "update.railway.redeploy" }];
    // The Blueprint's image is named by its major version, which this gets the newest of.
    case "render":
      return [{ id: "update.render.open" }, { id: "update.render.deploy" }];
    case "docker":
      return [
        { id: "update.docker.pull", command: "docker compose pull" },
        { id: "update.docker.up", command: "docker compose up -d" },
      ];
    case "local":
      // Stopped first, so nothing npm replaces is in use.
      return [
        { id: "update.local.stop" },
        { id: "update.local.install", command: `npm install tendcms@${version}` },
        { id: "update.local.start", command: "npm start" },
      ];
    default:
      return [{ id: "update.other", command: `${IMAGE}:${version}` }];
  }
}

function Command({ children }: { children: string }) {
  return (
    <pre className="mt-1 rounded-xl bg-sunken p-3 text-sm break-all whitespace-pre-wrap">
      <code>{children}</code>
    </pre>
  );
}

/** The commands for each way of running Tend, and what's new, for whoever looks after it. */
function Details({ update, current }: { update: Update; current: string }) {
  const { version, date } = update;
  return (
    <Disclosure
      summary={<FormattedMessage id="update.details" />}
      className="mt-5 rounded-2xl border border-line"
    >
      <div className="grid gap-3">
        <p>
          <FormattedMessage id="update.versions" values={{ current, version }} />
          {date && (
            <>
              {" "}
              <FormattedMessage
                id="update.date"
                values={{
                  date: <FormattedDate value={Date.parse(date)} dateStyle="long" timeZone="UTC" />,
                }}
              />
            </>
          )}
        </p>
        <div>
          <OutLink href={CHANGELOG_URL}>
            <FormattedMessage id="update.changelog" />
          </OutLink>
        </div>
        <div>
          <p className="text-sm">
            <FormattedMessage id="update.withDocker" />
          </p>
          <Command>{"docker compose pull\ndocker compose up -d"}</Command>
        </div>
        <div>
          <p className="text-sm">
            <FormattedMessage id="update.withImage" />
          </p>
          <Command>{`${IMAGE}:${version}`}</Command>
        </div>
        <div>
          <p className="text-sm">
            <FormattedMessage id="update.withNpm" />
          </p>
          <Command>{`npm install tendcms@${version}`}</Command>
        </div>
        <p className="text-sm">
          <FormattedMessage id="update.onRailway" values={{ image: `${IMAGE}:0` }} />
        </p>
        <div>
          <OutLink href={guide("updates")}>
            <FormattedMessage id="update.guide" />
          </OutLink>
        </div>
      </div>
    </Disclosure>
  );
}

/**
 * How to update (PLAN.md J9): click by click where Tend runs, with what a developer would want
 * behind Show details.
 */
export function HowToUpdate({
  update,
  current,
  platform,
}: {
  update: Update;
  /** The version running now. */
  current: string;
  platform: string;
}) {
  const [open, setOpen] = useState(false);
  const headingId = useId();
  const close = () => setOpen(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={secondaryButtonClass}>
        <FormattedMessage id="update.how" />
      </button>
      {open && (
        <Dialog labelledBy={headingId} onClose={close}>
          <DialogHeading id={headingId} onClose={close}>
            <FormattedMessage id="update.heading" values={{ version: update.version }} />
          </DialogHeading>
          {update.security && (
            <p className="mt-2 font-medium">
              <FormattedMessage id="update.soon" />
            </p>
          )}
          <ol className="mt-4 grid list-decimal gap-3 pl-6">
            {steps(whereFrom(platform), update.version).map(({ id, command }) => (
              <li key={id} className="[overflow-wrap:anywhere]">
                <FormattedMessage id={id} />
                {command && <Command>{command}</Command>}
              </li>
            ))}
          </ol>
          <p className="mt-4">
            <FormattedMessage id="update.after" />
          </p>
          <Details update={update} current={current} />
          <div className="mt-5 flex justify-end">
            <button type="button" onClick={close} className={primaryButtonClass}>
              <FormattedMessage id="common.ok" />
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
