import {
  AuthorizationError,
  CimdFetchError,
} from "@cloudflare/workers-oauth-provider";
import type { Env } from "./types.ts";
import { ownerId, userState } from "./types.ts";
import { hosted, splitCredential, stateFor, withAccount } from "./accounts.ts";
import { passkeyRoutes, safeReturn } from "./passkeys.ts";
import { ALL_SCOPES, SCOPES } from "./scopes.ts";
import {
  checkOrigin,
  cookie,
  escapeHtml,
  hash,
  headers,
  HttpError,
  setCookie,
} from "./security.ts";
const sessionCookie = "__Host-bud-session";
// Matches the server-side login lifetime in UserState.newLogin.
const SESSION_SECONDS = 14 * 86400;

export function githubReady(env: Env) {
  return (
    /^\d+$/.test(env.OWNER_GITHUB_ID || "") &&
    !!env.GITHUB_CLIENT_ID &&
    !!env.GITHUB_CLIENT_SECRET
  );
}
// An owner can sign in with GitHub, or create a passkey from a setup link.
// A hosted deployment also lets anyone create an account with a passkey.
export function ready(env: Env) {
  return (
    hosted(env) ||
    githubReady(env) ||
    !!env.OWNER_SETUP_HASH ||
    devLoginAllowed(env)
  );
}
function devLoginAllowed(env: Env) {
  return (
    env.DEV_LOGIN === "local" &&
    /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(env.PUBLIC_ORIGIN)
  );
}
async function newSession(env: Env, h: Headers, account = ownerId(env)) {
  const session = await stateFor(env, account).newLogin();
  h.append(
    "Set-Cookie",
    setCookie(
      sessionCookie,
      withAccount(account, session.token),
      SESSION_SECONDS,
    ),
  );
}
export async function guiSession(request: Request, env: Env) {
  const value = cookie(request, sessionCookie),
    credential = value ? splitCredential(env, value) : undefined;
  if (!credential) return null;
  const session = await stateFor(env, credential.account).login(
    credential.secret,
  );
  return session ? { ...session, account: credential.account } : null;
}
export async function requireGui(request: Request, env: Env, write = false) {
  const session = await guiSession(request, env);
  if (!session) throw new HttpError(401, "login_required", "Sign in to Bud.");
  if (write) {
    checkOrigin(request, env.PUBLIC_ORIGIN);
    if (request.headers.get("X-Bud-CSRF") !== session.csrf)
      throw new HttpError(
        403,
        "csrf_rejected",
        "Reload the dashboard and try again.",
      );
  }
  return session;
}
function page(content: string, h = new Headers(), callback?: string) {
  for (const [key, value] of headers()) if (!h.has(key)) h.set(key, value);
  // no-referrer makes browser navigation POSTs send Origin: null. Keep
  // same-origin form CSRF checks usable without leaking URLs to other sites.
  h.set("Referrer-Policy", "same-origin");
  let policy = headers().get("Content-Security-Policy")!;
  if (callback) {
    // The provider has validated this exact registered callback. Chrome also
    // applies form-action to the redirect after consent, so permit its origin.
    const target = new URL(callback),
      source = target.origin === "null" ? target.protocol : target.origin;
    policy = policy.replace(
      "form-action 'self'",
      "form-action 'self' " + source,
    );
  }
  h.set("Content-Security-Policy", policy);
  h.set("Content-Type", "text/html; charset=utf-8");
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Bud authorization</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/consent.css"></head><body><main>${content}</main></body></html>`,
    { headers: h },
  );
}
function githubUrl(env: Env, state: string, challenge: string) {
  const url = new URL("https://github.com/login/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID!,
    redirect_uri: env.PUBLIC_ORIGIN + "/auth/github/callback",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  // Empty scope requests public account identity only. No repository permission.
  return url.toString();
}
export async function authRoutes(
  request: Request,
  env: Env,
): Promise<Response | undefined> {
  const url = new URL(request.url),
    path = url.pathname;
  if (!path.startsWith("/auth/") && path !== "/authorize") return;
  if (path === "/auth/session" && request.method === "GET")
    return Response.json({ signedIn: !!(await guiSession(request, env)) }, { headers: headers() });
  if (path === "/auth/methods" && request.method === "GET")
    return Response.json(
      {
        github: githubReady(env),
        passkey: ready(env),
        // With accounts, anyone may already have one: offer sign-in.
        passkeyRegistered:
          hosted(env) ||
          (ready(env) &&
            (await userState(env).passkeyCredentials()).length > 0),
        signup: hosted(env),
      },
      { headers: headers() },
    );
  if (!ready(env))
    return page(
      "<h1>Bud setup is in progress</h1><p>Owner sign-in is not configured yet. Run the setup command to create a sign-in link.</p>",
    );
  const passkey = await passkeyRoutes(
    request,
    env,
    (h, account) => newSession(env, h, account),
    // A signed-in account's own dashboard request: session plus CSRF token.
    async () => {
      const session = await guiSession(request, env),
        csrf = request.headers.get("X-Bud-CSRF");
      return session && csrf && session.csrf === csrf
        ? session.account
        : undefined;
    },
  );
  if (passkey) return passkey;
  if (path === "/auth/dev-login" && request.method === "GET") {
    // Local development only: lets an agent test the real dashboard on
    // localhost. Never active on an https origin.
    if (!devLoginAllowed(env))
      throw new HttpError(404, "not_found", "Not found.");
    const h = headers();
    await newSession(env, h);
    h.set("Location", "/");
    return new Response(null, { status: 302, headers: h });
  }
  if (path === "/auth/login" && request.method === "GET") {
    if (!githubReady(env))
      throw new HttpError(
        404,
        "github_off",
        "GitHub sign-in is not set up here. Use your passkey.",
      );
    const next = url.searchParams.get("next") || "/";
    if (safeReturn(next) !== next)
      throw new HttpError(400, "invalid_return", "Invalid login return path.");
    const login = await userState(env).beginLogin(next);
    const h = headers();
    h.append("Set-Cookie", setCookie("__Host-bud-login", login.binding, 600));
    h.set("Location", githubUrl(env, login.state, await hash(login.verifier)));
    return new Response(null, { status: 302, headers: h });
  }
  if (path === "/auth/github/callback" && request.method === "GET") {
    const state = url.searchParams.get("state"),
      binding = cookie(request, "__Host-bud-login"),
      code = url.searchParams.get("code");
    if (!state || !binding || !code)
      throw new HttpError(
        400,
        "login_incomplete",
        "GitHub login was not completed.",
      );
    const stored = await userState(env).finishLogin(state, binding);
    const tokenResponse = await fetch(
      "https://github.com/login/oauth/access_token",
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          client_id: env.GITHUB_CLIENT_ID!,
          client_secret: env.GITHUB_CLIENT_SECRET!,
          code,
          redirect_uri: env.PUBLIC_ORIGIN + "/auth/github/callback",
          code_verifier: stored.verifier,
        }),
      },
    );
    if (!tokenResponse.ok)
      throw new HttpError(
        502,
        "github_unavailable",
        "GitHub login could not be verified.",
      );
    const upstream = (await tokenResponse.json()) as { access_token?: string };
    if (!upstream.access_token)
      throw new HttpError(400, "login_invalid", "GitHub login was rejected.");
    const identityResponse = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: "Bearer " + upstream.access_token,
        Accept: "application/vnd.github+json",
        "User-Agent": "Bud-focus",
      },
    });
    if (!identityResponse.ok)
      throw new HttpError(
        502,
        "github_unavailable",
        "GitHub identity could not be verified.",
      );
    const identity = (await identityResponse.json()) as { id: number };
    if (String(identity.id) !== env.OWNER_GITHUB_ID)
      throw new HttpError(
        403,
        "owner_only",
        "This personal Bud server is restricted to its owner.",
      );
    // GitHub's access token is discarded: Bud does not access repositories or retain it.
    const h = headers();
    await newSession(env, h);
    h.append("Set-Cookie", setCookie("__Host-bud-login", "", 0));
    h.set("Location", stored.returnPath);
    return new Response(null, { status: 302, headers: h });
  }
  if (path === "/auth/logout" && request.method === "POST") {
    const session = await requireGui(request, env, true);
    await stateFor(env, session.account).logout(
      splitCredential(env, cookie(request, sessionCookie)!)!.secret,
    );
    const h = headers();
    h.append("Set-Cookie", setCookie(sessionCookie, "", 0));
    return Response.json({ ok: true }, { headers: h });
  }
  if (path === "/authorize") {
    try {
      const session = await guiSession(request, env);
      if (!session) {
        if (request.method !== "GET")
          throw new HttpError(
            401,
            "login_required",
            "Sign in and restart authorization.",
          );
        const returnPath = path + url.search;
        return page(
          hosted(env)
            ? `<h1>Connect your assistant to Bud</h1><p>Sign in, or create your Bud in one step with a passkey: your device asks for your fingerprint, face or screen lock. No password, no email.</p><a class="button" href="/?next=${encodeURIComponent(returnPath)}">Continue</a>`
            : `<h1>Connect your assistant to Bud</h1><p>First sign in as this server's owner.</p><a class="button" href="/?next=${encodeURIComponent(returnPath)}">Sign in</a>`,
        );
      }
      const oauth = env.OAUTH_PROVIDER;
      if (request.method === "GET") {
        const auth = await oauth.parseAuthRequest(request),
          details = await oauth.describeConsent(auth),
          consent = await oauth.beginConsent(auth);
        const scopes = ALL_SCOPES.filter((s) => auth.scope.includes(s));
        const meaning: Record<string, string> = SCOPES;
        // Some clients keep requesting only read access after a scope challenge.
        // A separate, explicit consent button grants full coaching access;
        // the existing limited grant and ordinary Allow button stay limited.
        const coachScopes = ALL_SCOPES;
        return page(
          `<h1>Connect ${escapeHtml(details.clientName)} to Bud?</h1>
          <p class="muted">${details.clientDomain ? "Client domain: <strong>" + escapeHtml(details.clientDomain) + "</strong>. " : "This client registered its own name; that name is not verified. "}Access returns to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
          ${details.redirectIsLoopback ? "<p>Only allow this if you just started connecting an app on this computer.</p>" : ""}
          <p>It will be able to:</p>
          <ul>${scopes.map((s) => `<li>${meaning[s]}</li>`).join("")}</ul>
          ${
            scopes.includes("focus:manage")
              ? ""
              : `<h2>Optional focus coaching</h2><p>This client requested limited access. You can explicitly allow full coaching access instead:</p><ul>${coachScopes
                  .filter((s) => !scopes.includes(s))
                  .map((s) => `<li>${meaning[s]}</li>`)
                  .join("")}</ul>`
          }
          <p class="muted">It can never remove devices, administer or delete your account, block essential apps or raise Bud’s safety bounds. A setup link only works when you open it on your own device. Bud gives the assistant focus-coaching guidance; that guidance is not a guarantee it will refuse an impulsive request.</p>
          <form method="post"><input type="hidden" name="handle" value="${escapeHtml(consent.handle)}">
          ${scopes.map((s) => `<input type="hidden" name="scope" value="${s}">`).join("")}
          ${scopes.includes("focus:manage") ? "" : `<button name="decision" value="coach">Allow scheduling and coaching</button> `}<button name="decision" value="approve">${scopes.includes("focus:manage") ? "Allow" : "Allow only the requested access"}</button> <button name="decision" value="deny">Deny</button></form>`,
          consent.headers,
          details.redirectUri,
        );
      }
      if (request.method === "POST") {
        checkOrigin(request, env.PUBLIC_ORIGIN);
        const form = await request.formData(),
          handle = String(form.get("handle"));
        if (!["approve", "coach"].includes(String(form.get("decision")))) {
          const denied = await oauth.denyConsent(request, handle);
          denied.headers.set("Location", denied.redirectTo);
          return new Response(null, { status: 302, headers: denied.headers });
        }
        const approved = await oauth.approveConsent(request, handle, {
          scope:
            form.get("decision") === "coach"
              ? ALL_SCOPES
              : form.getAll("scope").map(String),
        });
        const { redirectTo } = await oauth.completeAuthorization({
          request: approved.request,
          userId: session.account,
          metadata: { name: "Bud account" },
          scope: approved.request.scope,
          props: { userId: session.account },
        });
        approved.headers.set("Location", redirectTo);
        return new Response(null, { status: 302, headers: approved.headers });
      }
    } catch (error) {
      if (error instanceof AuthorizationError) {
        if (error.redirectTo) return Response.redirect(error.redirectTo, 302);
        return page(
          `<h1>Authorization could not finish</h1><p>${escapeHtml(error.description)}</p>`,
        );
      }
      if (error instanceof CimdFetchError)
        return page(
          "<h1>Client could not be verified</h1><p>Restart the connection from your assistant.</p>",
        );
      throw error;
    }
  }
  throw new HttpError(404, "not_found", "Not found.");
}
