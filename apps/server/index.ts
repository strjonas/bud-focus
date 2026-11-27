import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import {
  authRoutes,
  githubReady,
  ready,
  requireGui,
  guiSession,
} from "./auth.ts";
import { downloadId, downloadReturn } from "../../packages/core/downloads.ts";
import {
  RELEASE_FILES,
  RELEASES_URL,
  VERSION,
} from "../../packages/core/version.ts";
import { headers, HttpError, jsonBody, errorResponse } from "./security.ts";
import { mcpApi } from "./mcp.ts";
import { notifyAndroid } from "./push.ts";
import type { Env } from "./types.ts";
import { ownerId } from "./types.ts";
import {
  clientIp,
  createPairing,
  directory,
  hosted,
  pairingAccount,
  splitCredential,
  stateFor,
  withAccount,
} from "./accounts.ts";
import { agentGuide, installScript } from "./install.ts";
import { ALL_SCOPES, REQUESTED_SCOPES } from "./scopes.ts";
import { hash } from "./security.ts";
import { normalizePairingCode } from "./user-state.ts";
export { UserState } from "./user-state.ts";
export { Directory } from "./directory.ts";

const downloads: Record<string, { file: string; type: string }> =
  RELEASE_FILES;
// All asset requests go through the Worker. Never expose packaged downloads via
// the general asset fallback, including percent-encoded aliases of their paths.
function publicAsset(path: string): boolean {
  return (
    [
      "/",
      "/index.html",
      "/download",
      "/consent.css",
      "/overview",
      "/overview.html",
      "/guide",
      "/guide.html",
      "/help.css",
      "/pair",
      "/pair.html",
      "/pair.js",
      "/favicon.svg",
    ].includes(path) ||
    /^\/assets\/[A-Za-z0-9_.-]+\.(?:js|css|svg|png|woff2)$/.test(path) ||
    /^\/fonts\/[A-Za-z0-9_.-]+\.(?:woff2|txt)$/.test(path)
  );
}
async function serveDownload(
  env: Env,
  request: Request,
  id: string | undefined,
) {
  const item = id ? downloads[id] : undefined;
  if (!item || !id) throw new HttpError(404, "not_found", "Download not found.");
  const asset = await env.ASSETS.fetch(
    new Request(env.PUBLIC_ORIGIN + "/_downloads/" + item.file),
  );
  if (asset.status !== 200) {
    // No packaged copy here: send the device to the public release instead.
    const base = env.DOWNLOADS_URL ?? RELEASES_URL;
    if (base !== "off" && /^https:\/\//.test(base)) {
      const h = headers();
      h.set("Location", base.replace(/\/$/, "") + "/" + item.file);
      h.set("Cache-Control", "no-store");
      return new Response(null, { status: 302, headers: h });
    }
    if (request.headers.get("Accept")?.includes("text/html")) {
      const h = headers();
      h.set("Location", downloadReturn(id as never) + "&unavailable=1");
      return new Response(null, { status: 302, headers: h });
    }
    throw new HttpError(
      404,
      "download_unavailable",
      "This build has not been packaged on this server.",
    );
  }
  const h = headers();
  h.set("Content-Type", item.type);
  h.set("Content-Disposition", `attachment; filename="${item.file}"`);
  h.set("Cache-Control", "private, no-store");
  return new Response(asset.body, { headers: h });
}
const NOTIFY_FAILED = () => console.warn("Android notification failed");
// Wrong pairing codes per address. An address over the limit is refused
// before any code is checked, so the answer never reveals a valid code.
const GUESSES = 20,
  GUESS_WINDOW = 10 * 60_000;
async function guessLimit(env: Env, request: Request) {
  const bucket = "pair-fail:" + clientIp(request);
  if (await directory(env).exhausted(bucket, GUESSES, GUESS_WINDOW))
    throw new HttpError(
      429,
      "pairing_busy",
      "Too many wrong codes. Wait ten minutes.",
    );
  return () => directory(env).allow(bucket, GUESSES, GUESS_WINDOW);
}
export const defaultHandler = {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url),
      path = url.pathname;
    try {
      if (url.origin !== env.PUBLIC_ORIGIN)
        throw new HttpError(400, "host_rejected", "Unexpected host.");
      if (path === "/health")
        return Response.json(
          {
            service: "bud",
            version: VERSION,
            authenticationReady: ready(env),
            accounts: hosted(env) ? "open" : "owner",
            pushConfigured: !!env.FCM_SERVICE_ACCOUNT,
          },
          { headers: headers() },
        );
      const auth = await authRoutes(request, env);
      if (auth) return auth;
      if (path === "/llms.txt" && request.method === "GET") {
        const h = headers();
        h.set("Content-Type", "text/plain; charset=utf-8");
        return new Response(agentGuide(env.PUBLIC_ORIGIN, hosted(env)), {
          headers: h,
        });
      }
      if (path === "/install/mac" && request.method === "GET") {
        const h = headers();
        h.set("Content-Type", "text/plain; charset=utf-8");
        return new Response(installScript(env.PUBLIC_ORIGIN), { headers: h });
      }
      // A device opening its setup link may download Bud with a ticket
      // derived from the unexpired pairing code, without signing in.
      if (path.startsWith("/get/") && request.method === "GET") {
        const ticket = url.searchParams.get("ticket") || "";
        if (
          !/^[A-Za-z0-9_-]{20,100}$/.test(ticket) ||
          !(await directory(env).ticketAccount(ticket))
        )
          throw new HttpError(
            403,
            "ticket_invalid",
            "This download link expired. Ask your assistant for a new setup link.",
          );
        return await serveDownload(env, request, downloadId(path.slice(5)));
      }
      // A file link opened in a browser should explain sign-in and preserve
      // the selected package. API clients still receive a normal 401.
      if (
        path.startsWith("/api/downloads/") &&
        request.method === "GET" &&
        request.headers.get("Accept")?.includes("text/html")
      ) {
        const id = downloadId(path.slice("/api/downloads/".length));
        if (id && !(await guiSession(request, env))) {
          const h = headers();
          h.set("Location", downloadReturn(id));
          return new Response(null, { status: 302, headers: h });
        }
      }
      if (path.startsWith("/api/")) {
        if (!ready(env))
          throw new HttpError(
            503,
            "setup_required",
            "Owner authentication is not configured.",
          );
        const session = await requireGui(
          request,
          env,
          request.method !== "GET",
        );
        if (path.startsWith("/api/downloads/") && request.method === "GET")
          return await serveDownload(
            env,
            request,
            downloadId(path.slice("/api/downloads/".length)),
          );
        const account = session.account,
          state = stateFor(env, account),
          notify = () =>
            ctx.waitUntil(notifyAndroid(env, account).catch(NOTIFY_FAILED));
        if (path === "/api/state" && request.method === "GET")
          return Response.json(
            {
              ...(await state.dashboard()),
              csrf: session.csrf,
              pushConfigured: !!env.FCM_SERVICE_ACCOUNT,
              githubSignIn: githubReady(env),
              // A self-service account can export and delete itself.
              hostedAccount: account !== ownerId(env),
            },
            { headers: headers() },
          );
        if (path === "/api/profiles" && request.method === "POST") {
          const result = await state.saveProfile(await jsonBody(request));
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/api/delete-profile" && request.method === "POST") {
          const body = (await jsonBody(request)) as { id: string };
          const result = await state.deleteProfile(body?.id);
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/api/change-session" && request.method === "POST") {
          const result = await state.changeSession(
            await jsonBody(request),
            "dashboard",
          );
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/api/schedules" && request.method === "POST") {
          const result = await state.createSchedule(await jsonBody(request));
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/api/blocks" && request.method === "POST") {
          const result = await state.createBlocks(await jsonBody(request));
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/api/change-schedule" && request.method === "POST") {
          const result = await state.changeSeries(await jsonBody(request));
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/api/block-screen" && request.method === "POST") {
          const result = await state.setBlockScreen(await jsonBody(request));
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/api/pairings" && request.method === "POST")
          return Response.json(await createPairing(env, account), {
            headers: headers(),
          });
        if (path === "/api/export" && request.method === "GET") {
          const h = headers();
          h.set(
            "Content-Disposition",
            'attachment; filename="bud-export.json"',
          );
          return Response.json(await state.exportData(), { headers: h });
        }
        if (path === "/api/delete-account" && request.method === "POST") {
          const body = (await jsonBody(request)) as { confirm?: string };
          if (account === ownerId(env))
            throw new HttpError(
              409,
              "owner_account",
              "The deployment owner's account is removed with the deployment itself.",
            );
          if (body?.confirm !== "delete")
            throw new HttpError(
              400,
              "confirm_required",
              'Send {"confirm":"delete"} to delete this account.',
            );
          const grants = await env.OAUTH_PROVIDER.listUserGrants(account);
          await Promise.all(
            grants.items.map((g) =>
              env.OAUTH_PROVIDER.revokeGrant(g.id, account),
            ),
          );
          await state.deleteAccount();
          const h = headers();
          h.append(
            "Set-Cookie",
            "__Host-bud-session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
          );
          return Response.json({ ok: true }, { headers: h });
        }
        if (path === "/api/sessions" && request.method === "POST") {
          const result = await state.createSession(
            (await jsonBody(request)) as never,
          );
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/api/remove-passkey" && request.method === "POST") {
          const body = (await jsonBody(request)) as { id: string };
          return Response.json(
            await state.removePasskey(String(body?.id), githubReady(env)),
            { headers: headers() },
          );
        }
        if (path === "/api/revoke-device" && request.method === "POST") {
          const body = (await jsonBody(request)) as { deviceId: string };
          return Response.json(await state.revokeDevice(body.deviceId), {
            headers: headers(),
          });
        }
        if (path === "/api/grants" && request.method === "GET") {
          const grants = await env.OAUTH_PROVIDER.listUserGrants(account);
          // Client names are self-registered and unverified; the dashboard
          // shows them as labels next to the registered client identifier.
          const items = await Promise.all(
            grants.items.map(async (g) => ({
              id: g.id,
              clientId: g.clientId,
              scope: g.scope,
              createdAt: g.createdAt,
              clientName: await env.OAUTH_PROVIDER.lookupClient(g.clientId)
                .then((c) => c?.clientName)
                .catch(() => undefined),
            })),
          );
          return Response.json({ items }, { headers: headers() });
        }
        if (path === "/api/revoke-grant" && request.method === "POST") {
          const body = (await jsonBody(request)) as { grantId: string };
          await env.OAUTH_PROVIDER.revokeGrant(body.grantId, account);
          return Response.json({ ok: true }, { headers: headers() });
        }
        throw new HttpError(404, "not_found", "Not found.");
      }
      if (path.startsWith("/device/")) {
        if (!ready(env))
          throw new HttpError(
            503,
            "setup_required",
            "Owner authentication is not configured.",
          );
        if (path === "/device/pair" && request.method === "POST") {
          const input = await jsonBody(request);
          if (!input || typeof input !== "object")
            throw new HttpError(400, "invalid_input", "Use a JSON object.");
          const code = (input as { code?: unknown }).code,
            wrong = hosted(env) ? await guessLimit(env, request) : undefined;
          let account = await pairingAccount(env, code);
          if (!account) {
            // Unknown codes never reach an account on a hosted deployment.
            // A single-owner deployment keeps the owner object's guess voiding.
            if (wrong) {
              await wrong();
              throw new HttpError(
                403,
                "pairing_invalid",
                "Pairing code is invalid or expired.",
              );
            }
            account = ownerId(env);
          }
          const paired = await stateFor(env, account).pair(input);
          await directory(env).dropPairing(
            await hash(normalizePairingCode(String(code))),
          );
          return Response.json(
            { ...paired, token: withAccount(account, paired.token) },
            { headers: headers() },
          );
        }
        if (path === "/device/download-ticket" && request.method === "POST") {
          const body = (await jsonBody(request)) as { code?: unknown } | null;
          const wrong = await guessLimit(env, request),
            account = await pairingAccount(env, body?.code);
          if (!account) {
            await wrong();
            throw new HttpError(
              403,
              "pairing_invalid",
              "This setup link expired. Ask your assistant for a new one.",
            );
          }
          return Response.json(
            { ticket: await directory(env).issueTicket(account) },
            { headers: headers() },
          );
        }
        const bearer = request.headers.get("Authorization"),
          credential = bearer?.startsWith("Bearer ")
            ? splitCredential(env, bearer.slice(7))
            : undefined;
        if (!credential)
          throw new HttpError(
            401,
            "device_unauthorized",
            "Pair the device first.",
          );
        const account = credential.account,
          state = stateFor(env, account),
          notify = () =>
            ctx.waitUntil(notifyAndroid(env, account).catch(NOTIFY_FAILED));
        if (path === "/device/state" && request.method === "GET")
          return Response.json(await state.stateWithToken(credential.secret), {
            headers: headers(),
          });
        if (path === "/device/ack" && request.method === "POST")
          return Response.json(
            await state.acknowledgeWithToken(
              credential.secret,
              await jsonBody(request),
            ),
            { headers: headers() },
          );
        const device = await state.authenticateDevice(credential.secret);
        if (path === "/device/catalog" && request.method === "POST")
          return Response.json(
            // 400 app labels can exceed 64 KiB when encoded as UTF-8. This
            // larger bound applies only after device authentication.
            await state.uploadCatalog(device.id, await jsonBody(request, 262144)),
            { headers: headers() },
          );
        if (path === "/device/profiles" && request.method === "POST") {
          const result = await state.saveDeviceProfile(
            device.id,
            await jsonBody(request),
          );
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/device/delete-profile" && request.method === "POST") {
          const body = (await jsonBody(request)) as { id: string };
          const result = await state.deleteDeviceProfile(device.id, body?.id);
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/device/sessions" && request.method === "POST") {
          const result = await state.createDeviceSession(
            device.id,
            await jsonBody(request),
          );
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/device/change-schedule" && request.method === "POST") {
          const result = await state.changeSeries(
            await jsonBody(request),
            "device",
            device.id,
          );
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/device/change-session" && request.method === "POST") {
          const result = await state.changeSession(
            await jsonBody(request),
            "device",
            device.id,
          );
          notify();
          return Response.json(result, { headers: headers() });
        }
        if (path === "/device/events" && request.method === "GET") {
          const target = new URL(request.url);
          target.searchParams.set("deviceId", device.id);
          return state.fetch(new Request(target, request));
        }
        throw new HttpError(404, "not_found", "Not found.");
      }
      if (!publicAsset(path) || !["GET", "HEAD"].includes(request.method))
        throw new HttpError(404, "not_found", "Not found.");
      const response = await env.ASSETS.fetch(
        path === "/download"
          ? new Request(new URL("/" + url.search, env.PUBLIC_ORIGIN), request)
          : request,
      );
      const h = new Headers(response.headers);
      for (const [k, v] of headers()) h.set(k, v);
      // The in-assistant day view loads Bud's font from a sandboxed origin.
      if (path.startsWith("/fonts/")) h.set("Access-Control-Allow-Origin", "*");
      return new Response(response.body, {
        status: response.status,
        headers: h,
      });
    } catch (error) {
      const { status, code, message } = errorResponse(error);
      return Response.json(
        { error: code, message },
        { status, headers: headers() },
      );
    }
  },
};
function provider(env: Env) {
  return new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: mcpApi,
    defaultHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: ALL_SCOPES,
    requiredScopes: REQUESTED_SCOPES,
    resourceMetadata: {
      resource: env.PUBLIC_ORIGIN + "/mcp",
      authorization_servers: [env.PUBLIC_ORIGIN],
      resource_name: "Bud focus control",
    },
    clientIdMetadataDocumentEnabled: true,
    accessTokenTTL: 3600,
    refreshTokenTTL: 30 * 86400,
  });
}
let configured: { origin: string; provider: OAuthProvider<Env> } | undefined;
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (new URL(request.url).origin !== env.PUBLIC_ORIGIN)
      return new Response("Unexpected host", { status: 400 });
    if (!configured || configured.origin !== env.PUBLIC_ORIGIN)
      configured = { origin: env.PUBLIC_ORIGIN, provider: provider(env) };
    return configured.provider.fetch(request, env, ctx);
  },
};
