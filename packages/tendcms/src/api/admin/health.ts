import { statSync } from "node:fs";
import { homedir } from "node:os";
import { listSnapshots } from "../../backups/snapshots.ts";
import { componentError, PICTURES } from "../../components.ts";
import type { Platform } from "../../config.ts";
import { settingValue } from "../../content/settings.ts";
import { getSetting } from "../../db/repo/settings.ts";
import { diskSpace } from "../../disk.ts";
import {
  addressFindings,
  diskFinding,
  type Finding,
  fix,
  formatDay,
  look,
  nodeFinding,
  ok,
  onVolumeFinding,
  withoutHome,
} from "../../doctor.ts";
import { pictureError } from "../../media/process.ts";
import type { Themes } from "../../site/themes.ts";
import { FAILING_TOO_LONG_MS, isRelease, type Update, updateFor } from "../../updates.ts";
import { type DataRiskDetails, dataRiskReason, dataRiskSteps } from "../../volume.ts";
import type { AdminOptions, Routing } from "./routing.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Tend makes a copy each day it's running, so one this old means it couldn't. */
const COPY_OVERDUE_MS = 2 * DAY_MS;
/** As long as Overview waits before reminding the Owner to download one (PLAN.md §13). */
const DOWNLOAD_OVERDUE_MS = 30 * DAY_MS;

/** The part of Site Health a finding is in, which the admin gives a heading. */
export type Topic =
  | "signin"
  | "kept"
  | "pictures"
  | "disk"
  | "backups"
  | "theme"
  | "version"
  | "address";

interface HealthFinding extends Finding {
  topic: Topic;
}

function about(topic: Topic, ...findings: Finding[]): HealthFinding[] {
  return findings.map((finding) => ({ ...finding, topic }));
}

export interface HealthRouteOptions extends AdminOptions {
  version?: string | undefined;
  platform?: Platform | undefined;
  themes: Themes;
  trustProxy?: number | undefined;
  dataRisk?: DataRiskDetails | undefined;
  /** Whether the data folder is on a volume that's kept when the container is replaced. */
  onVolume?: boolean | undefined;
  /** Absent only in tests that don't need them. */
  backupsDir?: string | undefined;
  dbPath?: string | undefined;
  /** The data folder, which says where a site on someone's own computer is. */
  dataDir?: string | undefined;
  /** Whether TEND_RECOVERY is set (PLAN.md J7), which is said until it isn't. */
  recoverySet?: boolean | undefined;
  /** TEND_UPDATE_CHECK. Tests that don't say are as a site that hasn't turned it off. */
  updateCheck?: boolean | undefined;
}

/** Where to hear of new versions without the update check. */
const RELEASES_PAGE = "https://github.com/tendcms/tend/releases";

function sizeOf(path: string): number | null {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}

/**
 * How Tend is doing, for Settings → Site Health: what's running where, and what `tendcms doctor`
 * would say about it that can be told while it runs. Nothing in it names anyone.
 */
export function registerHealthRoutes(routing: Routing, options: HealthRouteOptions): void {
  const { orm, address, themes, backupsDir, dataRisk } = options;
  const { now, route } = routing;
  const platform = options.platform ?? "local";

  /** Where the site's data is, and whether it's kept when Tend's container is replaced. */
  function keptFindings(): Finding[] {
    if (dataRisk) {
      return [fix([dataRiskReason(dataRisk), ...dataRiskSteps(dataRisk, false)].join(" "))];
    }
    if (options.onVolume) return [onVolumeFinding()];
    if (platform === "local" && options.dataDir) {
      return [ok(`The site's data is in ${options.dataDir}, on this computer.`)];
    }
    return [];
  }

  /** The newest copy Tend saved on this server, and the newest backup someone downloaded. */
  async function backupFindings(folder: string): Promise<Finding[]> {
    const found: Finding[] = [];
    const newest = listSnapshots(folder).find(({ kind }) => kind === "daily");
    const setUpAt = (await getSetting(orm, "setup"))?.completed_at;
    const since = newest?.takenAt ?? setUpAt ?? now();
    if (now() - since > COPY_OVERDUE_MS) {
      found.push(
        look(
          newest
            ? `Tend saves a copy of the site's data each day, but the newest is from ${formatDay(newest.takenAt)}. What Tend prints as it runs says why.`
            : "Tend saves a copy of the site's data each day, but there are none yet. What Tend prints as it runs says why.",
        ),
      );
    } else if (newest) {
      found.push(ok(`The newest copy of the site's data is from ${formatDay(newest.takenAt)}.`));
    } else {
      found.push(
        ok("Tend hasn't saved a copy of the site's data yet. It saves the first within a day."),
      );
    }
    // A copy on this server goes with it, so it's only a backup once it's been downloaded.
    const downloadedAt = (await getSetting(orm, "backups"))?.last_download_at;
    if (downloadedAt !== undefined) {
      const day = formatDay(downloadedAt);
      found.push(
        now() - downloadedAt > DOWNLOAD_OVERDUE_MS
          ? look(
              `A backup of the site was last downloaded on ${day}. Download a new one in Settings → Backups, so it has everything added since.`,
            )
          : ok(`A backup of the site was last downloaded on ${day}.`),
      );
    } else if (setUpAt !== undefined && now() - setUpAt > DOWNLOAD_OVERDUE_MS) {
      found.push(
        look(
          "Nobody has downloaded a backup of the site yet. Download one in Settings → Backups, and keep it somewhere other than this server.",
        ),
      );
    }
    return found;
  }

  async function themeFindings(): Promise<Finding[]> {
    const { themeId } = await settingValue(orm, "design");
    const theme = themes.list().find((each) => each.id === themeId);
    if (!theme) return [fix(`The theme this site uses, ${themeId}, isn't here any more.`)];
    if (theme.problem) return [fix(`The theme ${theme.name} has a mistake: ${theme.problem}`)];
    return [];
  }

  /** Whether what's typed into the site can be read on its way there. */
  function addressFindingsHere(): Finding[] {
    const found = addressFindings({
      publicUrl: address.setUrl,
      trustProxy: options.trustProxy ?? 0,
    });
    const { url } = address;
    if (!url || !address.isPublic) return found;
    if (url.startsWith("https:")) {
      found.unshift(
        ok("The site's address starts with https:, so passwords can't be read on their way to it."),
      );
    } else if (!address.setUrl) {
      // TEND_PUBLIC_URL's own is in addressFindings.
      found.push(
        look(
          "The site's address starts with http:, so passwords can be read on their way to it. Give it https, then open Overview there and use the new address.",
        ),
      );
    }
    return found;
  }

  /** Whether there's a newer Tend, as it found when it last looked (PLAN.md J9). */
  async function updateFindings(): Promise<{ findings: Finding[]; update: Update | null }> {
    const { version } = options;
    if (!isRelease(version)) {
      return {
        findings: [ok("This Tend was built from its source code, so it doesn't look for updates.")],
        update: null,
      };
    }
    if (options.updateCheck === false) {
      return {
        findings: [
          ok(
            `Tend doesn't look for updates, because TEND_UPDATE_CHECK is set to turn it off. New versions are at ${RELEASES_PAGE}.`,
          ),
        ],
        update: null,
      };
    }
    const found = await getSetting(orm, "updates");
    if (!found) {
      return {
        findings: [ok("Tend looks for updates once a week, and hasn't looked yet.")],
        update: null,
      };
    }
    const update = updateFor(version, found.releases) ?? null;
    const findings: Finding[] = [];
    if (update?.security) {
      findings.push(fix(`Tend ${update.version} is ready, with security fixes. Update soon.`));
    } else if (update) {
      findings.push(look(`Tend ${update.version} is ready.`));
    }
    const day = formatDay(found.checked_at);
    if (found.failed === undefined) {
      if (!update) findings.push(ok(`No update is ready. Tend last looked on ${day}.`));
    } else if (now() - (found.failing_since ?? found.checked_at) > FAILING_TOO_LONG_MS) {
      findings.push(
        look(
          `Tend hasn't been able to look for updates since ${formatDay(found.failing_since ?? found.checked_at)}: ${found.failed}. New versions are at ${RELEASES_PAGE}.`,
        ),
      );
    } else {
      findings.push(
        ok(`Tend couldn't look for updates on ${day} (${found.failed}). It looks again in a week.`),
      );
    }
    return { findings, update };
  }

  async function findings(updates: Finding[]): Promise<HealthFinding[]> {
    const found: HealthFinding[] = [];
    if (options.recoverySet) {
      found.push(
        ...about(
          "signin",
          fix(
            "TEND_RECOVERY is set, so anyone who can read Tend's log can get into the Owner's account. Once the Owner is back in, remove it where Tend runs, then start Tend again.",
          ),
        ),
      );
    }
    found.push(...about("kept", ...keptFindings()));
    if (pictureError) {
      found.push(...about("pictures", fix(componentError(PICTURES, pictureError).message)));
    }
    if (backupsDir) {
      found.push(
        ...about("disk", diskFinding(diskSpace(backupsDir))),
        ...about("backups", ...(await backupFindings(backupsDir))),
      );
    }
    found.push(
      ...about("theme", ...(await themeFindings())),
      ...about("version", ...updates),
      ...about("version", nodeFinding(process.versions.node, now(), platform)),
      ...about("address", ...addressFindingsHere()),
    );
    return found;
  }

  route("get", "/health", "settings:manage", async (c) => {
    const { dbPath } = options;
    const updates = await updateFindings();
    return c.json({
      // For the admin's steps to it, which depend on where Tend runs.
      update: updates.update,
      version: options.version ?? "unknown",
      node: process.versions.node,
      platform,
      system: `${process.platform} ${process.arch}`,
      runningForSeconds: Math.floor(process.uptime()),
      memoryBytes: process.memoryUsage.rss(),
      databaseBytes: dbPath ? sizeOf(dbPath) : null,
      findings: (await findings(updates.findings)).map(({ kind, topic, text }) => ({
        kind,
        topic,
        text: withoutHome(text, homedir()),
      })),
    });
  });
}
