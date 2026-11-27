import type { Rule } from "../../../packages/core/policy.ts";
import { ruleWhere } from "../../../packages/core/status.ts";
import { label, type Device } from "./lib.ts";

// Short enough for everyday use; the full, grouped list is one deliberate click.
export function Targets({
  rules,
  devices,
}: {
  rules: Rule[];
  devices: Device[];
}) {
  const groups = new Map<string, Rule[]>();
  for (const r of rules) {
    const where = ruleWhere(r);
    groups.set(where, [...(groups.get(where) || []), r]);
  }
  const preview = rules
    .slice(0, 3)
    .map((r) => label(r, devices))
    .join(", ");
  if (rules.length <= 3) return <p className="target-preview">{preview}</p>;
  return (
    <details className="targets">
      <summary>
        <span className="target-preview">
          {preview} <span className="muted">+{rules.length - 3} more</span>
        </span>
        <span className="target-toggle">
          <span className="when-closed">
            Show all {rules.length} apps &amp; sites
          </span>
          <span className="when-open">Show fewer</span>
        </span>
      </summary>
      <div className="target-groups">
        {Array.from(groups, ([where, list]) => (
          <div key={where}>
            <h3>{where}</h3>
            <ul>
              {list.map((r, i) => (
                <li key={i}>{label(r, devices)}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}
