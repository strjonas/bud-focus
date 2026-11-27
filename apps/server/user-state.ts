import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import {
  DAY,
  HOUR,
  DEFAULT_LIMITS,
  LEGACY_LIMITS,
  POLICY2_LIMITS,
  INITIAL_PROFILE,
  validateProfile,
  validateSession,
  sessionRequestSchema,
  changeSessionSchema,
  expandSchedule,
  isProtectedAndroid,
  isProtectedMac,
  type SessionRequest,
  type FocusSession,
  type Rule,
} from "../../packages/core/policy.ts";
import { hash, randomToken, HttpError } from "./security.ts";
import { targetKey } from "../../packages/core/rules.ts";
import {
  blocksRequestSchema,
  endFutureOccurrences,
  extendSeries,
  planBlocks,
  occurrence,
  runningOccurrence,
} from "./blocks.ts";
import {
  blockScreenSchema,
  localParts,
  parseTarget,
  parseWhen,
  repeatDays,
  repeatSchema,
  withQuick,
  ruleKey,
  expandSeries,
  localTime,
  SERIES_HORIZON_MS,
} from "../../packages/core/schedule.ts";
import type { Env, Model, Device } from "./types.ts";

// Zod errors contain functions that Worker RPC cannot reliably serialize, so
// send a plain description that tells an assistant which field to correct.
function invalidInput(error: z.ZodError) {
  const fields = error.issues
    .slice(0, 4)
    .map((i) => (i.path.length ? i.path.join(".") : "input") + ": " + i.message)
    .join("; ");
  return new HttpError(400, "invalid_input", "Check these fields: " + fields);
}
// Ten characters without look-alikes (0/O, 1/I/L): about 49 bits, typeable
// on a phone. Codes expire after ten minutes and guessing is capped in pair().
const PAIRING_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
function pairingCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  // 256 % 31 leaves a negligible bias for a short-lived single-use code.
  const chars = [...bytes].map((b) => PAIRING_ALPHABET[b % 31]).join("");
  return chars.slice(0, 5) + "-" + chars.slice(5);
}
export function normalizePairingCode(code: string) {
  return code.trim().toUpperCase().replace(/[\s-]/g, "");
}
const HEARTBEAT_MS = 5 * 60_000;
function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw invalidInput(result.error);
  return result.data;
}

export class UserState extends DurableObject<Env> {
  // The table is created on the first write, so reading an account that was
  // never created (or was deleted) stores nothing.
  private stored() {
    return (
      this.ctx.storage.sql
        .exec(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'model'",
        )
        .toArray().length > 0
    );
  }
  private load(): Model {
    const row = this.stored()
      ? this.ctx.storage.sql
          .exec<{ data: string }>("SELECT data FROM model WHERE id = 1")
          .toArray()[0]
      : undefined;
    return row
      ? JSON.parse(row.data)
      : {
          version: 1,
          profiles: [INITIAL_PROFILE],
          sessions: [],
          devices: [],
          pairings: [],
          logins: [],
          loginStates: [],
          receipts: [],
        };
  }
  private save(m: Model) {
    const now = Date.now();
    m.sessions = m.sessions.filter((s) => Date.parse(s.endsAt) > now - 7 * DAY);
    m.pairings = m.pairings.filter((p) => p.expiresAt > now);
    m.logins = m.logins.filter((s) => s.expiresAt > now).slice(-32);
    m.loginStates = m.loginStates.filter((s) => s.expiresAt > now).slice(-32);
    m.webauthnStates = (m.webauthnStates || [])
      .filter((s) => s.expiresAt > now)
      .slice(-32);
    m.pairFailures = (m.pairFailures || []).filter(
      (t) => t > now - 10 * 60_000,
    );
    m.receipts = m.receipts.slice(-100);
    m.blockRequests = (m.blockRequests || []).slice(-50);
    // Ended or finished schedules leave once their last occurrence is old.
    m.series = (m.series || []).filter(
      (s) =>
        m.sessions.some((x) => x.seriesId === s.id) ||
        (s.status === "active" &&
          (!s.until || s.until >= localParts(now, s.timeZone).date)),
    );
    m.events = (m.events || []).slice(-200);
    m.dashboardPauses = (m.dashboardPauses || []).filter((t) => t > now - DAY);
    m.dashboardEnds = (m.dashboardEnds || []).filter((t) => t > now - 7 * DAY);
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS model (id INTEGER PRIMARY KEY CHECK(id = 1), data TEXT NOT NULL)",
    );
    this.ctx.storage.sql.exec(
      "INSERT INTO model (id,data) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
      JSON.stringify(m),
    );
  }
  private publicDevice(d: Device) {
    const { tokenHash, pushToken, ...rest } = d;
    return {
      ...rest,
      catalog: d.catalog?.map((a) => ({
        ...a,
        protected:
          d.platform === "android"
            ? isProtectedAndroid(a.id)
            : isProtectedMac(a.id),
      })),
      pushRegistered: !!pushToken,
      capabilities:
        d.platform === "android"
          ? [
              "android_app",
              "instagram_reels",
              ...(d.health?.shortVideoVersion === 1
                ? ["youtube_shorts", "facebook_reels"]
                : []),
              // Bud for Android 0.3+ reads supported browsers' address bars.
              ...(d.health?.webBlocking === true
                ? ["android_browser_web_domain", "android_browser_web_path"]
                : []),
            ]
          : [
              "mac_app",
              "chrome_web_domain",
              "chrome_web_path",
              // Opt-in content filter in Developer ID builds: every browser and app.
              ...(d.health?.systemWebFilter === true
                ? ["system_web_domain"]
                : []),
            ],
    };
  }
  dashboard() {
    const m = this.load();
    return {
      version: m.version,
      serverTime: new Date().toISOString(),
      timeZone: m.timeZone || null,
      profiles: m.profiles,
      sessions: m.sessions,
      devices: m.devices.map((d) => this.publicDevice(d)),
      limits: DEFAULT_LIMITS,
      receipts: m.receipts,
      events: m.events || [],
      allowance: this.allowance(m),
      series: m.series || [],
      blockScreen: m.blockScreen || {},
      passkeys: (m.passkeys || []).map(
        ({ id, name, createdAt, lastUsedAt }) => ({
          id,
          name,
          createdAt,
          lastUsedAt,
        }),
      ),
    };
  }
  private allowance(m: Model) {
    const now = Date.now(),
      pause = (m.dashboardPauses || []).filter((t) => t > now - DAY),
      end = (m.dashboardEnds || []).filter((t) => t > now - 7 * DAY);
    return {
      pauseAvailable: pause.length === 0,
      endAvailable: end.length === 0,
      pauseResetsAt: pause[0] ? new Date(pause[0] + DAY).toISOString() : null,
      endResetsAt: end[0] ? new Date(end[0] + 7 * DAY).toISOString() : null,
    };
  }
  private event(
    m: Model,
    actor: "dashboard" | "assistant" | "device",
    action: string,
    sessionId?: string,
    reason?: string,
  ) {
    (m.events ??= []).push({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      actor,
      action,
      sessionId,
      reason,
    });
  }
  private broadcast(m: Model) {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(JSON.stringify({ type: "policy_changed", version: m.version }));
      } catch {
        /* Authenticated clients reconnect. */
      }
    }
  }
  saveProfile(
    input: unknown,
    actor: "dashboard" | "assistant" | "device" = "dashboard",
  ) {
    let profile;
    try {
      profile = validateProfile(input, [
        new URL(this.env.PUBLIC_ORIGIN).hostname,
      ]);
    } catch (error) {
      if (error instanceof z.ZodError) throw invalidInput(error);
      throw error;
    }
    const m = this.load();
    if (!m.profiles.some((p) => p.id === profile.id) && m.profiles.length >= 20)
      throw new HttpError(
        409,
        "profile_limit",
        "At most 20 profiles are allowed.",
      );
    m.profiles = [...m.profiles.filter((p) => p.id !== profile.id), profile];
    m.version++;
    this.event(m, actor, "profile_saved");
    this.save(m);
    this.broadcast(m);
    return profile;
  }
  deleteProfile(
    id: string,
    actor: "dashboard" | "assistant" | "device" = "dashboard",
  ) {
    const m = this.load();
    if (!m.profiles.some((p) => p.id === id))
      throw new HttpError(404, "unknown_profile", "Profile does not exist.");
    m.profiles = m.profiles.filter((p) => p.id !== id);
    m.version++;
    this.event(m, actor, "profile_deleted");
    this.save(m);
    this.broadcast(m);
    return { ok: true };
  }
  // The strictest limits among the selected devices' Bud versions.
  private clientLimits(m: Model, ids: string[]) {
    const lowest = Math.min(
      ...ids.map((id) =>
        Number(m.devices.find((d) => d.id === id)?.health?.policyVersion || 0),
      ),
    );
    return lowest >= 3
      ? DEFAULT_LIMITS
      : lowest >= 2
        ? POLICY2_LIMITS
        : LEGACY_LIMITS;
  }
  /** One request may create many one-off and recurring blocks at once. */
  createBlocks(value: unknown, actor: "dashboard" | "assistant" = "dashboard") {
    const input = parseInput(blocksRequestSchema, value),
      m = this.load(),
      now = Date.now();
    const previous = (m.blockRequests || []).find(
      (r) => r.key === input.idempotencyKey,
    );
    if (previous)
      return {
        sessions: m.sessions.filter((s) => previous.sessionIds.includes(s.id)),
        series: (m.series || []).filter((s) =>
          previous.seriesIds.includes(s.id),
        ),
        replaced: 0,
        version: m.version,
        delivery: "previously accepted",
      };
    let replaced = 0;
    if (input.replaceTag) {
      for (const s of m.series || [])
        if (s.tag === input.replaceTag && s.status === "active") {
          s.status = "ended";
          endFutureOccurrences(m, s.id, now);
          replaced++;
        }
      for (const s of m.sessions)
        if (
          s.tag === input.replaceTag &&
          s.status !== "ended" &&
          Date.parse(s.startsAt) > now
        ) {
          s.status = "ended";
          s.revision = (s.revision || 0) + 1;
          replaced++;
        }
    }
    const plan = planBlocks(m, input, now, (ids) => this.clientLimits(m, ids), [
      new URL(this.env.PUBLIC_ORIGIN).hostname,
    ]);
    for (const block of [...plan.sessions, ...plan.series])
      this.checkTargets(m, block.deviceIds, block.rules);
    m.sessions.push(...plan.sessions);
    (m.series ??= []).push(...plan.series);
    extendSeries(m, now);
    m.timeZone = input.timeZone || m.timeZone;
    (m.blockRequests ??= []).push({
      key: input.idempotencyKey,
      sessionIds: plan.sessions.map((s) => s.id),
      seriesIds: plan.series.map((s) => s.id),
      at: now,
    });
    m.version++;
    this.event(
      m,
      actor,
      plan.series.length ? "schedule_created" : "session_created",
      plan.sessions[0]?.id,
      input.blocks[0].goal,
    );
    this.save(m);
    this.broadcast(m);
    if (plan.series.length) void this.ensureAlarm();
    return {
      sessions: plan.sessions,
      series: plan.series,
      replaced,
      version: m.version,
      delivery: "server accepted; device acknowledgements pending",
    };
  }
  /** Change or end a recurring schedule as a whole. */
  changeSeries(
    value: unknown,
    actor: "dashboard" | "assistant" | "device" = "dashboard",
    deviceId?: string,
  ) {
    const input = parseInput(
        z
          .object({
            seriesId: z.string().min(1).max(64),
            action: z.enum(["end", "update"]),
            reason: z.string().trim().min(3).max(500),
            start: z.string().max(40).optional(),
            minutes: z
              .number()
              .int()
              .min(1)
              .max(366 * 24 * 60)
              .optional(),
            repeat: repeatSchema.optional(),
            until: z.iso.date().nullable().optional(),
            targets: z
              .array(z.string().min(1).max(260))
              .min(1)
              .max(50)
              .optional(),
            quick: z
              .object({
                targets: z.array(z.string()).min(1).max(50),
                minutes: z.number().int().min(1).max(30),
                cooldown: z.number().int().min(0).max(240),
              })
              .strict()
              .optional(),
            goal: z.string().trim().min(1).max(120).optional(),
          })
          .strict(),
        value,
      ),
      m = this.load(),
      now = Date.now(),
      s = (m.series || []).find((x) => x.id === input.seriesId);
    if (!s || s.status !== "active")
      throw new HttpError(404, "unknown_schedule", "This schedule has ended.");
    if (deviceId && !s.deviceIds.includes(deviceId))
      throw new HttpError(
        403,
        "foreign_schedule",
        "This schedule does not include this device.",
      );
    const coached = actor === "assistant";
    const running = m.sessions.filter(
      (x) =>
        x.seriesId === s.id &&
        x.status !== "ended" &&
        Date.parse(x.startsAt) <= now &&
        Date.parse(x.endsAt) > now,
    );
    for (const item of m.sessions.filter(
      (x) =>
        x.seriesId === s.id &&
        x.status !== "ended" &&
        Date.parse(x.endsAt) > now,
    ))
      this.checkCompatible(m, item);
    if (input.action === "end") {
      // Cancelling a commitment by hand uses the weekly early end.
      if (!coached) {
        if (!this.allowance(m).endAvailable)
          throw new HttpError(
            409,
            "end_limit",
            "The dashboard allows one early end every seven days.",
          );
        (m.dashboardEnds ??= []).push(now);
      }
      s.status = "ended";
      endFutureOccurrences(m, s.id, now);
      for (const r of running) {
        r.status = "ended";
        r.revision = (r.revision || 0) + 1;
      }
    } else {
      if (!coached)
        throw new HttpError(
          403,
          "assistant_required",
          "Ask your assistant to change a committed schedule.",
        );
      endFutureOccurrences(m, s.id, now);
      if (input.start) {
        const at = parseWhen(input.start, s.timeZone),
          p = localParts(at, s.timeZone);
        s.time = p.time;
        s.from = p.date;
      }
      if (input.minutes) s.minutes = input.minutes;
      if (input.repeat) s.days = repeatDays(input.repeat);
      if (input.until !== undefined) {
        if (input.until) s.until = input.until;
        else delete s.until;
      }
      if (input.targets) s.rules = input.targets.map(parseTarget);
      if (input.quick || input.targets)
        s.rules = withQuick(
          s.rules.map((r) => {
            const { quick: _, ...rest } = r as Rule & { quick?: unknown };
            return rest as Rule;
          }),
          input.quick,
        );
      if (input.goal) s.goal = input.goal;
      validateProfile({ id: "check", name: "check", rules: s.rules }, [
        new URL(this.env.PUBLIC_ORIGIN).hostname,
      ]);
      if (s.until && s.until < s.from)
        throw new HttpError(
          400,
          "invalid_until",
          "Until is before the schedule start.",
        );
      this.checkTargets(m, s.deviceIds, s.rules);
      s.revision++;
      const first = Math.max(now, localTime(s.from, s.time, s.timeZone));
      const upcoming = expandSeries(s, first, first + SERIES_HORIZON_MS);
      if (!upcoming.length)
        throw new HttpError(
          400,
          "invalid_repeat",
          "No selected weekday occurs before until.",
        );
      const pending = [...m.sessions];
      for (const occ of upcoming) {
        if (runningOccurrence(m, s, occ.date, now)) continue;
        const item = occurrence(s, occ, now);
        validateSession(
          {
            profileId: item.profileId,
            startsAt: item.startsAt,
            endsAt: item.endsAt,
            timeZone: item.timeZone,
            deviceIds: item.deviceIds,
            idempotencyKey: item.idempotencyKey,
          },
          { id: s.profileId, name: s.profileName, rules: s.rules },
          pending,
          m.devices.filter((d) => !d.revoked).map((d) => d.id),
          now,
          this.clientLimits(m, s.deviceIds),
          true,
        );
        pending.push(item);
      }
      extendSeries(m, now);
    }
    m.version++;
    this.event(
      m,
      actor,
      input.action === "end" ? "schedule_ended" : "schedule_updated",
      undefined,
      input.reason,
    );
    this.save(m);
    this.broadcast(m);
    return { series: s, version: m.version };
  }
  setBlockScreen(value: unknown) {
    const theme = parseInput(blockScreenSchema, value),
      m = this.load();
    m.blockScreen = theme;
    m.version++;
    this.event(m, "assistant", "block_screen_styled");
    this.save(m);
    this.broadcast(m);
    return { blockScreen: theme, version: m.version };
  }
  // Keeps recurring schedules expanded ahead, even when no device asks.
  private async ensureAlarm() {
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 6 * HOUR);
  }
  async alarm() {
    const m = this.load();
    if (extendSeries(m, Date.now())) {
      m.version++;
      this.save(m);
      this.broadcast(m);
    }
    if ((m.series || []).some((s) => s.status === "active"))
      await this.ctx.storage.setAlarm(Date.now() + 6 * HOUR);
  }
  private checkTargets(m: Model, ids: string[], rules: Rule[]) {
    for (const d of m.devices.filter((d) => !d.revoked && ids.includes(d.id))) {
      if (
        d.platform === "android" &&
        d.health?.shortVideoVersion !== 1 &&
        rules.some(
          (r) =>
            r.kind === "android_feature" && r.feature !== "instagram_reels",
        )
      )
        throw new HttpError(
          409,
          "update_required",
          `Update Bud on ${d.name} before blocking Shorts or Facebook Reels.`,
        );
      if (
        !rules.some((r) =>
          d.platform === "android"
            ? r.kind === "android_app" ||
              r.kind === "android_feature" ||
              (d.health?.webBlocking === true &&
                (r.kind === "web_domain" || r.kind === "web_path"))
            : r.kind === "mac_app" ||
              r.kind === "web_domain" ||
              r.kind === "web_path",
        )
      )
        throw new HttpError(
          400,
          "no_compatible_targets",
          `This profile has no supported targets on ${d.name}. Choose another device or add targets for it.`,
        );
    }
  }
  private checkCompatible(m: Model, s: FocusSession) {
    const targets = m.devices.filter(
      (d) => !d.revoked && s.deviceIds.includes(d.id),
    );
    if (
      targets.some(
        (d) =>
          Number(d.health?.policyVersion || 0) < 2 ||
          (d.platform === "macos" &&
            Number(d.health?.chromePolicyVersion || 0) < 2 &&
            // The system filter applies revisions to whole-site rules itself.
            s.rules.some((r) =>
              d.health?.systemWebFilter === true
                ? r.kind === "web_path"
                : r.kind === "web_domain" || r.kind === "web_path",
            )),
      )
    )
      throw new HttpError(
        409,
        "update_required",
        "Update Bud and its Chrome extension on the selected devices before editing an installed block.",
      );
  }
  createSession(
    value: unknown,
    actor: "dashboard" | "assistant" | "device" = "dashboard",
  ) {
    const input = parseInput(sessionRequestSchema, value);
    const m = this.load();
    const profile = m.profiles.find((p) => p.id === input.profileId);
    if (!profile)
      throw new HttpError(404, "unknown_profile", "Profile does not exist.");
    const previous = m.sessions.find(
      (s) => s.idempotencyKey === input.idempotencyKey,
    );
    if (previous) {
      const same =
        ["profileId", "startsAt", "endsAt", "timeZone"].every(
          (k) =>
            previous[k as keyof SessionRequest] ===
            input[k as keyof SessionRequest],
        ) &&
        JSON.stringify(previous.deviceIds) === JSON.stringify(input.deviceIds);
      if (!same)
        throw new HttpError(
          409,
          "idempotency_conflict",
          "This key already created a different session.",
        );
      return {
        session: previous,
        version: m.version,
        delivery: "previously accepted" as const,
      };
    }
    this.checkTargets(m, input.deviceIds, profile.rules);
    const request = validateSession(
      input,
      profile,
      m.sessions,
      m.devices.filter((d) => !d.revoked).map((d) => d.id),
      Date.now(),
      this.clientLimits(m, input.deviceIds),
    );
    const session: FocusSession = {
      ...request,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      locked: true,
      rules: structuredClone(profile.rules),
      profileName: profile.name,
      revision: 1,
      status: "active",
      pauses: [],
    };
    m.sessions.push(session);
    m.version++;
    m.timeZone = input.timeZone;
    this.event(m, actor, "session_created", session.id, input.goal);
    this.save(m);
    this.broadcast(m);
    return {
      session,
      version: m.version,
      delivery: "server accepted; device acknowledgements pending" as const,
    };
  }
  createSchedule(
    input: unknown,
    actor: "dashboard" | "assistant" = "dashboard",
  ) {
    const requests = expandSchedule(input),
      m = this.load(),
      sessions: FocusSession[] = [],
      now = Date.now();
    let added = false;
    for (const request of requests) {
      const old = m.sessions.find(
        (s) => s.idempotencyKey === request.idempotencyKey,
      );
      if (old) {
        if (
          ["profileId", "startsAt", "endsAt", "timeZone"].some(
            (k) =>
              old[k as keyof SessionRequest] !==
              request[k as keyof SessionRequest],
          ) ||
          JSON.stringify(old.deviceIds) !== JSON.stringify(request.deviceIds)
        )
          throw new HttpError(
            409,
            "idempotency_conflict",
            "This schedule key already created different intervals.",
          );
        sessions.push(old);
        continue;
      }
      const profile = m.profiles.find((p) => p.id === request.profileId);
      if (!profile)
        throw new HttpError(404, "unknown_profile", "Profile does not exist.");
      this.checkTargets(m, request.deviceIds, profile.rules);
      validateSession(
        request,
        profile,
        m.sessions,
        m.devices.filter((d) => !d.revoked).map((d) => d.id),
        now,
        this.clientLimits(m, request.deviceIds),
      );
      const s: FocusSession = {
        ...request,
        id: crypto.randomUUID(),
        createdAt: new Date(now).toISOString(),
        locked: true,
        rules: structuredClone(profile.rules),
        profileName: profile.name,
        revision: 1,
        status: "active",
        pauses: [],
      };
      m.sessions.push(s);
      sessions.push(s);
      added = true;
    }
    if (added) {
      m.version++;
      m.timeZone = requests[0].timeZone;
      this.event(m, actor, "schedule_created", undefined, requests[0].goal);
      this.save(m);
      this.broadcast(m);
    }
    return {
      sessions,
      version: m.version,
      delivery: added
        ? "server accepted; device acknowledgements pending"
        : "previously accepted",
    };
  }
  changeSession(
    value: unknown,
    actor: "dashboard" | "assistant" | "device" = "dashboard",
    deviceId?: string,
  ) {
    const input = parseInput(changeSessionSchema, value),
      m = this.load(),
      s = m.sessions.find((s) => s.id === input.sessionId),
      now = Date.now();
    if (!s || s.status === "ended" || Date.parse(s.endsAt) <= now)
      throw new HttpError(
        404,
        "inactive_session",
        "This session has already ended.",
      );
    if (deviceId && !s.deviceIds.includes(deviceId))
      throw new HttpError(
        403,
        "foreign_session",
        "This session does not include this device.",
      );
    this.checkCompatible(m, s);
    const coached = actor === "assistant",
      allowance = this.allowance(m);
    let assistantPausedUntil: string | undefined;
    if (input.action === "pause") {
      if (Date.parse(s.startsAt) > now)
        throw new HttpError(
          400,
          "not_started",
          "Only an active session can be paused.",
        );
      if (!coached) {
        // Old paired clients sent five minutes. Honor the same daily action,
        // but always apply the owner's current two-minute, all-block rule.
        if (
          !allowance.pauseAvailable ||
          ![2, 5].includes(input.minutes || 0) ||
          input.rules
        )
          throw new HttpError(
            409,
            "pause_limit",
            "One two-minute emergency brake is available every 24 hours.",
          );
        const until = now + 2 * 60_000;
        // Include installed blocks starting during the brake, so an overlap or
        // imminent scheduled start cannot silently keep a distraction closed.
        const affected = m.sessions.filter(
          (block) =>
            block.status !== "ended" &&
            Date.parse(block.endsAt) > now &&
            Date.parse(block.startsAt) < until,
        );
        for (const block of affected) {
          this.checkCompatible(m, block);
          if (
            (block.pauses || []).filter((p) => Date.parse(p.endsAt) > now)
              .length >= 8
          )
            throw new HttpError(
              409,
              "exception_limit",
              "Too many simultaneous exceptions. Ask your assistant to help.",
            );
        }
        // Validate every adapter before spending the allowance or changing any
        // block. This mutation has no awaits and is saved/broadcast once.
        for (const block of affected) {
          block.pauses = [
            ...(block.pauses || [])
              .filter((p) => Date.parse(p.endsAt) > now - DAY)
              .slice(-63),
            {
              id: crypto.randomUUID(),
              startsAt: new Date(
                Math.max(now, Date.parse(block.startsAt)),
              ).toISOString(),
              endsAt: new Date(
                Math.min(Date.parse(block.endsAt), until),
              ).toISOString(),
              source: "dashboard",
              reason: "Two-minute emergency brake",
            },
          ];
          block.revision = (block.revision || 0) + 1;
          block.updatedAt = new Date(now).toISOString();
        }
        (m.dashboardPauses ??= []).push(now);
        m.version++;
        this.event(
          m,
          actor,
          "emergency_brake",
          s.id,
          "Two-minute emergency brake on all devices",
        );
        this.save(m);
        this.broadcast(m);
        return {
          session: s,
          version: m.version,
          allowance: this.allowance(m),
          pausedUntil: new Date(until).toISOString(),
          affected: affected.length,
          delivery: "server accepted; device acknowledgements pending",
        };
      }
      if (!input.minutes)
        throw new HttpError(
          400,
          "minutes_required",
          "Provide an exception duration in minutes.",
        );
      if (
        input.rules?.some(
          (r) =>
            !s.rules.some((existing) => targetKey(r) === targetKey(existing)),
        )
      )
        throw new HttpError(
          400,
          "unknown_target",
          "An exception can only cover targets already in this session.",
        );
      const until = now + input.minutes * 60_000;
      const selected = input.rules || s.rules;
      const affected = m.sessions.filter(
        (block) =>
          (block.id === s.id ||
            (s.seriesId && block.seriesId === s.seriesId)) &&
          block.status !== "ended" &&
          Date.parse(block.endsAt) > now &&
          Date.parse(block.startsAt) < until &&
          block.rules.some((r) =>
            selected.some((target) => targetKey(r) === targetKey(target)),
          ),
      );
      // Validate all occurrences before mutating; a midnight boundary must not
      // shorten a requested opening, nor change a different commitment.
      for (const block of affected) {
        this.checkCompatible(m, block);
        if (
          (block.pauses || []).filter((p) => Date.parse(p.endsAt) > now)
            .length >= 8
        )
          throw new HttpError(
            409,
            "exception_limit",
            "Too many simultaneous exceptions.",
          );
      }
      for (const block of affected) {
        const end = Math.min(Date.parse(block.endsAt), until);
        block.pauses = [
          ...(block.pauses || [])
            .filter((p) => Date.parse(p.endsAt) > now - DAY)
            .slice(-63),
          {
            id: crypto.randomUUID(),
            startsAt: new Date(
              Math.max(now, Date.parse(block.startsAt)),
            ).toISOString(),
            endsAt: new Date(end).toISOString(),
            source: "assistant",
            reason: input.reason,
            rules: block.rules.filter((r) =>
              selected.some((target) => targetKey(r) === targetKey(target)),
            ),
          },
        ];
        if (block.id !== s.id) {
          block.revision = (block.revision || 0) + 1;
          block.updatedAt = new Date(now).toISOString();
        }
      }
      assistantPausedUntil = new Date(
        Math.max(
          ...affected.map((block) => Math.min(Date.parse(block.endsAt), until)),
        ),
      ).toISOString();
    } else if (input.action === "end") {
      if (!coached && !allowance.endAvailable)
        throw new HttpError(
          409,
          "end_limit",
          "The dashboard allows one early end every seven days.",
        );
      s.status = "ended";
      if (!coached) (m.dashboardEnds ??= []).push(now);
    } else {
      if (!coached)
        throw new HttpError(
          403,
          "assistant_required",
          "Ask your assistant to change a committed session.",
        );
      // New targets come either from a profile or directly as rules.
      const profile = input.profileId
        ? m.profiles.find((p) => p.id === input.profileId)
        : input.rules
          ? {
              id: s.profileId,
              name: s.profileName || s.profileId,
              rules: validateProfile(
                { id: "check", name: "check", rules: input.rules },
                [new URL(this.env.PUBLIC_ORIGIN).hostname],
              ).rules,
            }
          : {
              id: s.profileId,
              name: s.profileName || s.profileId,
              rules: s.rules,
            };
      if (!profile)
        throw new HttpError(404, "unknown_profile", "Profile does not exist.");
      const request = {
        profileId: profile.id,
        startsAt: input.startsAt || s.startsAt,
        endsAt: input.endsAt || s.endsAt,
        timeZone: s.timeZone,
        deviceIds: s.deviceIds,
        idempotencyKey: s.idempotencyKey,
      };
      this.checkTargets(m, s.deviceIds, profile.rules);
      validateSession(
        request,
        profile,
        m.sessions.filter((other) => other.id !== s.id),
        m.devices.filter((d) => !d.revoked).map((d) => d.id),
        now,
        this.clientLimits(m, s.deviceIds),
        request.startsAt === s.startsAt,
      );
      s.profileId = profile.id;
      s.profileName = profile.name;
      s.rules = structuredClone(profile.rules);
      s.startsAt = request.startsAt;
      s.endsAt = request.endsAt;
      if (input.goal) s.goal = input.goal;
      s.pauses = [];
    }
    s.revision = (s.revision || 0) + 1;
    s.updatedAt = new Date(now).toISOString();
    m.version++;
    this.event(m, actor, input.action, s.id, input.reason);
    this.save(m);
    this.broadcast(m);
    return {
      session: s,
      version: m.version,
      allowance: this.allowance(m),
      ...(assistantPausedUntil ? { pausedUntil: assistantPausedUntil } : {}),
      delivery: "server accepted; device acknowledgements pending",
    };
  }
  uploadCatalog(id: string, value: unknown) {
    const input = parseInput(
        z
          .object({
            apps: z
              .array(
                z
                  .object({
                    id: z
                      .string()
                      .min(3)
                      .max(200)
                      .regex(
                        /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+$/,
                      ),
                    name: z
                      .string()
                      .trim()
                      .min(1)
                      .max(80)
                      .regex(/^[^\x00-\x1f\x7f]+$/),
                  })
                  .strict(),
              )
              .max(400),
          })
          .strict(),
        value,
      ),
      m = this.load(),
      d = m.devices.find((d) => d.id === id && !d.revoked);
    if (!d)
      throw new HttpError(
        401,
        "device_unauthorized",
        "Device is not authorized.",
      );
    d.catalog = Array.from(
      new Map(input.apps.map((a) => [a.id, a])).values(),
    ).sort((a, b) => a.name.localeCompare(b.name));
    d.catalogUpdatedAt = new Date().toISOString();
    this.save(m);
    return { ok: true };
  }
  saveDeviceProfile(id: string, value: unknown) {
    const input = parseInput(
        z
          .object({
            id: z
              .string()
              .min(1)
              .max(128)
              .regex(/^[a-zA-Z0-9_.:-]+$/),
            name: z.string().trim().min(1).max(80),
            apps: z.array(z.string()).max(50),
            reels: z.boolean(),
          })
          .strict(),
        value,
      ),
      m = this.load(),
      d = m.devices.find((d) => d.id === id && !d.revoked);
    if (!d || d.platform !== "android")
      throw new HttpError(
        403,
        "android_required",
        "Use the paired Android app.",
      );
    const existing = m.profiles.find((p) => p.id === input.id);
    if (
      input.apps.some(
        (pkg) =>
          isProtectedAndroid(pkg) ||
          (!d.catalog?.some((app) => app.id === pkg) &&
            !existing?.rules.some(
              (r) => r.kind === "android_app" && r.packageId === pkg,
            )),
      )
    )
      throw new HttpError(
        400,
        "unknown_target",
        "Select unprotected apps from this phone’s shared catalog.",
      );
    const rules: Rule[] = [
      ...(existing?.rules.filter(
        (r) =>
          r.kind !== "android_app" &&
          !(r.kind === "android_feature" && r.feature === "instagram_reels"),
      ) || []),
      ...Array.from(new Set(input.apps)).map((packageId) => ({
        kind: "android_app" as const,
        packageId,
      })),
      ...(input.reels
        ? [
            {
              kind: "android_feature" as const,
              packageId: "com.instagram.android" as const,
              feature: "instagram_reels" as const,
            },
          ]
        : []),
    ];
    const profile = this.saveProfile(
      { id: input.id, name: input.name, rules },
      "device",
    );
    if (!existing) {
      const updated = this.load(),
        device = updated.devices.find((d) => d.id === id)!;
      (device.profileIds ??= []).push(profile.id);
      this.save(updated);
    }
    return profile;
  }
  deleteDeviceProfile(deviceId: string, id: string) {
    const d = this.load().devices.find((d) => d.id === deviceId && !d.revoked);
    if (!d?.profileIds?.includes(id))
      throw new HttpError(
        403,
        "profile_owner",
        "This phone can delete only profiles it created. Use the owner dashboard for other profiles.",
      );
    return this.deleteProfile(id, "device");
  }
  createDeviceSession(id: string, value: unknown) {
    const input = parseInput(sessionRequestSchema, value);
    if (input.deviceIds.length !== 1 || input.deviceIds[0] !== id)
      throw new HttpError(
        403,
        "foreign_device",
        "The native quick session applies only to this device. Use the owner dashboard for other devices.",
      );
    return this.createSession(input, "device");
  }
  receipt(id: string) {
    parseInput(
      z
        .string()
        .min(1)
        .max(100)
        .regex(/^[a-zA-Z0-9_.:-]+$/),
      id,
    );
    const m = this.load();
    let receipt = m.receipts.find((r) => r.id === id);
    if (!receipt) {
      receipt = { id, createdAt: new Date().toISOString() };
      m.receipts.push(receipt);
      this.save(m);
    }
    return receipt;
  }
  async newPairing() {
    const code = pairingCode();
    const codeHash = await hash(normalizePairingCode(code));
    const m = this.load();
    m.pairings.push({ codeHash, expiresAt: Date.now() + 10 * 60_000 });
    m.pairings = m.pairings.slice(-5);
    this.save(m);
    return {
      code,
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    };
  }
  async pair(input: unknown) {
    const p = parseInput(
      z
        .object({
          code: z.string().min(8).max(100),
          name: z.string().trim().min(1).max(80),
          platform: z.enum(["android", "macos"]),
        })
        .strict(),
      input,
    );
    const [codeHash, token] = [
      await hash(normalizePairingCode(p.code)),
      randomToken(),
    ];
    const id = crypto.randomUUID();
    const tokenHash = await hash(id + "." + token);
    // No await between reading and committing: consuming the code is serialized.
    const m = this.load();
    const pairing = m.pairings.find(
      (x) => x.codeHash === codeHash && x.expiresAt > Date.now(),
    );
    if (!pairing) {
      // Short typeable codes: after 20 wrong guesses in ten minutes every
      // outstanding code is void, so guessing one stays impractical.
      m.pairFailures = [...(m.pairFailures || []), Date.now()];
      if (m.pairFailures.length >= 20) {
        m.pairings = [];
        m.pairFailures = [];
      }
      this.save(m);
      throw new HttpError(
        403,
        "pairing_invalid",
        "Pairing code is invalid or expired.",
      );
    }
    if (m.devices.filter((d) => !d.revoked).length >= 10)
      throw new HttpError(
        409,
        "device_limit",
        "At most 10 devices may be paired.",
      );
    m.pairings = m.pairings.filter((x) => x !== pairing);
    m.devices.push({
      id,
      name: p.name,
      platform: p.platform,
      tokenHash,
      createdAt: new Date().toISOString(),
      revoked: false,
      acknowledgedVersion: 0,
    });
    m.version++;
    this.save(m);
    return { deviceId: id, token: id + "." + token };
  }
  async authenticateDevice(token: string) {
    const tokenHash = await hash(token);
    const d = this.load().devices.find(
      (d) => d.tokenHash === tokenHash && !d.revoked,
    );
    if (!d)
      throw new HttpError(
        401,
        "device_unauthorized",
        "Device is not authorized.",
      );
    return this.publicDevice(d);
  }
  deviceState(id: string) {
    const m = this.load();
    if (!m.devices.some((d) => d.id === id && !d.revoked))
      throw new HttpError(
        401,
        "device_unauthorized",
        "Device is not authorized.",
      );
    if (extendSeries(m, Date.now())) {
      m.version++;
      this.save(m);
      this.broadcast(m);
    }
    return {
      version: m.version,
      policyVersion: 3,
      blockScreen: m.blockScreen || {},
      serverTime: new Date().toISOString(),
      deviceId: id,
      sessions: m.sessions.filter((s) => s.deviceIds.includes(id)),
      limits: DEFAULT_LIMITS,
      profiles: m.profiles.map((p) => ({
        ...p,
        canDeleteOnDevice:
          m.devices.find((d) => d.id === id)?.profileIds?.includes(p.id) ||
          false,
      })),
      allowance: this.allowance(m),
    };
  }
  acknowledge(id: string, input: unknown) {
    const ack = parseInput(
      z
        .object({
          version: z.number().int().nonnegative(),
          accessibilityEnabled: z.boolean().optional(),
          exactAlarms: z.boolean().optional(),
          chromeConnected: z.boolean().optional(),
          webBlocking: z.boolean().optional(),
          shortVideoVersion: z.literal(1).optional(),
          systemWebFilter: z.boolean().optional(),
          chromeAppliedVersion: z.number().int().nonnegative().optional(),
          policyVersion: z.number().int().min(1).max(3).optional(),
          chromePolicyVersion: z.number().int().min(1).max(2).optional(),
          lastPushReceivedAt: z
            .number()
            .int()
            .nonnegative()
            .max(Date.now() + 60_000)
            .optional(),
          pushToken: z.string().max(4096).nullable().optional(),
        })
        .strict(),
      input,
    );
    const m = this.load();
    const d = m.devices.find((d) => d.id === id && !d.revoked);
    if (!d || ack.version > m.version)
      throw new HttpError(400, "invalid_ack", "Acknowledgement is not valid.");
    const { pushToken, version, ...health } = ack,
      now = Date.now(),
      merged = { ...d.health, ...health },
      // A repeated heartbeat changes nothing but "last seen". Persist that at
      // most every five minutes; "not seen" warnings start after two hours.
      unchanged =
        version <= d.acknowledgedVersion &&
        JSON.stringify(merged) === JSON.stringify(d.health || {}) &&
        (typeof pushToken !== "string" || pushToken === d.pushToken) &&
        now - Date.parse(d.acknowledgedAt || "0") < HEARTBEAT_MS &&
        (ack.chromeAppliedVersion === undefined ||
          now - Date.parse(d.chromeAcknowledgedAt || "0") < HEARTBEAT_MS);
    if (unchanged) return { ok: true };
    d.acknowledgedVersion = Math.max(d.acknowledgedVersion, version);
    d.acknowledgedAt = new Date(now).toISOString();
    d.health = merged;
    if (ack.chromeAppliedVersion !== undefined)
      d.chromeAcknowledgedAt = new Date(now).toISOString();
    if (typeof pushToken === "string") d.pushToken = pushToken;
    this.save(m);
    return { ok: true };
  }
  // The two most frequent device requests authenticate and act in one call,
  // halving object requests on the polling path.
  async stateWithToken(token: string) {
    return this.deviceState((await this.authenticateDevice(token)).id);
  }
  async acknowledgeWithToken(token: string, input: unknown) {
    return this.acknowledge((await this.authenticateDevice(token)).id, input);
  }
  pushDevices() {
    return this.load()
      .devices.filter(
        (d) => !d.revoked && d.platform === "android" && d.pushToken,
      )
      .map((d) => ({ id: d.id, token: d.pushToken! }));
  }
  recordPushAttempt(
    id: string,
    status: "accepted" | "failed",
    httpStatus?: number,
    reason?: string,
  ) {
    const m = this.load(),
      d = m.devices.find((d) => d.id === id && !d.revoked);
    if (d) {
      d.pushAttempt = {
        at: new Date().toISOString(),
        status,
        httpStatus,
        reason,
      };
      this.save(m);
    }
  }
  revokeDevice(id: string) {
    const m = this.load();
    const d = m.devices.find((d) => d.id === id);
    if (d) {
      d.revoked = true;
      d.pushToken = undefined;
      this.save(m);
    }
    for (const ws of this.ctx.getWebSockets())
      if (ws.deserializeAttachment()?.deviceId === id)
        ws.close(1008, "Device revoked");
    return { ok: true };
  }
  async newLogin() {
    const token = randomToken(),
      csrf = randomToken();
    const tokenHash = await hash(token);
    const m = this.load();
    m.logins.push({
      tokenHash,
      csrf,
      expiresAt: Date.now() + 14 * 24 * 60 * 60_000,
    });
    this.save(m);
    return { token, csrf };
  }
  async login(token: string) {
    const h = await hash(token);
    return (
      this.load().logins.find(
        (s) => s.tokenHash === h && s.expiresAt > Date.now(),
      ) ?? null
    );
  }
  async logout(token: string) {
    const h = await hash(token);
    const m = this.load();
    m.logins = m.logins.filter((s) => s.tokenHash !== h);
    this.save(m);
  }
  async beginLogin(returnPath: string) {
    const state = randomToken(),
      binding = randomToken(),
      verifier = randomToken();
    const stateHash = await hash(state),
      bindingHash = await hash(binding);
    const m = this.load();
    m.loginStates.push({
      stateHash,
      bindingHash,
      verifier,
      returnPath,
      expiresAt: Date.now() + 10 * 60_000,
    });
    this.save(m);
    return { state, binding, verifier };
  }
  async finishLogin(state: string, binding: string) {
    const stateHash = await hash(state),
      bindingHash = await hash(binding);
    const m = this.load();
    const found = m.loginStates.find(
      (s) =>
        s.stateHash === stateHash &&
        s.bindingHash === bindingHash &&
        s.expiresAt > Date.now(),
    );
    if (!found)
      throw new HttpError(400, "login_expired", "Login expired. Start again.");
    m.loginStates = m.loginStates.filter((s) => s !== found);
    this.save(m);
    return { verifier: found.verifier, returnPath: found.returnPath };
  }
  // Passkeys. Verification runs in the Worker; this object stores the
  // challenges and credentials so each challenge is used at most once.
  passkeyCredentials() {
    return (this.load().passkeys || []).map(
      ({ id, publicKey, counter, transports }) => ({
        id,
        publicKey,
        counter,
        transports,
      }),
    );
  }
  async beginWebauthn(
    purpose: "login" | "register",
    challenge: string,
    returnPath: string,
    setupHash?: string,
  ) {
    const binding = randomToken();
    // Finish asynchronous work before reading the model. A concurrent RPC
    // must not be overwritten by a stale snapshot after hashing completes.
    const bindingHash = await hash(binding);
    const m = this.load();
    (m.webauthnStates ??= []).push({
      bindingHash,
      challenge,
      purpose,
      setupHash,
      returnPath,
      expiresAt: Date.now() + 5 * 60_000,
    });
    this.save(m);
    return { binding };
  }
  async takeWebauthn(binding: string, purpose: "login" | "register") {
    const bindingHash = await hash(binding);
    const m = this.load();
    const found = (m.webauthnStates || []).find(
      (s) =>
        s.bindingHash === bindingHash &&
        s.purpose === purpose &&
        s.expiresAt > Date.now(),
    );
    if (!found)
      throw new HttpError(
        400,
        "passkey_expired",
        "That took too long. Try again.",
      );
    m.webauthnStates = m.webauthnStates!.filter((s) => s !== found);
    this.save(m);
    return found;
  }
  setupCodeUsed(setupHash: string) {
    return (this.load().usedSetupHashes || []).includes(setupHash);
  }
  addPasskey(
    credential: {
      id: string;
      publicKey: string;
      counter: number;
      transports?: string[];
    },
    name: string,
    setupHash?: string,
  ) {
    const m = this.load();
    if (setupHash) {
      // One setup code creates one passkey, even under concurrent requests.
      if ((m.usedSetupHashes ??= []).includes(setupHash))
        throw new HttpError(
          403,
          "setup_used",
          "This setup link was already used.",
        );
      m.usedSetupHashes.push(setupHash);
    }
    if ((m.passkeys ??= []).length >= 10)
      throw new HttpError(
        409,
        "passkey_limit",
        "At most 10 passkeys. Remove one first.",
      );
    if (m.passkeys.some((p) => p.id === credential.id))
      throw new HttpError(
        409,
        "passkey_exists",
        "This passkey is already saved.",
      );
    m.passkeys.push({
      ...credential,
      name,
      createdAt: new Date().toISOString(),
    });
    this.event(m, "dashboard", "passkey_added");
    this.save(m);
    return { ok: true };
  }
  // Hosted sign-up: a new account object receives its first passkey.
  createAccount(
    credential: {
      id: string;
      publicKey: string;
      counter: number;
      transports?: string[];
    },
    name: string,
  ) {
    const m = this.load();
    if (m.createdAt || m.passkeys?.length)
      throw new HttpError(
        409,
        "account_exists",
        "This account already exists.",
      );
    m.createdAt = new Date().toISOString();
    m.passkeys = [{ ...credential, name, createdAt: m.createdAt }];
    this.event(m, "dashboard", "account_created");
    this.save(m);
    return { ok: true };
  }
  // Everything the account holds, without credentials or their hashes.
  exportData() {
    const m = this.load();
    return {
      exportedAt: new Date().toISOString(),
      createdAt: m.createdAt,
      timeZone: m.timeZone,
      profiles: m.profiles,
      sessions: m.sessions,
      series: m.series || [],
      blockScreen: m.blockScreen,
      devices: m.devices.map((d) => this.publicDevice(d)),
      passkeys: (m.passkeys || []).map(({ name, createdAt, lastUsedAt }) => ({
        name,
        createdAt,
        lastUsedAt,
      })),
      events: m.events || [],
      receipts: m.receipts,
    };
  }
  // Removes every stored byte of this account. Grants are revoked by the Worker.
  async deleteAccount() {
    for (const ws of this.ctx.getWebSockets())
      ws.close(1008, "Account deleted");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return { ok: true };
  }
  async pairingValid(code: string) {
    const codeHash = await hash(normalizePairingCode(code));
    return this.load().pairings.some(
      (x) => x.codeHash === codeHash && x.expiresAt > Date.now(),
    );
  }
  passkeyUsed(id: string, counter: number) {
    const m = this.load();
    const p = (m.passkeys || []).find((p) => p.id === id);
    if (!p)
      throw new HttpError(
        401,
        "passkey_unknown",
        "This passkey is not registered.",
      );
    p.counter = counter;
    p.lastUsedAt = new Date().toISOString();
    this.save(m);
  }
  removePasskey(id: string, otherSignIn: boolean) {
    const m = this.load();
    const left = (m.passkeys || []).filter((p) => p.id !== id);
    if (left.length === (m.passkeys || []).length)
      throw new HttpError(404, "not_found", "Passkey not found.");
    if (!left.length && !otherSignIn)
      throw new HttpError(
        409,
        "last_sign_in",
        "This is your only way to sign in. Add another passkey first.",
      );
    m.passkeys = left;
    this.event(m, "dashboard", "passkey_removed");
    this.save(m);
    return { ok: true };
  }
  async fetch(request: Request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("Not found", { status: 404 });
    const id = new URL(request.url).searchParams.get("deviceId")!;
    this.deviceState(id);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ deviceId: id });
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message === "string" && message === "ping") ws.send("pong");
  }
}
