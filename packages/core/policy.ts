import { domainMatches } from "./rules.ts";
export {
  domainMatches,
  isActive,
  activeRules,
  matchingWebRule,
} from "./rules.ts";
import { z } from "zod";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const identifier = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
const domain = z
  .string()
  .min(3)
  .max(253)
  .regex(/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z0-9-]+$/)
  .transform((s) => s.toLowerCase());
const packageId = z
  .string()
  .min(3)
  .max(200)
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/);

// Quick open: the target may be opened for `minutes`, then stays blocked for
// `cooldown` minutes before it can be opened again. Decided on the device.
export const quickSchema = z
  .object({
    minutes: z.number().int().min(1).max(30),
    cooldown: z.number().int().min(0).max(240),
  })
  .strict();
const quick = quickSchema.optional();
export const ruleSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("web_domain"),
      domain,
      includeSubdomains: z.boolean().default(true),
      quick,
    })
    .strict(),
  z
    .object({
      kind: z.literal("web_path"),
      domain,
      pathPrefix: z
        .string()
        .min(1)
        .max(200)
        .regex(/^\/[^?#]*$/),
      includeSubdomains: z.boolean().default(true),
      quick,
    })
    .strict(),
  z.object({ kind: z.literal("android_app"), packageId, quick }).strict(),
  z
    .object({
      kind: z.literal("android_feature"),
      packageId: z.enum([
        "com.instagram.android",
        "com.google.android.youtube",
        "com.facebook.katana",
      ]),
      feature: z.enum(["instagram_reels", "youtube_shorts", "facebook_reels"]),
      quick,
    })
    .strict()
    .refine(
      (r) =>
        ({
          instagram_reels: "com.instagram.android",
          youtube_shorts: "com.google.android.youtube",
          facebook_reels: "com.facebook.katana",
        })[r.feature] === r.packageId,
      "The feature must match its application.",
    ),
  z
    .object({
      kind: z.literal("mac_app"),
      bundleId: z
        .string()
        .min(3)
        .max(200)
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+$/),
      quick,
    })
    .strict(),
]);
export type Rule = z.infer<typeof ruleSchema>;

export const profileSchema = z
  .object({
    id: identifier,
    name: z.string().trim().min(1).max(80),
    rules: z.array(ruleSchema).min(1).max(50),
  })
  .strict();
export type FocusProfile = z.infer<typeof profileSchema>;

export const sessionRequestSchema = z
  .object({
    profileId: identifier,
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    timeZone: z.string().min(1).max(80),
    deviceIds: z.array(identifier).min(1).max(10),
    idempotencyKey: identifier,
    // What the commitment is for, in the user's words. The coach quotes it.
    goal: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type SessionRequest = z.infer<typeof sessionRequestSchema>;

export interface FocusSession extends SessionRequest {
  id: string;
  createdAt: string;
  locked: true;
  rules: Rule[];
  profileName?: string;
  revision?: number;
  status?: "active" | "ended";
  pauses?: FocusPause[];
  updatedAt?: string;
  /** Set on occurrences of a recurring schedule. */
  seriesId?: string;
  /** Groups blocks an assistant may replace together (e.g. "calendar"). */
  tag?: string;
}
export interface FocusPause {
  id: string;
  startsAt: string;
  endsAt: string;
  reason: string;
  source: "dashboard" | "assistant";
  rules?: Rule[];
}
export interface FocusLimits {
  maxSessionMs: number;
  maxBlockedPerDayMs: number;
  maxAheadMs: number;
  maxPendingSessions: number;
  maxContinuousMs?: number;
}
// Policy 3 (owner decision 2026-10-08): no product limit on length or
// horizon; one year is only a sanity bound against mistakes. Clients that
// report policy 2 keep the earlier seven-day limits.
export const DEFAULT_LIMITS: FocusLimits = {
  maxSessionMs: 366 * DAY,
  maxBlockedPerDayMs: DAY,
  maxAheadMs: 366 * DAY,
  maxPendingSessions: 1000,
};
export const POLICY2_LIMITS: FocusLimits = {
  maxSessionMs: 7 * DAY,
  maxBlockedPerDayMs: DAY,
  maxAheadMs: 30 * DAY,
  maxPendingSessions: 64,
  maxContinuousMs: 7 * DAY,
};
export const LEGACY_LIMITS: FocusLimits = {
  maxSessionMs: 4 * HOUR,
  maxBlockedPerDayMs: 8 * HOUR,
  maxAheadMs: 48 * HOUR,
  maxPendingSessions: 16,
};
export const reasonSchema = z.string().trim().min(3).max(500);
export const changeSessionSchema = z
  .object({
    sessionId: identifier,
    action: z.enum(["pause", "end", "update"]),
    reason: reasonSchema,
    minutes: z.number().int().min(1).max(60).optional(),
    rules: z.array(ruleSchema).min(1).max(50).optional(),
    profileId: identifier.optional(),
    startsAt: z.iso.datetime({ offset: true }).optional(),
    endsAt: z.iso.datetime({ offset: true }).optional(),
    goal: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export const scheduleRequestSchema = sessionRequestSchema.extend({
  idempotencyKey: identifier.max(120),
  repeat: z.enum(["daily", "weekdays", "weekly"]),
  occurrences: z.number().int().min(2).max(30),
});

const protectedAndroidPackages = new Set([
  "dev.bud.app",
  "com.android.settings",
  "com.android.systemui",
  "com.android.phone",
  "com.google.android.dialer",
  "com.google.android.apps.nexuslauncher",
  "com.android.launcher3",
  "com.openai.chatgpt",
  "com.anthropic.claude",
  "com.android.chrome",
]);
const protectedMacBundles = new Set([
  "com.google.Chrome",
  "dev.bud.app",
  "dev.bud.agent",
  "com.apple.finder",
  "com.apple.systempreferences",
  "com.apple.loginwindow",
  "com.apple.SecurityAgent",
  "com.apple.Terminal",
  "com.openai.codex",
  "com.openai.chat",
  "com.anthropic.claudefordesktop",
]);
const protectedDomains = [
  "chatgpt.com",
  "claude.ai",
  "dash.cloudflare.com",
  "github.com",
];

export class PolicyError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PolicyError";
    this.code = code;
  }
}
export function isProtectedAndroid(packageId: string) {
  return protectedAndroidPackages.has(packageId);
}
export function isProtectedMac(bundleId: string) {
  return protectedMacBundles.has(bundleId);
}

export function validateProfile(
  input: unknown,
  additionalProtectedDomains: string[] = [],
): FocusProfile {
  const profile = profileSchema.parse(input);
  for (const rule of profile.rules) {
    const protectedApp =
      rule.kind === "android_app"
        ? protectedAndroidPackages.has(rule.packageId)
        : rule.kind === "mac_app"
          ? protectedMacBundles.has(rule.bundleId)
          : false;
    if (protectedApp)
      throw new PolicyError(
        "protected_target",
        "Control and essential applications cannot be blocked.",
      );
    if (rule.kind === "web_domain" || rule.kind === "web_path") {
      if (
        [...protectedDomains, ...additionalProtectedDomains].some((host) =>
          domainMatches(host, rule.domain, rule.includeSubdomains),
        )
      ) {
        throw new PolicyError(
          "protected_target",
          "Account and blocker control sites cannot be blocked.",
        );
      }
    }
  }
  return profile;
}

export const INITIAL_PROFILE: FocusProfile = validateProfile({
  id: "social",
  name: "Social",
  rules: [
    { kind: "android_app", packageId: "com.zhiliaoapp.musically" },
    { kind: "android_app", packageId: "com.ss.android.ugc.trill" },
    {
      kind: "android_feature",
      packageId: "com.instagram.android",
      feature: "instagram_reels",
    },
    { kind: "web_domain", domain: "tiktok.com", includeSubdomains: true },
    {
      kind: "web_path",
      domain: "instagram.com",
      pathPrefix: "/reel",
      includeSubdomains: true,
    },
    {
      kind: "web_path",
      domain: "instagram.com",
      pathPrefix: "/reels",
      includeSubdomains: true,
    },
  ],
});

type Interval = [number, number];
export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = intervals
    .map(([start, end]) => [start, end] as Interval)
    .sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [];
  for (const interval of sorted) {
    const last = merged.at(-1);
    if (last && interval[0] <= last[1])
      last[1] = Math.max(last[1], interval[1]);
    else merged.push(interval);
  }
  return merged;
}

export function maxBlockedWithinDay(intervals: Interval[]): number {
  const merged = mergeIntervals(intervals);
  // The overlap function is piecewise linear. Its extrema occur at a boundary
  // of a blocked interval or when a window's end meets an interval boundary.
  const candidates = merged.flatMap(([start, end]) => [
    start,
    end,
    start - DAY,
    end - DAY,
  ]);
  let maximum = 0;
  for (const start of candidates) {
    const blocked = merged.reduce(
      (total, [a, b]) =>
        total + Math.max(0, Math.min(b, start + DAY) - Math.max(a, start)),
      0,
    );
    maximum = Math.max(maximum, blocked);
  }
  return maximum;
}

export function validateSession(
  input: unknown,
  profile: FocusProfile,
  existing: FocusSession[],
  deviceIds: string[],
  now: number,
  limits: FocusLimits = DEFAULT_LIMITS,
  allowPastStart = false,
): SessionRequest {
  const request = sessionRequestSchema.parse(input);
  if (request.profileId !== profile.id)
    throw new PolicyError(
      "unknown_profile",
      "Select an existing approved profile.",
    );
  try {
    new Intl.DateTimeFormat("en", { timeZone: request.timeZone }).format(now);
  } catch {
    throw new PolicyError(
      "invalid_timezone",
      "Use a valid IANA time zone, such as Europe/Berlin.",
    );
  }
  if (
    new Set(request.deviceIds).size !== request.deviceIds.length ||
    request.deviceIds.some((id) => !deviceIds.includes(id))
  ) {
    throw new PolicyError(
      "unknown_device",
      "Select distinct devices paired with this account.",
    );
  }
  const start = Date.parse(request.startsAt);
  const end = Date.parse(request.endsAt);
  if (
    (!allowPastStart && start < now - 5 * 60_000) ||
    end <= now ||
    end <= start
  )
    throw new PolicyError(
      "invalid_interval",
      "Choose a future interval or start immediately.",
    );
  if (start > now + limits.maxAheadMs)
    throw new PolicyError(
      "schedule_horizon",
      "The start exceeds the locally allowed scheduling horizon.",
    );
  if (end - start > limits.maxSessionMs)
    throw new PolicyError(
      "session_limit",
      "This is longer than a selected device's Bud allows. Update Bud on it, or shorten the block.",
    );
  const live = existing.filter((s) => s.status !== "ended");
  if (
    live.filter((s) => Date.parse(s.endsAt) > now).length >=
    limits.maxPendingSessions
  )
    throw new PolicyError(
      "pending_limit",
      "Too many sessions are already scheduled.",
    );
  const intervals: Interval[] = live.map((s) => [
    Date.parse(s.startsAt),
    Date.parse(s.endsAt),
  ]);
  intervals.push([start, end]);
  if (maxBlockedWithinDay(intervals) > limits.maxBlockedPerDayMs)
    throw new PolicyError(
      "daily_limit",
      "Combined sessions exceed the rolling daily blocking limit.",
    );
  if (
    limits.maxContinuousMs &&
    mergeIntervals(intervals).some(([a, b]) => b - a > limits.maxContinuousMs!)
  )
    throw new PolicyError(
      "continuous_limit",
      "A device selected here runs an older Bud that allows at most seven continuous days. Update it, or choose other devices.",
    );
  return request;
}

function parts(at: number, zone: string) {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return [
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
    Number(values.second),
  ] as const;
}
// Keep wall-clock study hours across DST. Reject nonexistent local times rather
// than silently changing a commitment's hours. No partial series is committed.
function shiftLocalDays(value: string, days: number, zone: string): string {
  const at = Date.parse(value),
    p = parts(at, zone),
    target = Date.UTC(p[0], p[1], p[2] + days, p[3], p[4], p[5]);
  let guess = at + days * DAY;
  for (let i = 0; i < 5; i++) {
    const q = parts(guess, zone),
      delta = target - Date.UTC(...q);
    if (delta === 0) return new Date(guess).toISOString();
    guess += delta;
  }
  throw new PolicyError(
    "dst_interval",
    "A repeated time does not exist in this timezone. Choose another local time.",
  );
}
export function expandSchedule(input: unknown): SessionRequest[] {
  const { repeat, occurrences, ...base } = scheduleRequestSchema.parse(input),
    result: SessionRequest[] = [];
  for (
    let day = 0;
    result.length < occurrences;
    day += repeat === "weekly" ? 7 : 1
  ) {
    const startsAt = shiftLocalDays(base.startsAt, day, base.timeZone),
      endsAt = shiftLocalDays(base.endsAt, day, base.timeZone);
    const p = parts(Date.parse(startsAt), base.timeZone),
      weekday = new Date(Date.UTC(p[0], p[1], p[2])).getUTCDay();
    if (repeat === "weekdays" && (weekday === 0 || weekday === 6)) continue;
    result.push({
      ...base,
      startsAt,
      endsAt,
      idempotencyKey: base.idempotencyKey + ":" + result.length,
    });
  }
  return result;
}
