import { useEffect, useRef, useState } from "react";
import {
  BLOCK_SCREEN_CSS,
  DEFAULT_SCREEN,
  renderBlockScreen,
} from "../../../packages/core/blockscreen.ts";
import { dayBands, nowFraction } from "../../../packages/core/day.ts";
import {
  localParts,
  type BlockScreen,
} from "../../../packages/core/schedule.ts";
import type { Ctx } from "./focus.tsx";
import { zoneOf } from "./focus.tsx";
import { api } from "./lib.ts";

let styled = false;
// What a blocked app or site shows, with a live preview. The assistant can
// restyle it too ("make my block screen look like a calm sunrise").
export function BlockScreenCard({ state, busy, work }: Ctx) {
  const [theme, setTheme] = useState<BlockScreen>(state.blockScreen || {});
  const box = useRef<HTMLDivElement>(null);
  const t = { ...DEFAULT_SCREEN, ...theme };
  useEffect(() => {
    if (!styled) {
      const s = document.createElement("style");
      s.textContent = BLOCK_SCREEN_CSS;
      document.head.appendChild(s);
      styled = true;
    }
    if (!box.current) return;
    const zone = zoneOf(state),
      now = Date.now();
    renderBlockScreen(
      box.current,
      {
        goal: "Math chapter 4",
        until: now + 72 * 60_000,
        now,
        zone,
        bands: dayBands(state.sessions, localParts(now, zone).date, zone),
        nowFraction: nowFraction(now, zone),
        target: "Instagram",
        quick: { minutes: 2, cooldownLeftMs: 0 },
      },
      theme,
    );
  }, [theme, state]);
  const set = (k: keyof BlockScreen, v: string) =>
    setTheme({ ...theme, [k]: v || undefined });
  return (
    <section className="card blockscreen">
      <h2>Block screen</h2>
      <p className="muted">
        What you see instead of a blocked app or site. Ask your assistant to
        restyle it (“make it look like a calm sunrise”), or adjust it here.
      </p>
      <div className="blockscreen-grid">
        <div className="preview" ref={box} />
        <div>
          <div className="colors">
            {(["background", "ink", "accent"] as const).map((k) => (
              <label key={k}>
                {k}
                <input
                  type="color"
                  value={t[k]}
                  onChange={(e) => set(k, e.target.value)}
                />
              </label>
            ))}
          </div>
          <label>
            Font
            <select
              value={t.font}
              onChange={(e) => set("font", e.target.value)}
            >
              <option value="grotesk">Grotesk</option>
              <option value="rounded">Rounded</option>
              <option value="mono">Mono</option>
              <option value="serif">Serif</option>
            </select>
          </label>
          <label>
            Show
            <select
              value={t.motif}
              onChange={(e) => set("motif", e.target.value)}
            >
              <option value="day">your day</option>
              <option value="breath">a breathing circle</option>
              <option value="plain">nothing else</option>
            </select>
          </label>
          <label>
            A line for yourself
            <input
              maxLength={140}
              value={theme.message || ""}
              placeholder="e.g. Future you will thank you."
              onChange={(e) => set("message", e.target.value)}
            />
          </label>
          <div className="actions">
            <button
              disabled={busy}
              onClick={() =>
                void work(
                  () => api("/api/block-screen", state.csrf, theme),
                  "Saved. Devices show it after their next sync.",
                )
              }
            >
              Save
            </button>
            <button className="quiet" onClick={() => setTheme({})}>
              Reset
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
