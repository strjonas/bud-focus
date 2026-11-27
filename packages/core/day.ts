// A local day as protected bands, for the dashboard's day track and the
// block screens. Fractions are of the day (0 = 00:00, 1 = 24:00).
import type { FocusSession } from "./policy.ts";
import { addDays, localParts, localTime } from "./time.ts";

export interface Band {
  from: number;
  to: number;
  kind: "protected" | "open";
  label: string;
  sessionId: string;
}

export function dayBounds(date: string, zone: string) {
  return [
    localTime(date, "00:00", zone),
    localTime(addDays(date, 1), "00:00", zone),
  ] as const;
}

export function dayBands(
  sessions: FocusSession[],
  date: string,
  zone: string,
): Band[] {
  const [start, end] = dayBounds(date, zone),
    span = end - start,
    frac = (t: number) => Math.min(1, Math.max(0, (t - start) / span)),
    bands: Band[] = [];
  for (const s of sessions) {
    if (s.status === "ended") continue;
    const a = Date.parse(s.startsAt),
      b = Date.parse(s.endsAt);
    if (b <= start || a >= end) continue;
    const label = s.goal || s.profileName || s.profileId;
    bands.push({
      from: frac(a),
      to: frac(b),
      kind: "protected",
      label,
      sessionId: s.id,
    });
    for (const p of s.pauses || []) {
      const pa = Math.max(Date.parse(p.startsAt), a),
        pb = Math.min(Date.parse(p.endsAt), b);
      if (pb > start && pa < end && pb > pa)
        bands.push({
          from: frac(pa),
          to: frac(pb),
          kind: "open",
          label: p.reason,
          sessionId: s.id,
        });
    }
  }
  return bands.sort((x, y) => x.from - y.from || (x.kind === "open" ? 1 : -1));
}

export const nowFraction = (now: number, zone: string) => {
  const date = localParts(now, zone).date,
    [start, end] = dayBounds(date, zone);
  return (now - start) / (end - start);
};
