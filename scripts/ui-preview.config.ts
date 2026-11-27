// Local dashboard preview with synthetic fixture state; no Worker, login or
// personal data. `pnpm preview:ui`, then open /, /#devices or /?scenario=new
// (first-run onboarding) or /?scenario=hosted (a self-service account). Session creation returns a validation error so the
// error path is visible; other writes succeed without changing the fixture.
import { defineConfig } from "vite";
const now = Date.now(),
  H = 3_600_000,
  iso = (t: number) => new Date(t).toISOString();
const catalog = [
  "Instagram",
  "TikTok",
  "YouTube",
  "Reddit",
  "WhatsApp",
  "Signal",
  "Duolingo",
  "Chess",
  "Spotify",
  "Maps",
].map((n, i) => ({
  id: "com.example." + n.toLowerCase(),
  name: n,
  protected: n === "WhatsApp" ? false : false,
}));
// A nightly 22:00–07:00 schedule, expanded like the server does (CEST fixture).
const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Berlin",
}).format(now);
const nightly = Array.from({ length: 8 }, (_, i) => {
  const start = Date.parse(today + "T20:00:00Z") + (i - 1) * 24 * H;
  return {
    id: "s1.1." + i,
    seriesId: "s1",
    profileId: "games",
    profileName: "Night",
    goal: "Sleep",
    startsAt: iso(start),
    endsAt: iso(start + 9 * H),
    timeZone: "Europe/Berlin",
    deviceIds: ["p", "m"],
    idempotencyKey: "n" + i,
    createdAt: iso(now - H),
    locked: true,
    rules: [
      { kind: "android_app", packageId: "com.example.chess" },
      { kind: "android_app", packageId: "com.example.youtube" },
    ],
    revision: 1,
    status: "active",
    pauses: [],
  };
}).filter((s) => Date.parse(s.endsAt) > now);
function full() {
  return {
    series: [
      {
        id: "s1",
        rules: [{ kind: "android_app", packageId: "com.example.chess" }],
        profileId: "games",
        profileName: "Night",
        goal: "Sleep",
        deviceIds: ["p", "m"],
        timeZone: "Europe/Berlin",
        time: "22:00",
        minutes: 540,
        days: [0, 1, 2, 3, 4, 5, 6],
        from: today,
        revision: 1,
        status: "active",
        createdAt: iso(now - H),
      },
    ],
    blockScreen: {},
    version: 14,
    timeZone: "Europe/Berlin",
    csrf: "x",
    pushConfigured: true,
    profiles: [
      {
        id: "night",
        name: "Night phone (after 22:00)",
        rules: catalog
          .map((a) => ({ kind: "android_app", packageId: a.id }))
          .concat(
            Array.from({ length: 14 }, (_, i) => ({
              kind: "web_domain",
              domain: `distraction${i + 1}.example`,
              includeSubdomains: true,
            })) as never,
          ),
      },
      {
        id: "social",
        name: "Social",
        rules: [
          { kind: "android_app", packageId: "com.example.instagram" },
          { kind: "android_app", packageId: "com.example.tiktok" },
          {
            kind: "android_feature",
            packageId: "com.instagram.android",
            feature: "instagram_reels",
          },
          { kind: "web_domain", domain: "tiktok.com", includeSubdomains: true },
          {
            kind: "web_path",
            domain: "youtube.com",
            pathPrefix: "/shorts",
            includeSubdomains: true,
          },
        ],
      },
      {
        id: "games",
        name: "Games",
        rules: [{ kind: "android_app", packageId: "com.example.chess" }],
      },
    ],
    sessions: [
      {
        id: "a",
        profileId: "social",
        profileName: "Social",
        goal: "Math exam on Friday",
        startsAt: iso(now - 40 * 60_000),
        endsAt: iso(now + 80 * 60_000),
        timeZone: "Europe/Berlin",
        deviceIds: ["p", "m"],
        idempotencyKey: "k",
        createdAt: iso(now - H),
        locked: true,
        rules: [
          { kind: "android_app", packageId: "com.example.instagram" },
          { kind: "android_app", packageId: "com.example.tiktok" },
          { kind: "web_domain", domain: "tiktok.com", includeSubdomains: true },
        ],
        revision: 2,
        status: "active",
        pauses: [
          {
            id: "x",
            startsAt: iso(now - 2 * 60_000),
            endsAt: iso(now + 8 * 60_000),
            reason: "Reply to study group",
            source: "assistant",
            rules: [
              { kind: "android_app", packageId: "com.example.instagram" },
            ],
          },
        ],
      },
      ...nightly,
      {
        id: "b",
        profileId: "social",
        profileName: "Social",
        goal: "Math: chapter 4",
        startsAt: iso(now + 15 * H),
        endsAt: iso(now + 17 * H),
        timeZone: "Europe/Berlin",
        deviceIds: ["p"],
        idempotencyKey: "k2",
        createdAt: iso(now),
        locked: true,
        rules: [{ kind: "android_app", packageId: "com.example.tiktok" }],
        revision: 1,
        status: "active",
        pauses: [],
      },
    ],
    devices: [
      {
        id: "p",
        name: "Pixel 10 Pro",
        platform: "android",
        revoked: false,
        acknowledgedVersion: 14,
        acknowledgedAt: iso(now - 3 * 60_000),
        health: {
          policyVersion: 3,
          accessibilityEnabled: true,
          exactAlarms: true,
        },
        pushRegistered: true,
        catalog,
        catalogUpdatedAt: iso(now - 2 * 86400_000),
      },
      {
        id: "m",
        name: "MacBook",
        platform: "macos",
        revoked: false,
        acknowledgedVersion: 13,
        acknowledgedAt: iso(now - 60_000),
        health: {
          policyVersion: 3,
          chromePolicyVersion: 2,
          chromeAppliedVersion: 13,
        },
      },
    ],
    receipts: [{ id: "claude-desktop-20261007", createdAt: iso(now - 5 * H) }],
    events: [
      {
        id: "1",
        at: iso(now - H),
        actor: "assistant",
        action: "session_created",
        reason: "Math exam on Friday",
      },
      {
        id: "2",
        at: iso(now - 2 * 60_000),
        actor: "assistant",
        action: "pause",
        reason: "Reply to study group",
      },
    ],
    allowance: { pauseAvailable: true, endAvailable: true },
  };
}
function fresh() {
  return {
    series: [],
    blockScreen: {},
    version: 1,
    timeZone: null,
    csrf: "x",
    pushConfigured: true,
    profiles: full().profiles.slice(0, 1),
    sessions: [],
    devices: [],
    receipts: [],
    events: [],
    allowance: { pauseAvailable: true, endAvailable: true },
  };
}
const fixtures = { regular: full(), new: fresh() };
export default defineConfig({
  root: "apps/web",
  plugins: [
    {
      name: "bud-mock-api",
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (req.url === "/auth/session") {
            res.setHeader("Content-Type", "application/json");
            return res.end(
              JSON.stringify({
                signedIn: !(req.headers.referer || "").includes(
                  "scenario=signedout",
                ),
              }),
            );
          }
          if (req.url === "/auth/methods") {
            res.setHeader("Content-Type", "application/json");
            return res.end(
              JSON.stringify({ github: true, passkeyRegistered: false }),
            );
          }
          if (!req.url?.startsWith("/api/")) return next();
          const scenario = (req.headers.referer || "").includes("scenario=new")
            ? fixtures.new
            : fixtures.regular;
          res.setHeader("Content-Type", "application/json");
          if (
            req.url === "/api/state" &&
            (req.headers.referer || "").includes("next=%2Fdownload")
          ) {
            res.statusCode = 401;
            return res.end(JSON.stringify({ message: "Sign in to Bud." }));
          }
          if (req.url === "/api/state")
            return res.end(
              JSON.stringify({
                ...scenario,
                // ?scenario=hosted previews a self-service account.
                hostedAccount: (req.headers.referer || "").includes(
                  "scenario=hosted",
                ),
              }),
            );
          if (req.url === "/api/grants")
            return res.end(
              JSON.stringify({
                items: scenario.devices.length
                  ? [
                      {
                        id: "g1",
                        clientId: "https://claude.ai/oauth/mcp",
                        clientName: "Claude",
                        scope: [
                          "focus:read",
                          "focus:schedule",
                          "focus:manage",
                          "integration:test",
                        ],
                        createdAt: Math.floor(now / 1000) - 86400,
                      },
                      {
                        id: "g2",
                        clientId: "abc",
                        clientName: "ChatGPT",
                        scope: [
                          "focus:read",
                          "focus:schedule",
                          "integration:test",
                        ],
                        createdAt: Math.floor(now / 1000) - 5 * 86400,
                      },
                    ]
                  : [],
              }),
            );
          if (req.url === "/api/pairings")
            return res.end(
              JSON.stringify({
                code: "q8Zr2-mock-pairing-code-WxY7a4LkP0dE",
                expiresAt: iso(Date.now() + 600_000),
              }),
            );
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
          if (req.url === "/api/change-session") {
            const session = scenario.sessions.find(
              (s) => s.id === body.sessionId,
            );
            if (body.action === "pause") {
              for (const s of scenario.sessions.filter(
                (s) =>
                  s.status !== "ended" &&
                  Date.parse(s.startsAt) <= Date.now() &&
                  Date.parse(s.endsAt) > Date.now(),
              ))
                s.pauses.push({
                  id: crypto.randomUUID(),
                  startsAt: iso(Date.now()),
                  endsAt: iso(
                    Math.min(Date.now() + 120_000, Date.parse(s.endsAt)),
                  ),
                  reason: "Two-minute emergency brake",
                  source: "dashboard",
                } as never);
              scenario.allowance.pauseAvailable = false;
            } else if (session) {
              session.status = "ended";
              scenario.allowance.endAvailable = false;
            }
            scenario.version++;
          } else if (req.url === "/api/blocks") {
            const b = body.blocks[0],
              profile = scenario.profiles.find((p) => p.id === b.profile);
            if (
              !profile ||
              (b.end && Date.parse(b.end) <= Date.parse(b.start))
            ) {
              res.statusCode = 400;
              return res.end(
                JSON.stringify({ message: "The end must be after the start." }),
              );
            }
            scenario.sessions.push({
              id: crypto.randomUUID(),
              profileId: profile.id,
              profileName: profile.name,
              goal: b.goal,
              rules: profile.rules,
              deviceIds: b.devices || scenario.devices.map((d) => d.id),
              startsAt: b.start,
              endsAt: b.end || iso(Date.parse(b.start) + b.minutes * 60_000),
              status: "active",
              revision: 1,
              pauses: [],
              createdAt: iso(Date.now()),
              locked: true,
              timeZone: body.timeZone,
              idempotencyKey: body.idempotencyKey,
            } as never);
            scenario.version++;
          } else if (req.url === "/api/profiles") {
            const i = scenario.profiles.findIndex((p) => p.id === body.id);
            if (i < 0) scenario.profiles.push(body);
            else scenario.profiles[i] = body;
            scenario.version++;
          } else if (req.url === "/api/delete-profile") {
            scenario.profiles = scenario.profiles.filter(
              (p) => p.id !== body.id,
            );
            scenario.version++;
          }
          return res.end(JSON.stringify({ ok: true }));
        });
      },
    },
  ],
  server: { host: "127.0.0.1", port: 5179, strictPort: true },
});
