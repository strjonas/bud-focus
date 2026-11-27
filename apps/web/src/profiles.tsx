import { parseTarget } from "../../../packages/core/schedule.ts";
import { Targets } from "./targets.tsx";
import { useState } from "react";
import type { FocusProfile, Rule } from "../../../packages/core/policy.ts";
import { ruleWhere } from "../../../packages/core/status.ts";
import type { Ctx } from "./focus.tsx";
import { api, label, type Device } from "./lib.ts";

const appId = (r: Rule) =>
  r.kind === "android_app"
    ? r.packageId
    : r.kind === "mac_app"
      ? r.bundleId
      : "";

export function ProfilesView({ state, busy, work }: Ctx) {
  const [editing, setEditing] = useState<FocusProfile>(),
    [deleting, setDeleting] = useState<string>(),
    devices = state.devices.filter((d) => !d.revoked);
  if (editing)
    return (
      <ProfileEditor
        key={editing.id}
        profile={editing}
        devices={devices}
        busy={busy}
        onCancel={() => setEditing(undefined)}
        onSave={(p) =>
          void work(
            () => api("/api/profiles", state.csrf, p),
            `Saved “${p.name}”.`,
          ).then((ok) => ok && setEditing(undefined))
        }
      />
    );
  return (
    <section className="card profiles">
      <div className="card-title">
        <h2>Block profiles</h2>
        <button
          className="small"
          onClick={() =>
            setEditing({ id: crypto.randomUUID(), name: "", rules: [] })
          }
        >
          New profile
        </button>
      </div>
      {state.profiles.length === 0 && (
        <p className="muted">
          A profile is a named set of apps and websites, such as “Social” or
          “Games”. Create one to start blocking.
        </p>
      )}
      {state.profiles.map((p) => (
        <div className="row" key={p.id}>
          <div>
            <strong>{p.name}</strong>
            <Targets rules={p.rules} devices={devices} />
          </div>
          <div className="actions">
            {deleting === p.id ? (
              <>
                <button
                  className="danger small"
                  disabled={busy}
                  onClick={() =>
                    void work(
                      () =>
                        api("/api/delete-profile", state.csrf, { id: p.id }),
                      `Deleted “${p.name}”.`,
                    ).then((ok) => ok && setDeleting(undefined))
                  }
                >
                  Delete
                </button>
                <button
                  className="quiet small"
                  onClick={() => setDeleting(undefined)}
                >
                  Keep
                </button>
              </>
            ) : (
              <>
                <button
                  className="quiet small"
                  onClick={() => setEditing(structuredClone(p))}
                >
                  Edit
                </button>
                <button
                  className="quiet small"
                  disabled={busy}
                  onClick={() => setDeleting(p.id)}
                >
                  Delete
                </button>
              </>
            )}
          </div>
        </div>
      ))}
      <p className="muted small">
        Edits apply to new sessions. Ask your assistant to apply them to a
        session that is already running.
      </p>
    </section>
  );
}

function ProfileEditor({
  profile,
  devices,
  busy,
  onSave,
  onCancel,
}: {
  profile: FocusProfile;
  devices: Device[];
  busy: boolean;
  onSave: (p: FocusProfile) => void;
  onCancel: () => void;
}) {
  const platforms = Array.from(new Set(devices.map((d) => d.platform)));
  const [draft, setDraft] = useState(profile),
    [search, setSearch] = useState(""),
    [platform, setPlatform] = useState(platforms[0] || "android"),
    [site, setSite] = useState(""),
    [problem, setProblem] = useState("");
  const kind = platform === "android" ? "android_app" : "mac_app";
  const apps = Array.from(
    new Map(
      devices
        .filter((d) => d.platform === platform)
        .flatMap((d) =>
          (d.catalog || []).map((a) => ({ ...a, device: d.name })),
        )
        .map((a) => [a.id, a]),
    ).values(),
  )
    .filter(
      (a) =>
        !a.protected && a.name.toLowerCase().includes(search.toLowerCase()),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  const has = (id: string) =>
    draft.rules.some((r) => r.kind === kind && appId(r) === id);
  const toggle = (id: string) =>
    setDraft((p) => ({
      ...p,
      rules: p.rules.some((r) => r.kind === kind && appId(r) === id)
        ? p.rules.filter((r) => !(r.kind === kind && appId(r) === id))
        : [
            ...p.rules,
            kind === "android_app"
              ? { kind, packageId: id }
              : { kind: "mac_app", bundleId: id },
          ],
    }));
  function addSite() {
    try {
      const url = new URL(
        site.includes("://") ? site.trim() : "https://" + site.trim(),
      );
      if (
        url.username ||
        url.password ||
        !["http:", "https:"].includes(url.protocol) ||
        !url.hostname.includes(".")
      )
        throw Error();
      const domain = url.hostname.replace(/^www\./, ""),
        rule: Rule =
          url.pathname !== "/"
            ? {
                kind: "web_path",
                domain,
                pathPrefix: url.pathname.replace(/\/$/, ""),
                includeSubdomains: true,
              }
            : { kind: "web_domain", domain, includeSubdomains: true };
      setDraft((p) => ({
        ...p,
        rules: p.rules.some(
          (r) =>
            r.kind === rule.kind &&
            "domain" in r &&
            r.domain === rule.domain &&
            (!("pathPrefix" in rule) ||
              ("pathPrefix" in r && r.pathPrefix === rule.pathPrefix)),
        )
          ? p.rules
          : [...p.rules, rule],
      }));
      setSite("");
      setProblem("");
    } catch {
      setProblem("Enter a website such as youtube.com or youtube.com/shorts.");
    }
  }
  return (
    <section className="card editor">
      <div className="card-title">
        <h2>{profile.name ? "Edit " + profile.name : "New profile"}</h2>
        <button className="quiet small" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <label>
        Name
        <input
          required
          maxLength={80}
          placeholder="e.g. Social"
          value={draft.name}
          onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
        />
      </label>
      <details className="selected-targets">
        <summary>Selected apps &amp; sites ({draft.rules.length}/50)</summary>
        {draft.rules.length ? (
          <div className="chips">
            {draft.rules.map((r, i) => (
              <span className="chip removable" key={i}>
                {label(r, devices)}
                <small>{ruleWhere(r)}</small>
                <button
                  aria-label={"Remove " + label(r, devices)}
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      rules: p.rules.filter((_, n) => n !== i),
                    }))
                  }
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="muted">Nothing yet. Add apps or websites below.</p>
        )}
      </details>
      <h3>Apps</h3>
      {platforms.length > 1 && (
        <div className="choices">
          {platforms.map((p) => (
            <label key={p} className={"choice" + (p === platform ? " on" : "")}>
              <input
                type="radio"
                name="platform"
                checked={p === platform}
                onChange={() => setPlatform(p)}
              />
              {p === "android" ? "Android" : "Mac"}
            </label>
          ))}
        </div>
      )}
      <input
        aria-label="Search apps"
        placeholder="Search your apps"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="picker">
        {apps.length ? (
          apps.map((a) => (
            <label className="check" key={a.id}>
              <input
                type="checkbox"
                checked={has(a.id)}
                onChange={() => toggle(a.id)}
              />
              {a.name}
            </label>
          ))
        ) : (
          <p className="muted small">
            {search
              ? "No app with that name."
              : "No app names shared yet. Turn on app-name sharing in Bud’s Setup tab on Android, or “Share app names…” in the Mac menu."}
          </p>
        )}
      </div>
      {platform === "android" && (
        <fieldset>
          <legend>Only short videos (other app features stay available)</legend>
          {[
            ["instagram-reels", "instagram_reels", "Instagram Reels"],
            ["youtube-shorts", "youtube_shorts", "YouTube Shorts"],
            ["facebook-reels", "facebook_reels", "Facebook Reels"],
          ].map(([target, feature, name]) => {
            const checked = draft.rules.some(
              (r) => r.kind === "android_feature" && r.feature === feature,
            );
            return (
              <label className="check" key={feature}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    setDraft((p) => ({
                      ...p,
                      rules: checked
                        ? p.rules.filter(
                            (r) =>
                              !(
                                r.kind === "android_feature" &&
                                r.feature === feature
                              ),
                          )
                        : [...p.rules, parseTarget(target)],
                    }))
                  }
                />
                {name}
              </label>
            );
          })}
          <p className="muted small">
            Experimental; update Bud on your phone first. Detection depends on
            the installed app version and language.
          </p>
        </fieldset>
      )}
      <h3>Websites</h3>
      <p className="muted small">
        Supported Android browsers and enabled Mac website blocking. Website
        sections such as /shorts need Chrome on Mac.
      </p>
      <div className="inline">
        <input
          aria-label="Website"
          placeholder="youtube.com or youtube.com/shorts"
          value={site}
          onChange={(e) => setSite(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (site.trim()) addSite();
            }
          }}
        />
        <button className="secondary" onClick={addSite} disabled={!site.trim()}>
          Add
        </button>
      </div>
      {problem && <p className="error">{problem}</p>}
      <div className="actions">
        <button
          disabled={
            busy ||
            !draft.name.trim() ||
            !draft.rules.length ||
            draft.rules.length > 50
          }
          onClick={() => onSave({ ...draft, name: draft.name.trim() })}
        >
          Save profile
        </button>
        <button className="quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
