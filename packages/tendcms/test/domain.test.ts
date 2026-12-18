import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ApiError } from "../src/api/errors.ts";
import { DNS_COMPANIES } from "../src/dns-companies.ts";
import {
  adviceFor,
  CHECK_LINES,
  checkDomain,
  cleanDomain,
  companyOf,
  createProofs,
  type Dns,
  DnsUnreachable,
  type Fetch,
  HOW_TO_ASK,
  PROOF_PATH,
  type Proofs,
  zoneOf,
} from "../src/domain.ts";
import { guardedGet } from "../src/guarded-fetch.ts";
import { browser, type MadeApp, makeApp, setUp, signedInAs } from "./auth-helpers.ts";

// Connecting a domain (PLAN.md J11): what's typed, where a name's settings are, which address
// to use, what Check now says, and the site's address changing once the name leads here.

type Records = Record<string, Partial<Record<keyof Dns, string[]>>>;

/** A DNS that has only what a test gives it, and remembers what it was asked. */
function dnsWith(records: Records, asked: string[] = []): Dns {
  const answer = (kind: keyof Dns) => async (name: string) => {
    asked.push(`${kind} ${name}`);
    return records[name]?.[kind] ?? [];
  };
  return { ns: answer("ns"), cname: answer("cname"), a: answer("a"), aaaa: answer("aaaa") };
}

/** What's at an address: this site, something else, a redirect on to another, or a failure. */
type At = "here" | { status?: number; body?: string; leadsTo?: string } | Error;

const notThere = () => Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });

/** The internet as a test describes it. "here" answers as this server would. */
function internet(proofs: Proofs, at: Record<string, At>): Fetch {
  return async (url) => {
    const { origin, pathname } = new URL(url);
    const found = at[origin];
    if (found === undefined) throw notThere();
    if (found instanceof Error) throw found;
    if (found === "here") {
      const answer = proofs.answerAt(pathname.split("/").at(-1) ?? "");
      return { status: answer ? 200 : 404, url, body: Buffer.from(answer ?? "") };
    }
    return {
      status: found.status ?? 200,
      url: found.leadsTo ?? url,
      body: Buffer.from(found.body ?? "<html>A parking page</html>"),
    };
  };
}

const GODADDY = ["ns51.domaincontrol.com", "ns52.domaincontrol.com"];
const CLOUDFLARE = ["kim.ns.cloudflare.com", "walt.ns.cloudflare.com"];

function code(what: () => unknown): string {
  try {
    what();
  } catch (error) {
    if (error instanceof ApiError) return error.code;
    throw error;
  }
  return "nothing was refused";
}

describe("what's typed for a domain", () => {
  test.each([
    ["risebakery.com", "risebakery.com"],
    ["  WWW.RiseBakery.com ", "www.risebakery.com"],
    ["https://www.risebakery.com/about?from=menu#hours", "www.risebakery.com"],
    ["risebakery.com:443", "risebakery.com"],
    ["risebakery.com.", "risebakery.com"],
    ["bakery.co.uk", "bakery.co.uk"],
    ["bäckerei.de", "xn--bckerei-5wa.de"],
  ])("%s is %s", (typed, name) => {
    expect(cleanDomain(typed)).toBe(name);
  });

  test.each([
    "",
    "risebakery",
    "rise bakery.com",
    "sam@risebakery.com",
    "192.168.1.20",
    "203.0.113.9",
    "localhost",
    "rise.localhost",
    "bakery.internal",
    "bakery.test",
    "-bakery.com",
    "bakery-.com",
    "rise..bakery.com",
    "bakery.123",
    `${"a".repeat(64)}.com`,
    `${"abc.".repeat(70)}com`,
  ])("%s isn't a domain", (typed) => {
    expect(code(() => cleanDomain(typed))).toBe("domain_not_a_name");
  });

  test.each(["rise-production.up.railway.app", "rise.onrender.com", "rise.fly.dev"])(
    "%s is the host's own address, which is said in so many words",
    (typed) => {
      expect(code(() => cleanDomain(typed))).toBe("domain_from_a_host");
    },
  );
});

describe("where a name's settings are", () => {
  test("is the first name upwards with nameservers of its own, and www is never asked about", async () => {
    const asked: string[] = [];
    const dns = dnsWith(
      { "risebakery.com": { ns: ["NS52.DomainControl.com.", "ns51.domaincontrol.com"] } },
      asked,
    );
    expect(await zoneOf(dns, "www.risebakery.com")).toEqual({
      apex: "risebakery.com",
      nameservers: GODADDY,
    });
    expect(asked).toEqual(["ns risebakery.com", "cname risebakery.com"]);
  });

  test("is found for a name under a name, and for a country's second level", async () => {
    const asked: string[] = [];
    const dns = dnsWith({ "bakery.co.uk": { ns: CLOUDFLARE } }, asked);
    expect((await zoneOf(dns, "shop.bakery.co.uk"))?.apex).toBe("bakery.co.uk");
    expect(asked).toEqual(["ns shop.bakery.co.uk", "ns bakery.co.uk", "cname bakery.co.uk"]);
  });

  test("isn't a name that's an alias of another domain, which answers with that one's nameservers", async () => {
    // As the real DNS answers: asked for the nameservers of www.github.com, an alias of
    // github.com, it gives github.com's.
    const dns = dnsWith({
      "shop.risebakery.com": { cname: ["otherbakery.net"], ns: CLOUDFLARE },
      "risebakery.com": { ns: GODADDY },
    });
    expect(await zoneOf(dns, "shop.risebakery.com")).toEqual({
      apex: "risebakery.com",
      nameservers: GODADDY,
    });
    // So it's a name under the domain, with no other name to lead to it.
    const zone = { apex: "risebakery.com", nameservers: GODADDY };
    expect(adviceFor("shop.risebakery.com", zone, "railway")).toMatchObject({
      main: "shop.risebakery.com",
      also: null,
      bareRefused: false,
    });
  });

  test("isn't the registry, for a name nobody has bought", async () => {
    const asked: string[] = [];
    // The registry's nameservers answer for co.uk and for com, and they're nobody's settings.
    const dns = dnsWith(
      { "co.uk": { ns: ["nsa.nic.uk"] }, com: { ns: ["a.gtld-servers.net"] } },
      asked,
    );
    expect(await zoneOf(dns, "www.nosuchbakery.co.uk")).toBeNull();
    expect(await zoneOf(dns, "nosuchbakery.com")).toBeNull();
    expect(asked).toEqual(["ns nosuchbakery.co.uk", "ns nosuchbakery.com"]);
  });

  test("names the company only when every nameserver is that company's", () => {
    expect(companyOf(GODADDY)?.name).toBe("GoDaddy");
    expect(companyOf(CLOUDFLARE)?.name).toBe("Cloudflare");
    expect(companyOf(["dns1.registrar-servers.com", "dns2.registrar-servers.com"])?.name).toBe(
      "Namecheap",
    );
    expect(companyOf([GODADDY[0] as string, "ns1.somewhere-else.net"])).toBeNull();
    expect(companyOf(["ns1.fakedomaincontrol.com.evil.example"])).toBeNull();
    expect(companyOf([])).toBeNull();
    // NS1's are Netlify's, some of Squarespace's and its own customers', so they name nobody.
    expect(companyOf(["dns1.p06.nsone.net", "dns2.p06.nsone.net"])).toBeNull();
  });

  // Nameservers as each company's own pages give them, or as its own domain has them.
  test.each([
    ["Cloudflare", true, ["gabe.ns.cloudflare.com", "sima.ns.cloudflare.com"]],
    ["Namecheap", true, ["dns1.registrar-servers.com", "dns2.registrar-servers.com"]],
    ["Namecheap", true, ["pdns1.registrar-servers.com", "pdns2.registrar-servers.com"]],
    ["Namecheap", true, ["freedns1.registrar-servers.com", "freedns5.registrar-servers.com"]],
    ["DNSimple", true, ["ns1.dnsimple-edge.com", "ns2.dnsimple-edge.net", "ns3.dnsimple-edge.io"]],
    ["DNSimple", true, ["ns1.dnsimple.com", "ns4.dnsimple.com"]],
    ["GoDaddy", false, ["ns29.domaincontrol.com", "ns30.domaincontrol.com"]],
    ["Squarespace", false, ["ns01.squarespacedns.com", "ns04.squarespacedns.com"]],
    ["Squarespace", false, ["ns-cloud-b1.googledomains.com", "ns-cloud-b4.googledomains.com"]],
    ["Namecheap's hosting", false, ["dns1.namecheaphosting.com", "dns2.namecheaphosting.com"]],
    ["Porkbun", false, ["curitiba.ns.porkbun.com", "salvador.ns.porkbun.com"]],
    ["Vercel", false, ["ns1.vercel-dns.com", "ns2.vercel-dns.com"]],
    [
      "Amazon Route 53",
      false,
      [
        "ns-2048.awsdns-64.com",
        "ns-2049.awsdns-65.net",
        "ns-2050.awsdns-66.org",
        "ns-2051.awsdns-67.co.uk",
      ],
    ],
    ["DigitalOcean", false, ["ns1.digitalocean.com", "ns3.digitalocean.com"]],
    ["Hover", false, ["ns1.hover.com", "ns2.hover.com"]],
    ["IONOS", false, ["ns1016.ui-dns.de", "ns1016.ui-dns.biz", "ns1016.ui-dns.org"]],
    ["Wix", false, ["ns14.wixdns.net", "ns15.wixdns.net"]],
    ["Hostinger", false, ["ns1.dns-parking.com", "ns2.dns-parking.com"]],
    ["Name.com", false, ["ns1dns.name.com", "ns2nsy.name.com"]],
    ["Gandi", false, ["ns-154-a.gandi.net", "a.dns.gandi.net"]],
    ["OVHcloud", false, ["dns104.ovh.net", "ns104.ovh.net"]],
    ["Bluehost", false, ["ns1.bluehost.com", "ns2.bluehost.com"]],
    ["Dynadot", false, ["ns1.dyna-ns.net", "ns2.dyna-ns.net"]],
    ["NameSilo", false, ["ns1.dnsowl.com", "ns3.dnsowl.com"]],
    ["Hetzner", false, ["hydrogen.ns.hetzner.com", "helium.ns.hetzner.de"]],
    ["Hetzner", false, ["ns1.first-ns.de", "robotns2.second-ns.de", "robotns3.second-ns.com"]],
    ["Azure DNS", false, ["ns1-37.azure-dns.com", "ns2-37.azure-dns.net", "ns4-37.azure-dns.info"]],
    ["Network Solutions", false, ["ns51.worldnic.com", "ns52.worldnic.com"]],
    ["DreamHost", false, ["ns1.dreamhost.com", "ns3.dreamhost.com"]],
  ])(
    "%s is told by its nameservers, and whether it can point a bare name is %s",
    (name, bare, servers) => {
      const company = companyOf(servers);
      expect(company?.name).toBe(name);
      expect(company?.pointsBareName).toBe(bare);
    },
  );

  test("has each company once, and the admin's own words only for companies it knows", () => {
    const ids = DNS_COMPANIES.map((company) => company.id);
    expect(new Set(ids).size).toBe(ids.length);
    const words = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "..", "..", "admin", "src", "messages", "en.json"),
        "utf8",
      ),
    ) as Record<string, string>;
    const about = Object.keys(words)
      .map((key) => key.match(/^domain\.(where|forward)\.(.+)$/)?.[2])
      .filter((id): id is string => id !== undefined && id !== "other");
    expect(about.length).toBeGreaterThan(5);
    for (const id of about) expect(ids, id).toContain(id);
    // Whoever can't point a bare name has to say how it's forwarded, or use the general words.
    expect(words["domain.forward.other"]).toBeTruthy();
    expect(words["domain.where.other"]).toBeTruthy();
  });
});

describe("which address to use", () => {
  const zone = (nameservers: string[]) => ({ apex: "risebakery.com", nameservers });

  test("on Railway, the one with www where the company can't point the bare name", () => {
    expect(adviceFor("risebakery.com", zone(GODADDY), "railway")).toMatchObject({
      company: { id: "godaddy", name: "GoDaddy" },
      main: "www.risebakery.com",
      also: "risebakery.com",
      alsoBy: "forward",
      bareRefused: true,
    });
    // A company Tend doesn't know is taken to be one that can't.
    expect(adviceFor("risebakery.com", zone(["ns1.example.net"]), "railway")).toMatchObject({
      company: null,
      main: "www.risebakery.com",
      alsoBy: "forward",
      bareRefused: true,
    });
  });

  test("on Railway, the bare name where the company can point it, if that's what was typed", () => {
    expect(adviceFor("risebakery.com", zone(CLOUDFLARE), "railway")).toMatchObject({
      main: "risebakery.com",
      also: "www.risebakery.com",
      alsoBy: "record",
      bareRefused: false,
    });
    expect(adviceFor("www.risebakery.com", zone(CLOUDFLARE), "railway")).toMatchObject({
      main: "www.risebakery.com",
      also: "risebakery.com",
      alsoBy: "record",
      bareRefused: false,
    });
  });

  test("anywhere a name is pointed at an IP address, whichever was typed", () => {
    expect(adviceFor("risebakery.com", zone(GODADDY), "render")).toMatchObject({
      main: "risebakery.com",
      also: "www.risebakery.com",
      alsoBy: "host",
    });
    expect(adviceFor("risebakery.com", zone(GODADDY), "docker")).toMatchObject({
      main: "risebakery.com",
      alsoBy: "record",
    });
    expect(adviceFor("www.risebakery.com", zone(GODADDY), "fly")).toMatchObject({
      main: "www.risebakery.com",
      also: "risebakery.com",
      alsoBy: "record",
    });
  });

  test("a name under the domain by itself, with nothing else to lead to it", () => {
    expect(adviceFor("shop.risebakery.com", zone(GODADDY), "railway")).toMatchObject({
      main: "shop.risebakery.com",
      also: null,
      alsoBy: null,
      bareRefused: false,
    });
  });
});

describe("what says a name leads here", () => {
  test("is answered for a minute, and never for a path that wasn't made here", () => {
    const clock = { time: 1_000 };
    const proofs = createProofs(() => clock.time);
    const { path, answer } = proofs.issue();
    const nonce = path.split("/").at(-1) as string;
    expect(path.startsWith(`${PROOF_PATH}/`)).toBe(true);
    expect(proofs.answerAt(nonce)).toBe(answer);
    expect(proofs.answerAt("made-up")).toBeUndefined();
    expect(proofs.issue().answer).not.toBe(answer);
    clock.time += 61_000;
    expect(proofs.answerAt(nonce)).toBeUndefined();
  });

  test("is asked for by name, and a long page from something else is still an answer", async () => {
    // As github.com answers for a path it doesn't have: a page of more than 64 kB.
    const page = `<h1>An older site</h1>${"x".repeat(200_000)}`;
    let asker: string | undefined;
    const server = createServer((request, response) => {
      asker = request.headers["user-agent"];
      response.writeHead(404).end(page);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const { port } = server.address() as AddressInfo;
      const reply = await guardedGet(`http://127.0.0.1:${port}${PROOF_PATH}/abc`, {
        ...HOW_TO_ASK,
        isAllowed: (address) => address === "127.0.0.1",
      });
      expect(reply.status).toBe(404);
      expect(reply.body.length).toBe(HOW_TO_ASK.maxBytes);
      // Some protections in front of a site challenge a request that doesn't say who's asking.
      expect(asker).toBe("Tend");
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe("Check now", () => {
  const main = "www.risebakery.com";
  const also = "risebakery.com";
  const toRailway = { [main]: { cname: ["g05ns7.up.railway.app."] } };

  async function check(
    records: Records,
    at: (proofs: Proofs) => Record<string, At>,
    platform = "railway",
  ) {
    const proofs = createProofs();
    return checkDomain({
      main,
      also,
      platform: platform as "railway",
      dns: dnsWith(records),
      fetch: internet(proofs, at(proofs)),
      proofs,
    });
  }
  const said = (result: { lines: { id: string; kind: string }[] }) =>
    result.lines.map(({ id, kind }) => `${id}: ${kind}`);
  /** As Node says it when what answers has a certificate for another name. */
  const wrongCertificate = () =>
    Object.assign(new Error("Hostname/IP does not match certificate's altnames"), {
      code: "ERR_TLS_CERT_ALTNAME_INVALID",
    });

  test("has words in the admin for everything it can say, and no words left over", () => {
    const words = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "..", "..", "admin", "src", "messages", "en.json"),
        "utf8",
      ),
    ) as Record<string, string>;
    const worded = Object.keys(words)
      .filter((key) => key.startsWith("domain.check."))
      .map((key) => key.slice("domain.check.".length));
    expect(worded.sort()).toEqual([...CHECK_LINES].sort());
  });

  test("says it works when this site answers at the name, and the other name leads to it", async () => {
    const result = await check(toRailway, () => ({
      [`https://${main}`]: "here",
      [`http://${also}`]: { leadsTo: `https://${main}/` },
    }));
    expect(result.ready).toBe(true);
    expect(said(result)).toEqual(["opens: done", "alsoLeads: done"]);
    expect(result.lines[0]?.values).toEqual({ name: main });
    expect(result.lines[1]?.values).toEqual({ name: also, main });
  });

  test("says nothing is there yet, for a name with no records", async () => {
    const result = await check({}, () => ({}));
    expect(result.ready).toBe(false);
    expect(said(result)).toEqual(["nothing: todo", "alsoNothing: todo"]);
  });

  test("says where a name points, when that isn't at the host", async () => {
    const result = await check({ [main]: { cname: ["parkingpage.namecheap.com"] } }, () => ({
      [`https://${main}`]: { status: 200 },
    }));
    expect(said(result)[0]).toBe("elsewhere: todo");
    expect(result.lines[0]?.values).toEqual({ name: main, target: "parkingpage.namecheap.com" });
  });

  test("says Railway doesn't know the name, when its record is right and Railway answers 404", async () => {
    const result = await check(toRailway, () => ({ [`https://${main}`]: { status: 404 } }));
    expect(result.ready).toBe(false);
    expect(said(result).slice(0, 2)).toEqual(["pointsAtHost: done", "hostDoesntKnow: todo"]);

    // The same when it's only without https that Railway answers, with no certificate yet.
    const plainly = await check(toRailway, () => ({
      [`https://${main}`]: wrongCertificate(),
      [`http://${main}`]: { status: 404 },
    }));
    expect(said(plainly).slice(0, 2)).toEqual(["pointsAtHost: done", "hostDoesntKnow: todo"]);
  });

  test("doesn't say it's Railway answering, or that a record is right, when only an IP address says where a name points", async () => {
    // An IP address could be Railway's, for a bare name, or an older site's that's still there.
    const byAddress = { [main]: { a: ["203.0.113.9"] } };
    // A 404 is said both ways, since a bare name pointed at Railway never shows a CNAME: what's
    // missing if the record is Railway's, and what to take out if it's an older one.
    const notFound = await check(byAddress, () => ({ [`https://${main}`]: { status: 404 } }));
    expect(said(notFound)[0]).toBe("hostMayNotKnow: todo");
    expect(notFound.lines[0]?.values).toEqual({ name: main });
    const plainly = await check(byAddress, () => ({
      [`https://${main}`]: wrongCertificate(),
      [`http://${main}`]: { status: 404 },
    }));
    expect(said(plainly)[0]).toBe("hostMayNotKnow: todo");
    // Not a 404 from somewhere the name was sent on to.
    const sentOn = await check(byAddress, () => ({
      [`https://${main}`]: { status: 404, leadsTo: "https://elsewhere.example/gone" },
    }));
    expect(said(sentOn)[0]).toBe("somethingElse: todo");

    const noCertificate = await check(byAddress, () => ({
      [`https://${main}`]: wrongCertificate(),
    }));
    expect(said(noCertificate)[0]).toBe("notSecure: wait");
    expect(noCertificate.ready).toBe(false);
  });

  test("doesn't need the DNS once the name leads here, and doesn't guess when it does and can't ask", async () => {
    const unreachable = async (): Promise<string[]> => {
      throw new DnsUnreachable("ETIMEOUT");
    };
    const down: Dns = { ns: unreachable, cname: unreachable, a: unreachable, aaaa: unreachable };
    const proofs = createProofs();
    const input = { main, also: null, platform: "railway" as const, dns: down, proofs };
    const there = await checkDomain({
      ...input,
      fetch: internet(proofs, { [`https://${main}`]: "here" }),
    });
    expect(there).toEqual({
      ready: true,
      lines: [{ id: "opens", kind: "done", values: { name: main } }],
    });
    await expect(checkDomain({ ...input, fetch: internet(proofs, {}) })).rejects.toBeInstanceOf(
      DnsUnreachable,
    );
  });

  test("asks over https and without it at the same time, so nobody waits for one after the other", async () => {
    const proofs = createProofs();
    const began: string[] = [];
    let letGo: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    const slow: Fetch = async (url) => {
      began.push(new URL(url).protocol);
      await held;
      throw notThere();
    };
    const checking = checkDomain({
      main,
      also: null,
      platform: "railway",
      dns: dnsWith(toRailway),
      fetch: slow,
      proofs,
    });
    await Promise.resolve();
    expect(began.sort()).toEqual(["http:", "https:"]);
    letGo();
    expect((await checking).ready).toBe(false);
  });

  test("doesn't take a 404 from somewhere the name was sent on to for Railway's", async () => {
    const result = await check(toRailway, () => ({
      [`https://${main}`]: { status: 404, leadsTo: "https://elsewhere.example/gone" },
    }));
    expect(said(result).slice(0, 2)).toEqual(["pointsAtHost: done", "somethingElse: todo"]);
  });

  test("says the certificate isn't there yet, for a name that's right but not secure", async () => {
    const result = await check(toRailway, () => ({ [`https://${main}`]: wrongCertificate() }));
    expect(said(result).slice(0, 2)).toEqual(["pointsAtHost: done", "notSecureYet: wait"]);

    // Or one that this site already answers at, plainly, while https is still refused.
    const reset = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    const plain = await check({ [main]: { a: ["203.0.113.9"] } }, () => ({
      [`https://${main}`]: reset,
      [`http://${main}`]: "here",
    }));
    expect(said(plain)[0]).toBe("notSecureYet: wait");
    expect(plain.ready).toBe(false);
  });

  test("says something else answers, when it isn't this site", async () => {
    const result = await check({ [main]: { a: ["203.0.113.9"] } }, () => ({
      [`https://${main}`]: { status: 200, body: "<h1>Coming soon</h1>" },
    }));
    expect(said(result)[0]).toBe("somethingElse: todo");
    // A 404 is only Railway's way of saying so on Railway.
    const elsewhere = await check(
      { [main]: { a: ["203.0.113.9"] } },
      () => ({ [`https://${main}`]: { status: 404 } }),
      "docker",
    );
    expect(said(elsewhere)[0]).toBe("somethingElse: todo");
  });

  test("says to wait, when a name has its record and nothing answers yet", async () => {
    const result = await check(toRailway, () => ({
      [`https://${main}`]: new Error("it took longer than 8 s"),
    }));
    expect(said(result).slice(0, 2)).toEqual(["pointsAtHost: done", "noAnswer: wait"]);
  });

  test("isn't taken in by an answer from somewhere the name was sent on to", async () => {
    const proofs = createProofs();
    const echo: Fetch = async (url) => {
      const answer = proofs.answerAt(new URL(url).pathname.split("/").at(-1) ?? "") ?? "";
      // The right words, but from another address than the one that was asked.
      return {
        status: 200,
        url: url.replace(main, "elsewhere.example"),
        body: Buffer.from(answer),
      };
    };
    const result = await checkDomain({
      main,
      also: null,
      platform: "railway",
      dns: dnsWith(toRailway),
      fetch: echo,
      proofs,
    });
    expect(result.ready).toBe(false);
  });

  test("counts the other name as done when this site answers at it too, without saying it leads to the first yet", async () => {
    const both = await check(toRailway, () => ({
      [`https://${main}`]: "here",
      [`http://${also}`]: "here",
    }));
    expect(said(both)).toEqual(["opens: done", "alsoHere: done"]);
    const parked = await check(toRailway, () => ({
      [`https://${main}`]: "here",
      [`http://${also}`]: { status: 200 },
    }));
    expect(said(parked)).toEqual(["opens: done", "alsoElsewhere: todo"]);
    // The site has its address either way.
    expect(parked.ready).toBe(true);
  });
});

/** A site on Railway, with a DNS and an internet the test can change as it goes. */
async function onRailway() {
  const records: Records = {};
  const at: Record<string, At> = {};
  const holder: { made?: MadeApp } = {};
  const fetch: Fetch = async (url) => {
    const { origin } = new URL(url);
    const found = at[origin];
    if (found === undefined) throw notThere();
    if (found instanceof Error) throw found;
    if (found === "here") {
      // Asked of the site itself, as a request to that name would be.
      const reply = await (holder.made as MadeApp).app.request(url);
      return { status: reply.status, url, body: Buffer.from(await reply.arrayBuffer()) };
    }
    return {
      status: found.status ?? 200,
      url: found.leadsTo ?? url,
      body: Buffer.from(found.body ?? "<html>A parking page</html>"),
    };
  };
  const made = await makeApp({
    platform: "railway",
    platformUrl: "https://rise-production.up.railway.app",
    dns: dnsWith(records),
    domainFetch: fetch,
  });
  holder.made = made;
  return { made, records, at, owner: await setUp(made) };
}

describe("connecting a domain, from the admin", () => {
  test("goes from a typed name to the site's address, and the old ones lead to it", async () => {
    const { made, records, at, owner } = await onRailway();
    expect((await (await owner.get("/api/admin/domain")).json()).domain).toBeNull();

    records["risebakery.com"] = { ns: GODADDY };
    const looked = await owner.post("/api/admin/domain/lookup", { domain: " RiseBakery.com " });
    expect(looked.status).toBe(200);
    const found = await looked.json();
    expect(found.domain).toMatchObject({
      apex: "risebakery.com",
      company: { id: "godaddy", name: "GoDaddy" },
      main: "www.risebakery.com",
      also: "risebakery.com",
      alsoBy: "forward",
      bareRefused: true,
      shown: { apex: "risebakery.com", main: "www.risebakery.com", also: "risebakery.com" },
    });
    expect(found.host).toEqual({ platform: "railway" });
    expect(found.address).toEqual({
      url: "https://rise-production.up.railway.app",
      source: "platform",
    });
    // It's still there for whoever comes back once the records show.
    expect((await (await owner.get("/api/admin/domain")).json()).domain.main).toBe(
      "www.risebakery.com",
    );

    // Nothing is added yet: Check now says so, and the address can't be used.
    const early = await (await owner.post("/api/admin/domain/check")).json();
    expect(early.ready).toBe(false);
    expect(early.lines.map((line: { id: string }) => line.id)).toEqual(["nothing", "alsoNothing"]);
    const tooSoon = await owner.post("/api/admin/domain/use");
    expect(tooSoon.status).toBe(409);
    expect((await tooSoon.json()).error.code).toBe("domain_not_ready");
    expect((await (await owner.get("/api/auth/me")).json()).site.addressFrom).toBe("platform");

    // The records are added, Railway knows the name, and the bare name is forwarded.
    records["www.risebakery.com"] = { cname: ["g05ns7.up.railway.app"] };
    at["https://www.risebakery.com"] = "here";
    at["http://risebakery.com"] = { leadsTo: "https://www.risebakery.com/" };
    const ready = await (await owner.post("/api/admin/domain/check")).json();
    expect(ready.ready).toBe(true);
    expect(ready.lines.map((line: { id: string }) => line.id)).toEqual(["opens", "alsoLeads"]);

    const used = await owner.post("/api/admin/domain/use");
    expect(used.status).toBe(200);
    expect(await used.json()).toEqual({ address: "https://www.risebakery.com" });
    const me = await (await owner.get("/api/auth/me")).json();
    expect(me.site.address).toBe("https://www.risebakery.com");
    expect(me.site.addressFrom).toBe("confirmed");
    await made.settled();

    // Pages asked for at the host's address, or at the other name, are at the new one now.
    const fromHost = await made.app.request("https://rise-production.up.railway.app/contact?x=1");
    expect(fromHost.status).toBe(301);
    expect(fromHost.headers.get("location")).toBe("https://www.risebakery.com/contact?x=1");
    const fromBare = await made.app.request("http://risebakery.com/");
    expect(fromBare.status).toBe(301);
    expect(fromBare.headers.get("location")).toBe("https://www.risebakery.com/");
    const atHome = await made.app.request("https://www.risebakery.com/");
    expect(atHome.status).toBe(200);
    expect(await atHome.text()).toContain(
      '<link rel="canonical" href="https://www.risebakery.com/">',
    );
    // A name that was never the site's is answered, not sent on: anyone can send any Host.
    expect((await made.app.request("http://made-up.example/")).status).toBe(200);
    // Nor is what a page that's already open asks for. The admin, still open at the host's
    // address, shows the site's pictures and previews its pages from there, and is allowed
    // to load nothing from any other address.
    const oldHome = "https://rise-production.up.railway.app/";
    for (const wantedFor of ["image", "style", "font", "script", "iframe", "empty"]) {
      const part = await made.app.request(oldHome, { headers: { "sec-fetch-dest": wantedFor } });
      expect(part.status, wantedFor).toBe(200);
    }
    const asAPage = await made.app.request(oldHome, { headers: { "sec-fetch-dest": "document" } });
    expect(asAPage.status).toBe(301);
    // So nothing that keeps answers gives a picture the answer a page got.
    expect(asAPage.headers.get("vary")).toBe("Sec-Fetch-Dest");
    // The admin and the API answer wherever they're asked, so nobody is shut out.
    expect((await made.app.request("https://rise-production.up.railway.app/healthz")).status).toBe(
      200,
    );
    expect(
      (await made.app.request("https://rise-production.up.railway.app/api/auth/me")).status,
    ).toBe(401);
    expect((await made.app.request("https://rise-production.up.railway.app/admin")).status).toBe(
      302,
    );

    // Starting again with another name leaves the address alone, and the domain it's at:
    // the field is empty for the next name, and the bare name still leads to the site.
    const cleared = await owner.delete("/api/admin/domain");
    expect((await cleared.json()).domain).toBeNull();
    expect((await (await owner.get("/api/auth/me")).json()).site.address).toBe(
      "https://www.risebakery.com",
    );
    await made.settled();
    expect((await made.app.request("http://risebakery.com/")).status).toBe(301);
    expect((await (await owner.get("/api/admin/domain")).json()).domain.main).toBe(
      "www.risebakery.com",
    );
  });

  test("a domain that's only been looked up isn't the site's yet, and neither of its names is sent on", async () => {
    const { made, records, at, owner } = await onRailway();
    // The site has a domain of its own already.
    records["risebakery.com"] = { ns: GODADDY };
    at["https://www.risebakery.com"] = "here";
    await owner.post("/api/admin/domain/lookup", { domain: "risebakery.com" });
    expect((await owner.post("/api/admin/domain/use")).status).toBe(200);
    await made.settled();
    // Pages have been asked for, so which name leads where is something the site remembers.
    expect((await made.app.request("http://risebakery.com/")).status).toBe(301);

    // Another name is looked up, to move to. The site's address is still the old one, and a
    // 301 from the new name to that would stay in browsers long after the move.
    records["newbakery.com"] = { ns: CLOUDFLARE };
    const looked = await owner.post("/api/admin/domain/lookup", { domain: "newbakery.com" });
    expect((await looked.json()).domain).toMatchObject({
      main: "newbakery.com",
      also: "www.newbakery.com",
    });
    await made.settled();
    for (const name of ["newbakery.com", "www.newbakery.com"]) {
      expect((await made.app.request(`http://${name}/`)).status, name).toBe(200);
    }
    // The address the host gave still leads to the site's.
    const fromHost = await made.app.request("https://rise-production.up.railway.app/");
    expect(fromHost.headers.get("location")).toBe("https://www.risebakery.com/");

    // Leaving it there forgets it, since it was never the site's.
    await owner.delete("/api/admin/domain");
    expect((await (await owner.get("/api/admin/domain")).json()).domain).toBeNull();

    // Looked up again and used, its other name leads to it.
    await owner.post("/api/admin/domain/lookup", { domain: "newbakery.com" });
    at["https://newbakery.com"] = "here";
    expect((await owner.post("/api/admin/domain/use")).status).toBe(200);
    await made.settled();
    const fromWww = await made.app.request("http://www.newbakery.com/menu?day=1");
    expect(fromWww.status).toBe(301);
    expect(fromWww.headers.get("location")).toBe("https://newbakery.com/menu?day=1");
  });

  test("an address set where Tend runs is led to by a domain's other name only the way the steps said", async () => {
    const records: Records = { "risebakery.com": { ns: GODADDY } };
    const nothing: Fetch = async () => {
      throw notThere();
    };
    // Set to the address the steps advise: the bare name leads to it.
    const advised = await makeApp({
      platform: "railway",
      publicUrl: "https://www.risebakery.com",
      dns: dnsWith(records),
      domainFetch: nothing,
    });
    const owner = await setUp(advised);
    expect((await advised.app.request("http://risebakery.com/")).status).toBe(200);
    await owner.post("/api/admin/domain/lookup", { domain: "risebakery.com" });
    await advised.settled();
    const fromBare = await advised.app.request("http://risebakery.com/menu");
    expect(fromBare.status).toBe(301);
    expect(fromBare.headers.get("location")).toBe("https://www.risebakery.com/menu");

    // Set to the bare name, which the steps had forwarded to www at the domain's company:
    // sending www back from here would take a visitor round in a circle.
    const other = await makeApp({
      platform: "railway",
      publicUrl: "https://risebakery.com",
      dns: dnsWith(records),
      domainFetch: nothing,
    });
    await (await setUp(other)).post("/api/admin/domain/lookup", { domain: "risebakery.com" });
    await other.settled();
    expect((await other.app.request("http://www.risebakery.com/")).status).toBe(200);
  });

  test("the host's address leads nowhere else until an address is chosen", async () => {
    const { made } = await onRailway();
    const page = await made.app.request("https://rise-production.up.railway.app/");
    expect(page.status).toBe(200);
  });

  test("says what's wrong with a name, under the field it was typed in", async () => {
    const { owner, records } = await onRailway();
    for (const [domain, status, code] of [
      ["rise bakery", 400, "domain_not_a_name"],
      ["rise-production.up.railway.app", 400, "domain_from_a_host"],
      ["nosuchbakery.com", 404, "domain_not_found"],
    ] as const) {
      const reply = await owner.post("/api/admin/domain/lookup", { domain });
      expect(reply.status, domain).toBe(status);
      const { error } = await reply.json();
      expect(error.code, domain).toBe(code);
      expect(error.field, domain).toBe("domain");
    }
    // Nothing was kept from a name that didn't work out.
    expect((await (await owner.get("/api/admin/domain")).json()).domain).toBeNull();
    records["bäckerei.de".normalize()] = {};
    records["xn--bckerei-5wa.de"] = { ns: CLOUDFLARE };
    const other = await (
      await owner.post("/api/admin/domain/lookup", { domain: "Bäckerei.de" })
    ).json();
    expect(other.domain.main).toBe("xn--bckerei-5wa.de");
    expect(other.domain.shown).toEqual({
      apex: "bäckerei.de",
      main: "bäckerei.de",
      also: "www.bäckerei.de",
    });
  });

  test("says so when the DNS can't be asked, rather than that the name isn't there", async () => {
    const down: Dns = {
      ns: async () => {
        throw new DnsUnreachable("ETIMEOUT");
      },
      cname: async () => [],
      a: async () => [],
      aaaa: async () => [],
    };
    const made = await makeApp({
      platform: "railway",
      dns: down,
      domainFetch: async () => {
        throw notThere();
      },
    });
    const owner = await setUp(made);
    const reply = await owner.post("/api/admin/domain/lookup", { domain: "risebakery.com" });
    expect(reply.status).toBe(503);
    expect((await reply.json()).error.code).toBe("dns_unreachable");
  });

  test("leaves an address that's set where Tend runs as it is", async () => {
    const records: Records = { "risebakery.com": { ns: CLOUDFLARE } };
    const holder: { made?: MadeApp } = {};
    const made = await makeApp({
      platform: "docker",
      publicUrl: "https://shop.example",
      dns: dnsWith(records),
      domainFetch: async (url) => {
        const reply = await (holder.made as MadeApp).app.request(url);
        return { status: reply.status, url, body: Buffer.from(await reply.arrayBuffer()) };
      },
    });
    holder.made = made;
    const owner = await setUp(made);
    await owner.post("/api/admin/domain/lookup", { domain: "risebakery.com" });
    const reply = await owner.post("/api/admin/domain/use");
    expect(reply.status).toBe(409);
    expect((await reply.json()).error.code).toBe("address_set");
  });

  test("is for Admins, and what says a name leads here is for anyone who has its path", async () => {
    const { made } = await onRailway();
    const { client: editor } = await signedInAs(made, "editor");
    for (const reply of [
      await editor.get("/api/admin/domain"),
      await editor.post("/api/admin/domain/lookup", { domain: "risebakery.com" }),
      await editor.post("/api/admin/domain/check"),
      await editor.post("/api/admin/domain/use"),
      await editor.delete("/api/admin/domain"),
    ]) {
      expect(reply.status).toBe(403);
    }
    const stranger = browser(made.app);
    const made_up = await stranger.get(`${PROOF_PATH}/${"0".repeat(48)}`);
    expect(made_up.status).toBe(404);
    expect(made_up.headers.get("cache-control")).toBe("no-store");
  });
});
