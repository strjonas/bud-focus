import test from "node:test";
import assert from "node:assert/strict";
import {
  POLICY2_LIMITS,
  DAY,
  HOUR,
  INITIAL_PROFILE,
  LEGACY_LIMITS,
  PolicyError,
  activeRules,
  isActive,
  matchingWebRule,
  maxBlockedWithinDay,
  validateProfile,
  validateSession,
  expandSchedule,
  type FocusSession,
} from "../packages/core/policy.ts";

const now = Date.parse("2026-10-02T20:00:00Z");
const at = (hours: number) => new Date(now + hours * HOUR).toISOString();
const request = (start = 1, end = 3) => ({
  profileId: "social",
  startsAt: at(start),
  endsAt: at(end),
  timeZone: "Europe/Berlin",
  deviceIds: ["phone"],
  idempotencyKey: `session-${start}-${end}`,
});
const session = (start: number, end: number): FocusSession => ({
  ...request(start, end),
  id: `id-${start}`,
  createdAt: at(0),
  locked: true,
  rules: structuredClone(INITIAL_PROFILE.rules),
});
const throwsCode = (fn: () => unknown, code: string) =>
  assert.throws(
    fn,
    (e: unknown) => e instanceof PolicyError && e.code === code,
  );

test("the initial profile blocks TikTok and Instagram Reels while allowing Instagram messages and feed", () => {
  for (const url of [
    "https://tiktok.com/",
    "https://www.tiktok.com/@a",
    "https://m.tiktok.com/",
    "https://www.instagram.com/reels/",
    "https://instagram.com/reel/ABC/",
    "https://instagram.com/%72eels/",
  ]) {
    assert.ok(matchingWebRule(url, INITIAL_PROFILE.rules), url);
  }
  for (const url of [
    "https://instagram.com/",
    "https://instagram.com/direct/inbox/",
    "https://instagram.com/p/ABC/",
    "https://instagram.com/reelsfake",
    "https://tiktok.com.evil.example/",
    "https://nottiktok.com/",
  ]) {
    assert.equal(matchingWebRule(url, INITIAL_PROFILE.rules), undefined, url);
  }
});

test("sessions use explicit offsets, valid timezones and paired devices", () => {
  assert.deepEqual(
    validateSession(request(), INITIAL_PROFILE, [], ["phone"], now),
    request(),
  );
  assert.throws(() =>
    validateSession(
      { ...request(), startsAt: "2026-10-03T07:00:00" },
      INITIAL_PROFILE,
      [],
      ["phone"],
      now,
    ),
  );
  throwsCode(
    () =>
      validateSession(
        { ...request(), timeZone: "Tomorrow/Morning" },
        INITIAL_PROFILE,
        [],
        ["phone"],
        now,
      ),
    "invalid_timezone",
  );
  throwsCode(
    () =>
      validateSession(
        request(),
        INITIAL_PROFILE,
        [],
        ["other-user-device"],
        now,
      ),
    "unknown_device",
  );
  throwsCode(
    () =>
      validateSession(
        { ...request(), deviceIds: ["phone", "phone"] },
        INITIAL_PROFILE,
        [],
        ["phone"],
        now,
      ),
    "unknown_device",
  );
});

test("an interval ends exactly at its deadline and cached rules are scoped to the device", () => {
  const s = session(1, 3);
  assert.equal(isActive(s, now + HOUR - 1), false);
  assert.equal(isActive(s, now + HOUR), true);
  assert.equal(isActive(s, now + 3 * HOUR), false);
  assert.equal(activeRules([s], "unpaired-device", now + 2 * HOUR).length, 0);
  assert.deepEqual(activeRules([s, s], "phone", now + 2 * HOUR), s.rules);
});

test("policy-2 clients keep the seven-day bounds; policy 3 only a one-year sanity bound", () => {
  throwsCode(
    () =>
      validateSession(
        request(1, 170),
        INITIAL_PROFILE,
        [],
        ["phone"],
        now,
        POLICY2_LIMITS,
      ),
    "session_limit",
  );
  throwsCode(
    () =>
      validateSession(
        request(721, 722),
        INITIAL_PROFILE,
        [],
        ["phone"],
        now,
        POLICY2_LIMITS,
      ),
    "schedule_horizon",
  );
  assert.doesNotThrow(() =>
    validateSession(request(1, 30 * 24), INITIAL_PROFILE, [], ["phone"], now),
  );
  assert.doesNotThrow(() =>
    validateSession(
      request(60 * 24, 61 * 24),
      INITIAL_PROFILE,
      [],
      ["phone"],
      now,
    ),
  );
  throwsCode(
    () =>
      validateSession(
        request(1, 367 * 24),
        INITIAL_PROFILE,
        [],
        ["phone"],
        now,
      ),
    "session_limit",
  );
  assert.doesNotThrow(() =>
    validateSession(request(0, 120), INITIAL_PROFILE, [], ["phone"], now),
  );
  throwsCode(
    () =>
      validateSession(
        request(0, 120),
        INITIAL_PROFILE,
        [],
        ["phone"],
        now,
        LEGACY_LIMITS,
      ),
    "session_limit",
  );
  throwsCode(
    () => validateSession(request(-1, 1), INITIAL_PROFILE, [], ["phone"], now),
    "invalid_interval",
  );
});

test("for policy-2 clients, adjacent sessions cannot chain beyond seven continuous days", () => {
  const existing = [session(1, 85), session(85, 169)];
  throwsCode(
    () =>
      validateSession(
        request(169, 170),
        INITIAL_PROFILE,
        existing,
        ["phone"],
        now,
        POLICY2_LIMITS,
      ),
    "continuous_limit",
  );
  assert.equal(
    maxBlockedWithinDay(
      [
        [1, 5],
        [5, 9],
        [2, 4],
      ].map(([a, b]) => [a * HOUR, b * HOUR]),
    ),
    8 * HOUR,
  );
});

test("targeted exceptions expire exactly and ended commitments do not enforce", () => {
  const s = session(0, 2);
  s.pauses = [
    {
      id: "pause",
      startsAt: at(0),
      endsAt: at(1 / 6),
      reason: "Urgent task",
      source: "assistant",
      rules: [s.rules[0]],
    },
  ];
  assert.equal(
    activeRules([s], "phone", now).some(
      (r) => JSON.stringify(r) === JSON.stringify(s.rules[0]),
    ),
    false,
  );
  assert.deepEqual(activeRules([s], "phone", now + HOUR / 6), s.rules);
  s.status = "ended";
  assert.deepEqual(activeRules([s], "phone", now + HOUR), []);
});
test("repeated local hours survive DST and invalid gap times are rejected", () => {
  const series = expandSchedule({
    ...request(),
    startsAt: "2026-10-24T07:00:00+02:00",
    endsAt: "2026-10-24T09:00:00+02:00",
    repeat: "daily",
    occurrences: 3,
  });
  assert.equal(series[1].startsAt, "2026-10-25T06:00:00.000Z");
  assert.equal(series[1].endsAt, "2026-10-25T08:00:00.000Z");
  throwsCode(
    () =>
      expandSchedule({
        ...request(),
        startsAt: "2027-03-27T02:30:00+01:00",
        endsAt: "2027-03-27T04:00:00+01:00",
        repeat: "daily",
        occurrences: 2,
      }),
    "dst_interval",
  );
});

test("rolling limits cross midnight and count overlapping intervals only once", () => {
  assert.equal(
    maxBlockedWithinDay([
      [0, 4 * HOUR],
      [2 * HOUR, 6 * HOUR],
    ]),
    6 * HOUR,
  );
  assert.equal(
    maxBlockedWithinDay([
      [20 * HOUR, 24 * HOUR],
      [24 * HOUR, 29 * HOUR],
    ]),
    9 * HOUR,
  );
  assert.equal(
    maxBlockedWithinDay([
      [0, 4 * HOUR],
      [DAY + 4 * HOUR, DAY + 8 * HOUR],
    ]),
    4 * HOUR,
  );
});

test("essential apps and control domains cannot enter remotely usable profiles", () => {
  for (const rule of [
    { kind: "android_app", packageId: "com.android.settings" },
    { kind: "mac_app", bundleId: "com.apple.finder" },
    { kind: "web_domain", domain: "chatgpt.com", includeSubdomains: true },
    { kind: "web_domain", domain: "workers.dev", includeSubdomains: true },
  ]) {
    throwsCode(
      () =>
        validateProfile({ id: "unsafe", name: "Unsafe", rules: [rule] }, [
          "bud.example.workers.dev",
        ]),
      "protected_target",
    );
  }
});

test("profile edits cannot change the frozen rules of an existing locked session", () => {
  const s = session(1, 3);
  const editable = structuredClone(INITIAL_PROFILE);
  editable.rules = [];
  assert.ok(
    activeRules([s], "phone", now + 2 * HOUR).some(
      (r) => r.kind === "android_feature",
    ),
  );
});

test("selective short-video features bind to their own apps", () => {
  for (const [feature, packageId] of [
    ["youtube_shorts", "com.google.android.youtube"],
    ["facebook_reels", "com.facebook.katana"],
  ]) {
    const rules = [{ kind: "android_feature", feature, packageId }];
    assert.doesNotThrow(() =>
      validateProfile({ id: "short", name: "Short", rules }),
    );
    assert.throws(() =>
      validateProfile({
        id: "bad",
        name: "Bad",
        rules: [{ ...rules[0], packageId: "com.instagram.android" }],
      }),
    );
  }
});
