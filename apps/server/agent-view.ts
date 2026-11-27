// What an assistant sees: a compact, already-interpreted state. Every call
// costs the user's assistant usage, so targets are short labels, recurring
// schedules are one line each, and nothing is repeated per occurrence.
import {
  appNames,
  deviceIssues,
  formatDuration,
  ruleLabel,
} from "../../packages/core/status.ts";
import type { FocusSession, Rule } from "../../packages/core/policy.ts";
import {
  describeDays,
  formatTarget,
  type FocusSeries,
} from "../../packages/core/schedule.ts";
import type { UserState } from "./user-state.ts";

export type Dashboard = ReturnType<UserState["dashboard"]>;

const format = (zone: string | null, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: zone || "UTC", ...options });
export function localTime(at: string | number, zone: string | null) {
  try {
    return format(zone, {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(at));
  } catch {
    return new Date(at).toISOString();
  }
}
const clock = (at: string | number, zone: string | null) =>
  format(zone, { hour: "2-digit", minute: "2-digit" }).format(new Date(at));
const sameDay = (a: number, b: number, zone: string | null) =>
  format(zone, { dateStyle: "short" }).format(a) ===
  format(zone, { dateStyle: "short" }).format(b);

export function agentView(d: Dashboard, now = Date.now()) {
  const zone = d.timeZone,
    names = appNames(d.devices),
    devices = d.devices.filter((x) => !x.revoked),
    allDevices = devices
      .map((x) => x.id)
      .sort()
      .join(),
    deviceNames = (ids: string[]) =>
      [...ids].sort().join() === allDevices
        ? "all"
        : ids
            .map((id) => devices.find((x) => x.id === id)?.name || "removed")
            .join(", "),
    labels = (rules: Rule[]) =>
      rules
        .map(
          (r) =>
            ruleLabel(r, names) +
            (r.quick
              ? ` (quick ${r.quick.minutes}/${r.quick.cooldown} min)`
              : ""),
        )
        .join(", "),
    span = (start: string | number, end: string | number) =>
      localTime(start, zone) +
      "–" +
      (sameDay(
        Date.parse(String(start)) || +start,
        Date.parse(String(end)) || +end,
        zone,
      )
        ? clock(end, zone)
        : localTime(end, zone));
  const live = d.sessions
    .filter((s) => s.status !== "ended" && Date.parse(s.endsAt) > now)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  // A block whose targets equal its profile's names the profile instead of
  // repeating a long list on every occurrence.
  const sameAsProfile = (profileId: string, rules: Rule[]) => {
    const p = d.profiles.find((x) => x.id === profileId);
    const key = (r: Rule[]) =>
      r
        .map((x) => formatTarget(x))
        .sort()
        .join();
    return !!p && key(p.rules) === key(rules);
  };
  const targetsOf = (profileId: string, rules: Rule[]) =>
    sameAsProfile(profileId, rules) && !rules.some((r) => r.quick)
      ? `profile ${profileId}`
      : labels(rules);
  const block = (s: FocusSession) => ({
    id: s.id,
    ...(s.goal ? { goal: s.goal } : {}),
    block: s.profileName || s.profileId,
    targets: targetsOf(s.profileId, s.rules),
    devices: deviceNames(s.deviceIds),
    ...(s.seriesId ? { schedule: s.seriesId } : {}),
    ...(s.tag ? { tag: s.tag } : {}),
  });
  const active = live
    .filter((s) => Date.parse(s.startsAt) <= now)
    .map((s) => {
      const open = (s.pauses || []).filter(
        (p) => Date.parse(p.startsAt) <= now && Date.parse(p.endsAt) > now,
      );
      const standing = d.series.some(
        (series) =>
          series.id === s.seriesId &&
          series.status === "active" &&
          !series.until &&
          series.minutes === 1440 &&
          series.days.length === 7,
      );
      return {
        ...block(s),
        until: standing ? "always, by default" : localTime(s.endsAt, zone),
        left: standing
          ? "no end date"
          : formatDuration(Date.parse(s.endsAt) - now),
        ...(open.length
          ? {
              open: open
                .map(
                  (p) =>
                    `${p.rules ? labels(p.rules) : "everything"} until ${clock(p.endsAt, zone)}`,
                )
                .join("; "),
            }
          : {}),
      };
    });
  // Occurrences of a schedule are summarised by the schedule itself.
  const next = live
    .filter((s) => Date.parse(s.startsAt) > now && !s.seriesId)
    .map((s) => ({ ...block(s), when: span(s.startsAt, s.endsAt) }));
  const schedules = (d.series || [])
    .filter((s: FocusSeries) => s.status === "active")
    .map((s: FocusSeries) => {
      const upcoming = live.find(
        (x) => x.seriesId === s.id && Date.parse(x.startsAt) > now,
      );
      const end = new Date(
        Date.UTC(
          2000,
          0,
          1,
          ...(s.time.split(":").map(Number) as [number, number]),
        ) +
          s.minutes * 60_000,
      )
        .toISOString()
        .slice(11, 16);
      return {
        id: s.id,
        ...(s.goal ? { goal: s.goal } : {}),
        block: s.profileName,
        when:
          (s.minutes === 1440 && s.days.length === 7
            ? "always, by default"
            : `${describeDays(s.days)} ${s.time}–${end}`) +
          (s.minutes > 24 * 60
            ? ` (${formatDuration(s.minutes * 60_000)})`
            : "") +
          (s.until ? ` until ${s.until}` : ""),
        ...(upcoming ? { next: localTime(upcoming.startsAt, zone) } : {}),
        targets: targetsOf(s.profileId, s.rules),
        devices: deviceNames(s.deviceIds),
        ...(s.tag ? { tag: s.tag } : {}),
      };
    });
  // Openings in the last 24 hours, so the coach can notice a pattern
  // ("third time today"). A brake or exception over several blocks counts once.
  const recent = new Map<string, string>();
  for (const s of d.sessions)
    for (const p of s.pauses || [])
      if (Date.parse(p.startsAt) > now - 24 * 3_600_000)
        recent.set(
          p.startsAt.slice(0, 16) + p.reason,
          `${clock(p.startsAt, zone)} ${p.rules ? labels(p.rules) : "everything"} (${p.source === "dashboard" ? "user's own brake" : p.reason})`,
        );
  const openings = [...recent.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  const allowance = d.allowance;
  return {
    now: localTime(now, zone),
    timeZone: zone || "unknown: ask the user",
    active,
    next: next.slice(0, 8),
    ...(next.length > 8 ? { moreNext: next.length - 8 } : {}),
    schedules,
    ...(openings.length
      ? {
          openedLast24h: {
            count: openings.length,
            latest: openings.slice(-3).map(([, v]) => v),
          },
        }
      : {}),
    profiles: d.profiles.map((p) => ({
      id: p.id,
      name: p.name,
      targets: labels(p.rules),
    })),
    devices: devices.map((x) => {
      const issues = deviceIssues(x, d.version, now).map((i) => i.text);
      return {
        id: x.id,
        name: x.name,
        ...(issues.length ? { issues } : {}),
      };
    }),
    userAllowances:
      (allowance.pauseAvailable
        ? "2-min emergency brake available"
        : "2-min emergency brake used") +
      "; " +
      (allowance.endAvailable ? "early end available" : "early end used") +
      " (the user's own; yours are not limited)",
  };
}

/** Target strings of a rule list, for editing. */
export const targetStrings = (rules: Rule[]) => rules.map(formatTarget);

export function findApps(
  d: Dashboard,
  query: string | undefined,
  platform?: "android" | "macos",
) {
  const terms = (query || "")
      .toLowerCase()
      .split(/[,;|\n]+|\s+or\s+/)
      .map((t) => t.trim())
      .filter(Boolean),
    found = new Map<
      string,
      { name: string; target: string; devices: string[]; protected: boolean }
    >();
  for (const device of d.devices.filter((x) => !x.revoked)) {
    if (platform && device.platform !== platform) continue;
    for (const app of device.catalog || []) {
      const name = app.name.toLowerCase();
      if (
        terms.length &&
        !terms.some((t) => name.includes(t) || app.id.toLowerCase().includes(t))
      )
        continue;
      const target =
          (device.platform === "android" ? "android:" : "mac:") + app.id,
        entry = found.get(target);
      if (entry) entry.devices.push(device.name);
      else
        found.set(target, {
          name: app.name,
          target,
          devices: [device.name],
          protected: !!app.protected,
        });
    }
  }
  const apps = [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
  const limit = terms.length ? 40 : 300;
  return {
    apps: apps.slice(0, limit),
    truncated: apps.length > limit,
    shared: d.devices.some((x) => !x.revoked && x.catalog?.length),
  };
}
