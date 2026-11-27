// Calendar-like blocks: compact target strings, recurring series and
// quick-open access. Devices still receive explicit intervals; the server
// expands each series a short horizon ahead (see expandSeries).
import { z } from "zod";
import {
  DAY,
  PolicyError,
  quickSchema,
  ruleSchema,
  type Rule,
} from "./policy.ts";

/** How far ahead a recurring schedule is turned into explicit intervals. */
export const SERIES_HORIZON_MS = 14 * DAY;

// ---- Targets as short strings (cheap for assistants to read and write) ----
// tiktok.com · instagram.com/reels · android:com.example.app · mac:com.example.App · instagram-reels
export function parseTarget(value: string): Rule {
  const v = value.trim();
  const fail = () => {
    throw new PolicyError(
      "invalid_target",
      `"${v}" is not a target. Use a website (tiktok.com, instagram.com/reels), android:<package>, mac:<bundle id> or instagram-reels.`,
    );
  };
  if (/^youtube[-_ ]?shorts$/i.test(v))
    return {
      kind: "android_feature",
      packageId: "com.google.android.youtube",
      feature: "youtube_shorts",
    };
  if (/^facebook[-_ ]?reels$/i.test(v))
    return {
      kind: "android_feature",
      packageId: "com.facebook.katana",
      feature: "facebook_reels",
    };
  if (/^instagram[-_ ]?reels$/i.test(v))
    return {
      kind: "android_feature",
      packageId: "com.instagram.android",
      feature: "instagram_reels",
    };
  const app = v.match(/^(android|mac):(.+)$/i);
  if (app) {
    const parsed = ruleSchema.safeParse(
      app[1].toLowerCase() === "android"
        ? { kind: "android_app", packageId: app[2] }
        : { kind: "mac_app", bundleId: app[2] },
    );
    return parsed.success ? parsed.data : fail();
  }
  const site = v.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  const slash = site.indexOf("/");
  const domain = slash < 0 ? site : site.slice(0, slash),
    path = slash < 0 ? "" : site.slice(slash).replace(/[?#].*$/, "");
  const parsed = ruleSchema.safeParse(
    path && path !== "/"
      ? {
          kind: "web_path",
          domain,
          pathPrefix: path.replace(/\/+$/, ""),
          includeSubdomains: true,
        }
      : { kind: "web_domain", domain, includeSubdomains: true },
  );
  return parsed.success ? parsed.data : fail();
}
export function formatTarget(rule: Rule): string {
  switch (rule.kind) {
    case "web_domain":
      return rule.domain;
    case "web_path":
      return rule.domain + rule.pathPrefix;
    case "android_app":
      return "android:" + rule.packageId;
    case "mac_app":
      return "mac:" + rule.bundleId;
    case "android_feature":
      return rule.feature.replace("_", "-");
  }
}
/** Rule identity ignoring quick-open settings. */
export const ruleKey = (rule: Rule) => formatTarget(rule);
export const stripQuick = (rule: Rule): Rule => {
  const { quick: _, ...rest } = rule as Rule & { quick?: unknown };
  return rest as Rule;
};

// ---- Quick open: a target may be opened briefly, then cools down ----
export { quickSchema };
export type Quick = z.infer<typeof quickSchema>;
export type RuleWithQuick = Rule;
export function withQuick(
  rules: Rule[],
  quick: (Quick & { targets: string[] }) | undefined,
): RuleWithQuick[] {
  if (!quick) return rules;
  const keys = new Set(quick.targets.map((t) => ruleKey(parseTarget(t))));
  for (const k of keys)
    if (!rules.some((r) => ruleKey(r) === k))
      throw new PolicyError(
        "unknown_target",
        `Quick open target ${k} is not part of this block.`,
      );
  return rules.map((r) =>
    keys.has(ruleKey(r))
      ? { ...r, quick: { minutes: quick.minutes, cooldown: quick.cooldown } }
      : r,
  );
}

import { addDays, localParts, localTime } from "./time.ts";
export { addDays, localParts, localTime };
/** Accepts "2026-10-08T22:00" (owner's local time) or a full ISO timestamp. */
export function parseWhen(value: string, zone: string): number {
  const local = value.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::00)?$/);
  if (local) return localTime(local[1], local[2], zone);
  const at = Date.parse(value);
  if (!Number.isFinite(at) || !/[zZ]|[+-]\d{2}:?\d{2}$/.test(value))
    throw new PolicyError(
      "invalid_time",
      `"${value}" is not a time. Use 2026-10-08T22:00 (local) or ISO with an offset.`,
    );
  return at;
}
// ---- Recurring series ----
export const DAY_NAMES = ["su", "mo", "tu", "we", "th", "fr", "sa"] as const;
export const repeatSchema = z.union([
  z.enum(["daily", "weekdays", "weekends"]),
  z.array(z.enum(DAY_NAMES)).min(1).max(7),
]);
export function repeatDays(repeat: z.infer<typeof repeatSchema>): number[] {
  if (repeat === "daily") return [0, 1, 2, 3, 4, 5, 6];
  if (repeat === "weekdays") return [1, 2, 3, 4, 5];
  if (repeat === "weekends") return [0, 6];
  return [...new Set(repeat.map((d) => DAY_NAMES.indexOf(d)))].sort();
}
export interface FocusSeries {
  id: string;
  rules: RuleWithQuick[];
  profileId: string;
  profileName: string;
  goal?: string;
  deviceIds: string[];
  timeZone: string;
  /** Local start time "HH:MM" and duration of each occurrence. */
  time: string;
  minutes: number;
  /** Weekdays an occurrence starts on, 0 = Sunday. */
  days: number[];
  from: string;
  until?: string;
  tag?: string;
  revision: number;
  status: "active" | "ended";
  createdAt: string;
}
/** Occurrences starting in [fromMs, toMs), oldest first. */
export function expandSeries(s: FocusSeries, fromMs: number, toMs: number) {
  const out: { date: string; start: number; end: number }[] = [];
  let date = localParts(
    Math.max(fromMs - s.minutes * 60_000 - DAY, 0),
    s.timeZone,
  ).date;
  if (date < s.from) date = s.from;
  for (let i = 0; i < 400; i++, date = addDays(date, 1)) {
    if (s.until && date > s.until) break;
    const start = localTime(date, s.time, s.timeZone);
    if (start >= toMs) break;
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    // Recurrences keep both local boundaries, including overnight DST changes.
    const [h, mi] = s.time.split(":").map(Number);
    const wallEnd = new Date(Date.UTC(y, m - 1, d, h, mi + s.minutes));
    const end = localTime(
      wallEnd.toISOString().slice(0, 10),
      wallEnd.toISOString().slice(11, 16),
      s.timeZone,
    );
    if (!s.days.includes(weekday) || end <= fromMs || end <= start) continue;
    out.push({ date, start, end });
  }
  return out;
}
export function describeDays(days: number[]) {
  const key = [...days].sort().join("");
  if (key === "0123456") return "daily";
  if (key === "12345") return "weekdays";
  if (key === "06") return "weekends";
  return days.map((d) => DAY_NAMES[d]).join(",");
}

// ---- Block screen: tokens an assistant may restyle ----
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const blockScreenSchema = z
  .object({
    background: color.optional(),
    ink: color.optional(),
    accent: color.optional(),
    font: z.enum(["grotesk", "serif", "mono", "rounded"]).optional(),
    /** What the screen shows besides the essentials. */
    motif: z.enum(["day", "breath", "plain"]).optional(),
    message: z.string().trim().max(140).optional(),
  })
  .strict();
export type BlockScreen = z.infer<typeof blockScreenSchema>;
