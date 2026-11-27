import assert from "node:assert/strict";
import test from "node:test";
import {
  expandSeries,
  formatTarget,
  localParts,
  parseTarget,
  parseWhen,
  repeatDays,
  withQuick,
  type FocusSeries,
} from "../packages/core/schedule.ts";

test("target strings round-trip and reject nonsense", () => {
  for (const t of [
    "tiktok.com",
    "instagram.com/reels",
    "android:com.linkedin.android",
    "mac:com.apple.Safari",
    "instagram-reels",
    "youtube-shorts",
    "facebook-reels",
  ])
    assert.equal(formatTarget(parseTarget(t)), t);
  assert.equal(
    formatTarget(parseTarget("https://www.TikTok.com/")),
    "tiktok.com",
  );
  assert.equal(formatTarget(parseTarget("x.com/home?x=1")), "x.com/home");
  assert.throws(() => parseTarget("not a site"), /not a target/);
  assert.throws(() => parseTarget("android:"), /not a target/);
});

test("local times are read in the owner's timezone", () => {
  assert.equal(
    new Date(parseWhen("2026-10-08T22:00", "Europe/Berlin")).toISOString(),
    "2026-10-08T20:00:00.000Z",
  );
  assert.equal(
    parseWhen("2026-10-08T20:00:00Z", "Europe/Berlin"),
    Date.parse("2026-10-08T20:00:00Z"),
  );
  assert.throws(() => parseWhen("tomorrow", "Europe/Berlin"), /not a time/);
});

const nightly: FocusSeries = {
  id: "s1",
  rules: [parseTarget("tiktok.com")],
  profileId: "custom",
  profileName: "Night",
  deviceIds: ["d"],
  timeZone: "Europe/Berlin",
  time: "22:00",
  minutes: 9 * 60,
  days: repeatDays("daily"),
  from: "2026-10-23",
  until: "2026-10-26",
  revision: 1,
  status: "active",
  createdAt: "2026-10-23T00:00:00Z",
};

test("a nightly schedule keeps 22:00 local across the DST change and stops at until", () => {
  const occ = expandSeries(
    nightly,
    Date.parse("2026-10-23T00:00:00Z"),
    Date.parse("2026-11-10T00:00:00Z"),
  );
  assert.deepEqual(
    occ.map((o) => o.date),
    ["2026-10-23", "2026-10-24", "2026-10-25", "2026-10-26"],
  );
  assert.ok(
    occ.every((o) => localParts(o.start, "Europe/Berlin").time === "22:00"),
  );
  assert.ok(
    occ.every((o) => localParts(o.end, "Europe/Berlin").time === "07:00"),
  );
  assert.equal(
    new Date(occ[3].start).toISOString(),
    "2026-10-26T21:00:00.000Z",
    "winter time after 25 Oct",
  );
});

test("overnight recurrence keeps both boundaries through spring DST and restores multi-day occurrences", () => {
  const spring = { ...nightly, from: "2027-03-27", until: "2027-03-28" };
  const occ = expandSeries(
    spring,
    Date.parse("2027-03-27T00:00Z"),
    Date.parse("2027-03-30T00:00Z"),
  );
  assert.equal(occ.length, 2);
  assert.ok(
    occ.every((o) => localParts(o.end, spring.timeZone).time === "07:00"),
  );
  assert.equal((occ[0].end - occ[0].start) / 3_600_000, 8);
  const long = { ...nightly, minutes: 10 * 24 * 60, until: undefined };
  const running = expandSeries(
    long,
    Date.parse("2026-11-01T12:00Z"),
    Date.parse("2026-11-02T00:00Z"),
  );
  assert.ok(
    running.some((o) => o.date === "2026-10-23"),
    "a running interval older than yesterday survives expansion",
  );
});

test("weekday schedules skip weekends; running occurrences are kept", () => {
  const weekdays = {
    ...nightly,
    days: repeatDays("weekdays"),
    until: undefined,
  };
  const occ = expandSeries(
    weekdays,
    Date.parse("2026-10-23T21:00:00Z"),
    Date.parse("2026-10-27T00:00:00Z"),
  );
  // Fri 23 Oct is running at 23:00 local; Sat and Sun are skipped; Mon starts.
  assert.deepEqual(
    occ.map((o) => o.date),
    ["2026-10-23", "2026-10-26"],
  );
});

test("quick open applies only to targets of the block", () => {
  const rules = withQuick(
    [parseTarget("android:com.linkedin.android"), parseTarget("x.com")],
    {
      targets: ["android:com.linkedin.android"],
      minutes: 2,
      cooldown: 10,
    },
  );
  assert.deepEqual(rules[0].quick, { minutes: 2, cooldown: 10 });
  assert.equal(rules[1].quick, undefined);
  assert.throws(
    () =>
      withQuick(rules, { targets: ["reddit.com"], minutes: 2, cooldown: 10 }),
    /not part of this block/,
  );
});

test("all-day recurring defaults have no gaps across both DST transitions", () => {
  for (const date of ["2026-03-27", "2026-10-23"]) {
    const series = {
      ...nightly,
      from: date,
      until: undefined,
      time: "00:00",
      minutes: 1440,
    };
    const intervals = expandSeries(
      series,
      Date.parse(date + "T00:00:00Z"),
      Date.parse(date + "T00:00:00Z") + 7 * 86400000,
    );
    assert.ok(intervals.length >= 7);
    for (let i = 1; i < intervals.length; i++)
      assert.equal(intervals[i - 1].end, intervals[i].start);
    const later = expandSeries(
      series,
      Date.parse(date + "T00:00:00Z") + 100 * 86400000,
      Date.parse(date + "T00:00:00Z") + 114 * 86400000,
    );
    assert.ok(
      later.length >= 14,
      "The schedule renews beyond its original cache horizon",
    );
  }
});
