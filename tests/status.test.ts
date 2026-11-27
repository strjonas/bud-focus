import assert from "node:assert/strict";
import test from "node:test";
import { agentView, findApps } from "../apps/server/agent-view.ts";
import {
  deviceIssues,
  formatDuration,
  ruleLabel,
  appNames,
} from "../packages/core/status.ts";

const now = Date.parse("2026-10-07T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

test("durations read naturally", () => {
  assert.equal(formatDuration(20_000), "1 min");
  assert.equal(formatDuration(45 * 60_000), "45 min");
  assert.equal(formatDuration(80 * 60_000), "1 h 20 min");
  assert.equal(formatDuration(5 * 86_400_000 + 3_600_000), "5 d 1 h");
});

test("device readiness names the actionable problem", () => {
  const phone = {
    name: "Pixel",
    platform: "android",
    acknowledgedVersion: 4,
    acknowledgedAt: ago(5),
    pushRegistered: true,
    health: { policyVersion: 2, accessibilityEnabled: true, exactAlarms: true },
  };
  assert.deepEqual(deviceIssues(phone, 4, now), []);
  assert.deepEqual(
    deviceIssues({ ...phone, health: { ...phone.health, accessibilityEnabled: false } }, 4, now).map((i) => [i.code, i.level]),
    [["accessibility", "blocker"]],
  );
  assert.deepEqual(
    deviceIssues({ ...phone, acknowledgedAt: ago(300), acknowledgedVersion: 3 }, 4, now).map((i) => i.code),
    ["stale", "pending"],
  );
  assert.deepEqual(
    deviceIssues({ ...phone, acknowledgedAt: undefined }, 4, now).map((i) => i.code),
    ["never_synced"],
  );
  const mac = {
    name: "Mac",
    platform: "macos",
    acknowledgedVersion: 4,
    acknowledgedAt: ago(1),
    health: { policyVersion: 2, chromePolicyVersion: 1 },
  };
  assert.deepEqual(deviceIssues(mac, 4, now).map((i) => i.code), ["chrome_outdated"]);
  assert.deepEqual(
    deviceIssues({ ...mac, health: { policyVersion: 2, chromePolicyVersion: 2, chromeAppliedVersion: 3 } }, 4, now).map((i) => i.code),
    ["chrome_pending"],
  );
  assert.deepEqual(
    deviceIssues({ ...mac, health: { policyVersion: 2, chromePolicyVersion: 1, systemWebFilter: true } }, 4, now),
    [],
    "The system-wide filter covers websites without the Chrome extension",
  );
});

test("labels prefer shared catalog names", () => {
  const names = appNames([{ catalog: [{ id: "org.example.chess", name: "Chess" }] }]);
  assert.equal(ruleLabel({ kind: "android_app", packageId: "org.example.chess" }, names), "Chess");
  assert.equal(ruleLabel({ kind: "android_app", packageId: "com.zhiliaoapp.musically" }, names), "TikTok");
  assert.equal(ruleLabel({ kind: "web_path", domain: "youtube.com", pathPrefix: "/shorts", includeSubdomains: true }, names), "youtube.com/shorts");
});

const dashboard = {
  version: 7,
  serverTime: new Date(now).toISOString(),
  timeZone: "Europe/Berlin",
  profiles: [{ id: "social", name: "Social", rules: [{ kind: "android_app" as const, packageId: "org.example.chess" }] }],
  sessions: [
    {
      id: "s1", profileId: "social", profileName: "Social", goal: "Math exam",
      startsAt: ago(30), endsAt: ago(-90), timeZone: "Europe/Berlin", deviceIds: ["d1"],
      idempotencyKey: "k", createdAt: ago(30), locked: true as const,
      rules: [{ kind: "android_app" as const, packageId: "org.example.chess" }], status: "active" as const, pauses: [],
    },
    {
      id: "s0", profileId: "social", startsAt: ago(300), endsAt: ago(200), timeZone: "Europe/Berlin", deviceIds: ["d1"],
      idempotencyKey: "old", createdAt: ago(300), locked: true as const, rules: [], status: "active" as const,
    },
  ],
  devices: [
    {
      id: "d1", name: "Pixel", platform: "android" as const, createdAt: ago(1000), revoked: false,
      acknowledgedVersion: 7, acknowledgedAt: ago(2), pushRegistered: true,
      health: { policyVersion: 2, accessibilityEnabled: true, exactAlarms: true },
      capabilities: ["android_app", "instagram_reels"],
      catalog: [
        { id: "org.example.chess", name: "Chess", protected: false },
        { id: "com.android.settings", name: "Settings", protected: true },
      ],
    },
    {
      id: "d2", name: "Old phone", platform: "android" as const, createdAt: ago(1000), revoked: true,
      acknowledgedVersion: 1, capabilities: [], catalog: [{ id: "org.example.other", name: "Chess Pro" }],
    },
  ],
  limits: {} as never,
  receipts: [],
  events: [{ id: "e", at: ago(30), actor: "assistant" as const, action: "session_created", reason: "Math exam" }],
  allowance: { pauseAvailable: true, endAvailable: false, pauseResetsAt: null, endResetsAt: ago(-3000) },
};

test("assistant view is compact and interpreted", () => {
  const view = agentView({ ...dashboard, series: [] } as never, now);
  assert.equal(view.now, "Wed 7 Oct, 14:00");
  assert.equal(view.active.length, 1, "expired sessions are omitted");
  assert.equal(view.active[0].goal, "Math exam");
  assert.equal(view.active[0].left, "1 h 30 min");
  assert.equal(view.active[0].targets, "profile social", "a block equal to its profile names the profile");
  assert.deepEqual(view.devices.map((d) => d.name), ["Pixel"], "revoked devices are omitted");
  assert.match(view.userAllowances, /2-min emergency brake available; early end used/);
  assert.equal(JSON.stringify(view).includes("catalog"), false);
  assert.ok(JSON.stringify(view).length < 1500, "state stays small");
});

test("app search accepts several names and skips revoked devices", () => {
  const result = findApps(dashboard as never, "chess, settings");
  assert.deepEqual(result.apps.map((a) => [a.name, a.protected]), [["Chess", false], ["Settings", true]]);
  assert.equal(findApps(dashboard as never, undefined).apps.length, 2);
  assert.equal(findApps(dashboard as never, "chess", "macos").apps.length, 0);
});

test("assistant sees snapshots waiting for device and browser installation", () => {
  const phone = { ...dashboard.devices[0], acknowledgedVersion: 6 };
  const mac = { ...phone, id: "mac", name: "Mac", platform: "macos",
    acknowledgedVersion: 7,
    health: { policyVersion: 3, chromePolicyVersion: 3, chromeAppliedVersion: 6 } };
  const view = agentView({ ...dashboard, devices: [phone, mac], series: [] } as never, now);
  assert.ok(view.devices[0].issues?.some((issue) => /latest|installed|waiting/i.test(issue)));
  assert.ok(view.devices[1].issues?.some((issue) => /Chrome/i.test(issue)));
});

test("assistant sees today's openings so it can notice a pattern", () => {
  const [active, ...rest] = dashboard.sessions;
  const pause = (id: string, minutesAgo: number, reason: string, source: "assistant" | "dashboard") => ({
    id, startsAt: ago(minutesAgo), endsAt: ago(minutesAgo - 10), reason, source,
    ...(source === "assistant" ? { rules: [{ kind: "web_domain" as const, domain: "instagram.com", includeSubdomains: true }] } : {}),
  });
  const withPauses = { ...active, pauses: [pause("p1", 90, "Landlord message", "assistant"), pause("p2", 40, "Emergency brake", "dashboard"), pause("old", 26 * 60, "Yesterday", "assistant")] };
  // The same brake spread over two blocks counts once.
  const second = { ...active, id: "other", pauses: [pause("p2b", 40, "Emergency brake", "dashboard")] };
  const view = agentView({ ...dashboard, sessions: [withPauses, second, ...rest], series: [] } as never, now);
  assert.equal(view.openedLast24h?.count, 2);
  assert.match(view.openedLast24h!.latest[0], /instagram\.com \(Landlord message\)/);
  assert.match(view.openedLast24h!.latest[1], /user's own brake/);
  assert.equal(agentView({ ...dashboard, series: [] } as never, now).openedLast24h, undefined);
});
