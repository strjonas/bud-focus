import type { FocusSession, Rule } from "./policy.ts";

/** Target identity, independent of property order and quick-open settings. */
export const targetKey = (r: Rule) =>
  JSON.stringify([
    r.kind,
    "domain" in r ? r.domain : null,
    "includeSubdomains" in r ? r.includeSubdomains : null,
    "pathPrefix" in r ? r.pathPrefix : null,
    "packageId" in r ? r.packageId : null,
    "feature" in r ? r.feature : null,
    "bundleId" in r ? r.bundleId : null,
  ]);

/** Every overlapping commitment must permit a quick opening. */
export function permittedQuick(rules: Rule[]) {
  if (!rules.length || rules.some((r) => !r.quick)) return undefined;
  return {
    minutes: Math.min(...rules.map((r) => r.quick!.minutes)),
    cooldown: Math.max(...rules.map((r) => r.quick!.cooldown)),
  };
}

export function domainMatches(
  host: string,
  target: string,
  subdomains: boolean,
): boolean {
  host = host.toLowerCase().replace(/\.$/, "");
  target = target.toLowerCase();
  return host === target || (subdomains && host.endsWith("." + target));
}

export function isActive(
  session: Pick<FocusSession, "startsAt" | "endsAt" | "status">,
  now: number,
): boolean {
  return (
    session.status !== "ended" &&
    Date.parse(session.startsAt) <= now &&
    now < Date.parse(session.endsAt)
  );
}
export function sessionRules(session: FocusSession, now: number): Rule[] {
  if (!isActive(session, now)) return [];
  const paused = (session.pauses || []).filter(
    (p) => Date.parse(p.startsAt) <= now && now < Date.parse(p.endsAt),
  );
  if (paused.some((p) => !p.rules)) return [];
  return session.rules.filter(
    (r) =>
      !paused.some((p) =>
        p.rules?.some((rule) => targetKey(rule) === targetKey(r)),
      ),
  );
}
export function sessionBoundaries(session: FocusSession): number[] {
  return [
    Date.parse(session.startsAt),
    Date.parse(session.endsAt),
    ...(session.pauses || []).flatMap((p) => [
      Date.parse(p.startsAt),
      Date.parse(p.endsAt),
    ]),
  ];
}

export function activeRules(
  sessions: FocusSession[],
  deviceId: string,
  now: number,
): Rule[] {
  const unique = new Map<string, Rule>();
  for (const session of sessions) {
    if (!session.deviceIds.includes(deviceId) || !isActive(session, now))
      continue;
    for (const rule of sessionRules(session, now)) {
      const key = targetKey(rule),
        previous = unique.get(key);
      if (!previous) unique.set(key, rule);
      else {
        const { quick: _, ...target } = previous;
        const quick = permittedQuick([previous, rule]);
        unique.set(key, { ...target, ...(quick ? { quick } : {}) } as Rule);
      }
    }
  }
  return [...unique.values()];
}

export function matchingWebRule(url: string, rules: Rule[]): Rule | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
  let path: string;
  try {
    path = decodeURIComponent(parsed.pathname);
  } catch {
    path = parsed.pathname;
  }
  return rules.find((rule) => {
    if (rule.kind !== "web_domain" && rule.kind !== "web_path") return false;
    if (!domainMatches(parsed.hostname, rule.domain, rule.includeSubdomains))
      return false;
    if (rule.kind === "web_domain") return true;
    const prefix = rule.pathPrefix.replace(/\/$/, "") || "/";
    return prefix === "/" || path === prefix || path.startsWith(prefix + "/");
  });
}
