import { useEffect, useRef, useState } from "react";
import {
  downloadId,
  downloadReturn,
  type DownloadId,
} from "../../../packages/core/downloads.ts";
import { setupPrompt } from "../../../packages/core/setup.ts";
import { VERSION } from "../../../packages/core/version.ts";
import { ConnectionSteps, DISCOVER_PROMPT } from "./connection.tsx";
import { Copy } from "./copy.tsx";
import { api } from "./lib.ts";
import { BudMark } from "./sprout.tsx";
import "./download.css";

const names: Record<DownloadId, string> = {
  android: "Android",
  "macos-filter": "Mac",
  macos: "basic Mac app",
  chrome: "Chrome extension",
};
export function DownloadPage() {
  const [signedIn, setSignedIn] = useState<boolean>(),
    [accounts, setAccounts] = useState(false),
    [error, setError] = useState(""),
    [opening, setOpening] = useState(false),
    attempted = useRef(false),
    query = new URLSearchParams(location.search),
    selected = downloadId(query.get("app")),
    unavailable = query.get("unavailable") === "1",
    androidFirst =
      selected === "android" ||
      (!selected && /Android/.test(navigator.userAgent));
  useEffect(() => {
    void api<{ signup?: boolean }>("/auth/methods")
      .then((m) => setAccounts(!!m.signup))
      .catch(() => {});
  }, []);
  const load = () =>
    api<{ signedIn: boolean }>("/auth/session")
      .then((value) => {
        setSignedIn(value.signedIn);
        setError("");
      })
      .catch(() =>
        setError(
          "We couldn’t check sign-in. Try again, or open the dashboard.",
        ),
      );
  useEffect(() => {
    document.title = "Bud Focus · Download & get started";
    if (selected) document.getElementById("downloads")?.scrollIntoView();
    void load();
  }, []);
  useEffect(() => {
    if (
      signedIn &&
      selected &&
      query.get("start") === "1" &&
      !attempted.current
    ) {
      attempted.current = true;
      history.replaceState(null, "", downloadReturn(selected));
      setOpening(true);
      location.assign("/api/downloads/" + selected);
    }
  }, [signedIn, selected]);
  const href = (id: DownloadId) =>
    signedIn
      ? "/api/downloads/" + id
      : "/?next=" + encodeURIComponent(downloadReturn(id, true));
  return (
    <div className="shell download-shell">
      <header>
        <a className="brand" href="/download">
          <BudMark size={24} />
          bud
        </a>
        <nav aria-label="Page">
          <a href="#downloads">Download</a>
          <a href="#assistant">Your assistant</a>
          <a href="/">Dashboard ↗</a>
        </nav>
      </header>
      <main>
        <section className="download-hero">
          <p className="eyebrow">Bud Focus · Android &amp; Mac</p>
          <h1>
            Tell your assistant:
            <br />
            “Set up Bud.”
          </h1>
          <p className="download-lede">
            It connects Bud, puts it on your phone and Mac, and plans your
            focus time with you. When you want to scroll, just ask: bored gets
            a friendly nudge, a real reason gets that one app for a few
            minutes.
          </p>
          <p className="muted">
            Works with ChatGPT, Claude and other assistants that connect apps.
            Blocking runs on your devices, so it holds when the chat is closed.
          </p>
          <div className="actions">
            <a className="button" href="#assistant">
              Connect your assistant ↓
            </a>
            <a href="#downloads">Or download Bud yourself</a>
          </div>
          <p className="muted small">
            {accounts
              ? "The easiest start: tell your assistant to set up Bud. It sends a link for each device. Free and open source."
              : "Your own Bud server. Sign in to download, or let your assistant send a setup link for each device. Free and open source."}
          </p>
        </section>
        <section className="download-section" id="downloads">
          <p className="eyebrow">01 / Get Bud</p>
          <h2>Start with one device.</h2>
          <p className="muted">
            Add more whenever you want. Updating? Install over Bud to keep your
            pairing.
          </p>
          {error ? (
            <p className="error-text" role="alert">
              {error}{" "}
              <button className="quiet small" onClick={() => void load()}>
                Try again
              </button>
            </p>
          ) : signedIn === false ? (
            <p className="download-access">
              {accounts
                ? "Sign in or create your Bud to download; we’ll bring you straight back."
                : "This is your private Bud instance. Sign in once to download; we’ll bring you straight back."}
            </p>
          ) : null}
          {selected && (
            <p
              className={unavailable ? "error-text" : "download-selected"}
              role="status"
            >
              {unavailable
                ? "This build hasn’t been packaged on this server yet. Choose another option or ask whoever runs Bud."
                : opening
                  ? `Opening your ${names[selected]} download… If it doesn’t start, use the download button below.`
                  : `Your ${names[selected]} download is selected.`}
            </p>
          )}
          <div
            className={"download-grid" + (androidFirst ? " android-first" : "")}
          >
            <article className="download-device">
              <svg
                className="platform-mark"
                aria-hidden="true"
                viewBox="0 0 32 32"
              >
                <rect x="4" y="5" width="24" height="17" rx="2" />
                <path d="M16 22v5M10 27h12" />
              </svg>
              <h3>Mac</h3>
              <p>
                Apps &amp; whole websites,
                <br />
                in every browser.
              </p>
              <a className="button" href={href("macos-filter")}>
                Download for Mac
              </a>
              <p className="muted small">
                Apple Silicon · macOS 14+
                <br />
                Signed &amp; notarized · {VERSION}
              </p>
              <details>
                <summary>How to install</summary>
                <ol>
                  <li>
                    Unzip and move <strong>Bud.app</strong> to{" "}
                    <strong>Applications</strong>, then open it. Keep one
                    installed copy.
                  </li>
                  <li>
                    Open <a href="/#devices">Devices</a>, create a code and
                    choose <strong>Pair this Mac</strong>. Skip pairing for an
                    update.
                  </li>
                  <li>
                    In Bud’s menu, choose{" "}
                    <strong>Block websites in every browser…</strong> and
                    approve the macOS prompts. Keep Bud running for app blocking
                    and new commands.
                  </li>
                </ol>
              </details>
            </article>
            <article className="download-device">
              <svg
                className="platform-mark"
                aria-hidden="true"
                viewBox="0 0 32 32"
              >
                <rect x="8" y="3" width="16" height="26" rx="3" />
                <path d="M13 7h6M15 25h2" />
              </svg>
              <h3>Android</h3>
              <p>
                Distracting apps &amp; sites.
                <br />
                On your phone.
              </p>
              <a className="button" href={href("android")}>
                Download for Android
              </a>
              <p className="muted small">
                Android 9+
                <br />
                APK · {VERSION}
              </p>
              <details open={selected === "android"}>
                <summary>How to install</summary>
                <ol>
                  <li>
                    Open the APK on your phone. Allow this download source if
                    Android asks, then install over Bud.
                  </li>
                  <li>
                    Open <a href="/#devices">Devices</a> on your phone, create a
                    code and choose <strong>Pair this phone</strong>. QR and
                    typed codes work too. Skip pairing for an update.
                  </li>
                  <li>
                    Follow Bud’s <strong>Setup</strong> tab for accessibility
                    and precise alarms. If blocked, allow restricted settings in
                    Bud’s app-info menu first.
                  </li>
                </ol>
                <p className="muted small">
                  Websites work in supported browsers. Notifications and sharing
                  app names are optional.
                </p>
              </details>
            </article>
          </div>
          <details className="download-extra">
            <summary>Chrome extension &amp; other Mac option</summary>
            <p>
              For website sections such as YouTube Shorts, use the Chrome
              extension alongside the Mac app. Unzip it to a permanent folder,
              open <code>chrome://extensions</code>, turn on Developer mode and
              choose <strong>Load unpacked</strong>.
            </p>
            <div className="actions">
              <a className="button secondary" href={href("chrome")}>
                Download Chrome extension
              </a>
              <a href={href("macos")}>Basic Mac app</a>
            </div>
            <p className="muted small">
              The basic Mac app blocks apps; websites need Chrome. The system
              filter above covers whole sites. There is no iPhone or Windows app
              yet.
            </p>
          </details>
          <details className="download-extra">
            <summary>Let your assistant do the setup</summary>
            <p className="muted">
              Paste this into an assistant with browser or computer tools. It
              prepares available steps; you approve permissions.
            </p>
            <Copy
              value={setupPrompt(location.origin)}
              label="Copy setup prompt"
            />
          </details>
        </section>
        <section className="download-section" id="assistant">
          <p className="eyebrow">02 / Connect once</p>
          <h2>Talk to your existing assistant.</h2>
          <p className="muted">
            Bud is a connection in your usual chat. It can plan blocks, check
            your devices and make a brief opening for a real need. No separate
            Bud AI subscription.
          </p>
          <ConnectionSteps />
        </section>
        <section className="download-section download-first-chat">
          <p className="eyebrow">03 / Make it yours</p>
          <h2>“What can you help me with?”</h2>
          <p className="muted">
            Once connected, paste this into your assistant. It checks Bud and
            helps you choose a first step.
          </p>
          <div className="example">
            <p>
              Check my Bud connection, then show me what you can do to help me
              focus.
            </p>
            <Copy value={DISCOVER_PROMPT} label="Copy first message" />
          </div>
          <p className="muted">
            Then try “Block social media while I study” or “Keep my phone quiet
            after 10 pm.” You can also start in the <a href="/">dashboard</a>.
          </p>
        </section>
      </main>
      <footer>
        Bud {VERSION} · Free and open source<a href="/guide">Detailed setup</a>
        <a href="/overview">How it works</a>
      </footer>
    </div>
  );
}
