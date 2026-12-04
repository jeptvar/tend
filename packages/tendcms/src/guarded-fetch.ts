import { type LookupAddress, type LookupOptions, lookup } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

// The SSRF guard (PLAN.md §12): what Tend fetches from elsewhere can't be made to reach the
// server's own network instead, by an address that names it, by a name that leads there, or
// by a redirect. The update check uses it, and embeds, webhooks and imports will.

/** PLAN.md §12's caps on each fetch. */
export const FETCH_TIMEOUT_MS = 10_000;
export const FETCH_MAX_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** IPv4 that isn't the public internet: this computer, its networks, and the reserved rest. */
const NOT_PUBLIC_V4: [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // shared by carrier-grade NAT, and some clouds' metadata
  ["127.0.0.0", 8], // this computer
  ["169.254.0.0", 16], // link-local, where most clouds' metadata is
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and broadcast
];

/** The parts of 2000::/3, IPv6's public range, that aren't public either. */
const NOT_PUBLIC_V6: [string, number][] = [
  ["2001::", 23], // protocol assignments, Teredo among them
  ["2001:db8::", 32], // documentation
  ["3fff::", 20], // documentation
];

const notPublicV4 = new BlockList();
for (const [network, prefix] of NOT_PUBLIC_V4) notPublicV4.addSubnet(network, prefix, "ipv4");
const notPublicV6 = new BlockList();
for (const [network, prefix] of NOT_PUBLIC_V6) notPublicV6.addSubnet(network, prefix, "ipv6");

/** An IPv6 address's eight 16-bit groups, or undefined if it isn't one. */
function groupsOf(address: string): number[] | undefined {
  if (isIP(address) !== 6) return undefined;
  // An IPv4 address at the end is the last two groups.
  const text = address.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    [(Number(a) << 8) | Number(b), (Number(c) << 8) | Number(d)]
      .map((group) => group.toString(16))
      .join(":"),
  );
  const [head = "", tail] = text.split("::");
  const left = head ? head.split(":") : [];
  if (tail === undefined) return left.map((group) => Number.parseInt(group, 16));
  const right = tail ? tail.split(":") : [];
  const zeros = Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...zeros, ...right].map((group) => Number.parseInt(group, 16));
}

function ipv4From(high: number, low: number): string {
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/** Whether an address is on the public internet, so that Tend may fetch from it. */
export function isPublicAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  if (isIP(bare) === 4) return !notPublicV4.check(bare, "ipv4");
  const groups = groupsOf(bare);
  if (!groups) return false;
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = groups;
  // An IPv4 address written as IPv6 is only as public as the IPv4 one.
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) {
    return isPublicAddress(ipv4From(g, h));
  }
  // NAT64's well-known prefix, which a server with only IPv6 reaches IPv4 through.
  if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) {
    return isPublicAddress(ipv4From(g, h));
  }
  // 6to4 carries an IPv4 address in its second and third groups.
  if (a === 0x2002) return isPublicAddress(ipv4From(b, c));
  // Outside 2000::/3 is this computer, its network, multicast and what's reserved.
  if ((a & 0xe000) !== 0x2000) return false;
  return !notPublicV6.check(bare, "ipv6");
}

/** Why a fetch was refused or failed, in words that can go in a log or Site Health. */
export class FetchError extends Error {}

export interface GuardedResponse {
  status: number;
  /** Where the answer came from, after any redirects. */
  url: string;
  body: Buffer;
}

export interface GuardOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /**
   * For whoever only needs the start of an answer: a longer one is cut at `maxBytes`, where
   * it would otherwise be refused, so that how it answered is still known.
   */
  startIsEnough?: boolean;
  headers?: Record<string, string>;
  /** Which addresses may be fetched from. Only tests have a reason to change it. */
  isAllowed?: (address: string) => boolean;
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * Looks a name up as usual, and passes on only the addresses that may be fetched from. The
 * connection is made to one of those, so a name can't lead somewhere else between the check
 * and the connection.
 */
function allowedLookup(isAllowed: (address: string) => boolean) {
  return (hostname: string, options: LookupOptions, callback: LookupCallback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) {
        callback(error, "");
        return;
      }
      const allowed = addresses.filter(({ address }) => isAllowed(address));
      const first = allowed[0];
      if (!first) {
        const at = addresses.map(({ address }) => address).join(", ");
        callback(new FetchError(`${hostname} is at ${at}, which isn't on the public internet`), "");
      } else if (options.all) {
        callback(null, allowed);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };
}

function send(url: URL, signal: AbortSignal, options: GuardOptions): Promise<IncomingMessage> {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new FetchError(`${url.protocol} addresses can't be fetched`);
  }
  if (url.username || url.password) {
    throw new FetchError("addresses with a name or password in them can't be fetched");
  }
  const isAllowed = options.isAllowed ?? isPublicAddress;
  // A lookup is skipped for an address that's already one.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isAllowed(host)) {
    throw new FetchError(`${host} isn't on the public internet`);
  }
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const sent = request(
      url,
      {
        method: "GET",
        headers: options.headers,
        lookup: allowedLookup(isAllowed),
        signal,
        // A connection of its own, so one made before can't skip the check.
        agent: false,
      },
      resolve,
    );
    sent.once("error", reject);
    sent.end();
  });
}

async function readBody(
  answer: IncomingMessage,
  maxBytes: number,
  startIsEnough: boolean,
): Promise<Buffer> {
  const tooBig = () => new FetchError(`its answer is more than ${maxBytes} bytes`);
  if (!startIsEnough && Number(answer.headers["content-length"]) > maxBytes) {
    answer.destroy();
    throw tooBig();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of answer as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) {
      answer.destroy();
      if (!startIsEnough) throw tooBig();
      chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
      break;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * A GET from somewhere on the public internet, following up to 5 redirects and checking each,
 * within PLAN.md §12's time and size. Any status is an answer; what's refused or fails throws.
 */
export async function guardedGet(
  url: string,
  options: GuardOptions = {},
): Promise<GuardedResponse> {
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  let current = new URL(url);
  try {
    for (let redirects = 0; ; redirects++) {
      const answer = await send(current, signal, options);
      const status = answer.statusCode ?? 0;
      const location = answer.headers.location;
      if (!REDIRECTS.has(status) || !location) {
        const body = await readBody(
          answer,
          options.maxBytes ?? FETCH_MAX_BYTES,
          options.startIsEnough ?? false,
        );
        return { status, url: current.href, body };
      }
      answer.destroy();
      if (redirects === MAX_REDIRECTS) {
        throw new FetchError(`it redirected more than ${MAX_REDIRECTS} times`);
      }
      current = new URL(location, current);
    }
  } catch (error) {
    if (signal.aborted) throw new FetchError(`it took longer than ${timeoutMs / 1000} s`);
    throw error;
  }
}
