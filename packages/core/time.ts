// Local wall-clock time in an IANA zone, without dependencies, so browser
// bundles (block page, dashboard) stay small.
export function localParts(at: number, zone: string) {
  const v = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${v.year}-${v.month}-${v.day}`,
    time: `${v.hour}:${v.minute}`,
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
      v.weekday,
    ),
    utc: Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour, +v.minute),
  };
}
/** UTC milliseconds of a local date and time. A time skipped by DST moves forward. */
export function localTime(date: string, time: string, zone: string): number {
  const [y, mo, d] = date.split("-").map(Number),
    [h, mi] = time.split(":").map(Number),
    target = Date.UTC(y, mo - 1, d, h, mi);
  let guess = target;
  for (let i = 0; i < 4; i++) {
    const delta = target - localParts(guess, zone).utc;
    if (delta === 0) return guess;
    guess += delta;
  }
  return guess;
}
export function addDays(date: string, days: number) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
