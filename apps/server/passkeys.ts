import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { z } from "zod";
import type { Env } from "./types.ts";
import { ownerId, userState } from "./types.ts";
import {
  accountForHandle,
  clientIp,
  directory,
  hosted,
  newAccountId,
  passkeyHandle,
  splitCredential,
  stateFor,
  withAccount,
} from "./accounts.ts";
import { safeSignInReturn } from "../../packages/core/downloads.ts";
import {
  checkOrigin,
  cookie,
  hash,
  headers,
  HttpError,
  jsonBody,
  setCookie,
} from "./security.ts";

// Passkeys are the default sign-in: free, no third-party account, built into
// current phones, Macs and password managers. GitHub remains optional for the
// owner. Each passkey's user handle names its account, so sign-in needs no
// username; on a hosted deployment a new passkey creates a new account.
const bindingCookie = "__Host-bud-passkey";
const rpID = (env: Env) => new URL(env.PUBLIC_ORIGIN).hostname;
const HOUR = 3_600_000;

export function safeReturn(next: unknown) {
  return safeSignInReturn(next);
}
async function setupHash(env: Env, code: unknown) {
  if (typeof code !== "string" || !env.OWNER_SETUP_HASH) return undefined;
  const h = await hash(code.trim());
  return h === env.OWNER_SETUP_HASH ? h : undefined;
}
function json(value: unknown, h = headers()) {
  return Response.json(value, { headers: h });
}
const passkeyName = (value: unknown) =>
  z.string().trim().min(1).max(60).catch("Passkey").parse(value);

export async function passkeyRoutes(
  request: Request,
  env: Env,
  newSession: (h: Headers, account: string) => Promise<void>,
  signedIn: () => Promise<string | undefined>,
): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/auth/passkey/") || request.method !== "POST") return;
  checkOrigin(request, env.PUBLIC_ORIGIN);
  const body = (await jsonBody(request)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object")
    throw new HttpError(400, "invalid_input", "Use a JSON object.");

  if (path === "/auth/passkey/login-options") {
    if (
      !hosted(env) &&
      !(await userState(env).passkeyCredentials()).length
    )
      throw new HttpError(
        409,
        "passkey_missing",
        "No Bud passkey has been created yet. Sign in with your existing method and create one under Devices → Sign-in, or use the server’s owner setup link.",
      );
    const options = await generateAuthenticationOptions({
      rpID: rpID(env),
      userVerification: "preferred",
    });
    const binding = await directory(env).beginCeremony({
      purpose: "login",
      challenge: options.challenge,
      returnPath: safeReturn(body.next),
    });
    const h = headers();
    h.append("Set-Cookie", setCookie(bindingCookie, binding, 300));
    return json(options, h);
  }
  if (path === "/auth/passkey/login") {
    const binding = cookie(request, bindingCookie);
    if (!binding) throw new HttpError(400, "passkey_expired", "Try again.");
    // Consumed before verification: a failed attempt needs a new challenge.
    const started = await directory(env).takeCeremony(binding, "login");
    const response = body.response as {
      id?: unknown;
      response?: { userHandle?: string };
    };
    const account = accountForHandle(env, response?.response?.userHandle),
      state = account ? stateFor(env, account) : undefined;
    const saved = state
      ? (await state.passkeyCredentials()).find((p) => p.id === response?.id)
      : undefined;
    if (!account || !state || !saved)
      throw new HttpError(
        401,
        "passkey_unknown",
        "This passkey is not registered for this Bud server.",
      );
    const result = await verifyAuthenticationResponse({
      response: body.response as never,
      expectedChallenge: started.challenge,
      expectedOrigin: env.PUBLIC_ORIGIN,
      expectedRPID: rpID(env),
      credential: {
        id: saved.id,
        publicKey: isoBase64URL.toBuffer(saved.publicKey),
        counter: saved.counter,
        transports: saved.transports as never,
      },
      requireUserVerification: false,
    }).catch(() => ({ verified: false as const }));
    if (!result.verified)
      throw new HttpError(
        401,
        "passkey_rejected",
        "The passkey was not accepted.",
      );
    await state.passkeyUsed(saved.id, result.authenticationInfo.newCounter);
    const h = headers();
    h.append("Set-Cookie", setCookie(bindingCookie, "", 0));
    await newSession(h, account);
    return json({ next: started.returnPath }, h);
  }
  if (path === "/auth/passkey/register-options") {
    // A signed-in account adds a passkey; a new instance's owner uses the
    // setup link; on a hosted deployment anyone may create an account.
    const current = await signedIn(),
      setup = current ? undefined : await setupHash(env, body.setupCode),
      signup = !current && !setup && hosted(env) && body.signup === true;
    if (!current && !setup && !signup)
      throw new HttpError(
        403,
        "setup_invalid",
        "This setup link is not valid. Create a new one with the setup command.",
      );
    if (setup && (await userState(env).setupCodeUsed(setup)))
      throw new HttpError(
        403,
        "setup_used",
        "This setup link was already used.",
      );
    if (signup) {
      const limit = Number(env.SIGNUP_DAILY_LIMIT) || 100,
        dir = directory(env);
      if (
        !(await dir.allow("signup-ip:" + clientIp(request), 5, HOUR)) ||
        !(await dir.allow(
          "signup-day:" + new Date().toISOString().slice(0, 10),
          limit,
          24 * HOUR,
        ))
      )
        throw new HttpError(
          429,
          "signup_busy",
          "Bud is not accepting new accounts right now. Try again later.",
        );
    }
    const account = current || (signup ? newAccountId() : ownerId(env)),
      state = signup ? undefined : stateFor(env, account),
      existing = state ? await state.passkeyCredentials() : [];
    const options = await generateRegistrationOptions({
      rpName: "Bud",
      rpID: rpID(env),
      userName: account === ownerId(env) ? "Bud owner" : "Bud",
      userID: new TextEncoder().encode(passkeyHandle(env, account)),
      attestationType: "none",
      excludeCredentials: existing.map((p) => ({
        id: p.id,
        transports: p.transports,
      })),
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "preferred",
      },
    });
    // Sign-up keeps its challenge in the Directory until the passkey is
    // verified, so abandoned attempts create no account.
    const binding = state
      ? withAccount(
          account,
          (
            await state.beginWebauthn(
              "register",
              options.challenge,
              "/",
              setup,
            )
          ).binding,
        )
      : await directory(env).beginCeremony({
          purpose: "signup",
          challenge: options.challenge,
          returnPath: safeReturn(body.next),
          account,
        });
    const h = headers();
    h.append("Set-Cookie", setCookie(bindingCookie, binding, 300));
    return json(options, h);
  }
  if (path === "/auth/passkey/register") {
    const value = cookie(request, bindingCookie);
    if (!value) throw new HttpError(400, "passkey_expired", "Try again.");
    const held = value.includes("~") ? splitCredential(env, value) : undefined;
    if (value.includes("~") && !held)
      throw new HttpError(400, "passkey_expired", "Try again.");
    const started = held
      ? await stateFor(env, held.account).takeWebauthn(held.secret, "register")
      : await directory(env).takeCeremony(value, "signup");
    const setup = held && "setupHash" in started ? started.setupHash : undefined;
    if (held && !setup && (await signedIn()) !== held.account)
      throw new HttpError(401, "login_required", "Sign in to Bud.");
    const result = await verifyRegistrationResponse({
      response: body.response as never,
      expectedChallenge: started.challenge,
      expectedOrigin: env.PUBLIC_ORIGIN,
      expectedRPID: rpID(env),
      requireUserVerification: false,
    }).catch(() => ({ verified: false as const, registrationInfo: undefined }));
    if (!result.verified || !result.registrationInfo)
      throw new HttpError(
        400,
        "passkey_rejected",
        "The passkey could not be saved.",
      );
    const { credential } = result.registrationInfo,
      saved = {
        id: credential.id,
        publicKey: isoBase64URL.fromBuffer(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports,
      },
      name = passkeyName(body.name),
      h = headers();
    h.append("Set-Cookie", setCookie(bindingCookie, "", 0));
    if (held) {
      await stateFor(env, held.account).addPasskey(saved, name, setup);
      if (setup) await newSession(h, held.account);
      return json({ ok: true }, h);
    }
    const account = (started as { account?: string }).account!;
    await stateFor(env, account).createAccount(saved, name);
    await newSession(h, account);
    return json({ ok: true, next: started.returnPath }, h);
  }
  throw new HttpError(404, "not_found", "Not found.");
}
