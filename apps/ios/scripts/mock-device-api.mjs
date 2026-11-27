// Local stand-in for Bud's device API, for the iOS prototype's Simulator flow
// (UITests). Run: node apps/ios/scripts/mock-device-api.mjs
// Mirrors apps/server/user-state.ts shapes: pair (with the proposed "ios"
// platform), deviceState, and acknowledge's strict schema (unknown keys → 400).
import http from "node:http";

const PORT = 8787;
const CODE = "ABCDEFGHJK";
const now = Date.now();
const iso = (t) => new Date(t).toISOString();
const minute = 60_000, hour = 60 * minute;
let version = 10;
let device = null;
const receipts = [];

function localToday(h, m) {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.getTime();
}
function sessions() {
  if (!device) return [];
  const base = {
    profileId: "social", timeZone: "Europe/Berlin", deviceIds: [device.id], locked: true,
    createdAt: iso(now - hour), status: "active", revision: 1,
  };
  const list = [
    {
      ...base, id: "now-1", idempotencyKey: "now-1", profileName: "Social", goal: "Thesis chapter 3",
      startsAt: iso(now - 30 * minute), endsAt: iso(now + 90 * minute),
      rules: [
        { kind: "web_domain", domain: "tiktok.com", includeSubdomains: true, quick: { minutes: 2, cooldown: 30 } },
        { kind: "web_path", domain: "instagram.com", pathPrefix: "/reels", includeSubdomains: true },
        { kind: "android_feature", packageId: "com.instagram.android", feature: "instagram_reels" },
        { kind: "android_app", packageId: "com.zhiliaoapp.musically" },
        { kind: "ios_selection", alias: "distractions" },
      ],
    },
  ];
  for (let day = 0; day < 7; day++) {
    const start = localToday(22, 0) + day * 24 * hour;
    list.push({
      ...base, id: `night-${day}`, idempotencyKey: `night-${day}`, profileName: "Wind down", seriesId: "series-night",
      startsAt: iso(start), endsAt: iso(start + 9 * hour),
      rules: [{ kind: "web_domain", domain: "youtube.com", includeSubdomains: true }, { kind: "ios_app", bundleId: "com.reddit.Reddit" }],
    });
  }
  return list.concat(created).map((s) =>
    braked.has(s.id)
      ? { ...s, revision: (s.revision || 1) + 1, pauses: [{ ...brake, startsAt: iso(Math.max(Date.parse(brake.startsAt), Date.parse(s.startsAt))) }] }
      : s,
  );
}
let brake = null;
let braked = new Set();
const created = [];
const profiles = [{ id: "social", name: "Social", rules: [{ kind: "web_domain", domain: "tiktok.com", includeSubdomains: true }] }];

const ackKeys = new Set([
  "version", "accessibilityEnabled", "exactAlarms", "chromeConnected", "webBlocking", "systemWebFilter",
  "chromeAppliedVersion", "policyVersion", "chromePolicyVersion", "lastPushReceivedAt", "pushToken",
]);

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}
function body(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => { try { resolve(JSON.parse(data || "{}")); } catch { resolve(null); } });
  });
}
http.createServer(async (req, res) => {
  const log = (msg) => console.log(new Date().toISOString(), req.method, req.url, msg ?? "");
  if (req.url === "/device/pair" && req.method === "POST") {
    const b = await body(req);
    const keys = Object.keys(b || {});
    if (!b || keys.some((k) => !["code", "name", "platform"].includes(k)) || !["android", "macos", "ios"].includes(b.platform)) {
      log("400 " + JSON.stringify(b));
      return send(res, 400, { error: "invalid_request", message: "Invalid request." });
    }
    if (b.code.toUpperCase().replace(/[\s-]/g, "") !== CODE) { log("403"); return send(res, 403, { error: "pairing_invalid", message: "Pairing code is invalid or expired." }); }
    device = { id: "iphone-sim-1", name: b.name, platform: b.platform };
    version++;
    log("paired " + JSON.stringify(device));
    return send(res, 200, { deviceId: device.id, token: device.id + ".secret-token" });
  }
  if (!device || req.headers.authorization !== `Bearer ${device.id}.secret-token`) {
    log("401");
    return send(res, 401, { error: "device_unauthorized", message: "Device is not authorized." });
  }
  if (req.url === "/device/state" && req.method === "GET") {
    log("state v" + version);
    return send(res, 200, {
      version, policyVersion: 3, serverTime: iso(Date.now()), deviceId: device.id,
      blockScreen: { motif: "day", message: "Your thesis needs this hour." },
      sessions: sessions(), limits: {}, profiles,
      allowance: { pauseAvailable: !brake, endAvailable: true, pauseResetsAt: null, endResetsAt: null },
    });
  }
  if (req.url === "/device/ack" && req.method === "POST") {
    const b = await body(req);
    const unknown = Object.keys(b || {}).filter((k) => !ackKeys.has(k));
    receipts.push(b);
    if (unknown.length) { log("400 unknown keys " + unknown.join(",") + " " + JSON.stringify(b)); return send(res, 400, { error: "invalid_request", message: "Invalid request." }); }
    log("ack " + JSON.stringify(b));
    return send(res, 200, { ok: true });
  }
  // Today's schema takes profileId; the proposed iOS form takes targets instead.
  if (req.url === "/device/sessions" && req.method === "POST") {
    const b = await body(req);
    const allowed = ["profileId", "targets", "startsAt", "endsAt", "timeZone", "deviceIds", "idempotencyKey", "goal"];
    const profile = profiles.find((p) => p.id === b?.profileId);
    const targets = Array.isArray(b?.targets) ? b.targets : null;
    if (!b || Object.keys(b).some((k) => !allowed.includes(k)) || (!profile && !targets?.every((t) => /^ios-selection:[a-z0-9][a-z0-9-]{0,39}$/.test(t))) ||
      JSON.stringify(b.deviceIds) !== JSON.stringify([device.id]) || !(Date.parse(b.endsAt) > Date.parse(b.startsAt))) {
      log("400 " + JSON.stringify(b));
      return send(res, 400, { error: "invalid_request", message: "Invalid request." });
    }
    const rules = profile ? profile.rules : targets.map((t) => ({ kind: "ios_selection", alias: t.slice("ios-selection:".length) }));
    const session = {
      id: "device-" + created.length, profileId: profile?.id || "iphone", profileName: profile?.name || "iPhone",
      goal: b.goal, startsAt: b.startsAt, endsAt: b.endsAt, timeZone: b.timeZone, deviceIds: [device.id],
      idempotencyKey: b.idempotencyKey, createdAt: iso(Date.now()), locked: true, rules, status: "active", revision: 1,
    };
    created.push(session);
    version++;
    log("session " + JSON.stringify(session));
    return send(res, 200, { session, version, delivery: "server accepted; device acknowledgements pending" });
  }
  if (req.url === "/device/change-session" && req.method === "POST") {
    const b = await body(req);
    if (b?.action !== "pause" || brake) { log("409"); return send(res, 409, { error: "pause_limit", message: "One two-minute emergency brake is available every 24 hours." }); }
    // Like the server: every block active now gets the pause and a higher revision.
    brake = { id: "brake-1", startsAt: iso(Date.now()), endsAt: iso(Date.now() + 2 * minute), reason: "Two-minute emergency brake", source: "dashboard" };
    braked = new Set(sessions().filter((s) => Date.parse(s.startsAt) <= Date.now() && Date.now() < Date.parse(s.endsAt)).map((s) => s.id));
    version++;
    log("brake " + JSON.stringify(brake));
    return send(res, 200, { ok: true, pausedUntil: brake.endsAt });
  }
  log("404");
  send(res, 404, { error: "not_found", message: "Not found." });
}).listen(PORT, "127.0.0.1", () => console.log("mock Bud device API on http://localhost:" + PORT));
