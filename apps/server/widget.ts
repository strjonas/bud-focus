// Bud's day, drawn inside the assistant (MCP Apps). The view receives
// pre-computed bands in the tool result's _meta, which hosts pass to the view
// but not to the model, so showing it costs no assistant usage.
import { dayBands, nowFraction } from "../../packages/core/day.ts";
import { addDays, localParts } from "../../packages/core/time.ts";
import { deviceIssues, formatDuration } from "../../packages/core/status.ts";
import type { Dashboard } from "./agent-view.ts";
import { VERSION } from "../../packages/core/version.ts";

export const DAY_URI = "ui://bud/day.html";
export const DAY_URI_OPENAI = "ui://bud/day-openai.html";

export function dayWidget(d: Dashboard, now = Date.now()) {
  const zone = d.timeZone || "UTC",
    clock = (at: string | number) =>
      new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(at)),
    today = localParts(now, zone).date,
    when = (at: string) =>
      localParts(Date.parse(at), zone).date === today
        ? clock(at)
        : new Intl.DateTimeFormat("en-GB", {
            timeZone: zone,
            weekday: "short",
          }).format(new Date(at)) +
          " " +
          clock(at),
    live = d.sessions.filter((s) => s.status !== "ended"),
    active = live
      .filter((s) => Date.parse(s.startsAt) <= now && Date.parse(s.endsAt) > now)
      .sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt)),
    next = live
      .filter((s) => Date.parse(s.startsAt) > now)
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0],
    current = active[0],
    name = (s: (typeof live)[number]) =>
      s.goal ||
      d.profiles.find((p) => p.id === s.profileId)?.name ||
      s.profileName ||
      "Focus",
    openAll = current?.pauses?.find(
      (p) =>
        !p.rules &&
        Date.parse(p.startsAt) <= now &&
        Date.parse(p.endsAt) > now,
    );
  const headline = openAll
      ? `Open briefly until ${clock(openAll.endsAt)}.`
      : current
        ? `Protected until ${when(current.endsAt)}.`
        : next
          ? `Free until ${when(next.startsAt)}.`
          : "Ready when you are.",
    lede = current
      ? `${name(current)}, ${formatDuration(Date.parse(current.endsAt) - now)} to go.`
      : next
        ? `Then ${name(next)}, in ${formatDuration(Date.parse(next.startsAt) - now)}.`
        : "",
    round = (x: number) => Math.round(x * 10000) / 10000;
  return {
    headline,
    lede,
    days: [0, 1, 2, 3, 4, 5, 6].map((n) => {
      const date = addDays(today, n);
      return {
        label:
          n === 0
            ? "Today"
            : new Intl.DateTimeFormat("en-GB", {
                timeZone: "UTC",
                weekday: "short",
                day: "numeric",
              }).format(new Date(date + "T12:00:00Z")),
        bands: dayBands(live, date, zone).map((b) => [
          round(b.from),
          round(b.to),
          b.kind === "open" ? "o" : "p",
        ]),
      };
    }),
    nowFraction: round(nowFraction(now, zone)),
    devices: d.devices
      .filter((x) => !x.revoked)
      .map((x) => {
        const issues = deviceIssues(x, d.version, now);
        return {
          name: x.name,
          ok: !issues.length,
          ...(issues.length ? { note: issues[0].text } : {}),
        };
      }),
  };
}

export function dayHtml(origin: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
@font-face{font-family:Recursive;src:url(${origin}/fonts/recursive.woff2) format("woff2");font-weight:300 1000;font-display:swap}
:root{--paper:#eceee9;--ink:#161b19;--muted:#5d6762;--rule:#d2d7d0;--night:#26345a;--lime:#d8f04a;--ok:#3d7a4a;--warn:#a8600c;color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--paper:#0f1214;--ink:#e6e9e4;--muted:#9aa39f;--rule:#272c2f;--night:#8c9eff;--ok:#8fd19e;--warn:#e2a24e;color-scheme:dark}}
:root[data-theme=dark]{--paper:#0f1214;--ink:#e6e9e4;--muted:#9aa39f;--rule:#272c2f;--night:#8c9eff;--ok:#8fd19e;--warn:#e2a24e;color-scheme:dark}
*{box-sizing:border-box}html,body{margin:0;background:transparent}
body{color:var(--ink);font:15px/1.5 Recursive,ui-sans-serif,system-ui,sans-serif;padding:16px 18px}
h1{font-size:22px;font-weight:600;letter-spacing:-.01em;margin:0 0 2px}
p{margin:0}.muted{color:var(--muted)}
.track{position:relative;height:14px;border-radius:3px;background:var(--rule);overflow:hidden}
.track.big{height:30px;margin:14px 0 4px}
.band{position:absolute;top:0;bottom:0;background:var(--night)}
.band.o{background:var(--lime);top:30%;bottom:30%}
.needle{position:absolute;top:0;bottom:0;width:3px;background:var(--ink);border:1px solid var(--lime);border-radius:2px}
.hours{display:flex;justify-content:space-between;font:11px ui-monospace,monospace;color:var(--muted)}
.week{display:grid;grid-template-columns:3.6em 1fr;gap:6px 10px;align-items:center;margin-top:14px;font-size:12px}
.devices{margin-top:14px;font-size:13px}.devices>span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;background:var(--ok)}
.dot.warn{background:var(--warn)}
time,.mono{font-family:ui-monospace,monospace}
</style></head><body>
<h1 id="headline">Bud</h1><p class="muted" id="lede"></p>
<div class="track big" id="today"></div>
<div class="hours"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
<div class="week" id="week"></div>
<div class="devices" id="devices"></div>
<script>
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e};
function track(node,bands,now){node.replaceChildren();for(const[a,b,k]of bands){const s=el("span","band "+k);s.style.left=a*100+"%";s.style.width=Math.max(.4,(b-a)*100)+"%";node.append(s)}
 if(now!=null){const n=el("span","needle");n.style.left="calc("+now*100+"% - 1.5px)";node.append(n)}}
function render(d){if(!d||!d.days)return;
 document.getElementById("headline").textContent=d.headline;document.getElementById("lede").textContent=d.lede||"";
 track(document.getElementById("today"),d.days[0].bands,d.nowFraction);
 const w=document.getElementById("week");w.replaceChildren();
 for(const day of d.days.slice(1)){w.append(el("span","muted",day.label));const t=el("div","track");track(t,day.bands);w.append(t)}
 const v=document.getElementById("devices");v.replaceChildren();
 if(!d.devices.length)v.append(el("span","muted","No device yet. Ask me to add your phone or Mac."));
 for(const x of d.devices){const s=el("span",null);if(x.note)s.title=x.note;s.append(el("span","dot"+(x.ok?"":" warn")),document.createTextNode(x.name+(x.note?" · "+x.note:"")));v.append(s)}
 size()}
const fromResult=r=>r&&r._meta&&r._meta["bud/day"];
let id=0;const pending=new Map();
function send(method,params){const m={jsonrpc:"2.0",id:++id,method,params};parent.postMessage(m,"*");return new Promise(r=>pending.set(m.id,r))}
function notify(method,params){parent.postMessage({jsonrpc:"2.0",method,params},"*")}
function theme(c){if(c&&c.theme)document.documentElement.dataset.theme=c.theme}
let last=0;function size(){const h=Math.ceil(document.documentElement.getBoundingClientRect().height);if(h!==last){last=h;notify("ui/notifications/size-changed",{height:h})}}
addEventListener("message",e=>{const m=e.data;if(!m||m.jsonrpc!=="2.0")return;
 if(m.id!=null&&!m.method&&pending.has(m.id)){pending.get(m.id)(m.result||{});pending.delete(m.id);return}
 if(m.method==="ui/notifications/tool-result")render(fromResult(m.params));
 else if(m.method==="ui/notifications/host-context-changed")theme(m.params);
 else if(m.id!=null&&(m.method==="ui/resource-teardown"||m.method==="ping"))parent.postMessage({jsonrpc:"2.0",id:m.id,result:{}},"*")});
if(window.openai){const pull=()=>{theme({theme:window.openai.theme});render(window.openai.toolResponseMetadata&&window.openai.toolResponseMetadata["bud/day"])};addEventListener("openai:set_globals",pull);pull()}
else send("ui/initialize",{appInfo:{name:"Bud",version:"${VERSION}"},appCapabilities:{availableDisplayModes:["inline"]},protocolVersion:"2026-01-26"}).then(r=>{theme(r.hostContext);notify("ui/notifications/initialized",{})});
new ResizeObserver(size).observe(document.body);
</script></body></html>`;
}
