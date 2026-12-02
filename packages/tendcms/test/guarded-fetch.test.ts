import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { FetchError, guardedGet, isPublicAddress } from "../src/guarded-fetch.ts";

// PLAN.md §12's SSRF guard: whatever Tend fetches can't be made to reach the server's own
// network instead, by its address, by a name that leads there, or by a redirect.

describe("which addresses are on the public internet", () => {
  test.each([
    "93.184.215.14",
    "8.8.8.8",
    "2606:4700:4700::1111",
    "2a00:1450:4001::200e",
    "[2606:4700::1]",
    // IPv4 written as IPv6, and NAT64 and 6to4, are as public as the IPv4 address in them.
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2002:808:808::1",
  ])("%s is", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  test.each([
    "127.0.0.1",
    "127.255.255.254",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.100.100.200",
    "0.0.0.0",
    "192.0.2.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "::127.0.0.1",
    "fe80::1",
    "fe80::1%eth0",
    "fc00::1",
    "fd00:ec2::254",
    "ff02::1",
    "64:ff9b::a00:1",
    "64:ff9b:1::1",
    "2002:a00:1::",
    "2001::1",
    "2001:db8::1",
    "3fff::1",
    "localhost",
    "",
  ])("%s isn't", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** A server on this computer, and how many requests reached it. */
async function serve(
  handler: RequestListener,
  host = "127.0.0.1",
): Promise<{ port: number; asked: () => number }> {
  let asked = 0;
  const server = createServer((request, response) => {
    asked++;
    handler(request, response);
  });
  servers.push(server);
  server.listen(0, host);
  await once(server, "listening");
  return { port: (server.address() as AddressInfo).port, asked: () => asked };
}

/** As if 127.0.0.1 alone were on the internet, which the guard otherwise refuses. */
const onlyThisOne = (address: string) => address === "127.0.0.1";

describe("guardedGet", () => {
  test("never connects to an address that isn't public", async () => {
    const site = await serve((_, response) => response.end("secret"));
    await expect(guardedGet(`http://127.0.0.1:${site.port}/`)).rejects.toThrow(
      "127.0.0.1 isn't on the public internet",
    );
    await expect(guardedGet(`http://[::ffff:127.0.0.1]:${site.port}/`)).rejects.toThrow(FetchError);
    expect(site.asked()).toBe(0);
  });

  test("looks up where a name leads, and connects only to what it may", async () => {
    const site = await serve((_, response) => response.end("hello"));
    await expect(guardedGet(`http://localhost:${site.port}/`)).rejects.toThrow(
      /^localhost is at .+, which isn't on the public internet$/,
    );
    expect(site.asked()).toBe(0);
    const answer = await guardedGet(`http://localhost:${site.port}/`, { isAllowed: onlyThisOne });
    expect(answer).toMatchObject({ status: 200, url: `http://localhost:${site.port}/` });
    expect(answer.body.toString()).toBe("hello");
  });

  test("checks where each redirect goes", async () => {
    const elsewhere = await serve((_, response) => response.end("secret"), "::1");
    const site = await serve((request, response) => {
      if (request.url === "/") {
        response.writeHead(302, { location: "/next" }).end();
      } else {
        response.writeHead(301, { location: `http://[::1]:${elsewhere.port}/` }).end();
      }
    });
    await expect(
      guardedGet(`http://127.0.0.1:${site.port}/`, { isAllowed: onlyThisOne }),
    ).rejects.toThrow("::1 isn't on the public internet");
    expect(site.asked()).toBe(2);
    expect(elsewhere.asked()).toBe(0);
  });

  test("follows up to 5 redirects", async () => {
    const site = await serve((request, response) => {
      const hop = Number(request.url?.slice(1) || 0);
      if (hop < 5) response.writeHead(307, { location: `/${hop + 1}` }).end();
      else response.end(`after ${hop}`);
    });
    const answer = await guardedGet(`http://127.0.0.1:${site.port}/`, { isAllowed: onlyThisOne });
    expect(answer.body.toString()).toBe("after 5");
    const loop = await serve((_, response) => response.writeHead(302, { location: "/" }).end());
    await expect(
      guardedGet(`http://127.0.0.1:${loop.port}/`, { isAllowed: onlyThisOne }),
    ).rejects.toThrow("it redirected more than 5 times");
    expect(loop.asked()).toBe(6);
  });

  test("stops at its size, whether or not the answer says how big it is", async () => {
    const said = await serve((_, response) => response.end("x".repeat(2048)));
    await expect(
      guardedGet(`http://127.0.0.1:${said.port}/`, { isAllowed: onlyThisOne, maxBytes: 1024 }),
    ).rejects.toThrow("its answer is more than 1024 bytes");
    const unsaid = await serve((_, response) => {
      for (let i = 0; i < 4; i++) response.write("x".repeat(512));
      response.end();
    });
    await expect(
      guardedGet(`http://127.0.0.1:${unsaid.port}/`, { isAllowed: onlyThisOne, maxBytes: 1024 }),
    ).rejects.toThrow("its answer is more than 1024 bytes");
  });

  test("cuts a longer answer at its size for whoever only needs the start, and still says how it answered", async () => {
    const page = `<h1>Not here</h1>${"x".repeat(200_000)}`;
    const said = await serve((_, response) => response.writeHead(404).end(page));
    const unsaid = await serve((_, response) => {
      response.writeHead(404);
      for (let at = 0; at < page.length; at += 1000) response.write(page.slice(at, at + 1000));
      response.end();
    });
    for (const { port } of [said, unsaid]) {
      const answer = await guardedGet(`http://127.0.0.1:${port}/`, {
        isAllowed: onlyThisOne,
        maxBytes: 1024,
        startIsEnough: true,
      });
      expect(answer.status).toBe(404);
      expect(answer.body.toString()).toBe(page.slice(0, 1024));
    }
    // A shorter one is all there.
    const short = await serve((_, response) => response.end("a1b2c3"));
    const whole = await guardedGet(`http://127.0.0.1:${short.port}/`, {
      isAllowed: onlyThisOne,
      maxBytes: 1024,
      startIsEnough: true,
    });
    expect(whole.body.toString()).toBe("a1b2c3");
  });

  test("gives up after its time", async () => {
    const slow = await serve(() => {});
    await expect(
      guardedGet(`http://127.0.0.1:${slow.port}/`, { isAllowed: onlyThisOne, timeoutMs: 200 }),
    ).rejects.toThrow("it took longer than 0.2 s");
  });

  test("passes on any status, and fetches nothing but the web", async () => {
    const missing = await serve((_, response) => response.writeHead(404).end("gone"));
    const answer = await guardedGet(`http://127.0.0.1:${missing.port}/`, {
      isAllowed: onlyThisOne,
    });
    expect(answer.status).toBe(404);
    await expect(guardedGet("file:///etc/passwd")).rejects.toThrow(
      "file: addresses can't be fetched",
    );
    await expect(guardedGet("http://sam:secret@example.com/")).rejects.toThrow(
      "addresses with a name or password in them can't be fetched",
    );
  });
});
