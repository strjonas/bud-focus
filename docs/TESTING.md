# Testing

Run the checks for the part you changed, from the repository root.

| Change | Checks |
|---|---|
| Scheduling or shared rules (`packages/core`) | `pnpm test`, `pnpm typecheck` |
| Worker, authorization or storage (`apps/server`) | `pnpm test:runtime`, plus the shared checks |
| Concurrency or capacity | `pnpm test:stress` (add `--large-policy` for 50-rule intervals) |
| Android | `pnpm test:android`, `pnpm build:android` |
| Mac | `pnpm test:macos` |
| Chrome extension | shared checks and `pnpm build:chrome` |
| Dashboard and help pages | `pnpm typecheck`, `pnpm build:web`, then look at it (below) |
| Documentation | `pnpm check:docs` |

`pnpm run deploy` runs the docs, type, shared, runtime and web gates before it deploys.

## What the harnesses cover

- **Runtime** (`scripts/test-runtime.mjs`): the real Worker in Miniflare with local SQLite Durable Objects, KV and mock secrets. It covers OAuth and scopes, passkey setup and sign-in with a software authenticator, pairing and its rate limits, hosted-mode account isolation, export and deletion, download tickets and the MCP tools. It does not reach a real assistant client, push service or device.
- **Stress** (`scripts/test-stress.mjs`): concurrent writes, 64 simultaneous pairing claims, idempotent retries and 1,000-interval schedules on disposable state. Its timings are diagnostics, not production capacity.
- **Native unit tests** cover policy evaluation, exceptions, quick open, native-message framing (Mac) and short-video detection on synthetic screens (Android). Only a real device shows that blocking actually works there.

## Look at the dashboard

- `pnpm preview:ui` serves the dashboard on `http://127.0.0.1:5179` with synthetic data. `/?scenario=new` shows first run and `/?scenario=hosted` the hosted-account controls.
- `pnpm dev:full` builds the dashboard and runs the real Worker on `http://localhost:8787` with local state. Open `/auth/dev-login` to sign in. That route exists only with `DEV_LOGIN=local` on a localhost origin. Devices cannot pair with it, because they require HTTPS.

## Android emulator

`pnpm setup:android` installs Java, the Android SDK and an emulator under `.local` on an Apple Silicon Mac. `pnpm android:emulator` starts it. Always pass the emulator's serial explicitly (`adb -s emulator-5554 …`) so nothing lands on a phone that happens to be plugged in.

The `testtarget` module builds `dev.bud.testtarget`, a harmless app to block instead of a real one. Install it, block it for a few minutes from the dashboard or an assistant, and start it with `am start -n dev.bud.testtarget/.MainActivity`. After installing a new Bud build, check `dumpsys accessibility` for crashed services. Do not force-stop Bud: on the emulator that clears its enabled accessibility service.

Optional instrumentation tests live in `apps/android/app/src/androidTest` (pairing, push reception, offline expiry, cache after reboot). Each takes its inputs as runner `-e` arguments. Run one class at a time on an emulator.

## On your own devices

Test with a disposable target (`example.com`, the test target app) and a block of a few minutes, and let it expire instead of ending it early. Update Bud on Android by installing over the existing app with the same signing key (`adb install -r`), never by uninstalling, or the pairing is lost. Deploy the server before installing a client that reports new receipt fields: the server validates receipts strictly.

When you check whether something works, keep three things apart: the server accepted it, the device acknowledged installing it, and the device actually blocked. A sent push is not a receipt, and a Mac receipt is not a Chrome receipt.
