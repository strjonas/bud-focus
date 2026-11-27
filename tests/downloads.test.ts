import test from "node:test";
import assert from "node:assert/strict";
import {
  DOWNLOAD_IDS,
  downloadReturn,
  safeSignInReturn,
} from "../packages/core/downloads.ts";

test("download sign-in returns retain only an exact known package", () => {
  for (const id of DOWNLOAD_IDS) {
    assert.equal(safeSignInReturn(downloadReturn(id)), downloadReturn(id));
    assert.equal(
      safeSignInReturn(downloadReturn(id, true)),
      downloadReturn(id, true),
    );
  }
  for (const value of [
    null,
    "//evil.example",
    "/download?app=unknown",
    "/download?app=android&next=//evil.example",
    "/download?app=android#setup=secret",
    "/download?app=android%0d%0aLocation:evil",
    "/download/../auth/logout",
  ])
    assert.equal(safeSignInReturn(value), "/");
});
