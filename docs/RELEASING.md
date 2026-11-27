# Releasing

How a Bud release is built and published. Self-hosted servers send device downloads to the GitHub release that matches their version (`RELEASES_URL` in [version.ts](../packages/core/version.ts)). A release therefore has to exist, with exactly these file names, before anyone deploys that version.

| File | Built by | Signed with |
|---|---|---|
| `Bud-Android-<v>.apk` | `pnpm build:android:release`, then `python3 scripts/package-android.py --release` | the Bud release key |
| `Bud-Mac-<v>-filter.zip` | `python3 scripts/package-macos-signed.py` | Developer ID, notarized and stapled |
| `Bud-Mac-<v>.zip` | `python3 scripts/package-macos.py` | ad hoc (for builders only) |
| `Bud-Chrome-<v>.zip` | `pnpm build:chrome`, then `python3 scripts/package-chrome.py` | the extension key pinned in its manifest |

Packaging writes each file and a `.json` file with its size and SHA-256 to `.local/releases`.

## 1. Bump the version

Change these three, then run `pnpm test` (`tests/version.test.ts` fails if they disagree):

- `package.json`: `version`, and increase `build` by one. Android's `versionCode` and the Mac's `CFBundleVersion` come from `build`, and Android refuses an update whose `versionCode` is not higher.
- `packages/core/version.ts`: `VERSION`
- `apps/chrome/public/manifest.json`: `version`

Everything else (Gradle, the packaging scripts, the server, the dashboard and the tests) reads the version from these.

## 2. Check

```sh
pnpm check:docs && pnpm typecheck && pnpm test && pnpm test:runtime
pnpm test:android && pnpm test:macos && pnpm build:web && pnpm build:chrome
```

If a client starts reporting new receipt fields, the server that accepts them must be released first (or together), because receipts are validated strictly.

## 3. Build

**Android.** The release APK must not contain a Firebase config: it would point every user's phone at the maintainer's push project. Move `apps/android/app/google-services.json` out of the way for this build only, then put it back:

```sh
mv apps/android/app/google-services.json /tmp/ 2>/dev/null
pnpm build:android:release && python3 scripts/package-android.py --release
mv /tmp/google-services.json apps/android/app/ 2>/dev/null
```

Signing reads `.local/signing/android.properties`. That key is the identity of every Bud APK ever published: Android only installs an update over Bud if it carries the same key. Keep an offline backup of `bud-release.jks` and its properties file. Check the result with `apksigner verify --print-certs` (its certificate SHA-256 is in the release notes) and `aapt2 dump resources … | grep google_app_id` (must print nothing).

**Mac.** `python3 scripts/package-macos-signed.py --check` must show four ticks first. Then run it without `--check`: it signs, notarizes (a few minutes) and staples. Run it from a normal terminal, because inside an agent sandbox the keychain lookups for signing and notarization can fail. Verify with `spctl --assess --type execute -vv Bud.app` (expect "Notarized Developer ID").

If notarization fails with *HTTP 403, a required agreement is missing or has expired*, Apple wants a new agreement accepted. Check both [developer.apple.com/account](https://developer.apple.com/account) → Agreements and [App Store Connect](https://appstoreconnect.apple.com), whose Terms of Service also block notarization while unaccepted.

**Chrome.** `pnpm build:chrome && python3 scripts/package-chrome.py`. Never change the manifest `key`: the Mac app only talks to that extension ID.

## 4. Smoke test

- Android: install the release APK on a fresh emulator (`avdmanager create avd …`) rather than one that has a debug build, launch `dev.bud.app/.MainActivity` with `am start`, enable the accessibility service and check `dumpsys accessibility` shows Bud bound and `Crashed services:{}`. Delete the AVD afterwards.
- Mac: unzip the filter build and run `codesign --verify --deep --strict` and `spctl --assess` on it.
- Server: `pnpm dev:full`, sign in at `/auth/dev-login`, and check `/health` reports the new version.

## 5. Publish

Commit and push `main`, wait for CI, then:

```sh
gh release create v<v> .local/releases/Bud-Android-<v>.apk .local/releases/Bud-Mac-<v>-filter.zip \
  .local/releases/Bud-Mac-<v>.zip .local/releases/Bud-Chrome-<v>.zip \
  --target main --title "Bud <v>" --notes-file <notes>
```

The release notes list each file and whom it is for, the known limits, the SHA-256 of every file and the Android signing certificate fingerprint. Afterwards, download each file from `https://github.com/strjonas/bud-focus/releases/download/v<v>/<file>` and compare its SHA-256: that is exactly what self-hosted servers redirect to.

## 6. Deploy

Self-hosters update with `git pull && pnpm install --frozen-lockfile && pnpm self-host`. A maintainer instance with an existing `wrangler.jsonc` deploys with `pnpm run deploy`, which runs every check first. Then update the devices.

- **Android:** install over the existing app (`adb install -r`), never uninstall: uninstalling deletes the pairing, and any blocks on that device have to be created again. An APK signed with a different key than the installed one cannot be installed over it.
- **Mac:** quit Bud, replace `/Applications/Bud.app` (in Finder if macOS's App Management protection refuses the terminal), and open it again. With the same team and bundle ID, the filter approval carries over, and macOS removes the old filter extension at the next restart.
- **Chrome:** reload the unpacked extension. A copy loaded from `apps/chrome/dist` reloads itself within a minute of a rebuild.
