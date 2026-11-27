import { Copy } from "./copy.tsx";
import { setupPrompt } from "../../../packages/core/setup.ts";
import { activeRules } from "../../../packages/core/policy.ts";
import { Targets } from "./targets.tsx";
import { useRef, useState, type FormEvent } from "react";
import type { FocusSession } from "../../../packages/core/policy.ts";
import { dayBands, nowFraction } from "../../../packages/core/day.ts";
import {
  addDays,
  describeDays,
  formatTarget,
  localParts,
  type FocusSeries,
} from "../../../packages/core/schedule.ts";
import { describeAction } from "../../../packages/core/status.ts";
import {
  api,
  formatDuration,
  issues,
  label,
  live,
  localInput,
  readiness,
  remember,
  sessionName,
  when,
  type State,
  type View,
} from "./lib.ts";

export type Ctx = {
  state: State;
  busy: boolean;
  work: (action: () => Promise<unknown>, done?: string) => Promise<boolean>;
  go: (view: View) => void;
};

export const zoneOf = (state: State) =>
  state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
const clock = (at: string | number, zone: string) =>
  new Intl.DateTimeFormat(undefined, {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));

const deadline = (at: string, zone: string) =>
  localParts(Date.parse(at), zone).date === localParts(Date.now(), zone).date
    ? clock(at, zone)
    : new Intl.DateTimeFormat(undefined, {
        timeZone: zone,
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(at));

export function FocusView(ctx: Ctx) {
  const { state } = ctx,
    now = Date.now(),
    sessions = live(state, now);
  return (
    <>
      <Checklist {...ctx} />
      <Today
        {...ctx}
        active={sessions.filter((s) => Date.parse(s.startsAt) <= now)}
        upcoming={sessions.filter((s) => Date.parse(s.startsAt) > now)}
      />
      <Week state={state} />
      <CommitLine {...ctx} />
      <Plans {...ctx} />
      <Activity state={state} />
    </>
  );
}

// The thesis of the page: are you protected right now, and until when.
function Today({
  active,
  upcoming,
  ...ctx
}: Ctx & { active: FocusSession[]; upcoming: FocusSession[] }) {
  const { state } = ctx,
    zone = zoneOf(state),
    now = Date.now(),
    current = [...active].sort(
      (a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt),
    )[0],
    next = upcoming[0],
    isDefault = (s: FocusSession) =>
      state.series.some(
        (series) =>
          series.id === s.seriesId &&
          series.status === "active" &&
          !series.until &&
          series.minutes === 1440 &&
          series.days.length === 7,
      ),
    hasDefault = active.some(isDefault),
    fullyPaused =
      active.length > 0 &&
      active.every((s) => activeRules([s], s.deviceIds[0], now).length === 0),
    resumeAt = fullyPaused
      ? Math.min(
          ...active.flatMap((s) =>
            (s.pauses || [])
              .filter(
                (p) =>
                  Date.parse(p.startsAt) <= now && Date.parse(p.endsAt) > now,
              )
              .map((p) => Date.parse(p.endsAt)),
          ),
        )
      : undefined;
  const open = current
    ? (current.pauses || []).filter(
        (p) => Date.parse(p.startsAt) <= now && Date.parse(p.endsAt) > now,
      )
    : [];
  return (
    <section className="today">
      <div className="thesis">
        <div>
          <h1>
            {fullyPaused ? (
              <>
                Open briefly until <time>{clock(resumeAt!, zone)}</time>.
              </>
            ) : hasDefault ? (
              "Protected by default."
            ) : current ? (
              <>
                Protected until <time>{deadline(current.endsAt, zone)}</time>.
              </>
            ) : next ? (
              <>
                Free until <time>{deadline(next.startsAt, zone)}</time>.
              </>
            ) : (
              "Ready when you are."
            )}
          </h1>
          <p className="lede">
            {current
              ? isDefault(current)
                ? `${current.goal || sessionName(current, state)}. No end date.`
                : `${current.goal || sessionName(current, state)}, ${formatDuration(Date.parse(current.endsAt) - now)} to go.`
              : next
                ? `Then ${next.goal || sessionName(next, state)}, in ${formatDuration(Date.parse(next.startsAt) - now)}.`
                : state.devices.some((d) => !d.revoked)
                  ? "Start a block below, or tell your assistant what your day looks like."
                  : "A little space for the things you want to do."}
          </p>
          {current && <Targets rules={current.rules} devices={state.devices} />}
          {current && <DeviceLine ids={current.deviceIds} state={state} />}
          {!fullyPaused &&
            open.map((p) => (
              <p className="opened" key={p.id}>
                Open until <time>{clock(p.endsAt, zone)}</time>:{" "}
                {p.rules
                  ? p.rules.map((r) => label(r, state.devices)).join(", ")
                  : "everything"}{" "}
                <span className="muted">({p.reason})</span>
              </p>
            ))}
        </div>
        {current && <More session={current} {...ctx} />}
      </div>
      {current && (
        <div className="coach">
          <p>
            <strong>Looking to use one of those apps?</strong>
            <br />
            <span className="muted">
              Tell your assistant what you need. We’re here to help you stay
              focused.
            </span>
          </p>
          <button
            className="secondary small"
            onClick={() => ctx.go("assistant")}
          >
            Talk to your assistant →
          </button>
        </div>
      )}
      {active.length > 1 && (
        <details className="active-blocks">
          <summary>{active.length} blocks running across your devices</summary>
          {active.map((s) => (
            <div className="running-block" key={s.id}>
              <div>
                <strong>{s.goal || sessionName(s, state)}</strong>
                <span className="muted small"> until {when(s.endsAt)}</span>
                <DeviceLine ids={s.deviceIds} state={state} />
                <Targets rules={s.rules} devices={state.devices} />
              </div>
              <More session={s} {...ctx} />
            </div>
          ))}
        </details>
      )}
      {state.devices.some((d) => !d.revoked) && (
        <DayTrack state={state} date={localParts(now, zone).date} large />
      )}
    </section>
  );
}

export function DayTrack({
  state,
  date,
  large,
}: {
  state: State;
  date: string;
  large?: boolean;
}) {
  const zone = zoneOf(state),
    bands = dayBands(state.sessions, date, zone),
    today = localParts(Date.now(), zone).date === date,
    now = nowFraction(Date.now(), zone);
  return (
    <div className={large ? "track large" : "track"}>
      <div className="lane">
        {bands.map((b, i) => (
          <span
            key={i}
            className={"band " + b.kind}
            style={{
              left: b.from * 100 + "%",
              width: Math.max(0.4, (b.to - b.from) * 100) + "%",
            }}
            title={b.label}
          >
            {large && b.kind === "protected" && b.to - b.from > 0.08
              ? b.label
              : null}
          </span>
        ))}
        {today && <span className="needle" style={{ left: now * 100 + "%" }} />}
      </div>
      {large && (
        <div className="hours" aria-hidden="true">
          {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
            <span key={h} style={{ left: (h / 24) * 100 + "%" }}>
              {String(h).padStart(2, "0")}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Week({ state }: { state: State }) {
  const zone = zoneOf(state),
    today = localParts(Date.now(), zone).date,
    days = [1, 2, 3, 4, 5, 6].map((n) => addDays(today, n));
  if (
    !state.sessions.some(
      (s) => s.status !== "ended" && Date.parse(s.endsAt) > Date.now(),
    )
  )
    return null;
  return (
    <section className="week" aria-label="Next six days">
      {days.map((d) => (
        <div className="day" key={d}>
          <span className="date">
            {new Intl.DateTimeFormat(undefined, {
              weekday: "short",
              day: "numeric",
              timeZone: "UTC",
            }).format(new Date(d + "T12:00:00Z"))}
          </span>
          <DayTrack state={state} date={d} />
        </div>
      ))}
    </section>
  );
}

function DeviceLine({ ids, state }: { ids: string[]; state: State }) {
  return (
    <p className="devices">
      {ids.map((id) => {
        const d = state.devices.find((x) => x.id === id && !x.revoked);
        if (!d) return null;
        const r = readiness(d, state);
        return (
          <span key={id} className={"device-state status-" + r}>
            <i aria-hidden="true" />
            {d.name}
            {r !== "ready" && (
              <small>{r === "waiting" ? " installing" : " needs a look"}</small>
            )}
          </span>
        );
      })}
    </p>
  );
}

// Pausing or ending a commitment is possible but not invited: it sits behind ⋯.
function More({
  session,
  series,
  state,
  busy,
  work,
  go,
}: Ctx & { session?: FocusSession; series?: FocusSeries }) {
  const [confirming, setConfirming] = useState<"pause" | "end">(),
    started = session ? Date.parse(session.startsAt) <= Date.now() : false,
    a = state.allowance,
    menu = useRef<HTMLDetailsElement>(null);
  const run = (action: "pause" | "end") =>
    work(
      () =>
        series
          ? api("/api/change-schedule", state.csrf, {
              seriesId: series.id,
              action: "end",
              reason: "Owner used the weekly early end",
            })
          : api("/api/change-session", state.csrf, {
              sessionId: session!.id,
              action,
              reason:
                action === "pause"
                  ? "Owner used the two-minute emergency brake"
                  : "Owner used the weekly early end",
              ...(action === "pause" ? { minutes: 2 } : {}),
            }),
      action === "pause"
        ? "Emergency brake applied. All blocks resume within two minutes as devices sync."
        : "Ended.",
    ).then((ok) => {
      if (ok) {
        setConfirming(undefined);
        if (menu.current) menu.current.open = false;
      }
    });
  return (
    <details
      className="more"
      name="focus-actions"
      ref={menu}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.currentTarget.open = false;
          setConfirming(undefined);
          e.currentTarget.querySelector("summary")?.focus();
        }
      }}
    >
      <summary aria-label="More options">⋯</summary>
      <div className="menu">
        {confirming ? (
          <>
            <p>
              {confirming === "pause"
                ? "Pause every current block on all your devices for two minutes? Focus resumes automatically. You can use this once every 24 hours."
                : series
                  ? "End this schedule? This uses your one early end for this week."
                  : started
                    ? "Use your one early end for this week?"
                    : "Cancel this block? This uses your one early end for this week."}
            </p>
            <div className="actions">
              <button disabled={busy} onClick={() => void run(confirming)}>
                {confirming === "pause" ? "Use emergency brake" : "End it"}
              </button>
              <button
                className="quiet"
                onClick={() => setConfirming(undefined)}
              >
                Keep it
              </button>
            </div>
          </>
        ) : (
          <>
            {started && (
              <button
                className="item"
                disabled={busy || !a.pauseAvailable}
                onClick={() => setConfirming("pause")}
              >
                Short emergency brake
                <small>2 minutes</small>
                <small>
                  {a.pauseAvailable
                    ? "once a day"
                    : `available ${a.pauseResetsAt ? when(a.pauseResetsAt) : "tomorrow"}`}
                </small>
              </button>
            )}
            <button
              className="item"
              disabled={busy || !a.endAvailable}
              onClick={() => setConfirming("end")}
            >
              {series ? "End schedule" : started ? "End early" : "Cancel"}
              <small>
                {a.endAvailable
                  ? "once a week"
                  : `available ${a.endResetsAt ? when(a.endResetsAt) : "next week"}`}
              </small>
            </button>
            <button className="quiet small" onClick={() => go("assistant")}>
              Need one app? Talk to your assistant →
            </button>
          </>
        )}
      </div>
    </details>
  );
}

const DURATIONS: [number | "custom" | "always", string][] = [
  [25, "25 minutes"],
  [50, "50 minutes"],
  [90, "90 minutes"],
  [180, "3 hours"],
  ["always", "always, by default"],
  ["custom", "a custom time…"],
];
const DAYS = ["mo", "tu", "we", "th", "fr", "sa", "su"] as const;

// One sentence: Block [profile] for [duration] on [devices]. Commit.
function CommitLine({ state, busy, work, go }: Ctx) {
  const devices = state.devices.filter((d) => !d.revoked);
  const [profileId, setProfileId] = useState(state.profiles[0]?.id || ""),
    [minutes, setMinutes] = useState<number | "custom" | "always">(50),
    [device, setDevice] = useState("all"),
    [goal, setGoal] = useState(""),
    [start, setStart] = useState(localInput(new Date())),
    [end, setEnd] = useState(localInput(new Date(Date.now() + 2 * 3_600_000))),
    [days, setDays] = useState<string[]>([]),
    [until, setUntil] = useState(""),
    [quick, setQuick] = useState<string[]>([]),
    pending = useRef<{ signature: string; body: unknown }>(null);
  const profile =
      state.profiles.find((p) => p.id === profileId) || state.profiles[0],
    custom = minutes === "custom",
    always = minutes === "always",
    zone = zoneOf(state);
  const missing = !devices.length
    ? "Pair a device first (Devices)."
    : !profile
      ? "Create a profile first (Profiles)."
      : "";
  if (missing)
    return (
      <section className="card welcome-setup">
        <h2>
          {!devices.length
            ? "Start with one device."
            : "Pick your distractions."}
        </h2>
        <p className="muted">
          {!devices.length
            ? "Pair your Mac or phone. You can add others whenever you’re ready, or let your assistant handle the steps."
            : "Create a profile with the apps and sites you want to put aside."}
        </p>
        <div className="actions">
          <button onClick={() => go(!devices.length ? "devices" : "profiles")}>
            {!devices.length ? "Set up a device" : "Create a profile"}
          </button>
          <Copy
            value={setupPrompt(location.origin)}
            label="Copy setup prompt"
          />
        </div>
      </section>
    );
  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || missing) return;
    const signature = JSON.stringify({
      profile: profile!.id,
      minutes,
      device,
      goal,
      start: custom ? start : null,
      end: custom ? end : null,
      days: custom ? days : [],
      until: custom ? until : "",
      quick,
    });
    if (pending.current?.signature !== signature)
      pending.current = {
        signature,
        body: {
          idempotencyKey: crypto.randomUUID(),
          timeZone: zone,
          blocks: [
            {
              profile: profile!.id,
              ...(always
                ? {
                    start: localParts(Date.now(), zone).date + "T00:00",
                    minutes: 1440,
                    repeat: "daily",
                  }
                : custom
                  ? { start: start.slice(0, 16), end: end.slice(0, 16) }
                  : { start: new Date().toISOString(), minutes }),
              ...(custom && days.length
                ? { repeat: days, ...(until ? { until } : {}) }
                : {}),
              ...(goal.trim() ? { goal: goal.trim() } : {}),
              ...(device !== "all" ? { devices: [device] } : {}),
              ...(!always && quick.length
                ? { quick: { targets: quick, minutes: 2, cooldown: 10 } }
                : {}),
            },
          ],
        },
      };
    void work(
      () => api("/api/blocks", state.csrf, pending.current!.body),
      days.length && custom
        ? "Schedule committed."
        : "Committed. Your devices are picking it up.",
    ).then((ok) => {
      if (ok) {
        pending.current = null;
        setGoal("");
      }
    });
  }
  return (
    <section className="commit card">
      <form onSubmit={submit}>
        <p className="sentence">
          Block{" "}
          <select
            value={profile?.id}
            onChange={(e) => {
              setProfileId(e.target.value);
              setQuick([]);
            }}
            aria-label="Profile"
          >
            {state.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>{" "}
          for{" "}
          <select
            value={String(minutes)}
            onChange={(e) =>
              setMinutes(
                e.target.value === "custom" || e.target.value === "always"
                  ? e.target.value
                  : Number(e.target.value),
              )
            }
            aria-label="Duration"
          >
            {DURATIONS.map(([v, t]) => (
              <option key={t} value={String(v)}>
                {t}
              </option>
            ))}
          </select>{" "}
          on{" "}
          <select
            value={device}
            onChange={(e) => setDevice(e.target.value)}
            aria-label="Devices"
          >
            <option value="all">all my devices</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          .
        </p>
        <label className="goal">
          <span>Focus on</span>
          <input
            value={goal}
            maxLength={120}
            placeholder="what you’re focusing on (optional)"
            onChange={(e) => setGoal(e.target.value)}
          />
        </label>
        {custom && (
          <div className="custom">
            <div className="dates">
              <label>
                From
                <input
                  type="datetime-local"
                  required
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label>
                To
                <input
                  type="datetime-local"
                  required
                  min={start}
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
            </div>
            <p className="muted small">Times in {zone}.</p>
            <fieldset>
              <legend>Repeat on</legend>
              <div className="days">
                {DAYS.map((d) => (
                  <label
                    key={d}
                    className={"daypick" + (days.includes(d) ? " on" : "")}
                  >
                    <input
                      type="checkbox"
                      checked={days.includes(d)}
                      onChange={() =>
                        setDays(
                          days.includes(d)
                            ? days.filter((x) => x !== d)
                            : [...days, d],
                        )
                      }
                    />
                    {d}
                  </label>
                ))}
              </div>
            </fieldset>
            {days.length > 0 && (
              <label>
                Until (leave empty to keep going)
                <input
                  type="date"
                  value={until}
                  onChange={(e) => setUntil(e.target.value)}
                />
              </label>
            )}
          </div>
        )}
        {profile && !always && (
          <details className="focus-options">
            <summary>
              Options: brief openings
              {quick.length ? ` (${quick.length} selected)` : ""}
            </summary>
            <p className="muted small">
              Prefer to keep it closed? Your assistant can make a short
              exception when you really need it. Quick openings let you open
              selected targets yourself.
            </p>
            <fieldset>
              <legend>
                Allow a quick look: 2 minutes, then a 10-minute cooldown
              </legend>
              <div className="days">
                {profile.rules.map((r) => {
                  const t = formatTarget(r);
                  return (
                    <label
                      key={t}
                      className={
                        "daypick wide" + (quick.includes(t) ? " on" : "")
                      }
                    >
                      <input
                        type="checkbox"
                        checked={quick.includes(t)}
                        onChange={() =>
                          setQuick((selected) =>
                            selected.includes(t)
                              ? selected.filter((x) => x !== t)
                              : [...selected, t],
                          )
                        }
                      />
                      {label(r, state.devices)}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </details>
        )}
        <div className="actions">
          <button disabled={busy || !!missing}>
            {always
              ? "Keep blocked by default"
              : custom
                ? "Schedule focus"
                : "Start focus"}
          </button>
          <span className="muted small">
            {missing ||
              (always
                ? "No end date. Ask your assistant for a temporary exception."
                : "Your commitment holds. Bud helps you stick with it.")}
          </span>
        </div>
      </form>
    </section>
  );
}

// What is planned beyond today: recurring schedules and single blocks.
function Plans(ctx: Ctx) {
  const { state } = ctx,
    zone = zoneOf(state),
    now = Date.now(),
    single = live(state, now).filter(
      (s) => !s.seriesId && Date.parse(s.startsAt) > now,
    ),
    series = (state.series || []).filter((s) => s.status === "active");
  if (!single.length && !series.length) return null;
  return (
    <section className="card plans">
      <h2>Planned</h2>
      <ul>
        {series.map((s) => (
          <li key={s.id}>
            <span className="when">
              {s.minutes === 1440 && s.days.length === 7
                ? "Always, by default"
                : `${describeDays(s.days)} ${s.time}–${endTime(s)}`}
            </span>
            <span className="what">
              {s.goal || s.profileName}
              {s.until && <small> until {s.until}</small>}
            </span>
            <More series={s} {...ctx} />
          </li>
        ))}
        {single.map((s) => (
          <li key={s.id}>
            <span className="when">
              {when(s.startsAt)}–{clock(s.endsAt, zone)}
            </span>
            <span className="what">{s.goal || sessionName(s, state)}</span>
            <More session={s} {...ctx} />
          </li>
        ))}
      </ul>
    </section>
  );
}
const endTime = (s: FocusSeries) => {
  const [h, m] = s.time.split(":").map(Number),
    total = (h * 60 + m + s.minutes) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

function Checklist({ state, go }: Ctx) {
  const [hidden, setHidden] = useState(remember("bud.setupHidden") === "yes");
  const devices = state.devices.filter((d) => !d.revoked),
    blocker = devices
      .flatMap((d) =>
        issues(d, state)
          .filter((i) => i.level === "blocker")
          .map((i) => d.name + ": " + i.text),
      )
      .at(0),
    steps = [
      {
        done: devices.length > 0,
        title: "Pair a device",
        text: "Install Bud on your phone or Mac and pair it.",
        action: () => go("devices"),
      },
      {
        done: devices.length > 0 && !blocker,
        title: "Allow blocking",
        text: blocker || "Each device needs its blocking permission.",
        action: () => go("devices"),
      },
      {
        done:
          state.receipts.length > 0 ||
          state.events.some((e) => e.actor === "assistant"),
        title: "Connect your assistant",
        text: "Then just say “no distractions after 10 pm”.",
        action: () => go("assistant"),
      },
    ],
    done = steps.filter((s) => s.done).length;
  if (hidden || done === steps.length) return null;
  const next = steps.find((s) => !s.done)!;
  return (
    <section className="setup">
      <p>
        <strong>
          Setup {done}/{steps.length}:
        </strong>{" "}
        {next.title}. <span className="muted">{next.text}</span>{" "}
        {next.action && (
          <button className="quiet" onClick={next.action}>
            Go
          </button>
        )}
      </p>
      <button
        className="quiet small"
        onClick={() => {
          remember("bud.setupHidden", "yes");
          setHidden(true);
        }}
      >
        Hide
      </button>
    </section>
  );
}

function Activity({ state }: { state: State }) {
  const events = state.events.slice(-12).reverse();
  if (!events.length) return null;
  return (
    <details className="card activity">
      <summary>Recent changes</summary>
      <ul className="log">
        {events.map((e) => (
          <li key={e.id}>
            <time>{when(e.at)}</time>
            <span>
              {e.actor === "assistant"
                ? "Your assistant"
                : e.actor === "device"
                  ? "A device"
                  : "You"}{" "}
              {describeAction(e.action)}
              {e.reason ? <span className="muted"> ({e.reason})</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
