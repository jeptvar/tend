import { randomBytes, timingSafeEqual } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";
import { domainToASCII, domainToUnicode } from "node:url";
import { ApiError } from "./api/errors.ts";
import type { Platform } from "./config.ts";
import { DNS_COMPANIES, type DnsCompany } from "./dns-companies.ts";
import { type GuardedResponse, guardedGet } from "./guarded-fetch.ts";
import { isHostingAddress, isPublicAddress } from "./site-address.ts";

// Connecting a domain (PLAN.md J11). Someone types the name they bought. Tend asks the DNS
// where its settings are kept, says which address to use and what to add where, and Check now
// says in plain words what's still missing. Nothing here changes the site's address: that's
// the last step, once the name is known to lead to this site.

/** What the DNS has for a name, one kind of record at a time: nothing is an empty list. */
export interface Dns {
  /** The nameservers of the zone that starts at this name, if one does. */
  ns(name: string): Promise<string[]>;
  cname(name: string): Promise<string[]>;
  a(name: string): Promise<string[]>;
  aaaa(name: string): Promise<string[]>;
}

/** The DNS couldn't be asked: no answer, rather than the answer that there's nothing. */
export class DnsUnreachable extends Error {}

const NOTHING_THERE = new Set(["ENOTFOUND", "ENODATA"]);
const DNS_TIMEOUT_MS = 4000;

/** The DNS as this server sees it. */
export function systemDns(): Dns {
  const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 2 });
  const ask = async (records: () => Promise<string[]>): Promise<string[]> => {
    try {
      return await records();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (NOTHING_THERE.has(code)) return [];
      throw new DnsUnreachable(code || (error as Error).message);
    }
  };
  return {
    ns: (name) => ask(() => resolver.resolveNs(name)),
    cname: (name) => ask(() => resolver.resolveCname(name)),
    a: (name) => ask(() => resolver.resolve4(name)),
    aaaa: (name) => ask(() => resolver.resolve6(name)),
  };
}

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_NAME_LENGTH = 253;

function notAName(): ApiError {
  return new ApiError(400, "domain_not_a_name", "That doesn't look like a domain.", {
    field: "domain",
    fix: "Type the name you bought, like risebakery.com.",
  });
}

/**
 * The name someone meant, from what they typed or pasted: without `https://`, a path or a
 * port, in lower case, and in the form the DNS uses for names in other scripts.
 */
export function cleanDomain(typed: string): string {
  const pasted = typed
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const name = (pasted.split(/[/?#]/)[0] ?? "").replace(/:\d+$/, "").replace(/\.$/, "");
  // An email address, or a name with a space in it, is something else typed here by mistake.
  if (name === "" || /[\s@]/.test(name) || name.length > MAX_NAME_LENGTH) throw notAName();
  const ascii = domainToASCII(name);
  const labels = ascii.split(".");
  const last = labels.at(-1) ?? "";
  if (
    ascii === "" ||
    ascii.length > MAX_NAME_LENGTH ||
    labels.length < 2 ||
    isIP(ascii) !== 0 ||
    /^\d+$/.test(last) ||
    !labels.every((label) => LABEL.test(label))
  ) {
    throw notAName();
  }
  const address = `https://${ascii}`;
  if (isHostingAddress(address)) {
    throw new ApiError(400, "domain_from_a_host", "That's an address your host gave the site.", {
      field: "domain",
      fix: "Type a domain of your own, one you bought, like risebakery.com.",
    });
  }
  // A name that only means something on one network can't be anyone's domain.
  if (!isPublicAddress(address)) throw notAName();
  return ascii;
}

/** A name as people write it: in its own script, where the DNS has it in ASCII. */
export function shownName(ascii: string): string {
  return domainToUnicode(ascii) || ascii;
}

/** Second-level names that countries sell under, as in bakery.co.uk and bakery.com.ph. */
const SOLD_UNDER =
  /^(ac|co|com|edu|gen|go|gob|gov|gv|id|ind|info|ltd|me|mil|ne|net|nom|or|org|plc|sch)$/;

/**
 * Whether a name is one that domains are sold under, not one somebody bought: a top level,
 * or a country's own second level. A registry's nameservers answer for those, and they
 * aren't where anyone's settings are.
 */
function soldUnder(name: string): boolean {
  const labels = name.split(".");
  if (labels.length < 2) return true;
  const [second, top] = labels as [string, string];
  return labels.length === 2 && top.length === 2 && SOLD_UNDER.test(second);
}

export interface Zone {
  /** The name that was bought, where its settings start. */
  apex: string;
  nameservers: string[];
}

/**
 * The domain a name belongs to, found by asking for nameservers from the name upwards. The
 * name itself often isn't there yet, `www` least of all, so it's the first one up that has
 * nameservers of its own. A name that's an alias of another is asked about that one, and
 * answers with its nameservers, so one with a CNAME is passed over: no domain starts there.
 */
export async function zoneOf(dns: Dns, name: string): Promise<Zone | null> {
  const labels = name.split(".");
  for (let from = labels[0] === "www" ? 1 : 0; from < labels.length - 1; from++) {
    const candidate = labels.slice(from).join(".");
    if (soldUnder(candidate)) break;
    const nameservers = await dns.ns(candidate);
    if (nameservers.length > 0 && (await dns.cname(candidate)).length === 0) {
      return {
        apex: candidate,
        nameservers: nameservers.map((server) => server.toLowerCase().replace(/\.$/, "")).sort(),
      };
    }
  }
  return null;
}

/** The company whose nameservers these are, when every one of them is the same company's. */
export function companyOf(nameservers: string[]): DnsCompany | null {
  const found = DNS_COMPANIES.find((company) =>
    nameservers.every((server) => company.ends.test(server)),
  );
  return nameservers.length > 0 && found ? found : null;
}

/** How the name that isn't the site's address gets people to the one that is. */
export type AlsoBy =
  /** A record of its own, with the name added at the host as well. */
  | "record"
  /** The domain company forwards it, because it can't point the bare name at a host. */
  | "forward"
  /** The host adds it and sends it on, once it's told the other. */
  | "host";

export interface Advice {
  /** What was typed, cleaned. */
  typed: string;
  apex: string;
  nameservers: string[];
  /** The company the settings are at, when its nameservers are known. */
  company: { id: string; name: string } | null;
  /** The address to use for the site. */
  main: string;
  /** The other of the bare name and the one with www, which should lead to it. */
  also: string | null;
  alsoBy: AlsoBy | null;
  /** Whether the bare name was wanted and can't be the address where the site is hosted. */
  bareRefused: boolean;
}

/**
 * Which address to use. On Railway a name is pointed with a CNAME, which the DNS doesn't
 * allow on a bare name: only companies that work around that can point one there (Railway's
 * guide lists which), so anywhere else the address is the one with www, and the bare name is
 * forwarded. Hosts that give an IP address take either.
 */
export function adviceFor(typed: string, zone: Zone, platform: Platform): Advice {
  const company = companyOf(zone.nameservers);
  const www = `www.${zone.apex}`;
  const base = {
    typed,
    apex: zone.apex,
    nameservers: zone.nameservers,
    company: company ? { id: company.id, name: company.name } : null,
  };
  if (typed !== zone.apex && typed !== www) {
    return { ...base, main: typed, also: null, alsoBy: null, bareRefused: false };
  }
  const bareWorks = platform !== "railway" || company?.pointsBareName === true;
  const alsoBy: AlsoBy = platform === "render" ? "host" : bareWorks ? "record" : "forward";
  const wantsBare = typed === zone.apex;
  return wantsBare && bareWorks
    ? { ...base, main: zone.apex, also: www, alsoBy, bareRefused: false }
    : { ...base, main: www, also: zone.apex, alsoBy, bareRefused: wantsBare };
}

/** Every sentence Check now can say. The admin has its words for each, as domain.check.<id>. */
export const CHECK_LINES = [
  "nothing",
  "elsewhere",
  "pointsAtHost",
  "opens",
  "notSecureYet",
  "notSecure",
  "hostDoesntKnow",
  "hostMayNotKnow",
  "somethingElse",
  "noAnswer",
  "alsoLeads",
  "alsoHere",
  "alsoNothing",
  "alsoElsewhere",
] as const;

/** Where things stand with a name, as Check now says them: each is one line in the admin. */
export interface CheckLine {
  /** Which sentence it is, in the admin's own words. */
  id: (typeof CHECK_LINES)[number];
  kind: "done" | "wait" | "todo";
  /** The names and addresses the sentence is about. */
  values: Record<string, string>;
}

export interface CheckResult {
  /** Whether the name leads to this site over https, so it can be the site's address. */
  ready: boolean;
  lines: CheckLine[];
}

/** What says a name leads to this site: a path only this server knows, and what's at it. */
export interface Proofs {
  /** A new one, good for a minute. */
  issue(): { path: string; answer: string };
  /** What to answer at a path, if it's one of this server's and still good. */
  answerAt(nonce: string): string | undefined;
}

const PROOF_LASTS_MS = 60_000;
export const PROOF_PATH = "/api/domain/proof";

export function createProofs(now: () => number = Date.now): Proofs {
  const issued = new Map<string, { answer: string; until: number }>();
  return {
    issue() {
      for (const [nonce, proof] of issued) if (proof.until < now()) issued.delete(nonce);
      const nonce = randomBytes(24).toString("hex");
      const answer = randomBytes(24).toString("hex");
      issued.set(nonce, { answer, until: now() + PROOF_LASTS_MS });
      return { path: `${PROOF_PATH}/${nonce}`, answer };
    },
    answerAt(nonce) {
      const proof = issued.get(nonce);
      return proof && proof.until >= now() ? proof.answer : undefined;
    },
  };
}

export type Fetch = (url: string) => Promise<GuardedResponse>;

/**
 * Soon, and only the start of what answers. This site's own answer is one short line, and
 * anything else's is only looked at for how it answered: another site's page can be any
 * length, and is still something answering. It says who's asking, as the update check does,
 * because some protections in front of a site challenge a request that doesn't: Cloudflare's
 * Browser Integrity Check, on by default, is one.
 */
export const HOW_TO_ASK = {
  timeoutMs: 8000,
  maxBytes: 4096,
  startIsEnough: true,
  headers: { "user-agent": "Tend" },
} as const;

export const guardedFetch: Fetch = (url) => guardedGet(url, HOW_TO_ASK);

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Certificates that aren't there yet, or are someone else's, as Node names them. */
const CERTIFICATE_TROUBLE = /CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_VERIFY|EPROTO|SSL|TLS|handshake/i;

function isCertificateTrouble(error: unknown): boolean {
  const { code, message } = error as NodeJS.ErrnoException;
  return CERTIFICATE_TROUBLE.test(`${code ?? ""} ${message ?? ""}`);
}

interface Reached {
  /** Whether this server answered at the name. */
  here: boolean;
  status?: number;
  /** Whether the answer came from the address itself, not from somewhere it sent on to. */
  direct?: boolean;
  failed?: unknown;
}

async function reach(fetch: Fetch, proofs: Proofs, origin: string): Promise<Reached> {
  const { path, answer } = proofs.issue();
  try {
    const reply = await fetch(`${origin}${path}`);
    const direct = new URL(reply.url).origin === origin;
    const here =
      direct && reply.status === 200 && sameText(reply.body.toString("utf8").trim(), answer);
    return { here, status: reply.status, direct };
  } catch (failed) {
    return { here: false, failed };
  }
}

/** Whether this server answers at an address: the one thing the last step has to know. */
export async function leadsHere(fetch: Fetch, proofs: Proofs, origin: string): Promise<boolean> {
  return (await reach(fetch, proofs, origin)).here;
}

/**
 * Where a host's own names end, to tell a record that points at it from one that doesn't.
 * Only for hosts whose guides say what a record points at: Fly gives each app a name of its
 * own to point at, and doesn't say what those look like.
 */
const HOST_NAMES: Partial<Record<Platform, RegExp>> = {
  railway: /\.railway\.app$/,
  render: /\.onrender\.com$/,
};

export interface CheckInput {
  main: string;
  also: string | null;
  platform: Platform;
  dns: Dns;
  fetch: Fetch;
  proofs: Proofs;
}

/** What's said of the other name, by where asking for it ended up. */
const ALSO_LINES = {
  leads: "alsoLeads",
  here: "alsoHere",
  elsewhere: "alsoElsewhere",
  nowhere: "alsoNothing",
} as const;

/**
 * Whether the name leads here yet, and if not, the first thing in the way. The DNS says what
 * was added, and asking this server for something only it knows, at the name, says whether it
 * all works: the records, the host knowing the name, and the certificate.
 */
export async function checkDomain(input: CheckInput): Promise<CheckResult> {
  const { main, also, fetch, proofs } = input;
  // Both names at once: each can take seconds to say that nothing answers.
  const [about, other] = await Promise.all([
    howMainStands(input),
    also ? whereAlsoLeads(fetch, proofs, also, main) : null,
  ]);
  const lines = [...about.lines];
  // The other name isn't needed for the site to have its address, so it never holds that up.
  if (also && other) {
    lines.push({
      id: ALSO_LINES[other],
      kind: other === "leads" || other === "here" ? "done" : "todo",
      values: { name: also, main },
    });
  }
  return { ready: about.ready, lines };
}

async function howMainStands(input: CheckInput): Promise<CheckResult> {
  const { main, platform, dns, fetch, proofs } = input;
  const lines: CheckLine[] = [];
  // Everything is asked at once, though some of it may not be needed: each can take seconds
  // to say that nothing answers, and whoever pressed Check now is waiting.
  const records = Promise.all([dns.cname(main), dns.a(main), dns.aaaa(main)]);
  // Only looked at if the name doesn't lead here, so a DNS that can't be asked is no trouble
  // when it does.
  records.catch(() => undefined);
  const [secure, plainly] = await Promise.all([
    reach(fetch, proofs, `https://${main}`),
    reach(fetch, proofs, `http://${main}`),
  ]);
  const ready = secure.here;

  if (ready) {
    lines.push({ id: "opens", kind: "done", values: { name: main } });
  } else {
    const [cnames, v4, v6] = await records;
    const target = (cnames[0] ?? "").toLowerCase().replace(/\.$/, "");
    const hostNames = HOST_NAMES[platform];
    if (cnames.length === 0 && v4.length === 0 && v6.length === 0) {
      lines.push({ id: "nothing", kind: "todo", values: { name: main } });
    } else if (target && hostNames && !hostNames.test(target)) {
      lines.push({ id: "elsewhere", kind: "todo", values: { name: main, target } });
    } else {
      // Only a CNAME says whose a record is. An IP address could be the host's or an older
      // record's, so nothing below says the records are right, or that it's the host that
      // answers, without one.
      const atHost = target !== "" && hostNames !== undefined;
      if (atHost) lines.push({ id: "pointsAtHost", kind: "done", values: { name: main } });
      // The records are there, so it's what answers at the name that's in the way: over
      // https or, where that fails, without it.
      const plain = secure.failed ? plainly : null;
      const answered = secure.failed ? plain : secure;
      if (plain?.here) {
        lines.push({ id: "notSecureYet", kind: "wait", values: { name: main } });
      } else if (answered?.status === 404 && answered.direct && platform === "railway") {
        // Railway's guide says a name it doesn't know answers 404, and not whether that's
        // over https, so either counts. Without a CNAME it may be an older site's 404, and
        // a bare name pointed at Railway never shows one, so there it's said both ways.
        lines.push({
          id: atHost ? "hostDoesntKnow" : "hostMayNotKnow",
          kind: "todo",
          values: { name: main },
        });
      } else if (secure.failed && isCertificateTrouble(secure.failed)) {
        lines.push({
          id: atHost ? "notSecureYet" : "notSecure",
          kind: "wait",
          values: { name: main },
        });
      } else if (answered?.status !== undefined) {
        lines.push({ id: "somethingElse", kind: "todo", values: { name: main } });
      } else {
        lines.push({ id: "noAnswer", kind: "wait", values: { name: main } });
      }
    }
  }
  return { ready, lines };
}

/**
 * Whether the other name gets people to the site: sent on to the main one, as the domain's
 * company forwards it, or answered by this server itself, which sends its pages on once the
 * main one is the site's address. The two are said differently, because only the first is
 * known to lead to the main name already.
 */
async function whereAlsoLeads(
  fetch: Fetch,
  proofs: Proofs,
  also: string,
  main: string,
): Promise<keyof typeof ALSO_LINES> {
  const { path, answer } = proofs.issue();
  try {
    const reply = await fetch(`http://${also}${path}`);
    const at = new URL(reply.url).hostname;
    if (at === main) return "leads";
    const answeredHere =
      at === also && reply.status === 200 && sameText(reply.body.toString("utf8").trim(), answer);
    return answeredHere ? "here" : "elsewhere";
  } catch {
    return "nowhere";
  }
}
