import { NEED_PROMPT, setupPrompt } from "../../../packages/core/setup.ts";
import { useEffect, useState } from "react";
import { Copy } from "./copy.tsx";
import { ConnectionSteps } from "./connection.tsx";
import type { Ctx } from "./focus.tsx";
import { api, when, type Grant } from "./lib.ts";

const SCOPES: Record<string, string> = {
  "focus:read": "see your focus",
  "focus:schedule": "start blocks",
  "focus:manage": "edit profiles and make exceptions",
  "integration:test": "connection test",
};
const EXAMPLES = [
  "Block social media tomorrow from 7 to 9 am, I’m studying math.",
  "My exam is in five days. Block my distractions until then.",
  "I need Instagram for 10 minutes to reply to my study group.",
  "What’s blocked right now, and are my devices okay?",
];

export function AssistantView({ state, busy, work }: Ctx) {
  const [grants, setGrants] = useState<Grant[]>(),
    [revoking, setRevoking] = useState<string>(),
    [loadError, setLoadError] = useState(""),
    connected =
      state.receipts.length > 0 ||
      state.events.some((e) => e.actor === "assistant");
  const load = () =>
    api<{ items: Grant[] }>("/api/grants")
      .then((g) => {
        setGrants(g.items);
        setLoadError("");
      })
      .catch((e: Error) => setLoadError(e.message));
  useEffect(() => void load(), []);
  return (
    <>
      <section className="card coach-card">
        <h2>
          {connected
            ? "Keep your focus. Ask for what you need."
            : "Meet your focus coach"}
        </h2>
        <p className="muted">
          Talk to the assistant you already use. Bud gives it your goal and
          remaining time, so it can nudge you back or open just the app you need
          for a real task.
        </p>
        <div className="example">
          <p>
            “I need one of my blocked apps. Help me work out whether it can
            wait.”
          </p>
          <Copy value={NEED_PROMPT} label="Copy request" />
        </div>
        <details className="setup-prompt">
          <summary>Want help setting up?</summary>
          <p className="muted small">
            Paste this into an assistant with computer or browser control. It
            handles available steps and asks you only for approvals or actions
            it cannot do.
          </p>
          <Copy
            value={setupPrompt(location.origin)}
            label="Copy setup prompt"
          />
        </details>
      </section>
      <details className="card connector-details" open={!connected}>
        <summary>
          {connected ? "Connect another assistant" : "Connect your assistant"}
        </summary>

        <p className="muted">
          Bud works inside the assistant you already use. It reminds you of your
          goal when you’re just bored, and makes a short exception when you
          really need an app. No extra AI subscription.
        </p>
        <ConnectionSteps />
        <p className="muted small">
          Then say “Check my Bud connection”. A receipt appears below when it
          works. The connector cannot pair devices or raise Bud’s limits. An
          assistant with computer control can help in your dashboard, with your
          approval.
        </p>
      </details>
      <section className="card">
        <h2>Connected</h2>
        {loadError && (
          <p role="alert" className="error-text">
            {loadError}{" "}
            <button className="quiet small" onClick={() => void load()}>
              Try again
            </button>
          </p>
        )}
        {loadError ? null : grants === undefined ? (
          <p className="muted">Loading…</p>
        ) : grants.length === 0 ? (
          <p className="muted">No assistant is connected yet.</p>
        ) : (
          grants.map((g) => {
            const manage = g.scope.includes("focus:manage");
            return (
              <div className="row" key={g.id}>
                <div>
                  <strong>{g.clientName || "Unnamed assistant"}</strong>
                  <p className="muted small">
                    Can{" "}
                    {g.scope
                      .filter((s) => SCOPES[s])
                      .map((s) => SCOPES[s])
                      .join(", ")}
                    . Connected {when(g.createdAt * 1000)}.
                  </p>
                  {!manage && (
                    <p className="note small">
                      This connection cannot make exceptions or change blocks.
                      Reconnect Bud in the assistant’s connector settings and
                      allow management to use it as your focus coach.
                    </p>
                  )}
                </div>
                <div className="actions">
                  {revoking === g.id ? (
                    <>
                      <button
                        className="danger small"
                        disabled={busy}
                        onClick={() =>
                          void work(
                            () =>
                              api("/api/revoke-grant", state.csrf, {
                                grantId: g.id,
                              }),
                            "Access removed.",
                          ).then((ok) => {
                            if (!ok) return;
                            setRevoking(undefined);
                            void load();
                          })
                        }
                      >
                        Remove access
                      </button>
                      <button
                        className="quiet small"
                        onClick={() => setRevoking(undefined)}
                      >
                        Keep
                      </button>
                    </>
                  ) : (
                    <button
                      className="quiet small"
                      onClick={() => setRevoking(g.id)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
        {state.receipts.length > 0 && (
          <>
            <h3>Connection tests</h3>
            <ul className="log">
              {state.receipts
                .slice(-5)
                .reverse()
                .map((r) => (
                  <li key={r.id}>
                    ✓ {r.id}{" "}
                    <span className="muted">· {when(r.createdAt)}</span>
                  </li>
                ))}
            </ul>
          </>
        )}
      </section>
      <section className="card">
        <h2>Try saying</h2>
        {EXAMPLES.map((e) => (
          <div className="example" key={e}>
            <p>{e}</p>
            <Copy value={e} />
          </div>
        ))}
        <p className="muted small">
          Your assistant follows Bud’s coaching guidance, but it is guidance,
          not a lock: it may still unblock something if you insist.
        </p>
      </section>
    </>
  );
}
