// Presentation helpers shared by the dashboard and the assistant view, so both
// describe targets and device readiness with the same words.
import type { Rule } from "./policy.ts";

export type CatalogEntry = { id: string; name: string; protected?: boolean };
export interface DeviceSummary {
  name: string;
  platform: string;
  acknowledgedVersion: number;
  acknowledgedAt?: string;
  chromeAcknowledgedAt?: string;
  health?: Record<string, boolean | number | null | undefined>;
  pushRegistered?: boolean;
  catalog?: CatalogEntry[];
}
export interface Issue {
  code: string;
  level: "blocker" | "warning";
  text: string;
}

const KNOWN_APPS: Record<string, string> = {
  "com.zhiliaoapp.musically": "TikTok",
  "com.ss.android.ugc.trill": "TikTok (regional version)",
  "com.instagram.android": "Instagram",
};
const ACTIONS: Record<string, string> = {
  session_created: "committed a session",
  schedule_created: "committed a repeating schedule",
  profile_saved: "saved a profile",
  profile_deleted: "deleted a profile",
  pause: "granted an exception",
  emergency_brake: "took a two-minute emergency brake",
  end: "ended a session early",
  update: "changed a session",
  schedule_ended: "ended a schedule",
  schedule_updated: "changed a schedule",
  block_screen_styled: "restyled the block screen",
  passkey_added: "added a passkey",
  passkey_removed: "removed a passkey",
};
export const describeAction = (action: string) => ACTIONS[action] || action;
// A device that has not reported for this long is probably offline or closed.
export const STALE_AFTER_MS = 2 * 3_600_000;

export function appNames(devices: { catalog?: CatalogEntry[] }[]) {
  const names = new Map(Object.entries(KNOWN_APPS));
  for (const d of devices)
    for (const app of d.catalog || []) names.set(app.id, app.name);
  return names;
}

export function ruleLabel(rule: Rule, names: Map<string, string>): string {
  switch (rule.kind) {
    case "web_domain":
      return rule.domain;
    case "web_path":
      return rule.domain + rule.pathPrefix;
    case "android_feature":
      return {
        instagram_reels: "Instagram Reels",
        youtube_shorts: "YouTube Shorts",
        facebook_reels: "Facebook Reels",
      }[rule.feature];
    case "android_app":
      return names.get(rule.packageId) || rule.packageId;
    case "mac_app":
      return names.get(rule.bundleId) || rule.bundleId;
  }
}

export function ruleWhere(rule: Rule) {
  return rule.kind === "web_domain" || rule.kind === "web_path"
    ? "Websites"
    : rule.kind === "mac_app"
      ? "Mac"
      : "Android";
}

export function formatDuration(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return minutes + " min";
  const hours = Math.floor(minutes / 60),
    rest = minutes % 60;
  if (hours < 48) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  const days = Math.floor(hours / 24),
    restHours = hours % 24;
  return restHours ? `${days} d ${restHours} h` : `${days} d`;
}

// Ordered most important first. Receipts are point-in-time evidence, so an
// empty list means "ready when last seen", not a live guarantee.
export function deviceIssues(
  d: DeviceSummary,
  version: number,
  now: number,
): Issue[] {
  const h = d.health || {},
    issues: Issue[] = [];
  if (!d.acknowledgedAt)
    return [
      {
        code: "never_synced",
        level: "blocker",
        text: "Has not synced yet. Open Bud on this device once.",
      },
    ];
  const quiet = now - Date.parse(d.acknowledgedAt);
  if (quiet > STALE_AFTER_MS)
    issues.push({
      code: "stale",
      level: "warning",
      text: `Not seen for ${formatDuration(quiet)}; it may be offline or Bud may be closed.`,
    });
  if (d.platform === "android") {
    if (h.accessibilityEnabled !== true)
      issues.push({
        code: "accessibility",
        level: "blocker",
        text: "Blocking permission (Accessibility) is off, so apps cannot be blocked. Turn it on in Bud’s Setup tab.",
      });
    if (h.exactAlarms !== true)
      issues.push({
        code: "alarms",
        level: "warning",
        text: "Precise alarms are off; blocks may start or end a few minutes late.",
      });
    if (!d.pushRegistered)
      issues.push({
        code: "push",
        level: "warning",
        text: "Push is not registered; changes arrive with the next background sync (about 15 minutes).",
      });
  } else if (h.systemWebFilter === true) {
    // Every browser is covered for whole sites; Chrome only adds sections.
  } else if (Number(h.chromePolicyVersion || 0) < 2)
    issues.push({
      code: "chrome_outdated",
      level: "warning",
      text: "Chrome extension is missing or outdated; load the current Bud for Chrome extension (0.2 or later) to block websites in Chrome.",
    });
  else if (Number(h.chromeAppliedVersion || 0) < version)
    issues.push({
      code: "chrome_pending",
      level: "warning",
      text: "Chrome has not installed the latest website rules yet.",
    });
  else if (
    d.chromeAcknowledgedAt &&
    now - Date.parse(d.chromeAcknowledgedAt) > STALE_AFTER_MS
  )
    issues.push({
      code: "chrome_stale",
      level: "warning",
      text: "Chrome has not reported recently; website rules may be out of date.",
    });
  if (Number(h.policyVersion || 0) < 2)
    issues.push({
      code: "outdated",
      level: "warning",
      text: "Bud on this device is outdated; long sessions and exceptions need an update.",
    });
  if (d.acknowledgedVersion < version)
    issues.push({
      code: "pending",
      level: "warning",
      text: "The latest change is not installed yet.",
    });
  return issues;
}
