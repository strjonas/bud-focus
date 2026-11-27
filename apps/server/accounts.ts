import type { Env } from "./types.ts";
import { ownerId, userState } from "./types.ts";
import { hash, HttpError } from "./security.ts";
import { normalizePairingCode } from "./user-state.ts";

// A deployment has its owner account and, when ACCOUNTS is "open", any number
// of self-service accounts, each in its own Durable Object. Nothing is shared
// between accounts except the Directory (pairing codes, login challenges and
// rate limits).
export const hosted = (env: Env) => env.ACCOUNTS === "open";

const ACCOUNT = /^u_[A-Za-z0-9_-]{22}$/;
export function newAccountId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return (
    "u_" +
    btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "")
  );
}
export function validAccount(env: Env, account: string) {
  return account === ownerId(env) || (hosted(env) && ACCOUNT.test(account));
}
export function stateFor(env: Env, account: string) {
  if (!validAccount(env, account))
    throw new HttpError(401, "account_unknown", "Sign in to Bud again.");
  const owner = ownerId(env);
  // The owner keeps the object name it had before accounts existed.
  const name =
    account !== owner ? account : owner === "owner" ? "owner" : "github:" + owner;
  return env.USERS.get(env.USERS.idFromName(name));
}
export function directory(env: Env) {
  return env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
}

// Session, device and passkey-binding credentials carry their account:
// "<account>~<secret>". Credentials issued before accounts have no prefix and
// belong to the owner.
export const withAccount = (account: string, secret: string) =>
  account + "~" + secret;
export function splitCredential(env: Env, value: string) {
  const at = value.indexOf("~");
  const account = at < 0 ? ownerId(env) : value.slice(0, at),
    secret = at < 0 ? value : value.slice(at + 1);
  return secret && validAccount(env, account) ? { account, secret } : undefined;
}
// WebAuthn user handles: the owner's predates accounts.
const OWNER_HANDLE = "bud-owner";
export const passkeyHandle = (env: Env, account: string) =>
  account === ownerId(env) ? OWNER_HANDLE : account;
export function accountForHandle(env: Env, handle: string | undefined) {
  if (!handle) return undefined;
  let text: string;
  try {
    text = new TextDecoder().decode(
      Uint8Array.from(
        atob(handle.replace(/-/g, "+").replace(/_/g, "/")),
        (c) => c.charCodeAt(0),
      ),
    );
  } catch {
    return undefined;
  }
  const account = text === OWNER_HANDLE ? ownerId(env) : text;
  return validAccount(env, account) ? account : undefined;
}
export const clientIp = (request: Request) =>
  request.headers.get("CF-Connecting-IP") || "unknown";

// A pairing code is created in its account and registered in the Directory,
// so a device can redeem it without knowing the account.
export async function createPairing(env: Env, account: string) {
  const pairing = await stateFor(env, account).newPairing();
  await directory(env).registerPairing(
    await hash(normalizePairingCode(pairing.code)),
    account,
    Date.parse(pairing.expiresAt),
  );
  return pairing;
}
// The account whose unexpired pairing code this is, without consuming it.
export async function pairingAccount(env: Env, code: unknown) {
  if (typeof code !== "string" || code.length > 100) return undefined;
  const found = await directory(env).pairingAccount(
    await hash(normalizePairingCode(code)),
  );
  if (found && validAccount(env, found)) return found;
  // Codes issued before the Directory existed belong to the owner.
  if (!hosted(env) && (await userState(env).pairingValid(code)))
    return ownerId(env);
  return undefined;
}
