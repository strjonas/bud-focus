import test from "node:test";
import assert from "node:assert/strict";
import { activeRules, targetKey } from "../packages/core/rules.ts";
import { withoutOpen } from "../apps/chrome/src/quick.ts";
import type { FocusSession, Rule } from "../packages/core/policy.ts";
const now = Date.parse("2026-10-08T10:00Z");
const target: Rule = {
  kind: "web_domain",
  domain: "example.com",
  includeSubdomains: true,
};
const flexible: Rule = { ...target, quick: { minutes: 2, cooldown: 10 } };
const session = (rules: Rule[], id = "s"): FocusSession => ({
  id,
  profileId: "p",
  startsAt: new Date(now).toISOString(),
  endsAt: new Date(now + 3600000).toISOString(),
  deviceIds: ["d"],
  timeZone: "UTC",
  idempotencyKey: id,
  createdAt: new Date(now).toISOString(),
  locked: true,
  rules,
});
test("quick opening cannot override a strict overlapping commitment in either order", () => {
  const grant = {
    [targetKey(target)]: {
      openedAt: now,
      openUntil: now + 120000,
      cooldownUntil: now + 720000,
    },
  };
  for (const list of [
    [session([flexible]), session([target], "strict")],
    [session([target]), session([flexible], "quick")],
  ]) {
    const rules = activeRules(list, "d", now);
    assert.equal(rules.length, 1);
    assert.equal(rules[0].quick, undefined);
    assert.equal(withoutOpen(rules, grant, now + 1000).length, 1);
  }
});
test("overlapping quick permissions choose the shorter opening and longer cooldown", () => {
  const rules = activeRules(
    [
      session([flexible]),
      session([{ ...target, quick: { minutes: 1, cooldown: 20 } }], "short"),
    ],
    "d",
    now,
  );
  assert.deepEqual(rules[0].quick, { minutes: 1, cooldown: 20 });
  const grant = {
    [targetKey(target)]: {
      openedAt: now,
      openUntil: now + 120000,
      cooldownUntil: now + 720000,
    },
  };
  assert.equal(withoutOpen(rules, grant, now + 59000).length, 0);
  assert.equal(withoutOpen(rules, grant, now + 60000).length, 1);
});
test("targeted exceptions use target identity rather than quick options or property order", () => {
  const s = session([flexible]);
  s.pauses = [
    {
      id: "pause",
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      reason: "Needed reference",
      source: "assistant",
      rules: [
        { includeSubdomains: true, domain: "example.com", kind: "web_domain" },
      ],
    },
  ];
  assert.deepEqual(activeRules([s], "d", now), []);
});
