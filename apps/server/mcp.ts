import { setupPrompt } from "../../packages/core/setup.ts";
import { VERSION } from "../../packages/core/version.ts";
import {
  McpServer,
  createMcpHandler,
  hostHeaderValidationResponse,
  originValidationResponse,
  requireScopes,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Rule } from "../../packages/core/policy.ts";
import { appNames, ruleLabel } from "../../packages/core/status.ts";
import {
  blockScreenSchema,
  parseTarget,
  repeatSchema,
  ruleKey,
} from "../../packages/core/schedule.ts";
import { compatibilityRequest } from "./mcp-compat.ts";
import { COACHING, REMINDER } from "./coaching.ts";
import { agentView, findApps, localTime } from "./agent-view.ts";
import { blocksRequestSchema } from "./blocks.ts";
import * as schedule from "../../packages/core/schedule.ts";
import type { Env } from "./types.ts";
import type { OAuthResourceAuth } from "@cloudflare/workers-oauth-provider";
import { notifyAndroid } from "./push.ts";
import { createPairing, stateFor, validAccount } from "./accounts.ts";
import { ALL_SCOPES } from "./scopes.ts";
import { DAY_URI, DAY_URI_OPENAI, dayHtml, dayWidget } from "./widget.ts";

const MISSING: Record<string, string> = {
  "devices:add":
    "This Bud connection was made before setup links existed, so it cannot add devices. The user can reconnect Bud in this assistant's connector settings, or open their Bud dashboard → Devices.",
  "focus:manage":
    "This Bud connection lacks management permission (focus:manage), so it cannot edit profiles, grant exceptions or change sessions. The owner can reconnect Bud in this assistant's connector settings and approve management. Reading state and scheduling new blocks still work.",
  "focus:schedule":
    "This Bud connection may only read state. The owner can reconnect Bud and approve scheduling.",
  "integration:test":
    "This Bud connection was not granted the connection-test permission. Reading state still works.",
};
const AFTER_WRITE =
  "Accepted by the server. Check get_focus_state for device installation; offline devices keep their installed rules.";

export const mcpApi = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const auth = ctx as ExecutionContext & {
      props: { userId?: string };
      auth: OAuthResourceAuth;
    };
    const account = auth.props?.userId;
    if (!account || !validAccount(env, account))
      return new Response("Forbidden", { status: 403 });
    const host = new URL(env.PUBLIC_ORIGIN).hostname;
    const rejected =
      hostHeaderValidationResponse(request, [host]) ||
      originValidationResponse(request, [host]);
    if (rejected) return rejected;
    const scope = auth.auth.scope;
    // ChatGPT re-authorizes from a challenge inside the tool result, not from
    // an HTTP 403; other clients (Claude) use the HTTP scope challenge.
    const toolLevelChallenge = (auth.auth.clientId || "").startsWith(
      "https://chatgpt.com/",
    );
    const challenge = (...scopes: [string, ...string[]]) =>
      toolLevelChallenge ? undefined : requireScopes(...scopes);
    // Per-tool scopes for clients that read them (OpenAI Apps SDK
    // securitySchemes), so linking asks for what the tools need.
    const needs = (...scopes: string[]) => ({
      securitySchemes: [{ type: "oauth2", scopes }],
    });
    // Tools whose result shows Bud's day inside hosts that render MCP Apps.
    const withDay = (...scopes: string[]) => ({
      ...needs(...scopes),
      ui: { resourceUri: DAY_URI },
      "openai/outputTemplate": DAY_URI_OPENAI,
    });
    const text = (value: string) => ({ type: "text" as const, text: value });
    // A readable summary first, then the exact data for follow-up calls.
    const invoke = async (
      required: string,
      action: () => Promise<{
        summary: string;
        data?: unknown;
        meta?: Record<string, unknown>;
      }>,
    ) => {
      if (!scope.includes(required))
        return {
          isError: true,
          content: [
            text(MISSING[required] || "Permission missing: " + required),
          ],
          // One re-consent for the whole Bud permission set.
          _meta: {
            "mcp/www_authenticate": [
              `Bearer resource_metadata="${env.PUBLIC_ORIGIN}/.well-known/oauth-protected-resource/mcp", error="insufficient_scope", scope="${ALL_SCOPES.join(" ")}", error_description="Reconnect Bud and allow ${required}"`,
            ],
          },
        };
      try {
        const { summary, data, meta } = await action();
        return {
          content:
            data === undefined
              ? [text(summary)]
              : [text(summary), text(JSON.stringify(data))],
          ...(meta ? { _meta: meta } : {}),
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            text(error instanceof Error ? error.message : "Request failed"),
          ],
        };
      }
    };
    const state = () => stateFor(env, account);
    const notify = () =>
      ctx.waitUntil(
        notifyAndroid(env, account).catch(() =>
          console.warn("Android notification failed"),
        ),
      );
    // Problems on the devices a write targets, so the assistant can warn.
    const warnings = async (deviceIds: string[]) =>
      agentView(await state().dashboard())
        .devices.filter((x) => deviceIds.includes(x.id) && x.issues)
        .map((x) => `${x.name}: ${x.issues!.join(" ")}`);
    // Targets an assistant names for an exception: target strings or labels.
    const pick = (
      rules: Rule[],
      wanted: string[],
      names: Map<string, string>,
    ) =>
      wanted.map((w) => {
        const lower = w.trim().toLowerCase();
        const found = rules.find(
          (r) =>
            ruleLabel(r, names).toLowerCase() === lower ||
            (() => {
              try {
                return ruleKey(parseTarget(w)) === ruleKey(r);
              } catch {
                return false;
              }
            })(),
        );
        if (!found)
          throw new Error(
            `"${w}" is not a target of this block. Its targets: ${rules.map((r) => ruleLabel(r, names)).join(", ")}.`,
          );
        return found;
      });
    const target = z.string().min(1).max(260);
    const write = {
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    };
    const handler = createMcpHandler(
      () => {
        const server = new McpServer(
          { name: "Bud", version: VERSION },
          { instructions: COACHING },
        );
        server.registerTool(
          "get_focus_state",
          {
            scopeChallenge: challenge("focus:read"),
            _meta: withDay("focus:read"),
            title: "Focus state",
            description:
              "Start here: local time and timezone, active blocks (goal, time left, open exceptions), upcoming one-off blocks, recurring schedules, profiles, devices with problems.",
            inputSchema: z.object({}).strict(),
            annotations: {
              readOnlyHint: true,
              destructiveHint: false,
              openWorldHint: false,
            },
          },
          () =>
            invoke("focus:read", async () => {
              const d = await state().dashboard(),
                view = agentView(d);
              return {
                summary: view.devices.length
                  ? REMINDER
                  : "No device is paired yet, so nothing is blocked. Offer to add their phone or computer with add_device.",
                data: view,
                meta: { "bud/day": dayWidget(d) },
              };
            }),
        );
        server.registerTool(
          "find_apps",
          {
            scopeChallenge: challenge("focus:read"),
            _meta: needs("focus:read"),
            title: "Find apps by name",
            description:
              'App targets from the user\'s devices, e.g. query "tiktok, linkedin". Omit the query to list all (e.g. to suggest a distraction profile). Websites need no lookup.',
            inputSchema: z
              .object({
                query: z.string().max(200).optional(),
                platform: z.enum(["android", "macos"]).optional(),
              })
              .strict(),
            annotations: {
              readOnlyHint: true,
              destructiveHint: false,
              openWorldHint: false,
            },
          },
          (args) =>
            invoke("focus:read", async () => {
              const r = findApps(
                await state().dashboard(),
                args.query,
                args.platform,
              );
              if (!r.shared)
                return {
                  summary:
                    "No device shares its app names yet. Ask the user to turn on app-name sharing in Bud (Android Setup tab or the Mac menu). Websites work without it.",
                };
              return {
                summary: r.apps.length
                  ? r.apps
                      .map(
                        (a) =>
                          `${a.name}: ${a.target}${a.protected ? " (protected, cannot block)" : ""}`,
                      )
                      .join("\n") + (r.truncated ? "\n… narrow the query" : "")
                  : "No matching app.",
              };
            }),
        );
        server.registerTool(
          "block",
          {
            scopeChallenge: challenge("focus:read", "focus:schedule"),
            _meta: withDay("focus:read", "focus:schedule"),
            title: "Create blocks",
            description:
              'Commit one or more blocks in one call (all or nothing). Each block: targets and/or profile; start ("2026-10-08T22:00" = local time) with end or minutes; optional repeat ("daily", "weekdays", "weekends" or ["mo","we"]) with until (the last date a block starts, inclusive; omit to keep going); goal in the user\'s words; quick {targets, minutes, cooldown} for briefly openable targets; tag. Devices default to all that can block the targets.',
            inputSchema: blocksRequestSchema,
            annotations: { ...write, idempotentHint: true },
          },
          (args) =>
            invoke("focus:schedule", async () => {
              const value = await state().createBlocks(args, "assistant"),
                d = await state().dashboard(),
                zone = d.timeZone,
                lines = [
                  ...value.series.map(
                    (s) =>
                      `Schedule ${s.id}: ${s.profileName}${s.goal ? ` (“${s.goal}”)` : ""}, ${agentView(d).schedules.find((x) => x.id === s.id)?.when}.`,
                  ),
                  ...value.sessions.map(
                    (s) =>
                      `Block ${s.id}: ${s.profileName}${s.goal ? ` (“${s.goal}”)` : ""}, ${localTime(s.startsAt, zone)} → ${localTime(s.endsAt, zone)}.`,
                  ),
                ];
              if (value.delivery !== "previously accepted") notify();
              return {
                meta: { "bud/day": dayWidget(d) },
                summary: [
                  value.delivery === "previously accepted"
                    ? "Already committed (same idempotencyKey):"
                    : `Committed${value.replaced ? ` (replaced ${value.replaced} earlier blocks with that tag)` : ""}:`,
                  ...lines,
                  AFTER_WRITE,
                  ...(await warnings([
                    ...new Set(
                      [...value.sessions, ...value.series].flatMap(
                        (x) => x.deviceIds,
                      ),
                    ),
                  ])),
                ].join("\n"),
              };
            }),
        );
        server.registerTool(
          "change_block",
          {
            scopeChallenge: challenge("focus:read", "focus:manage"),
            _meta: needs("focus:read", "focus:manage"),
            title: "Exception, change or end",
            description:
              'Coach first. id: a block or schedule id from get_focus_state. "pause": temporary exception for minutes (normally 10) on only the needed targets (names or target strings; omit for all); it ends by itself. "update": new start/end (one block) or start, minutes, repeat, until (schedule); targets, quick, goal. "end": when plans really changed; for a schedule it ends all its blocks. Always give a short honest reason.',
            inputSchema: z
              .object({
                id: z.string().min(1).max(128),
                action: z.enum(["pause", "update", "end"]),
                reason: z.string().trim().min(3).max(500),
                minutes: z
                  .number()
                  .int()
                  .min(1)
                  .max(366 * 24 * 60)
                  .optional(),
                targets: z.array(target).min(1).max(50).optional(),
                start: z.string().max(40).optional(),
                end: z.string().max(40).optional(),
                repeat: repeatSchema.optional(),
                until: z.iso.date().nullable().optional(),
                goal: z.string().trim().min(1).max(120).optional(),
                quick: z
                  .object({
                    targets: z.array(target).min(1).max(50),
                    minutes: z.number().int().min(1).max(30),
                    cooldown: z.number().int().min(0).max(240),
                  })
                  .strict()
                  .optional(),
              })
              .strict(),
            annotations: { ...write, idempotentHint: false },
          },
          (args) =>
            invoke("focus:manage", async () => {
              let d = await state().dashboard();
              const names = appNames(d.devices),
                now = Date.now(),
                series = d.series.find((s) => s.id === args.id);
              let sessionId = args.id;
              if (series && args.action !== "pause") {
                const { series: s } = await state().changeSeries(
                  {
                    seriesId: series.id,
                    action: args.action,
                    reason: args.reason,
                    ...(args.start ? { start: args.start } : {}),
                    ...(args.minutes ? { minutes: args.minutes } : {}),
                    ...(args.repeat ? { repeat: args.repeat } : {}),
                    ...(args.until !== undefined ? { until: args.until } : {}),
                    ...(args.targets ? { targets: args.targets } : {}),
                    ...(args.quick ? { quick: args.quick } : {}),
                    ...(args.goal ? { goal: args.goal } : {}),
                  },
                  "assistant",
                );
                notify();
                d = await state().dashboard();
                return {
                  summary:
                    args.action === "end"
                      ? `Ended schedule ${s.profileName}, including any block of it running now.`
                      : `Updated schedule ${s.id}: ${agentView(d).schedules.find((x) => x.id === s.id)?.when}. ${AFTER_WRITE}`,
                };
              }
              if (series) {
                const running = d.sessions.find(
                  (x) =>
                    x.seriesId === series.id &&
                    x.status !== "ended" &&
                    Date.parse(x.startsAt) <= now &&
                    Date.parse(x.endsAt) > now,
                );
                if (!running)
                  throw new Error(
                    "This schedule has no block running right now.",
                  );
                sessionId = running.id;
              }
              const session = d.sessions.find((x) => x.id === sessionId);
              if (!session)
                throw new Error("Unknown block id. Read get_focus_state.");
              const zone = d.timeZone || session.timeZone;
              const toIso = (v: string) => {
                const { parseWhen } = schedule;
                return new Date(parseWhen(v, zone)).toISOString();
              };
              const value = await state().changeSession(
                {
                  sessionId,
                  action: args.action,
                  reason: args.reason,
                  ...(args.action === "pause"
                    ? {
                        minutes: Math.min(args.minutes || 10, 60),
                        ...(args.targets
                          ? { rules: pick(session.rules, args.targets, names) }
                          : {}),
                      }
                    : {}),
                  ...(args.action === "update"
                    ? {
                        ...(args.start ? { startsAt: toIso(args.start) } : {}),
                        ...(args.end
                          ? { endsAt: toIso(args.end) }
                          : args.minutes
                            ? {
                                endsAt: new Date(
                                  Date.parse(
                                    args.start
                                      ? toIso(args.start)
                                      : session.startsAt,
                                  ) +
                                    args.minutes * 60_000,
                                ).toISOString(),
                              }
                            : {}),
                        ...(args.targets
                          ? { rules: args.targets.map(parseTarget) }
                          : {}),
                        ...(args.goal ? { goal: args.goal } : {}),
                      }
                    : {}),
                },
                "assistant",
              );
              notify();
              const s = value.session,
                pause = s.pauses?.at(-1);
              return {
                summary: [
                  args.action === "pause" && pause
                    ? `Open: ${pause.rules ? pause.rules.map((r) => ruleLabel(r, names)).join(", ") : "everything in " + s.profileName} until ${localTime(value.pausedUntil || pause.endsAt, zone)}; focus resumes by itself.`
                    : args.action === "end"
                      ? `Ended ${s.profileName}${s.goal ? ` (“${s.goal}”)` : ""}.`
                      : `Updated ${s.profileName}: ${localTime(s.startsAt, zone)} → ${localTime(s.endsAt, zone)}.`,
                  AFTER_WRITE,
                ].join(" "),
              };
            }),
        );
        server.registerTool(
          "save_profile",
          {
            scopeChallenge: challenge("focus:read", "focus:manage"),
            _meta: needs("focus:read", "focus:manage"),
            title: "Create or edit a profile",
            description:
              "A named, reusable list of targets (target strings; apps via find_apps). Editing replaces the list, so include the targets to keep. Applies to new blocks.",
            inputSchema: z
              .object({
                id: z
                  .string()
                  .min(1)
                  .max(128)
                  .regex(/^[a-zA-Z0-9_.:-]+$/),
                name: z.string().trim().min(1).max(80),
                targets: z.array(target).min(1).max(50),
              })
              .strict(),
            annotations: { ...write, idempotentHint: true },
          },
          (args) =>
            invoke("focus:manage", async () => {
              const value = await state().saveProfile(
                  {
                    id: args.id,
                    name: args.name,
                    rules: args.targets.map(parseTarget),
                  },
                  "assistant",
                ),
                names = appNames((await state().dashboard()).devices);
              notify();
              return {
                summary: `Saved profile ${value.id} “${value.name}”: ${value.rules.map((r) => ruleLabel(r, names)).join(", ")}.`,
              };
            }),
        );
        server.registerTool(
          "delete_profile",
          {
            scopeChallenge: challenge("focus:read", "focus:manage"),
            _meta: needs("focus:read", "focus:manage"),
            title: "Delete a profile",
            description:
              "Committed blocks keep their targets. Confirm with the user first.",
            inputSchema: z.object({ id: z.string().min(1).max(128) }).strict(),
            annotations: { ...write, idempotentHint: false },
          },
          (args) =>
            invoke("focus:manage", async () => {
              await state().deleteProfile(args.id, "assistant");
              notify();
              return { summary: `Deleted profile ${args.id}.` };
            }),
        );
        server.registerTool(
          "style_block_screen",
          {
            scopeChallenge: challenge("focus:read", "focus:manage"),
            _meta: needs("focus:read", "focus:manage"),
            title: "Style the block screen",
            description:
              'What the user sees when something is blocked, on every device. Colors as #rrggbb (keep ink readable on background); font grotesk|serif|mono|rounded; motif "day" (their day with protected hours), "breath" (a slow breathing circle) or "plain"; message up to 140 characters. Send the full style; omitted fields return to defaults.',
            inputSchema: blockScreenSchema,
            annotations: { ...write, idempotentHint: true },
          },
          (args) =>
            invoke("focus:manage", async () => {
              await state().setBlockScreen(args);
              notify();
              return {
                summary:
                  "Block screen styled. Devices show it after their next sync; the dashboard has a preview under Devices.",
              };
            }),
        );
        server.registerTool(
          "add_device",
          {
            scopeChallenge: challenge("focus:read", "devices:add"),
            _meta: needs("focus:read", "devices:add"),
            title: "Add a phone or computer",
            description:
              'Put Bud on one of the user\'s devices with a one-time setup link (valid 10 minutes, one device). device: "android", "mac", "iphone" or "chrome". Ask which device when unclear; call once per device.',
            inputSchema: z
              .object({
                device: z.enum(["android", "mac", "iphone", "chrome"]),
              })
              .strict(),
            annotations: {
              readOnlyHint: false,
              destructiveHint: false,
              idempotentHint: false,
              openWorldHint: false,
            },
          },
          (args) =>
            invoke("devices:add", async () => {
              const origin = env.PUBLIC_ORIGIN,
                host = new URL(origin).host;
              if (args.device === "iphone")
                return {
                  summary:
                    "Bud for iPhone is not available yet; it is being built. Android phones and Apple Silicon Macs work now. Do not suggest workarounds that disable Screen Time or other apps.",
                };
              if (args.device === "chrome")
                return {
                  summary: `Chrome on a Mac is covered through the Bud Mac app: add the Mac first (device "mac"). With the Mac app's "Block websites in every browser" switch, whole sites are blocked in Chrome, Safari and every other browser. The Chrome extension is only needed for website sections such as instagram.com/reels: ${origin}/download?app=chrome`,
                };
              const pairing = await createPairing(env, account),
                link = `${origin}/pair#${pairing.code}`;
              const steps =
                args.device === "android"
                  ? [
                      `Setup link for their Android phone: ${link}`,
                      "They open it on that phone: it downloads Bud, then one tap on Open Bud pairs it. Android warns about installing from the browser because Bud is not in the Play Store yet.",
                      "Then Bud asks for Accessibility (to see which app or site is in front and block only what they chose; nothing on their screen leaves the phone) and Alarms & reminders (so blocks start and end on time). Explain these when they get there.",
                    ]
                  : [
                      `Setup link for their Mac: ${link}`,
                      `If you can run terminal commands on this Mac, offer to install it for them, and run it only after they agree: curl -fsSL ${origin}/install/mac | sh -s -- ${pairing.code}`,
                      "Bud then shows the server name; they click Pair. For websites in every browser they turn on Block websites in every browser in Bud's menu bar and allow the filter once in System Settings.",
                    ];
              return {
                summary: [
                  ...steps,
                  `Valid for 10 minutes and one device. Typed alternative in Bud: server ${host}, code ${pairing.code}. Check get_focus_state afterwards.`,
                ].join("\n"),
                data: {
                  link,
                  code: pairing.code,
                  expiresAt: pairing.expiresAt,
                },
              };
            }),
        );
        server.registerTool(
          "verify_connection",
          {
            scopeChallenge: challenge("focus:read", "integration:test"),
            _meta: needs("focus:read", "integration:test"),
            title: "Connection test receipt",
            description:
              "Saves a harmless named receipt proving this assistant can write. receiptId e.g. claude-desktop-2026-10-08.",
            inputSchema: z
              .object({
                receiptId: z
                  .string()
                  .min(1)
                  .max(100)
                  .regex(/^[a-zA-Z0-9_.:-]+$/),
              })
              .strict(),
            annotations: {
              readOnlyHint: false,
              destructiveHint: false,
              idempotentHint: true,
              openWorldHint: false,
            },
          },
          (args) =>
            invoke("integration:test", async () => {
              const value = await state().receipt(args.receiptId);
              return {
                summary: `Connection works. Receipt “${value.id}” is saved (dashboard → Assistant).`,
              };
            }),
        );
        // The day view for hosts that render MCP Apps (and ChatGPT's
        // earlier widget format). It holds no user data; results carry that.
        for (const [name, uri, mimeType] of [
          ["bud_day", DAY_URI, "text/html;profile=mcp-app"],
          ["bud_day_openai", DAY_URI_OPENAI, "text/html+skybridge"],
        ] as const)
          server.registerResource(
            name,
            uri,
            {
              title: "Bud: your day",
              description:
                "Protected time today and this week, and device status.",
              mimeType,
            },
            async (u) => ({
              contents: [
                {
                  uri: u.href,
                  mimeType,
                  text: dayHtml(env.PUBLIC_ORIGIN),
                  _meta: {
                    ui: {
                      csp: { resourceDomains: [env.PUBLIC_ORIGIN] },
                      prefersBorder: true,
                    },
                    "openai/widgetCSP": {
                      connect_domains: [],
                      resource_domains: [env.PUBLIC_ORIGIN],
                    },
                    "openai/widgetDescription":
                      "Shows the user's protected focus time and device status. Do not repeat it in text.",
                    "openai/widgetPrefersBorder": true,
                  },
                },
              ],
            }),
          );
        // Ready-made requests that clients may offer in their prompt menus.
        const ask = (value: string) => ({
          messages: [{ role: "user" as const, content: text(value) }],
        });
        server.registerPrompt(
          "focus_now",
          {
            title: "Focus now",
            description: "Block distractions on your devices right away.",
            argsSchema: z.object({
              duration: z
                .string()
                .optional()
                .describe("For how long, e.g. 50 minutes or until 6 pm"),
              goal: z.string().optional().describe("What you want to get done"),
            }),
          },
          ({ duration, goal }) =>
            ask(
              `Use Bud to block my distractions now for ${duration || "50 minutes"}${goal ? `. My goal: ${goal}` : ""}. Read my focus state first, use my usual distraction profile on all ready devices, and tell me if a device needs attention.`,
            ),
        );
        server.registerPrompt(
          "plan_focus",
          {
            title: "Plan focus time",
            description: "Turn a study or work plan into scheduled Bud blocks.",
            argsSchema: z.object({
              plan: z
                .string()
                .describe(
                  "e.g. Math exam on Friday, study 7–9 am every weekday until then",
                ),
            }),
          },
          ({ plan }) =>
            ask(
              `Help me plan focus time with Bud: ${plan}. Read my focus state first, propose the blocks (profile, times, devices) in one short message, and create them after I confirm.`,
            ),
        );
        server.registerPrompt(
          "plan_from_calendar",
          {
            title: "Plan blocks from my calendar",
            description:
              "Read your calendar and protect focus, class and sleep time with Bud.",
            argsSchema: z.object({
              period: z
                .string()
                .optional()
                .describe("e.g. this week, the next 7 days"),
            }),
          },
          ({ period }) =>
            ask(
              `Look at my calendar for ${period || "the next 7 days"} and plan Bud blocks: no distractions during focus work, classes and sleep (ask my usual bedtime if you can't tell). Keep breaks free unless I say otherwise. Things I may genuinely need during class (e.g. LinkedIn, X) get quick open: 2 minutes, then a 10-minute cooldown. Read my Bud state first, reuse recurring patterns with repeat instead of one block per day, show me the plan in a few lines, then commit it in one block call with tag "calendar" and replaceTag "calendar".`,
            ),
        );
        server.registerPrompt(
          "focus_status",
          {
            title: "Focus status",
            description:
              "What is blocked now, what is next, and device health.",
          },
          () =>
            ask(
              "Using Bud, tell me briefly what is blocked right now, what comes next, and whether any of my devices needs attention.",
            ),
        );
        server.registerPrompt(
          "finish_setup",
          {
            title: "Finish setting up Bud",
            description:
              "Find what is missing on each device and walk through it, or do the browser steps for you.",
          },
          () => ask(setupPrompt(env.PUBLIC_ORIGIN)),
        );
        return server;
      },
      { legacy: "stateless", maxRequestBodySize: 64_000 },
    );
    const compatible = await compatibilityRequest(request, () => {
      if (!scope.includes("focus:manage"))
        throw new Error(MISSING["focus:manage"]);
      return stateFor(env, account).dashboard();
    });
    if (compatible instanceof Response) return compatible;
    return handler.fetch(compatible, {
      authInfo: {
        token: auth.auth.token,
        clientId: auth.auth.clientId || "",
        scopes: auth.auth.scope,
        resource: new URL(auth.auth.audience),
      },
    });
  },
};
