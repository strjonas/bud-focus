// The screen shown instead of a blocked site, shared by the Chrome extension
// and the dashboard preview (Android draws the same layout natively in
// BlockActivity.kt). Its look follows the owner's BlockScreen tokens, which
// an assistant may restyle; text is always set with textContent.
import type { Band } from "./day.ts";
import type { BlockScreen } from "./schedule.ts";

export interface BlockScreenModel {
  goal: string;
  until: number;
  now: number;
  zone: string;
  bands: Band[];
  nowFraction: number;
  target?: string;
  quick?: { minutes: number; cooldownLeftMs: number };
}
export const DEFAULT_SCREEN: Required<Omit<BlockScreen, "message">> = {
  background: "#26345a",
  ink: "#eef1ff",
  accent: "#d8f04a",
  font: "grotesk",
  motif: "day",
};
const FONTS: Record<string, string> = {
  grotesk:
    '"Recursive", system-ui, sans-serif; font-variation-settings: "CASL" 0.2',
  rounded:
    '"Recursive", system-ui, sans-serif; font-variation-settings: "CASL" 1',
  mono: '"Recursive", ui-monospace, monospace; font-variation-settings: "MONO" 1',
  serif: 'ui-serif, "New York", Georgia, serif',
};
export const BLOCK_SCREEN_CSS = `
.bud-block{position:relative;min-height:100%;display:flex;flex-direction:column;justify-content:center;gap:18px;padding:40px 8vw;background:var(--bg);color:var(--ink);box-sizing:border-box;line-height:1.35}
.bud-block *{box-sizing:border-box}
.bud-block .for{margin:0;font-size:17px;opacity:.75}
.bud-block h1{margin:0;font-size:clamp(34px,7vw,64px);font-weight:650;letter-spacing:-.02em;line-height:1.05;overflow-wrap:anywhere}
.bud-block .free{margin:0;font-size:18px}
.bud-block time{font-variation-settings:"MONO" 1;font-feature-settings:"tnum"}
.bud-block .msg{margin:0;font-size:17px;max-width:34em;opacity:.9}
.bud-block .lane{position:relative;height:44px;border-radius:8px;background:color-mix(in srgb,var(--ink) 10%,transparent);overflow:visible;max-width:640px}
.bud-block .band{position:absolute;top:0;bottom:0;background:color-mix(in srgb,var(--ink) 34%,transparent)}
.bud-block .band:first-child{border-radius:8px 0 0 8px}
.bud-block .band.open{background:var(--accent);top:30%;bottom:30%}
.bud-block .needle{position:absolute;top:-4px;bottom:-4px;width:2px;margin-left:-1px;background:var(--accent)}
.bud-block .breath{width:120px;height:120px;border-radius:50%;border:2px solid var(--accent);display:grid;place-items:center;font-size:14px;animation:bud-breathe 10s ease-in-out infinite}
@keyframes bud-breathe{0%,100%{transform:scale(.7)}40%{transform:scale(1)}}
@media (prefers-reduced-motion:reduce){.bud-block .breath{animation:none}}
.bud-block .actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:6px}
.bud-block button{font:inherit;font-weight:620;font-size:16px;padding:12px 18px;border-radius:10px;cursor:pointer;border:2px solid var(--accent)}
.bud-block button.primary{background:var(--accent);color:var(--on-accent)}
.bud-block button.secondary{background:transparent;color:var(--ink)}
.bud-block button:disabled{opacity:.5;cursor:default}
.bud-block .wait{margin:0;font-size:15px;opacity:.75}
`;

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const duration = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 60
    ? `${m} min`
    : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
};

/** Renders into root; returns the buttons so the caller can wire them. */
export function renderBlockScreen(
  root: HTMLElement,
  model: BlockScreenModel,
  theme: BlockScreen = {},
) {
  const t = { ...DEFAULT_SCREEN, ...theme };
  const [family, variation] = FONTS[t.font].split(
    "; font-variation-settings: ",
  );
  root.replaceChildren();
  const box = el("div", "bud-block");
  box.style.setProperty("--bg", t.background);
  box.style.setProperty("--ink", t.ink);
  box.style.setProperty("--accent", t.accent);
  // Button text on the accent: whichever of background or ink contrasts more.
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    return (
      (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) /
      255
    );
  };
  box.style.setProperty(
    "--on-accent",
    Math.abs(lum(t.background) - lum(t.accent)) >=
      Math.abs(lum(t.ink) - lum(t.accent))
      ? t.background
      : t.ink,
  );
  box.style.fontFamily = family;
  if (variation) box.style.fontVariationSettings = variation;
  box.appendChild(
    el(
      "p",
      "for",
      model.target
        ? `${model.target} is waiting. This time is for`
        : "This time is for",
    ),
  );
  box.appendChild(el("h1", undefined, model.goal));
  if (t.motif === "day") {
    const lane = el("div", "lane");
    lane.setAttribute("aria-hidden", "true");
    for (const b of model.bands) {
      const band = el("span", "band" + (b.kind === "open" ? " open" : ""));
      band.style.left = b.from * 100 + "%";
      band.style.width = Math.max(0.5, (b.to - b.from) * 100) + "%";
      lane.appendChild(band);
    }
    const needle = el("span", "needle");
    needle.style.left = model.nowFraction * 100 + "%";
    lane.appendChild(needle);
    box.appendChild(lane);
  } else if (t.motif === "breath") {
    const circle = el("div", "breath", "breathe");
    circle.setAttribute("aria-hidden", "true");
    box.appendChild(circle);
  }
  const free = el("p", "free");
  const at = el(
    "time",
    undefined,
    new Intl.DateTimeFormat(undefined, {
      timeZone: model.zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(model.until),
  );
  free.appendChild(document.createTextNode("Free again at "));
  free.appendChild(at);
  free.appendChild(
    document.createTextNode(`, in ${duration(model.until - model.now)}.`),
  );
  box.appendChild(free);
  if (theme.message) box.appendChild(el("p", "msg", theme.message));
  const actions = el("div", "actions");
  const back = el("button", "primary", "Back to it");
  actions.appendChild(back);
  let open: HTMLButtonElement | undefined;
  if (model.quick) {
    open = el(
      "button",
      "secondary",
      `Open for ${model.quick.minutes} min`,
    ) as HTMLButtonElement;
    if (model.quick.cooldownLeftMs > 0) {
      open.disabled = true;
      open.textContent = `Open again in ${duration(model.quick.cooldownLeftMs)}`;
    }
    actions.appendChild(open);
  }
  box.appendChild(actions);
  root.appendChild(box);
  return { back, open };
}
