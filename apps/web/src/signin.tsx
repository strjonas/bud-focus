import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { useEffect, useState } from "react";
import type { Ctx } from "./focus.tsx";
import { BudMark } from "./sprout.tsx";
import { ago, api } from "./lib.ts";
import {
  downloadId,
  safeSignInReturn,
} from "../../../packages/core/downloads.ts";

// Where to go after signing in: the dashboard, or an assistant's pending
// authorization (the server validates this again).
export function nextPath() {
  const next = new URLSearchParams(location.search).get("next") || "/";
  return safeSignInReturn(next);
}
// The one-time setup code travels in the fragment, so it never reaches logs.
function takeSetupCode() {
  const match = location.hash.match(/^#setup=([A-Za-z0-9_-]{20,100})$/);
  if (match)
    history.replaceState(null, "", location.pathname + location.search);
  return match?.[1];
}
const deviceName = () =>
  /iPhone|iPad/.test(navigator.userAgent)
    ? "iPhone or iPad"
    : /Android/.test(navigator.userAgent)
      ? "Android phone"
      : /Mac/.test(navigator.userAgent)
        ? "Mac"
        : "This device";
function explain(e: unknown) {
  const name = (e as Error)?.name;
  if (name === "NotAllowedError" || name === "AbortError")
    return "Cancelled. Try again when you are ready.";
  if (name === "InvalidStateError")
    return "This device already has a passkey for Bud.";
  return (e as Error)?.message || "That did not work. Try again.";
}

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [setupCode] = useState(takeSetupCode),
    [methods, setMethods] = useState<{
      github: boolean;
      passkeyRegistered: boolean;
      signup?: boolean;
    }>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    supported = browserSupportsWebAuthn(),
    github = methods?.github,
    download = nextPath().startsWith("/download")
      ? downloadId(new URL(nextPath(), location.origin).searchParams.get("app"))
      : undefined;
  useEffect(() => {
    void api<{ github: boolean; passkeyRegistered: boolean; signup?: boolean }>(
      "/auth/methods",
    )
      .then(setMethods)
      .catch(() =>
        setError(
          "Sign-in choices could not load. Reload this page to try again.",
        ),
      );
  }, []);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }
  const signIn = () =>
    run(async () => {
      const optionsJSON = await api<never>("/auth/passkey/login-options", "", {
        next: nextPath(),
      });
      const response = await startAuthentication({ optionsJSON });
      const { next } = await api<{ next: string }>("/auth/passkey/login", "", {
        response,
      });
      if (next !== "/") location.assign(next);
      else onSignedIn();
    });
  const create = () =>
    run(async () => {
      const optionsJSON = await api<never>(
        "/auth/passkey/register-options",
        "",
        { setupCode },
      );
      const response = await startRegistration({ optionsJSON });
      await api("/auth/passkey/register", "", {
        response,
        name: deviceName(),
        setupCode,
      });
      if (nextPath() !== "/") location.assign(nextPath());
      else onSignedIn();
    });
  // Hosted Bud: a new passkey is a new account. No email, no password.
  const signUp = () =>
    run(async () => {
      const optionsJSON = await api<never>(
        "/auth/passkey/register-options",
        "",
        { signup: true, next: nextPath() },
      );
      const response = await startRegistration({ optionsJSON });
      const { next } = await api<{ next: string }>(
        "/auth/passkey/register",
        "",
        { response, name: deviceName() },
      );
      if (next !== "/") location.assign(next);
      else onSignedIn();
    });
  const connecting = nextPath().startsWith("/authorize");
  if (methods?.signup && !setupCode)
    return (
      <section className="card welcome">
        <BudMark size={40} />
        <h1>
          {connecting
            ? "One tap, and your assistant has Bud."
            : download
              ? "Create your Bud or sign in, then your download starts."
              : "Keep the commitments your focused self makes."}
        </h1>
        <p className="muted">
          Bud blocks distracting apps and sites on your phone and Mac. Your
          assistant plans it, and talks you out of it when you are just
          bored.
        </p>
        {!supported ? (
          <p>
            This browser cannot use passkeys. Open Bud in a current version of
            Safari, Chrome, Edge or Firefox.
          </p>
        ) : (
          <p className="actions">
            <button disabled={busy} onClick={() => void signUp()}>
              Create my Bud
            </button>
            <button
              className="secondary"
              disabled={busy}
              onClick={() => void signIn()}
            >
              I have one
            </button>
          </p>
        )}
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <p className="muted small">
          Your device saves a passkey: your fingerprint, face or screen lock is
          the whole sign-in, and it syncs with your phone or password manager.
        </p>
      </section>
    );
  return (
    <section className="card welcome">
      <BudMark size={40} />
      <h1>
        {download
          ? "Sign in, then your download starts."
          : "Keep the commitments your focused self makes."}
      </h1>
      <p className="muted">
        {download
          ? "Use your existing Bud sign-in. We’ll take you back to your chosen download; no new pairing is needed for an update."
          : "Block distracting apps and sites on your phone and Mac, from here or through your AI assistant. This private Bud server belongs to one owner."}
      </p>
      {!supported ? (
        <p>
          This browser cannot use passkeys. Open Bud in a current version of
          Safari, Chrome, Edge or Firefox.
        </p>
      ) : setupCode ? (
        <>
          <p>
            Create the passkey you will sign in with. Your device asks for your
            fingerprint, face or screen lock; nothing else is needed.
          </p>
          <button disabled={busy} onClick={() => void create()}>
            Create passkey
          </button>
        </>
      ) : methods?.passkeyRegistered ? (
        <button disabled={busy} onClick={() => void signIn()}>
          Sign in with passkey
        </button>
      ) : (
        <p>
          {!methods
            ? "Loading sign-in choices…"
            : github
              ? "No Bud passkey yet. Sign in with GitHub below, then open Devices → Sign-in → Create your first passkey."
              : "Create your first passkey using this server’s owner setup link."}
        </p>
      )}
      {github && !setupCode && (
        <p>
          <a
            className="button secondary"
            href={"/auth/login?next=" + encodeURIComponent(nextPath())}
          >
            Sign in with GitHub
          </a>
        </p>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <p className="muted small">
        A passkey lives in your phone, Mac or password manager and syncs with
        it. <a href="/download">Downloads &amp; getting started</a>.
      </p>
    </section>
  );
}

export function Passkeys({ state, busy, work }: Ctx) {
  const [removing, setRemoving] = useState<string>(),
    passkeys = state.passkeys || [];
  const add = () =>
    void work(async () => {
      try {
        const optionsJSON = await api<never>(
          "/auth/passkey/register-options",
          state.csrf,
          {},
        );
        const response = await startRegistration({ optionsJSON });
        await api("/auth/passkey/register", state.csrf, {
          response,
          name: deviceName(),
        });
      } catch (e) {
        throw new Error(explain(e));
      }
    }, "Passkey added.");
  return (
    <section className="card">
      <h2>Sign-in</h2>
      {passkeys.length ? (
        <ul className="plain">
          {passkeys.map((p) => (
            <li key={p.id} className="row">
              <span>
                {p.name}
                <span className="muted small">
                  {" "}
                  · added {ago(p.createdAt)}
                  {p.lastUsedAt ? " · used " + ago(p.lastUsedAt) : ""}
                </span>
              </span>
              {removing === p.id ? (
                <span className="actions">
                  <button
                    className="danger small"
                    disabled={busy}
                    onClick={() =>
                      void work(
                        () =>
                          api("/api/remove-passkey", state.csrf, { id: p.id }),
                        "Passkey removed.",
                      ).then(() => setRemoving(undefined))
                    }
                  >
                    Remove
                  </button>
                  <button
                    className="quiet small"
                    onClick={() => setRemoving(undefined)}
                  >
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  className="quiet small"
                  onClick={() => setRemoving(p.id)}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          {state.githubSignIn
            ? "You sign in with GitHub. Add a passkey to sign in with your fingerprint, face or screen lock instead."
            : "No passkey yet."}
        </p>
      )}
      <div className="actions">
        <button
          className="secondary small"
          disabled={busy || !browserSupportsWebAuthn()}
          onClick={add}
        >
          {passkeys.length
            ? "Add a passkey on this device"
            : "Create your first passkey"}
        </button>
      </div>
      {state.hostedAccount ? (
        <YourData {...{ state, busy, work }} />
      ) : (
        <p className="muted small">
          Lost every passkey? Whoever runs this server can create a new setup
          link with <code>pnpm owner:setup</code>.
        </p>
      )}
    </section>
  );
}

// Hosted accounts: passkeys sync with the phone or password manager, so adding
// one on a second device is the recovery. Export and deletion are self-service.
function YourData({ state, busy, work }: Pick<Ctx, "state" | "busy" | "work">) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <p className="muted small">
        Your passkey is your only sign-in. Add one on a second device so losing
        a phone never locks you out.
      </p>
      <p className="actions">
        <a className="button secondary small" href="/api/export" download>
          Download my data
        </a>
        {confirming ? (
          <>
            <button
              className="danger small"
              disabled={busy}
              onClick={() =>
                void work(
                  () =>
                    api("/api/delete-account", state.csrf, {
                      confirm: "delete",
                    }),
                  "Deleted.",
                ).then((ok) => ok && location.assign("/"))
              }
            >
              Delete everything
            </button>
            <button className="quiet small" onClick={() => setConfirming(false)}>
              Keep my Bud
            </button>
          </>
        ) : (
          <button className="quiet small" onClick={() => setConfirming(true)}>
            Delete my Bud…
          </button>
        )}
      </p>
      {confirming && (
        <p className="muted small">
          This removes your schedules, devices and assistant connections from
          this server. Devices keep blocking until their installed blocks end;
          uninstall Bud there too.
        </p>
      )}
    </>
  );
}
