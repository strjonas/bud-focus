import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = [
  "--name",
  "bud-fixture",
  "--account-id",
  "a".repeat(32),
  "--kv-id",
  "b".repeat(32),
  "--origin",
  "https://bud-fixture.example",
];
const run = (args: string[]) =>
  spawnSync(process.execPath, ["scripts/configure-instance.mjs", ...args], {
    cwd: root,
    encoding: "utf8",
  });
const output = () => `.local/wrangler.fixture-${randomUUID()}.jsonc`;

test("instance dry run leaves config untouched and omits resource IDs from output", () => {
  const target = output(),
    live = resolve(root, "wrangler.jsonc"),
    original = existsSync(live) ? readFileSync(live) : undefined;
  const result = run([...base, "--output", target]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Dry run passed/);
  assert.equal(existsSync(resolve(root, target)), false);
  assert.equal(result.stdout.includes("a".repeat(32)), false);
  assert.deepEqual(existsSync(live) ? readFileSync(live) : undefined, original);
});

test("an existing instance config is never replaced without --force", () => {
  const live = resolve(root, "wrangler.jsonc");
  if (!existsSync(live)) return;
  const original = readFileSync(live);
  const result = run([...base, "--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /already exists/);
  assert.deepEqual(readFileSync(live), original);
});

test("generated configuration points at repo sources and protects private assets", () => {
  const target = output();
  try {
    const result = run([...base, "--output", target, "--write"]);
    assert.equal(result.status, 0, result.stderr);
    const config = JSON.parse(readFileSync(resolve(root, target), "utf8"));
    assert.equal(config.name, "bud-fixture");
    assert.deepEqual(config.vars, {
      PUBLIC_ORIGIN: "https://bud-fixture.example",
    });
    assert.equal(
      resolve(dirname(resolve(root, target)), config.main),
      resolve(root, "apps/server/index.ts"),
    );
    assert.equal(
      resolve(dirname(resolve(root, target)), config.assets.directory),
      resolve(root, "apps/web/dist"),
    );
    assert.equal(config.assets.run_worker_first, true);
    assert.deepEqual(config.migrations, [
      { tag: "v1", new_sqlite_classes: ["UserState"] },
      { tag: "v2", new_sqlite_classes: ["Directory"] },
    ]);
    assert.equal(JSON.stringify(config).includes("GITHUB"), false);
    const refused = run([...base, "--output", target, "--write"]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /already exists/);
    const forced = run([...base, "--output", target, "--write", "--force"]);
    assert.equal(forced.status, 0, forced.stderr);
  } finally {
    rmSync(resolve(root, target), { force: true });
  }
});

test("instance config rejects unsafe origins and never echoes pasted credentials", () => {
  for (const origin of [
    "http://example.com",
    "https://owner:private-secret@example.com",
    "https://example.com/path",
    "https://example.com?secret=private-secret",
    "https://example.com#private-secret",
    "not a URL",
  ]) {
    const args = [...base];
    args[args.indexOf("--origin") + 1] = origin;
    const result = run(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /HTTPS origin/);
    assert.equal(
      (result.stdout + result.stderr).includes("private-secret"),
      false,
    );
  }
});

test("instance config rejects invalid identifiers and ambiguous options", () => {
  for (const [flag, value] of [
    ["--name", "../live"],
    ["--account-id", "not-hex"],
    ["--kv-id", "b".repeat(31)],
  ]) {
    const args = [...base];
    args[args.indexOf(flag) + 1] = value;
    assert.equal(run(args).status, 1);
  }
  for (const extra of [
    ["--write", "--dry-run"],
    ["--force"],
    ["--unknown"],
    ["--name", "again"],
    ["--output", ".local/../wrangler.jsonc"],
    ["--output", "config/wrangler.example.jsonc"],
    ["--output"],
  ])
    assert.equal(run([...base, ...extra]).status, 1);
});

test("instance config refuses symlink destinations without changing their target", () => {
  const target = output(),
    link = output();
  try {
    writeFileSync(resolve(root, target), "leave this file alone");
    symlinkSync(resolve(root, target), resolve(root, link));
    const result = run([...base, "--output", link, "--write", "--force"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /regular file/);
    assert.equal(
      readFileSync(resolve(root, target), "utf8"),
      "leave this file alone",
    );
  } finally {
    rmSync(resolve(root, link), { force: true });
    rmSync(resolve(root, target), { force: true });
  }
});
