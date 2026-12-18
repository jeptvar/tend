import { eq } from "drizzle-orm";
import { z } from "zod";
import { carrySignInOver } from "../../auth/current-user.ts";
import type { Platform } from "../../config.ts";
import { writeSetting } from "../../content/settings.ts";
import {
  type DomainSettings,
  getSetting,
  putSetting,
  type SiteSettings,
} from "../../db/repo/settings.ts";
import { settings } from "../../db/schema.ts";
import {
  adviceFor,
  checkDomain,
  cleanDomain,
  createProofs,
  type Dns,
  DnsUnreachable,
  type Fetch,
  guardedFetch,
  leadsHere,
  type Proofs,
  shownName,
  systemDns,
  zoneOf,
} from "../../domain.ts";
import { ApiError } from "../errors.ts";
import { type AdminOptions, parseBody, type Routing, readJson } from "./routing.ts";

export interface DomainRouteOptions extends AdminOptions {
  /** Where Tend runs, which decides what a record has to point at. */
  platform?: Platform | undefined;
  /** What says a name leads to this server, which the server also answers from. */
  proofs?: Proofs | undefined;
  /** The DNS and the way out to the internet. Tests have their own. */
  dns?: Dns | undefined;
  domainFetch?: Fetch | undefined;
}

const lookupSchema = z.object({
  domain: z.string().max(300, "That's too long to be a domain."),
});

function couldntAsk(): ApiError {
  return new ApiError(503, "dns_unreachable", "Tend couldn't look that name up just now.", {
    fix: "Try again in a minute. Nothing about your domain has changed.",
  });
}

function noneTyped(): ApiError {
  return new ApiError(404, "not_found", "No domain has been typed here yet.", {
    fix: "Type your domain first, then check it.",
  });
}

/** Connecting a domain (PLAN.md J11): looking a name up, checking it, and using it. */
export function registerDomainRoutes(routing: Routing, options: DomainRouteOptions): void {
  const { route, now } = routing;
  const { orm } = options;
  const platform = options.platform ?? "local";
  const dns = options.dns ?? systemDns();
  const fetch = options.domainFetch ?? guardedFetch;
  const proofs = options.proofs ?? createProofs(now);

  function answer(domain: DomainSettings | undefined) {
    return {
      domain: domain
        ? {
            ...domain,
            shown: {
              apex: shownName(domain.apex),
              main: shownName(domain.main),
              also: domain.also ? shownName(domain.also) : null,
            },
          }
        : null,
      host: { platform },
      address: { url: options.address.url ?? null, source: options.address.source },
    };
  }

  route("get", "/domain", "settings:manage", async (c) =>
    c.json(answer(await getSetting(orm, "domain"))),
  );

  route("post", "/domain/lookup", "settings:manage", async (c, user) => {
    const typed = cleanDomain(parseBody(lookupSchema, await readJson(c)).domain);
    let zone: Awaited<ReturnType<typeof zoneOf>>;
    try {
      zone = await zoneOf(dns, typed);
    } catch (error) {
      if (error instanceof DnsUnreachable) throw couldntAsk();
      throw error;
    }
    if (!zone) {
      throw new ApiError(404, "domain_not_found", "Tend can't find that domain.", {
        field: "domain",
        fix: "Check the spelling. A domain bought in the last hour may not show yet.",
      });
    }
    const domain: DomainSettings = {
      ...adviceFor(typed, zone, platform),
      looked_up_at: now(),
    };
    putSetting(orm, "domain", domain, now(), user.id);
    // Which name leads to the site's address goes by the domain that's kept here.
    options.onSiteChanged();
    return c.json(answer(domain));
  });

  route("post", "/domain/check", "settings:manage", async (c) => {
    const domain = await getSetting(orm, "domain");
    if (!domain) throw noneTyped();
    try {
      const { main, also } = domain;
      const result = await checkDomain({
        main,
        also,
        platform,
        dns,
        fetch,
        proofs,
      });
      return c.json({ ...result, checked_at: now() });
    } catch (error) {
      if (error instanceof DnsUnreachable) throw couldntAsk();
      throw error;
    }
  });

  // The site's address becomes the domain's. The other way to choose an address is from the
  // address itself, which shows it leads here. This one shows it by asking, at the name, for
  // something only this server knows, so it can be done without leaving the page.
  route("post", "/domain/use", "settings:manage", async (c, user) => {
    const domain = await getSetting(orm, "domain");
    if (!domain) throw noneTyped();
    const { setUrl } = options.address;
    if (setUrl) {
      throw new ApiError(409, "address_set", "This site's address is already set.", {
        fix: `It's ${setUrl}, set where Tend runs.`,
      });
    }
    const origin = `https://${domain.main}`;
    if (!(await leadsHere(fetch, proofs, origin))) {
      throw new ApiError(409, "domain_not_ready", "That name doesn't lead to this site yet.", {
        fix: "Press Check now to see what's still to do.",
      });
    }
    const site = (await getSetting(orm, "site")) as SiteSettings;
    const wasSecure = options.address.secure;
    await writeSetting(orm, {
      key: "site",
      value: { ...site, address: origin, address_confirmed: true },
      userId: user.id,
      now: now(),
    });
    putSetting(orm, "domain", { ...domain, used_at: now() }, now(), user.id);
    options.onSiteChanged();
    carrySignInOver(c, wasSecure, options.address.secure);
    return c.json({ address: origin });
  });

  // Starting again with another name. The site's address stays as it is. So does the domain
  // it's at, though the answer leaves it out to make room for the next: its other name still
  // leads to the site, and it's forgotten only when another name is looked up.
  route("delete", "/domain", "settings:manage", async (c) => {
    const domain = await getSetting(orm, "domain");
    if (!domain || options.address.url !== `https://${domain.main}`) {
      orm.delete(settings).where(eq(settings.key, "domain")).run();
      options.onSiteChanged();
    }
    return c.json(answer(undefined));
  });
}
