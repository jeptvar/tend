import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";

// A passkey device made of code, for tests: it makes keys and answers WebAuthn's two questions
// the way a phone or a laptop does, with "none" attestation, ES256 keys and a counter. Its
// answers are the JSON a browser sends, so the server checks them as it would a real one's.

type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;

function head(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 0x100) return Buffer.from([(major << 5) | 24, length]);
  const bytes = Buffer.alloc(3);
  bytes[0] = (major << 5) | 25;
  bytes.writeUInt16BE(length, 1);
  return bytes;
}

/** Just enough CBOR for an attestation object and a COSE key. */
function cbor(value: Cbor): Buffer {
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") {
    const text = Buffer.from(value);
    return Buffer.concat([head(3, text.length), text]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  const parts: Buffer[] = [head(5, value.size)];
  for (const [key, item] of value) parts.push(cbor(key), cbor(item));
  return Buffer.concat(parts);
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest();
const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/** User present, user verified, attested credential data, and in sync (backup) bits. */
const PRESENT = 0x01;
const VERIFIED = 0x04;
const BACKUP_ELIGIBLE = 0x08;
const BACKED_UP = 0x10;
const ATTESTED = 0x40;

interface Kept {
  id: Buffer;
  rpId: string;
  userHandle: string;
  privateKey: KeyObject;
  counter: number;
  synced: boolean;
}

export interface CreationOptions {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string };
  excludeCredentials?: { id: string }[];
}

export interface RequestOptions {
  challenge: string;
  rpId?: string;
  allowCredentials?: { id: string }[];
}

export class SoftAuthenticator {
  readonly kept: Kept[] = [];

  /** Makes a passkey, as navigator.credentials.create() would, answered at `origin`. */
  create(
    options: CreationOptions,
    origin: string,
    choices: { synced?: boolean; counts?: boolean } = {},
  ): Record<string, unknown> {
    const rpId = options.rp.id ?? new URL(origin).hostname;
    if (
      options.excludeCredentials?.some((each) => this.kept.some((k) => b64url(k.id) === each.id))
    ) {
      throw new Error("InvalidStateError: this device has one already");
    }
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const coseKey = cbor(
      new Map<number, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x as string, "base64url")],
        [-3, Buffer.from(jwk.y as string, "base64url")],
      ]),
    );
    const id = randomBytes(16);
    const kept: Kept = {
      id,
      rpId,
      userHandle: options.user.id,
      privateKey,
      // A synced passkey's counter stays at 0, as iCloud Keychain's and Google's do.
      counter: choices.counts === false || choices.synced ? 0 : 1,
      synced: choices.synced ?? false,
    };
    this.kept.push(kept);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(id.length);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(kept.counter);
    const flags = PRESENT | VERIFIED | ATTESTED | (kept.synced ? BACKUP_ELIGIBLE | BACKED_UP : 0);
    const authData = Buffer.concat([
      sha256(rpId),
      Buffer.from([flags]),
      counter,
      Buffer.alloc(16),
      length,
      id,
      coseKey,
    ]);
    const attestationObject = cbor(
      new Map<string, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    const clientData = JSON.stringify({
      type: "webauthn.create",
      challenge: options.challenge,
      origin,
      crossOrigin: false,
    });
    return {
      id: b64url(id),
      rawId: b64url(id),
      type: "public-key",
      response: {
        clientDataJSON: b64url(clientData),
        attestationObject: b64url(attestationObject),
        transports: ["internal", "hybrid"],
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }

  /**
   * Signs in with one of its passkeys for the site, as navigator.credentials.get() would.
   * `use` picks which, and `rpId` can pretend to be another site's, as a phishing page would
   * have to.
   */
  get(
    options: RequestOptions,
    origin: string,
    choices: { use?: number; rpId?: string; counter?: number } = {},
  ): Record<string, unknown> {
    const rpId = choices.rpId ?? options.rpId ?? new URL(origin).hostname;
    const kept = this.kept[choices.use ?? this.kept.length - 1];
    if (!kept) throw new Error("NotAllowedError: no passkey on this device");
    if (!kept.synced) kept.counter += 1;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(choices.counter ?? kept.counter);
    const authenticatorData = Buffer.concat([
      sha256(rpId),
      Buffer.from([PRESENT | VERIFIED | (kept.synced ? BACKUP_ELIGIBLE | BACKED_UP : 0)]),
      counter,
    ]);
    const clientData = JSON.stringify({
      type: "webauthn.get",
      challenge: options.challenge,
      origin,
      crossOrigin: false,
    });
    const signature = sign(
      "sha256",
      Buffer.concat([authenticatorData, sha256(clientData)]),
      kept.privateKey,
    );
    return {
      id: b64url(kept.id),
      rawId: b64url(kept.id),
      type: "public-key",
      response: {
        clientDataJSON: b64url(clientData),
        authenticatorData: b64url(authenticatorData),
        signature: b64url(signature),
        userHandle: kept.userHandle,
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }
}
