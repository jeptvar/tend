import { FormattedMessage } from "react-intl";
import { AdminLayout, SignedIn } from "../components/AdminLayout.tsx";
import { primaryButtonClass } from "../components/AuthLayout.tsx";
import { OutLink } from "../components/OutLink.tsx";
import { downloadWithPassword } from "../components/PasswordAgain.tsx";
import { Para, Step, Steps } from "../components/Steps.tsx";
import { guide, RAILWAY_URL } from "../lib/docs.ts";
import { onThisComputer } from "../lib/hosts.ts";
import type { Me } from "../lib/queries.ts";
import { BACKUP_DOWNLOAD_URL } from "../lib/site.ts";

// Going online (PLAN.md J1b and J10): the steps someone takes outside Tend, in order, with
// what they'll be asked on the way.

function OnlineScreen({ me }: { me: Me }) {
  return (
    <AdminLayout
      me={me}
      screen="online"
      intro={<FormattedMessage id={onThisComputer() ? "online.intro" : "online.introElsewhere"} />}
    >
      <Steps>
        <Step heading="online.backup">
          <Para id="online.backupBody" />
          {me.user.isOwner ? (
            <a
              href={BACKUP_DOWNLOAD_URL}
              download
              onClick={(event) => downloadWithPassword(event, BACKUP_DOWNLOAD_URL)}
              className={primaryButtonClass}
            >
              <FormattedMessage id="backups.download.button" />
            </a>
          ) : (
            <Para id="backups.download.ownerOnly" />
          )}
        </Step>
        <Step heading="online.railway">
          <Para id="online.railwayBody" />
          <Para id="online.railwayCost" />
          <OutLink href={RAILWAY_URL}>
            <FormattedMessage id="online.railwayLink" />
          </OutLink>
        </Step>
        <Step heading="online.start">
          <Para id="online.startBody" />
        </Step>
        <Step heading="online.address">
          <Para
            id="online.addressBody"
            values={{
              button: (
                <em>
                  {"“"}
                  <FormattedMessage id="overview.address.confirm" />
                  {"”"}
                </em>
              ),
            }}
          />
        </Step>
      </Steps>
      <p className="mt-8">
        <FormattedMessage id="online.after" />
      </p>
      <p className="mt-4 flex flex-wrap gap-x-6">
        <OutLink href={guide("move-your-site")}>
          <FormattedMessage id="online.guide" />
        </OutLink>
        <OutLink href={guide("own-server")}>
          <FormattedMessage id="online.ownServer" />
        </OutLink>
        <OutLink href={guide("costs")}>
          <FormattedMessage id="online.costs" />
        </OutLink>
      </p>
    </AdminLayout>
  );
}

export function PutOnline() {
  return <SignedIn roles={["admin"]}>{(me) => <OnlineScreen me={me} />}</SignedIn>;
}
