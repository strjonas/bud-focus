# Bud for iPhone and iPad (prototype)

A Screen Time device client for Bud, built 2026-10-09. It pairs with a Bud server, installs the schedule locally and enforces it with FamilyControls (individual authorization), ManagedSettings and DeviceActivity. **Nothing here has run on a physical iPhone yet.** Labels below: *built* (code exists), *unit-tested*, *simulator-observed*, *needs device*, *not possible*.

## Build and run

Xcode 27 (tested with 27.0, iOS 26.4 Simulator), iOS 17+ deployment target.

```bash
python3 apps/ios/scripts/generate-project.py
```

The project is generated (the repository ignores Xcode project files); rerun after adding a Swift file. `--team` (or `BUD_IOS_TEAM`) sets your Apple signing team; without it the project builds for the simulator only. Icons: `swift scripts/render-icons.swift` from `apps/ios`.

```bash
xcodebuild -project apps/ios/Bud.xcodeproj -scheme Bud -destination 'platform=iOS Simulator,name=iPhone 17 Pro' test
```

That builds the app and three extensions and runs 40 hostless unit tests (all pass). The `BudUITests` scheme drives the Simulator against `node apps/ios/scripts/mock-device-api.mjs` (a local stand-in with today's strict ack schema plus the proposed `platform: "ios"` and `targets` session form); debug Simulator builds alone accept `http://localhost`.

A device build needs the owner: automatic signing registers the four bundle ids and the App Group in the developer account, using Family Controls (Development), which needs no Apple approval but works only on development-provisioned devices.

## How it works

- **App** (`App/`): pairing, Keychain token, `GET /device/state`, local validation (`Core/Policy.swift`, policy 3 like Mac/Android), receipts. It turns the snapshot into a compact `EnforcementPlan` (non-overlapping segments of iOS targets) in the App Group, because the monitor extension has a small memory budget.
- **Runtime** (`ScreenTime/Runtime.swift`), run by the app, the monitor and the shield action: apply the state for this moment to the named store `ManagedSettingsStore("bud")`, then register the next change points.
- **Rolling boundaries** (`Core/ActivityWindows.swift`): every change point (block start/end, pause end, quick-open end) is its own non-repeating DeviceActivity activity that *starts* there and lasts 16 minutes. Apple's 15-minute minimum limits interval length, not how soon it starts, so a change two minutes away is one activity. Only the next 18 are registered (Apple allows 20; two stay free for quick openings); each callback registers the following ones. Blocks shorter than 15 minutes or longer than a week need no special case.
- **Fail closed:** a pause, emergency brake or quick opening is applied only if its end was registered with DeviceActivity; otherwise the block stays and Status says why. Two minutes never silently become fifteen (or forever).
- **Pairing links:** the app handles the same `bud://pair?server=…&code=…` link as Android and Mac, which the server's `/pair#<code>` page (also used by `add_device`) hands to the app. Whether that page offers the link in iPhone Safari is a server/web check.
- **DST:** local date components cannot name the second 02:30 of a fall-back night, so those instants use UTC components. Simulator tests show DeviceActivity's own `nextInterval` honors the components' time zone, including both 02:30s of 2026-10-25 in Berlin. Each registration is checked against `nextInterval` before use.

## Capability matrix

| Capability | Status | Notes |
|---|---|---|
| Pair by `bud://pair` link or typed host + code | built, unit-tested, simulator-observed | HTTPS only; host shown for confirmation; link only prefills. Simulator: link → "Pair with localhost?" → paired with `platform: "ios"` (mock) |
| Sync and local validation | built, unit-tested, simulator-observed | revisions, tombstones, sanity bounds; unknown rule kinds are kept and reported, not fatal |
| Receipt | built, simulator-observed | extended receipt (`ios` object) refused by today's strict schema (400), basic receipt accepted on fallback; extended retried daily |
| Refresh on launch/foreground | built, simulator-observed | |
| BGAppRefreshTask | built | needs device; iOS decides timing (often hours). The Simulator refuses scheduling (`BGTaskSchedulerErrorDomain` 1, unavailable) |
| Silent push | stub | handler only; server sends no APNs, no `aps-environment` entitlement |
| Screen Time authorization (individual) | built, simulator-observed (partly) | the real "Allow Access to Screen Time" sheet appears; "Allow with Passcode" then asks for the iPhone passcode, which the Simulator cannot complete here, so status stays `notDetermined` and the picker stays unreachable. Needs device |
| Whole apps by bundle id (`ios:` and mapped sites) | built | needs device. `blockedApplications` hides rather than shields (reported by Apple engineers, unverified); no Bud shield or shield button there |
| Bundle id → token (iOS 26.4 `FamilyActivityData.installedApplications`) | built (code path) | needs `com.apple.developer.family-controls.app-and-website-usage` and data-access authorization (region-limited); then apps get Bud's shield |
| Picker selections (apps, categories, sites) | built | needs device; tokens stay local, server sees only `ios-selection:<alias>` |
| Websites by domain | built | needs device; Screen Time web filter `.specific` (≤50 domains, `www.` added); Safari shows Apple's restricted page, not Bud's |
| Website paths (`instagram.com/reels`), Reels inside Instagram | not possible | reported in plan and receipt as unsupported, never widened to the whole app |
| Schedules with the app closed | built, unit-tested | callbacks need device |
| Bud shield (what this time is for, free again at, Back to it, Open for N min) | built | needs device; text, colors and icon only |
| Quick open from the shield / Today | built, simulator-observed (refusal) | Simulator: refused because DeviceActivity was not authorized, so nothing opened (fail closed works) |
| Two-minute emergency brake | built, unit-tested, simulator-observed (fail closed) | uses the server pause; applied only once its end is registered. Simulator: brake requested from Today, new state installed, "Exception not applied: iOS did not register its end" (DeviceActivity unauthorized), block kept. Re-block timing needs device |
| Offline expiry | built, unit-tested | plan covers the server's 14-day expansion; needs device |
| Remote-change latency | not guaranteed | applies when Bud syncs: opening Bud, background refresh, future push. Instant install from another device is not possible to promise |
| Reboot, before first unlock, Screen Time revoked | needs device | revocation ends blocking and invalidates tokens; receipt reports it |
| Siri and Shortcuts actions | built, unit-tested, simulator-observed in Shortcuts | see below; Siri voice routing and the iOS 27 AI-action path need a device with iOS 27 |

## Siri and Shortcuts (App Intents)

Market research from the readiness assessment: iOS 27 routes Siri's AI actions in third-party apps through App Intents, which would make Siri the mainstream assistant path on iPhone. Not verified here. Bud exposes three intents as App Shortcuts (`App/Intents/BudIntents.swift`); they run in the app's process without opening it. The decisions live in `Core/Coach.swift` and are unit-tested.

| Intent | Phrases (examples) | Behavior |
|---|---|---|
| Start Focus | "Start focusing with Bud", "Block Distractions with Bud" | minutes (default 50) or until a time, optional goal, what to block (iPhone selections first, then server profiles this iPhone can enforce). Asks for confirmation, because a block can only end early with the weekly early end. Records it with `POST /device/sessions` for this device only, then syncs and installs it. Never a local-only block |
| Focus Status | "What is Bud blocking", "How long is my Bud block" | answers from the installed plan, offline: "Protected until 11:30 for Thesis. Blocking Distractions and tiktok.com." |
| Request an Opening | "Ask Bud to open an app", "Ask Bud for a break" | app/site name and reason. Opens a whole app or site only when every block holding it allows a quick opening and it isn't cooling down (same Runtime path and fail-closed re-block as the shield). Otherwise changes nothing and follows `apps/server/coaching.ts`: no reason → asks one question; impulse → goal and time left, counting today's openings; unclear → goal, time left and one question; real need → says this block allows no opening here and points to the assistant (targeted pauses need management access) or the user's own 2-minute brake. Apps inside a picker selection are opaque by name, so Bud points to the shield's button |

Simulator (Shortcuts app, mock server, 2026-10-09), all three run in Bud's process without opening it:

- Shortcuts lists Start Focus, Focus Status, Request an Opening, and a parameterized "Social" shortcut from the profile query.
- Start Focus: SpringBoard confirmation "Block Social until 23:05? It can only end early with your weekly early end." → `POST /device/sessions` with `profileId: "social"` → state v13 installed → "Protected until 23:05. You've got this. Screen Time isn't allowed for Bud yet, so open Bud to allow it."
- Focus Status: "Protected until Saturday 7:00 for Wind down. Blocking YouTube, Reddit, TikTok, tiktok.com and youtube.com. Screen Time isn't allowed for Bud, so nothing is blocked here yet."
- Request an Opening "YouTube" without a reason → "What do you need YouTube for?" → "just bored" → "This time is for Wind down. Free again at 7:00, you've got this. A real break away from the screen might help." "TikTok" stayed closed because a strict block also held it.
- Not observed: Siri by voice, the iOS 27 AI-action routing, an allowed opening that actually unblocks (needs Screen Time authorization; the same Runtime path refused safely in the Simulator), selection blocks (need the proposed server form).

Deliberate limits: the device token cannot make targeted 10-minute pauses (server rule for device actors), and a keyword heuristic must not gain that power. Selection blocks need the proposed `targets` form of `/device/sessions`; profile blocks work with today's server once it accepts `platform: "ios"`. `SiriTipView` on Today suggests the status phrase.

## Target strings (proposal)

| String | Rule |
|---|---|
| `ios:<bundle id>` | `{kind: "ios_app", bundleId}` |
| `ios-selection:<alias>` | `{kind: "ios_selection", alias}`, alias `^[a-z0-9][a-z0-9-]{0,39}$`, a name the user chose on the iPhone |
| `tiktok.com` etc. | unchanged `web_domain`; on iPhone a whole-site rule also hides the matching app |

Site → app table (`Core/Targets.swift`, public App Store metadata, verify on device): tiktok.com `com.zhiliaoapp.musically`, instagram.com `com.burbn.instagram`, youtube.com `com.google.ios.youtube`, facebook.com `com.facebook.Facebook`, x.com/twitter.com `com.atebits.Tweetie2`, reddit.com `com.reddit.Reddit`, snapchat.com `com.toyopagroup.picaboo`, threads.net/.com `com.burbn.barcelona`, netflix.com `com.netflix.Netflix`, twitch.tv `tv.twitch`. Protected on iPhone: Bud, Settings, Phone, ChatGPT, Claude.

## Server changes needed

1. `pair`: accept `platform: "ios"` (also the `platform` enum in `mcp.ts`).
2. `packages/core/policy.ts` rule schema: `ios_app` and `ios_selection`; `parseTarget`/`formatTarget` in `schedule.ts`; protected iOS bundles; labels in `status.ts`.
3. Capabilities for `ios`: `ios_app`, `ios_selection`, `ios_web_domain` (when `webBlocking`); `checkTargets` treats `web_domain`, `ios_app`, `ios_selection` as iPhone targets and tells the assistant that paths and Reels are not.
4. `/device/ack`: accept an optional `ios` object: `screenTime` (`notDetermined|denied|approved|approvedWithDataAccess`), `appliedVersion`, `selections` (aliases), `unsupported` (≤50 strings), `scheduled`, `scheduleError`, `nextChangeAt`, `backgroundRefresh`. Expose `selections` to `find_apps` as `ios-selection:<alias>`.
5. `POST /device/sessions`: also accept `targets` (for example `["ios-selection:distractions"]`) instead of `profileId`, still only for `deviceIds: [self]`. Siri's Start Focus uses it for iPhone selections.
6. Optional: APNs background hint (`pushDevices` is Android-only today).

## Entitlements

Family Controls distribution must be requested per bundle id, for the app **and** each extension; not submitted (owner decision):

| Bundle id | Entitlements |
|---|---|
| `dev.bud.app.ios` | `com.apple.developer.family-controls`, App Group `group.dev.bud.app.ios`; optional `…family-controls.app-and-website-usage` |
| `dev.bud.app.ios.monitor` | family-controls, App Group |
| `dev.bud.app.ios.shield` | family-controls, App Group |
| `dev.bud.app.ios.shield-action` | family-controls, App Group |

## App Review risks

- Screen Time data must stay on the device: Bud sends alias names, target strings and status, never usage data; reviewers may still question sending anything to a server and assistants.
- The app needs a Bud server; review needs a demo server and pairing code.
- Family Controls distribution approval is discretionary.
- `NSAllowsLocalNetworking` exists for Simulator tests; drop it from release builds.

## Physical iPhone test plan

On a test device, with disposable targets and no clock changes ([TESTING.md](../../docs/TESTING.md)):

1. Allow Screen Time; Status shows approved and boundaries registered.
2. Choose a selection; block it 15 minutes starting in 3; force-quit Bud and enable airplane mode; confirm the shield appears and disappears on time.
3. `ios:com.reddit.Reddit`: hidden, shielded, or launchable from Spotlight?
4. `tiktok.com` in Safari and another browser, with `www.`/`m.`.
5. Shield "Open for 2 min" ten times: re-shield delay and cooldown.
6. Emergency brake from the iPhone and from another device with Bud closed.
7. Twelve short blocks (more than 20 change points) overnight with Bud closed.
8. The 2026-10-25 DST night, a reboot during a block, revoking Screen Time.
9. Assistant change while Bud is closed: time until applied.
10. Siri on iOS 27: "What is Bud blocking", "Start focusing with Bud", "Ask Bud for a break" by voice and through Siri's AI actions; locked phone; an allowed quick opening that re-blocks on time.
