import { Copy } from "./copy.tsx";
import { setupPrompt } from "../../../packages/core/setup.ts";
import qrcode from "qrcode-generator";
import { useState } from "react";
import type { Ctx } from "./focus.tsx";
import { ago, api, issues, readiness, readinessText, when } from "./lib.ts";
import { Passkeys } from "./signin.tsx";
import { BlockScreenCard } from "./blockscreen.tsx";

// Dark on white regardless of theme: phone cameras need the contrast.
function Qr({ value }: { value: string }) {
  const qr = qrcode(0, "M");
  qr.addData(value);
  qr.make();
  const size = qr.getModuleCount(),
    cells: string[] = [];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      if (qr.isDark(y, x)) cells.push(`M${x + 2} ${y + 2}h1v1h-1z`);
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${size + 4} ${size + 4}`}
      role="img"
      aria-label="Pairing QR code"
    >
      <rect width={size + 4} height={size + 4} fill="#fff" />
      <path d={cells.join("")} fill="#000" />
    </svg>
  );
}

const onAndroid = /Android/i.test(navigator.userAgent),
  onMac = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2;
const appLink = (code: string) =>
  "bud://pair?server=" +
  encodeURIComponent(location.origin) +
  "&code=" +
  encodeURIComponent(code);

export function DevicesView(ctx: Ctx) {
  const { state, busy, work } = ctx;
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string }>(),
    [revoking, setRevoking] = useState<string>(),
    devices = state.devices.filter((d) => !d.revoked);
  return (
    <>
      <section className="card setup-assistant">
        <h2>Let your assistant handle setup</h2>
        <p className="muted">
          Use an assistant with browser or computer control. It can prepare the
          steps; you approve permissions when needed. Only set up the devices
          you want.
        </p>
        <Copy value={setupPrompt(location.origin)} label="Copy setup prompt" />
      </section>
      {devices.map((d) => {
        const r = readiness(d, state),
          found = issues(d, state);
        return (
          <section className="card device" key={d.id}>
            <div className="card-title">
              <div>
                <h2>{d.name}</h2>
                <p className="muted small">
                  {d.platform === "android"
                    ? "Android"
                    : d.health?.systemWebFilter
                      ? "Mac · all browsers"
                      : "Mac"}{" "}
                  ·{" "}
                  {d.acknowledgedAt
                    ? "seen " + ago(d.acknowledgedAt)
                    : "never synced"}
                </p>
              </div>
              <span className={"pill status-" + r}>
                <i aria-hidden="true" />
                {readinessText[r]}
              </span>
            </div>
            {found.length ? (
              <ul className="issues">
                {found.map((i) => (
                  <li key={i.code} className={i.level}>
                    {i.text}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">
                Latest rules installed. Installed blocks keep running offline.
              </p>
            )}
            <p className="muted small">
              App names:{" "}
              {d.catalog?.length
                ? `${d.catalog.length} shared${d.catalogUpdatedAt ? ", updated " + ago(d.catalogUpdatedAt) : ""}`
                : "not shared"}
            </p>
            <div className="actions">
              {revoking === d.id ? (
                <>
                  <span className="small">
                    Remove {d.name}? Blocks already installed keep running until
                    they end.
                  </span>
                  <button
                    className="danger small"
                    disabled={busy}
                    onClick={() =>
                      void work(
                        () =>
                          api("/api/revoke-device", state.csrf, {
                            deviceId: d.id,
                          }),
                        d.name + " removed.",
                      ).then((ok) => ok && setRevoking(undefined))
                    }
                  >
                    Remove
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
                  onClick={() => setRevoking(d.id)}
                >
                  Remove device
                </button>
              )}
            </div>
          </section>
        );
      })}
      <section className="card">
        <h2>
          {devices.length ? "Add another device" : "Pair your first device"}
        </h2>
        <ol className="plain">
          <li>
            Install Bud: <a href="/api/downloads/android">Android app</a> or{" "}
            <a href="/api/downloads/macos-filter">
              Mac app with website blocking
            </a>
            . <a href="/guide">Step-by-step guide</a>
          </li>
          <li>
            Create a pairing code here, then open it on this device, scan it, or
            type it into Bud.
          </li>
          <li>
            Turn on the blocking permission Bud asks for. This page then shows
            the device as Ready.
          </li>
        </ol>
        {pairing && Date.parse(pairing.expiresAt) > Date.now() ? (
          <div className="pairing">
            {onAndroid ? (
              <p>
                <a className="button" href={"/pair#" + pairing.code}>
                  Pair this phone
                </a>
              </p>
            ) : (
              <div className="scan">
                <Qr value={location.origin + "/pair#" + pairing.code} />
                <p>
                  <strong>Scan with your phone’s camera</strong>, then tap Open
                  in Bud.
                  {onMac && (
                    <>
                      <br />
                      <span className="muted small">
                        Pairing this Mac? Bud must be running.
                      </span>
                      <br />
                      <a
                        className="button secondary"
                        href={appLink(pairing.code)}
                      >
                        Pair this Mac
                      </a>
                    </>
                  )}
                </p>
              </div>
            )}
            <p className="small">
              <strong>No camera?</strong> Type these into Bud’s Setup tab on
              Android, or “Pair this Mac…” in Bud’s menu on a Mac:
            </p>
            <div className="field">
              <span>Server</span>
              <code>{location.host}</code>
              <Copy value={location.host} />
            </div>
            <div className="field">
              <span>Code</span>
              <code>{pairing.code}</code>
              <Copy value={pairing.code} />
            </div>
            <p className="muted small">
              Or send yourself the link and open it on the phone:{" "}
              <Copy
                value={location.origin + "/pair#" + pairing.code}
                label="Copy link"
              />
            </p>
            <p className="muted small">
              Works once, until {when(pairing.expiresAt)}.
            </p>
          </div>
        ) : (
          <button
            disabled={busy}
            onClick={() =>
              void work(async () =>
                setPairing(await api("/api/pairings", state.csrf, {})),
              )
            }
          >
            Create pairing code
          </button>
        )}
      </section>
      <p className="muted small">
        “Ready” reflects each device’s last report. A device that is offline
        keeps its installed schedule, but new changes reach it only when it is
        back online.
      </p>
      <details className="card preferences">
        <summary>Personalize your block screen</summary>
        <BlockScreenCard {...ctx} />
      </details>
      <Passkeys {...ctx} />
    </>
  );
}
