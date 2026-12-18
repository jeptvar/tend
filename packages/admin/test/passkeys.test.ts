import { describe, expect, test } from "vitest";
import {
  creationOptions,
  deviceRefusal,
  fromBase64url,
  requestOptions,
  toBase64url,
} from "../src/lib/passkeys.ts";

// The browser's side of passkeys: what Tend sends, turned into what the browser takes, and
// what the device says, in words.

describe("passkeys, in the browser", () => {
  test("bytes go to base64url and back, whatever they are and however many", () => {
    const every = Uint8Array.from({ length: 256 }, (_, at) => at);
    for (let length = 0; length <= 6; length++) {
      const some = every.slice(250 - length, 250);
      expect(fromBase64url(toBase64url(some.buffer))).toEqual(some);
    }
    expect(fromBase64url(toBase64url(every.buffer))).toEqual(every);
    expect(toBase64url(Uint8Array.of(0xfb, 0xff).buffer)).toBe("-_8");
    expect([...fromBase64url("-_8")]).toEqual([0xfb, 0xff]);
  });

  test("what Tend sends becomes what the browser takes", () => {
    const made = creationOptions({
      rp: { id: "rise.example", name: "Rise Bakery" },
      user: { id: "dXNlcg", name: "tom@example.com", displayName: "Tom" },
      challenge: "AAEC",
      pubKeyCredParams: [{ alg: -7, type: "public-key" }],
      excludeCredentials: [{ id: "AwQF", type: "public-key", transports: ["internal"] }],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    expect([...(made.challenge as Uint8Array)]).toEqual([0, 1, 2]);
    expect(new TextDecoder().decode(made.user.id as Uint8Array)).toBe("user");
    expect(made.user.name).toBe("tom@example.com");
    const excluded = made.excludeCredentials ?? [];
    expect(excluded.map((each) => [each.type, each.transports])).toEqual([
      ["public-key", ["internal"]],
    ]);
    expect(excluded.map((each) => [...(each.id as Uint8Array)])).toEqual([[3, 4, 5]]);

    const asked = requestOptions({ challenge: "AAEC", rpId: "rise.example" });
    expect([...(asked.challenge as Uint8Array)]).toEqual([0, 1, 2]);
    expect(asked.allowCredentials).toEqual([]);
    expect(asked.rpId).toBe("rise.example");
  });

  test("what the device said, in words, and nothing for what Tend said", () => {
    expect(deviceRefusal(new DOMException("", "NotAllowedError"))).toBe("cancelled");
    expect(deviceRefusal(new DOMException("", "AbortError"))).toBe("cancelled");
    expect(deviceRefusal(new DOMException("", "InvalidStateError"))).toBe("already");
    expect(deviceRefusal(new DOMException("", "SecurityError"))).toBe("failed");
    expect(deviceRefusal(new Error("Can't reach Tend."))).toBeNull();
  });
});
