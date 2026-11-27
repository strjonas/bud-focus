import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { FocusProfile, FocusSession } from "../../packages/core/policy.ts";
import type { BlockScreen, FocusSeries } from "../../packages/core/schedule.ts";
import type { UserState } from "./user-state.ts";
import type { Directory } from "./directory.ts";

export interface Env {
  OAUTH_KV: KVNamespace;
  USERS: DurableObjectNamespace<UserState>;
  DIRECTORY: DurableObjectNamespace<Directory>;
  ASSETS: Fetcher;
  PUBLIC_ORIGIN: string;
  // GitHub sign-in is optional; passkeys work without it.
  OWNER_GITHUB_ID?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  // SHA-256 (base64url) of a one-time owner setup code; see scripts/owner-setup-link.mjs.
  OWNER_SETUP_HASH?: string;
  // "local" enables /auth/dev-login, only when PUBLIC_ORIGIN is a localhost origin.
  DEV_LOGIN?: string;
  FCM_SERVICE_ACCOUNT?: string;
  // "open" lets anyone create their own Bud account with a passkey (hosted
  // mode). Unset keeps one owner per deployment.
  ACCOUNTS?: string;
  // New accounts per UTC day across the deployment (hosted mode), default 100.
  SIGNUP_DAILY_LIMIT?: string;
  // Where downloads come from when this server has no packaged copy: a base
  // URL holding the release files, or "off". Default: the public GitHub release.
  DOWNLOADS_URL?: string;
  OAUTH_PROVIDER: OAuthHelpers;
}
export interface Device {
  id: string;
  name: string;
  platform: "android" | "macos";
  tokenHash: string;
  createdAt: string;
  revoked: boolean;
  acknowledgedVersion: number;
  acknowledgedAt?: string;
  health?: Record<string, boolean | number | undefined>;
  pushToken?: string;
  chromeAcknowledgedAt?: string;
  pushAttempt?: {
    at: string;
    status: "accepted" | "failed";
    httpStatus?: number;
    reason?: string;
  };
  catalog?: { id: string; name: string }[];
  catalogUpdatedAt?: string;
  profileIds?: string[];
}
export interface Model {
  version: number;
  // Set when a hosted account is created by passkey sign-up.
  createdAt?: string;
  profiles: FocusProfile[];
  sessions: FocusSession[];
  series?: FocusSeries[];
  blockScreen?: BlockScreen;
  blockRequests?: {
    key: string;
    sessionIds: string[];
    seriesIds: string[];
    at: number;
  }[];
  devices: Device[];
  pairings: { codeHash: string; expiresAt: number }[];
  pairFailures?: number[];
  passkeys?: {
    id: string;
    publicKey: string;
    counter: number;
    transports?: string[];
    name: string;
    createdAt: string;
    lastUsedAt?: string;
  }[];
  webauthnStates?: {
    bindingHash: string;
    challenge: string;
    purpose: "login" | "register";
    setupHash?: string;
    returnPath: string;
    expiresAt: number;
  }[];
  usedSetupHashes?: string[];
  logins: { tokenHash: string; csrf: string; expiresAt: number }[];
  loginStates: {
    stateHash: string;
    bindingHash: string;
    verifier: string;
    returnPath: string;
    expiresAt: number;
  }[];
  receipts: { id: string; createdAt: string }[];
  events?: {
    id: string;
    at: string;
    actor: "dashboard" | "assistant" | "device";
    action: string;
    sessionId?: string;
    reason?: string;
  }[];
  // IANA zone of the owner's latest session, so assistants need not guess it.
  timeZone?: string;
  dashboardPauses?: number[];
  dashboardEnds?: number[];
}
// Instances created before passkeys keep their GitHub-keyed state and grants.
export function ownerId(env: Env) {
  if (env.OWNER_GITHUB_ID && !/^\d+$/.test(env.OWNER_GITHUB_ID))
    throw new Error("OWNER_GITHUB_ID must be numeric");
  return env.OWNER_GITHUB_ID || "owner";
}
// The owner's state. Requests on behalf of a signed-in account, device or
// assistant use stateFor(env, account) in accounts.ts.
export function userState(env: Env) {
  const id = ownerId(env);
  return env.USERS.get(
    env.USERS.idFromName(id === "owner" ? "owner" : "github:" + id),
  );
}
