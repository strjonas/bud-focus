// Calendar-like blocks for the dashboard and assistants: one-off and
// recurring, by profile or by target strings, with optional quick open.
// One request may carry many blocks (e.g. a week from a calendar) and is
// validated and committed as a whole.
import { z } from "zod";
import {
  DAY,
  PolicyError,
  validateProfile,
  validateSession,
  type FocusLimits,
  type FocusSession,
  type Rule,
} from "../../packages/core/policy.ts";
import {
  expandSeries,
  localParts,
  localTime,
  parseTarget,
  parseWhen,
  repeatDays,
  repeatSchema,
  ruleKey,
  SERIES_HORIZON_MS,
  withQuick,
  type FocusSeries,
} from "../../packages/core/schedule.ts";
import type { Device, Model } from "./types.ts";

const identifier = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
const tag = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);
export const blockSchema = z
  .object({
    targets: z.array(z.string().min(1).max(260)).min(1).max(50).optional(),
    profile: identifier.optional(),
    start: z.string().min(10).max(40),
    end: z.string().min(10).max(40).optional(),
    minutes: z
      .number()
      .int()
      .min(1)
      .max(366 * 24 * 60)
      .optional(),
    repeat: repeatSchema.optional(),
    until: z.iso.date().optional(),
    goal: z.string().trim().min(1).max(120).optional(),
    devices: z.array(identifier).min(1).max(10).optional(),
    quick: z
      .object({
        targets: z.array(z.string().min(1).max(260)).min(1).max(50),
        minutes: z.number().int().min(1).max(30),
        cooldown: z.number().int().min(0).max(240),
      })
      .strict()
      .optional(),
    tag: tag.optional(),
  })
  .strict();
export const blocksRequestSchema = z
  .object({
    blocks: z.array(blockSchema).min(1).max(60),
    timeZone: z.string().min(1).max(80).optional(),
    idempotencyKey: identifier,
    // End every not-yet-started block and schedule carrying this tag first,
    // so re-planning (e.g. from a calendar) replaces instead of piling up.
    replaceTag: tag.optional(),
  })
  .strict();
export type BlocksRequest = z.infer<typeof blocksRequestSchema>;

const supports = (d: Device, r: Rule) =>
  d.platform === "android"
    ? r.kind === "android_app" ||
      r.kind === "android_feature" ||
      (d.health?.webBlocking === true &&
        (r.kind === "web_domain" || r.kind === "web_path"))
    : r.kind === "mac_app" || r.kind === "web_domain" || r.kind === "web_path";

export function validTimeZone(zone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** Builds sessions and series for a request without touching the model. */
export function planBlocks(
  m: Model,
  input: BlocksRequest,
  now: number,
  limitsFor: (deviceIds: string[]) => FocusLimits,
  protectedDomains: string[],
) {
  const zone = input.timeZone || m.timeZone || "UTC";
  if (!validTimeZone(zone))
    throw new PolicyError("invalid_timezone", "Use an IANA time zone.");
  const devices = m.devices.filter((d) => !d.revoked);
  const sessions: FocusSession[] = [],
    series: FocusSeries[] = [];
  input.blocks.forEach((b, i) => {
    const where = `blocks[${i}]: `;
    const profile = b.profile
      ? m.profiles.find((p) => p.id === b.profile)
      : undefined;
    if (b.profile && !profile)
      throw new PolicyError("unknown_profile", where + "unknown profile.");
    if (!profile && !b.targets)
      throw new PolicyError("no_targets", where + "give targets or a profile.");
    const byKey = new Map<string, Rule>();
    for (const r of profile?.rules || []) byKey.set(ruleKey(r), r);
    for (const t of b.targets || []) {
      const r = parseTarget(t);
      byKey.set(ruleKey(r), byKey.get(ruleKey(r)) || r);
    }
    const rules = withQuick([...byKey.values()], b.quick);
    validateProfile({ id: "check", name: "check", rules }, protectedDomains);
    const deviceIds = b.devices
      ? b.devices
      : devices
          .filter((d) => rules.some((r) => supports(d, r)))
          .map((d) => d.id);
    for (const id of deviceIds) {
      const d = devices.find((x) => x.id === id);
      if (!d)
        throw new PolicyError("unknown_device", where + "unknown device.");
      if (!rules.some((r) => supports(d, r)))
        throw new PolicyError(
          "no_compatible_targets",
          `${where}${d.name} cannot block any of these targets.`,
        );
    }
    if (!deviceIds.length)
      throw new PolicyError(
        "no_device",
        where + "no paired device can block these targets.",
      );
    const start = parseWhen(b.start, zone);
    const end = b.end
      ? parseWhen(b.end, zone)
      : b.minutes
        ? start + b.minutes * 60_000
        : NaN;
    if (!(end > start))
      throw new PolicyError(
        "invalid_interval",
        where + "give an end after the start, or minutes.",
      );
    const name =
      profile?.name || b.goal || (b.targets || []).slice(0, 3).join(", ");
    const base = {
      profileId: profile?.id || "custom",
      profileName: name.slice(0, 80),
      timeZone: zone,
      deviceIds,
      ...(b.goal ? { goal: b.goal } : {}),
      ...(b.tag ? { tag: b.tag } : {}),
    };
    if (!b.repeat) {
      const key = `${input.idempotencyKey}:${i}`;
      sessions.push({
        ...base,
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(end).toISOString(),
        idempotencyKey: key,
        id: crypto.randomUUID(),
        createdAt: new Date(now).toISOString(),
        locked: true,
        rules: structuredClone(rules),
        revision: 1,
        status: "active",
        pauses: [],
      });
      return;
    }
    const first = localParts(start, zone);
    if (b.until && b.until < first.date)
      throw new PolicyError(
        "invalid_until",
        where + "until is before the start.",
      );
    series.push({
      id: "s" + crypto.randomUUID().slice(0, 8),
      rules: structuredClone(rules),
      profileId: base.profileId,
      profileName: base.profileName,
      ...(b.goal ? { goal: b.goal } : {}),
      deviceIds,
      timeZone: zone,
      time: first.time,
      minutes: b.end
        ? Math.round((localParts(end, zone).utc - first.utc) / 60_000)
        : b.minutes!,
      days: repeatDays(b.repeat),
      from: first.date,
      ...(b.until ? { until: b.until } : {}),
      ...(b.tag ? { tag: b.tag } : {}),
      revision: 1,
      status: "active",
      createdAt: new Date(now).toISOString(),
    });
  });
  // Validate everything against the limits of the devices involved.
  const deviceList = devices.map((d) => d.id);
  const pending = [...m.sessions];
  const check = (s: FocusSession) =>
    validateSession(
      stripped(s),
      { id: s.profileId, name: s.profileName || "", rules: s.rules },
      pending,
      deviceList,
      now,
      limitsFor(s.deviceIds),
      true,
    );
  for (const s of sessions) {
    if (Date.parse(s.endsAt) <= now)
      throw new PolicyError("invalid_interval", "A block ends in the past.");
    check(s);
    pending.push(s);
  }
  for (const s of series) {
    if (s.minutes < 1)
      throw new PolicyError(
        "invalid_interval",
        "The recurring local end must follow its start.",
      );
    const first = Math.max(now, localTime(s.from, s.time, s.timeZone));
    const occurrences = expandSeries(s, first, first + SERIES_HORIZON_MS);
    if (!occurrences.length)
      throw new PolicyError(
        "invalid_repeat",
        "No selected weekday occurs before until.",
      );
    for (const occ of occurrences) {
      const o = occurrence(s, occ, now);
      check(o);
      pending.push(o);
    }
  }
  return { sessions, series };
}
// validateSession expects the plain request shape.
const stripped = (s: FocusSession) => ({
  profileId: s.profileId,
  startsAt: s.startsAt,
  endsAt: s.endsAt,
  timeZone: s.timeZone,
  deviceIds: s.deviceIds,
  idempotencyKey: s.idempotencyKey,
  ...(s.goal ? { goal: s.goal } : {}),
});

export function occurrence(
  s: FocusSeries,
  occ: { date: string; start: number; end: number },
  now: number,
): FocusSession {
  const id = `${s.id}.${s.revision}.${occ.date}`;
  return {
    profileId: s.profileId,
    profileName: s.profileName,
    startsAt: new Date(occ.start).toISOString(),
    endsAt: new Date(occ.end).toISOString(),
    timeZone: s.timeZone,
    deviceIds: s.deviceIds,
    idempotencyKey: id,
    ...(s.goal ? { goal: s.goal } : {}),
    ...(s.tag ? { tag: s.tag } : {}),
    id,
    seriesId: s.id,
    createdAt: new Date(now).toISOString(),
    locked: true,
    rules: structuredClone(s.rules),
    revision: 1,
    status: "active",
    pauses: [],
  };
}

/** An edit keeps the occurrence already running under its frozen rules. */
export function runningOccurrence(
  m: Model,
  s: FocusSeries,
  date: string,
  now: number,
) {
  return m.sessions.some(
    (x) =>
      x.seriesId === s.id &&
      x.status !== "ended" &&
      localParts(Date.parse(x.startsAt), s.timeZone).date === date &&
      Date.parse(x.startsAt) <= now &&
      Date.parse(x.endsAt) > now,
  );
}

/** Adds the next occurrences of every active series. Returns whether it changed. */
export function extendSeries(m: Model, now: number) {
  let changed = false;
  for (const s of m.series || []) {
    if (s.status !== "active") continue;
    for (const occ of expandSeries(s, now, now + SERIES_HORIZON_MS)) {
      if (runningOccurrence(m, s, occ.date, now)) continue;
      const o = occurrence(s, occ, now);
      if (m.sessions.some((x) => x.id === o.id)) continue;
      m.sessions.push(o);
      changed = true;
    }
  }
  return changed;
}

/** Explicitly ends occurrences of a series that have not started yet. */
export function endFutureOccurrences(m: Model, seriesId: string, now: number) {
  for (const s of m.sessions)
    if (
      s.seriesId === seriesId &&
      s.status !== "ended" &&
      Date.parse(s.startsAt) > now
    ) {
      s.status = "ended";
      s.revision = (s.revision || 0) + 1;
      s.updatedAt = new Date(now).toISOString();
    }
}

export function seriesSummary(s: FocusSeries) {
  const end =
    s.minutes >= DAY / 60_000 ? `${Math.round(s.minutes / 60)} h` : null;
  const [h, mi] = s.time.split(":").map(Number);
  const until = new Date(Date.UTC(2000, 0, 1, h, mi + s.minutes))
    .toISOString()
    .slice(11, 16);
  return { from: s.time, to: end ? `+${end}` : until };
}
