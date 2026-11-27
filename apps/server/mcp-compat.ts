// Preserve 0.2/0.3 calls retained by existing connector caches. They enter the
// current tool handlers and keep the same scope and policy validation. New
// discovery still advertises only the compact 0.4 interface.
import { z } from "zod";
import {
  ruleSchema,
  expandSchedule,
  type Rule,
} from "../../packages/core/policy.ts";
import { formatTarget } from "../../packages/core/schedule.ts";
import type { FocusProfile } from "../../packages/core/policy.ts";
const id = z.string().min(1).max(128);
const target = (r: Rule) => {
  if (
    (r.kind === "web_domain" || r.kind === "web_path") &&
    r.includeSubdomains === false
  )
    throw new Error(
      "Refresh Bud tools to edit exact-host targets; the compact target format includes subdomains.",
    );
  if (r.quick)
    throw new Error("Refresh Bud tools to change quick-open permissions.");
  return formatTarget(r);
};
const rules = z.array(ruleSchema).min(1).max(50);
const change = z
  .object({
    sessionId: id,
    action: z.enum(["pause", "end", "update"]),
    reason: z.string().min(3).max(500),
    minutes: z.number().int().min(1).max(60).optional(),
    rules: rules.optional(),
    startsAt: z.string().optional(),
    endsAt: z.string().optional(),
    profileId: id.optional(),
    goal: z.string().optional(),
  })
  .strict();
const profile = z
  .object({ id, name: z.string().min(1).max(80), rules })
  .strict();
const session = z
  .object({
    profileId: id,
    startsAt: z.string(),
    endsAt: z.string(),
    timeZone: z.string(),
    deviceIds: z.array(id).min(1).max(10),
    idempotencyKey: id,
    goal: z.string().optional(),
  })
  .strict();
export async function legacyToolCall(
  params: Record<string, unknown>,
  dashboard: () => Promise<{ profiles: FocusProfile[] }>,
) {
  const name = params.name,
    args = params.arguments;
  if (name === "save_focus_profile") {
    const p = profile.parse(args);
    return {
      ...params,
      name: "save_profile",
      arguments: { id: p.id, name: p.name, targets: p.rules.map(target) },
    };
  }
  if (name === "delete_focus_profile")
    return {
      ...params,
      name: "delete_profile",
      arguments: z.object({ id }).strict().parse(args),
    };
  if (name === "create_focus_session") {
    const a = session.parse(args);
    return {
      ...params,
      name: "block",
      arguments: {
        idempotencyKey: a.idempotencyKey,
        timeZone: a.timeZone,
        blocks: [
          {
            profile: a.profileId,
            start: a.startsAt,
            end: a.endsAt,
            devices: a.deviceIds,
            ...(a.goal ? { goal: a.goal } : {}),
          },
        ],
      },
    };
  }
  if (name === "create_focus_schedule") {
    const requests = expandSchedule(args);
    return {
      ...params,
      name: "block",
      arguments: {
        idempotencyKey: requests[0].idempotencyKey + "-compat",
        timeZone: requests[0].timeZone,
        blocks: requests.map((a) => ({
          profile: a.profileId,
          start: a.startsAt,
          end: a.endsAt,
          devices: a.deviceIds,
          ...(a.goal ? { goal: a.goal } : {}),
        })),
      },
    };
  }
  if (name === "change_focus_session") {
    const a = change.parse(args);
    let targets = a.rules?.map(target);
    if (a.profileId) {
      if (a.rules) throw new Error("Use profileId or rules, not both.");
      const p = (await dashboard()).profiles.find((p) => p.id === a.profileId);
      if (!p) throw new Error("Unknown profile. Read get_focus_state.");
      targets = p.rules.map(target);
    }
    return {
      ...params,
      name: "change_block",
      arguments: {
        id: a.sessionId,
        action: a.action,
        reason: a.reason,
        ...(a.minutes ? { minutes: a.minutes } : {}),
        ...(targets ? { targets } : {}),
        ...(a.startsAt ? { start: a.startsAt } : {}),
        ...(a.endsAt ? { end: a.endsAt } : {}),
        ...(a.goal ? { goal: a.goal } : {}),
      },
    };
  }
  return params;
}

const legacy = new Set([
  "save_focus_profile",
  "delete_focus_profile",
  "create_focus_session",
  "create_focus_schedule",
  "change_focus_session",
]);
export async function compatibilityRequest(
  request: Request,
  dashboard: () => Promise<{ profiles: FocusProfile[] }>,
): Promise<Request | Response> {
  if (
    request.method !== "POST" ||
    !request.headers.get("content-type")?.includes("application/json") ||
    !request.body
  )
    return request;
  const reader = request.clone().body!.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 64_000) {
      void reader.cancel();
      return new Response("Request too large", { status: 413 });
    }
    chunks.push(value);
  }
  const buffer = new Uint8Array(bytes);
  let at = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, at);
    at += chunk.length;
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(buffer));
  } catch {
    return request;
  }
  if (
    !body ||
    body.method !== "tools/call" ||
    !body.params ||
    !legacy.has(body.params.name)
  )
    return request;
  // Modern clients repeat the tool name in a routing header. Validate the
  // original pair before translating both; an existing mismatch stays invalid.
  const originalName = body.params.name;
  const routedName = request.headers.get("Mcp-Name");
  if (routedName && routedName !== originalName) return request;
  try {
    body.params = await legacyToolCall(body.params, dashboard);
  } catch (error) {
    return Response.json({
      jsonrpc: "2.0",
      id: body.id ?? null,
      error: {
        code: -32602,
        message:
          error instanceof Error ? error.message : "Invalid legacy arguments",
      },
    });
  }
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  if (routedName) headers.set("Mcp-Name", body.params.name);
  return new Request(request, { headers, body: JSON.stringify(body) });
}
