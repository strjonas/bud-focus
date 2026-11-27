import { useEffect, useState } from "react";
import { VERSION } from "../../../packages/core/version.ts";
import { createRoot } from "react-dom/client";
import { AssistantView } from "./assistant.tsx";
import { DevicesView } from "./devices.tsx";
import { FocusView, type Ctx } from "./focus.tsx";
import { api, live, type State, type View } from "./lib.ts";
import { ProfilesView } from "./profiles.tsx";
import { SignIn, nextPath } from "./signin.tsx";
import { DownloadPage } from "./download.tsx";
import { BudMark } from "./sprout.tsx";
import "./style.css";

const VIEWS: Record<View, { title: string; intro: string }> = {
  focus: { title: "Focus", intro: "Your commitments, across your devices." },
  profiles: { title: "Profiles", intro: "What to block, chosen by name." },
  devices: { title: "Devices", intro: "What each device has installed." },
  assistant: {
    title: "Assistant",
    intro: "Let your assistant schedule blocks and coach you through urges.",
  },
};
const viewFromHash = (): View =>
  (location.hash.slice(1) as View) in VIEWS
    ? (location.hash.slice(1) as View)
    : "focus";

function App() {
  const [state, setState] = useState<State>(),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [login, setLogin] = useState(false),
    [busy, setBusy] = useState(false),
    [view, setView] = useState<View>(viewFromHash);
  async function refresh() {
    try {
      const value = await api<State>("/api/state");
      setState((s) => (value.version >= (s?.version || 0) ? value : s));
      setLogin(false);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setLogin(true);
      else setError((e as Error).message);
    }
  }
  useEffect(() => {
    if (state && nextPath() !== "/") location.replace(nextPath());
  }, [state]);
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 15_000),
      visible = () => document.visibilityState === "visible" && void refresh(),
      hash = () => setView(viewFromHash());
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("hashchange", hash);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("hashchange", hash);
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(id);
  }, [notice]);
  async function work(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
      if (done) setNotice(done);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const go = (next: View) => {
    location.hash = next === "focus" ? "" : next;
    setView(next);
    setError("");
    scrollTo(0, 0);
  };
  const activeCount = state
    ? live(state).filter((s) => Date.parse(s.startsAt) <= Date.now()).length
    : 0;
  const ctx: Ctx | undefined = state && { state, busy, work, go };
  return (
    <div className="shell">
      <header>
        <a className="brand" href="#" onClick={() => go("focus")}>
          <span className={activeCount ? "mark on" : "mark"}>
            <BudMark size={22} />
          </span>
          bud
        </a>
        {state && (
          <nav aria-label="Sections">
            {(Object.keys(VIEWS) as View[]).map((v) => (
              <a
                key={v}
                href={"#" + (v === "focus" ? "" : v)}
                aria-current={view === v ? "page" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  go(v);
                }}
              >
                {VIEWS[v].title}
              </a>
            ))}
          </nav>
        )}
        <div className="header-end">
          <a href="/guide">Help</a>
          {state && (
            <button
              className="quiet small"
              onClick={() =>
                void work(async () => {
                  await api("/auth/logout", state.csrf, {});
                  setState(undefined);
                  setLogin(true);
                })
              }
            >
              Sign out
            </button>
          )}
        </div>
      </header>
      <main>
        {login ? (
          <SignIn
            onSignedIn={() => {
              history.replaceState(null, "", "/");
              void refresh();
            }}
          />
        ) : !ctx ? (
          error ? null : (
            <p className="muted loading">Loading your focus…</p>
          )
        ) : (
          <>
            {view !== "focus" && (
              <div className="page-title">
                <h1>{VIEWS[view].title}</h1>
                <p className="muted">{VIEWS[view].intro}</p>
              </div>
            )}
            {view === "focus" && <FocusView {...ctx} />}
            {view === "profiles" && <ProfilesView {...ctx} />}
            {view === "devices" && <DevicesView {...ctx} />}
            {view === "assistant" && <AssistantView {...ctx} />}
          </>
        )}
      </main>
      <div className="toasts" aria-live="polite">
        {error && (
          <p className="toast error" role="alert">
            {error}
            <button className="quiet small" onClick={() => setError("")}>
              Dismiss
            </button>
          </p>
        )}
        {notice && !error && <p className="toast">{notice}</p>}
      </div>
      <footer>
        Bud {VERSION} <a href="/overview">How it works</a>{" "}
        <a href="/download">Download &amp; setup</a>
      </footer>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  location.pathname === "/download" ? <DownloadPage /> : <App />,
);
