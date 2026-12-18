import { api } from "./api.ts";

// Passkeys (PLAN.md §12, v0.3): the browser's side of adding one and of signing in with one.
// Tend sends WebAuthn's options as JSON, with the binary parts in base64url, and wants the
// device's answer back the same way: SimpleWebAuthn's shapes. The few conversions that takes
// are here, rather than in another package.

/** One of someone's passkeys, as Account lists them. */
export interface ListedPasskey {
  id: string;
  /** Where it was made, as far as that browser said. */
  browser: string | null;
  system: string | null;
  /** Kept in a password manager that has it on their other devices too. */
  synced: boolean;
  createdAt: number;
  lastUsedAt: number | null;
  /** The address it works at, and only there. */
  address: string;
}

export const PASSKEYS_KEY = ["passkeys"];

/** Why passkeys can't be added or used here, if they can't. */
export type PasskeySupport = "works" | "https" | "name" | "browser";

export function passkeySupport(): PasskeySupport {
  const host = window.location.hostname;
  // WebAuthn wants a name: at an address made of numbers it refuses, and so does Tend.
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) return "name";
  if (!window.isSecureContext) return "https";
  if (typeof PublicKeyCredential === "undefined" || !navigator.credentials) return "browser";
  return "works";
}

/** Why the device didn't answer, from what it said, if that's what happened. */
export function deviceRefusal(error: unknown): "cancelled" | "already" | "failed" | null {
  if (!(error instanceof DOMException)) return null;
  // Cancelled, or left until it ran out of time: browsers don't say which, on purpose.
  if (error.name === "NotAllowedError" || error.name === "AbortError") return "cancelled";
  if (error.name === "InvalidStateError") return "already";
  return "failed";
}

export function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function toBase64url(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

interface Described {
  id: string;
  type: "public-key";
  transports?: AuthenticatorTransport[];
}

export interface CreationOptionsJSON {
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: PublicKeyCredentialParameters[];
  timeout?: number;
  excludeCredentials?: Described[];
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  attestation?: AttestationConveyancePreference;
  extensions?: AuthenticationExtensionsClientInputs;
}

export interface RequestOptionsJSON {
  challenge: string;
  timeout?: number;
  rpId?: string;
  allowCredentials?: Described[];
  userVerification?: UserVerificationRequirement;
  extensions?: AuthenticationExtensionsClientInputs;
}

function described(each: Described): PublicKeyCredentialDescriptor {
  return { ...each, id: fromBase64url(each.id) };
}

export function creationOptions(json: CreationOptionsJSON): PublicKeyCredentialCreationOptions {
  return {
    ...json,
    challenge: fromBase64url(json.challenge),
    user: { ...json.user, id: fromBase64url(json.user.id) },
    excludeCredentials: (json.excludeCredentials ?? []).map(described),
  };
}

export function requestOptions(json: RequestOptionsJSON): PublicKeyCredentialRequestOptions {
  return {
    ...json,
    challenge: fromBase64url(json.challenge),
    allowCredentials: (json.allowCredentials ?? []).map(described),
  };
}

/** A new passkey's answer, as Tend reads it. */
export function registrationJson(made: PublicKeyCredential) {
  const response = made.response as AuthenticatorAttestationResponse;
  return {
    id: made.id,
    rawId: toBase64url(made.rawId),
    type: made.type,
    response: {
      clientDataJSON: toBase64url(response.clientDataJSON),
      attestationObject: toBase64url(response.attestationObject),
      transports: response.getTransports?.() ?? [],
    },
    authenticatorAttachment: made.authenticatorAttachment ?? undefined,
    clientExtensionResults: made.getClientExtensionResults(),
  };
}

/** Signing in's answer, as Tend reads it. */
export function authenticationJson(used: PublicKeyCredential) {
  const response = used.response as AuthenticatorAssertionResponse;
  return {
    id: used.id,
    rawId: toBase64url(used.rawId),
    type: used.type,
    response: {
      clientDataJSON: toBase64url(response.clientDataJSON),
      authenticatorData: toBase64url(response.authenticatorData),
      signature: toBase64url(response.signature),
      userHandle: response.userHandle ? toBase64url(response.userHandle) : undefined,
    },
    authenticatorAttachment: used.authenticatorAttachment ?? undefined,
    clientExtensionResults: used.getClientExtensionResults(),
  };
}

/** Asks this device for a new passkey, and adds it. The list, with it in. */
export async function addPasskey(): Promise<{ passkeys: ListedPasskey[] }> {
  const options = await api<CreationOptionsJSON>("/auth/passkeys/options", { method: "POST" });
  const made = await navigator.credentials.create({ publicKey: creationOptions(options) });
  if (!(made instanceof PublicKeyCredential)) throw new DOMException("", "NotAllowedError");
  return api("/auth/passkeys", { method: "POST", body: { response: registrationJson(made) } });
}

/** Signs in with whichever passkey for this site the device offers, and the person picks. */
export async function signInWithPasskey(): Promise<void> {
  const options = await api<RequestOptionsJSON>("/auth/passkey/options", { method: "POST" });
  const used = await navigator.credentials.get({ publicKey: requestOptions(options) });
  if (!(used instanceof PublicKeyCredential)) throw new DOMException("", "NotAllowedError");
  await api("/auth/passkey/login", {
    method: "POST",
    body: { response: authenticationJson(used) },
  });
}
