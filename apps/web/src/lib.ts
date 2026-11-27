import type {
  FocusProfile,
  FocusSession,
  Rule,
} from "../../../packages/core/policy.ts";
import type {
  BlockScreen,
  FocusSeries,
} from "../../../packages/core/schedule.ts";
import {
  appNames,
  deviceIssues,
  formatDuration,
  ruleLabel,
  type Issue,
} from "../../../packages/core/status.ts";

export type Device = {
  id: string;
  name: string;
  platform: string;
  revoked: boolean;
  acknowledgedVersion: number;
  acknowledgedAt?: string;
  chromeAcknowledgedAt?: string;
  health?: Record<string, boolean | number>;
  pushRegistered?: boolean;
  catalog?: { id: string; name: string; protected?: boolean }[];
  catalogUpdatedAt?: string;
};
export type State = {
  series: FocusSeries[];
  blockScreen: BlockScreen;
  version: number;
  timeZone: string | null;
  profiles: FocusProfile[];
  sessions: FocusSession[];
  devices: Device[];
  csrf: string;
  pushConfigured: boolean;
  githubSignIn: boolean;
  hostedAccount?: boolean;
  passkeys?: {
    id: string;
    name: string;
    createdAt: string;
    lastUsedAt?: string;
  }[];
  receipts: { id: string; createdAt: string }[];
  events: {
    id: string;
    at: string;
    actor: string;
    action: string;
    reason?: string;
  }[];
  allowance: {
    pauseAvailable: boolean;
    endAvailable: boolean;
    pauseResetsAt?: string;
    endResetsAt?: string;
  };
};
export type Grant = {
  id: string;
  clientId: string;
  clientName?: string;
  scope: string[];
  createdAt: number;
};
export type View = "focus" | "profiles" | "devices" | "assistant";

export async function api<T = unknown>(
  path: string,
  csrf?: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers:
      body === undefined
        ? {}
        : { "Content-Type": "application/json", "X-Bud-CSRF": csrf || "" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as T & {
    message?: string;
  };
  if (!response.ok)
    throw Object.assign(
      new Error(result.message || "Bud could not be reached. Try again."),
      { status: response.status },
    );
  return result;
}

export function localInput(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
// "14:30" today, "Thu 14:30" this week, "Thu, 12 Oct, 14:30" later.
export function when(value: string | number) {
  const at = new Date(value),
    now = new Date(),
    clock = at.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  if (sameDay(at, now)) return clock;
  if (Math.abs(at.getTime() - now.getTime()) < 6 * 86_400_000)
    return at.toLocaleDateString(undefined, { weekday: "short" }) + " " + clock;
  return at.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}
export function ago(value: string) {
  const ms = Date.now() - Date.parse(value);
  return ms < 90_000 ? "just now" : formatDuration(ms) + " ago";
}
export { formatDuration };

export const label = (r: Rule, devices: Device[]) =>
  ruleLabel(r, appNames(devices));
export const sessionName = (s: FocusSession, state: State) =>
  s.profileName ||
  state.profiles.find((p) => p.id === s.profileId)?.name ||
  s.profileId;
export const live = (state: State, now = Date.now()) =>
  state.sessions
    .filter((s) => s.status !== "ended" && Date.parse(s.endsAt) > now)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
export const issues = (d: Device, state: State): Issue[] =>
  deviceIssues(d, state.version, Date.now());
export type Readiness = "ready" | "waiting" | "attention";
export function readiness(d: Device, state: State): Readiness {
  const found = issues(d, state);
  if (found.some((i) => i.level === "blocker" || i.code === "stale"))
    return "attention";
  // Other warnings stay visible in Devices without alarming the summary.
  return found.some((i) => i.code === "pending" || i.code === "chrome_pending")
    ? "waiting"
    : "ready";
}
export const readinessText: Record<Readiness, string> = {
  ready: "Ready",
  waiting: "Installing…",
  attention: "Needs attention",
};
export function remember(key: string, value?: string) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    /* Storage can be unavailable in private windows. */
  }
  return null;
}
