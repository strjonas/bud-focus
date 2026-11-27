import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RELEASE_FILES, RELEASES_URL, VERSION } from "../packages/core/version.ts";

test("the shared version matches package.json and names every release file", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(VERSION, pkg.version);
  assert.ok(Number.isInteger(pkg.build) && pkg.build > 0);
  assert.ok(RELEASES_URL.endsWith("/v" + VERSION));
  const manifest = JSON.parse(
    readFileSync("apps/chrome/public/manifest.json", "utf8"),
  );
  assert.equal(manifest.version, pkg.version, "Chrome manifest version");
  for (const { file } of Object.values(RELEASE_FILES))
    assert.ok(file.includes(VERSION), file);
});
