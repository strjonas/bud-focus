# Bud AppFunctions (Android 16+)

Status 2026-10-09: **implemented, unit-tested and built; not yet executed on an emulator or device.**

## What was built

- [BudAppFunctions.kt](app/src/main/java/dev/bud/app/BudAppFunctions.kt): an `@AppFunctionServiceEntryPoint` service (KSP generates `BudAppFunctionService` and `assets/bud_app_functions.xml`). Function IDs:
  - `dev.bud.app.BudAppFunctions#startFocus(minutes=0, until?, goal?, profile?)`: posts the same `/device/sessions` body as the app's Start focusing (this phone only, starts now, idempotency key), 5 min to 7 days, `until` accepts `18:30`, `6:30 pm`, ISO date-times. Picks the named profile, or the only phone-capable one; otherwise asks. Reports "server accepted" separately from "installed on this phone" (new `Sync.post` + `Sync.fetch`).
  - `#focusStatus()`: cached policy only. Current block, goal, time left, blocked targets on this phone, brief openings, next block, startable profiles, and a warning when the accessibility service is off.
  - `#requestOpening(target, reason?)`: returns `OpeningContext` (blockedNow, matches, goal, blockedUntil, minutesLeft, quickOpenMinutes, emergencyBrakeAvailable, guidance). **It grants nothing.** It reports any quick open allowed by the rule and its cooldown, the shared two-minute emergency brake (which the user confirms in Bud), and says that a longer targeted opening needs ChatGPT or Claude with Bud.
- [FocusTools.kt](app/src/main/java/dev/bud/app/FocusTools.kt): pure parsing, validation, matching and text; [FocusToolsTest.kt](app/src/test/java/dev/bud/app/FocusToolsTest.kt) has 14 tests (bounds, time formats, DST, goal, profile choice, request body, status, opening/match/quick/brake).
- [app_metadata.xml](app/src/main/res/xml/app_metadata.xml) tells the agent how the functions fit together and what their limits are.
- Gating: the manifest service has `android:enabled="@bool/app_functions"`. It is false by default and true in `values-v36`, so the generated class (it extends the API 36 platform `AppFunctionService`) never loads on Android 9–15. The permission and properties are ignored there.
- Dependencies (pinned): `androidx.appfunctions:appfunctions{,-compiler}:1.0.0-alpha12` (2026-09-23), KSP `2.3.12`, and an explicit `kotlinx-coroutines-android:1.9.0`, the same version the library ships at runtime scope. I skipped alpha13 (2026-10-07) because it is two days old and renames `@AppFunction` to `@AppFunctionDeclaration`.

## Verification

- `pnpm test:android`: 28/28 tests pass (PolicyTest 10, WebRulesTest 4, FocusToolsTest 14). `pnpm build:android`: BUILD SUCCESSFUL. I checked the generated schema: three functions, parameter descriptions taken from the KDoc, and `OpeningContext` as a type.
- **Not done:** emulator run. The `bud-pixel` AVD is API 37 (`google_apis_playstore`), so no new AVD is needed. Planned procedure, which avoids production:
  1. Install on the verified emulator serial.
  2. Create a throwaway user (`pm create-user`, `pm install-existing --user N dev.bud.app`).
  3. Write a fake `deviceId` and `files/schedules.json` there with `run-as --user N`, then run `cmd app_function list-app-functions` and `execute-app-function --package dev.bud.app --function 'dev.bud.app.BudAppFunctions#focusStatus' --parameters '{}'`.
  4. Run `requestOpening`, then `startFocus` validation and its unpaired path. The fake user has no token, so `startFocus` cannot reach a server, and devices accept only HTTPS, so `pnpm dev:full` cannot be used.
  5. Also check that `startFocus` with only `until` works: the generated dispatcher casts `parameters["minutes"] as Int`, so whether the library fills the default for an omitted optional `Int` is **unverified**.
- **Gemini:** not tested. Per [developer.android.com/ai/appfunctions](https://developer.android.com/ai/appfunctions) (updated 2026-09-22), "As of May 2026, AppFunctions integration with Gemini is in a private preview with trusted testers", and full-pipeline access goes through an Early Access Program. No Gemini compatibility is claimed.

## Permissions and privacy (for a Play listing)

- Callers need `EXECUTE_APP_FUNCTIONS` (system and agent apps, not ordinary apps). The service requires `BIND_APP_FUNCTION_SERVICE`. Bud adds no new permission of its own.
- Data returned to the agent: block times, the user's goal text, profile names, and the labels/domains of blocked targets on this phone. A Data safety entry should describe this as shared with an on-device assistant at the user's request. The `reason` is not stored or sent to Bud's server. `startFocus` sends the same data as the in-app button.
- Labels, goals and profile names are user data; the metadata tells agents to treat them as text, not instructions.

## Proposal (not implemented): on-device-assistant exception scope

A paired phone may today use only the shared two-minute brake (ARCHITECTURE invariants). A possible server design for agent-granted targeted openings:

1. A per-device, owner-enabled `device:coach` flag in the dashboard, off by default.
2. A new `/device/exception` endpoint: targets already in that session only, ≤10 min, each opening clipped to the block, a daily cap (e.g. 3) shared with assistant openings, logged as `source: "device-assistant"` and shown in `openedLast24h`.
3. The phone requires a fresh user confirmation in Bud's own UI (not in the agent) before posting.

Abuse risks: any app holding `EXECUTE_APP_FUNCTIONS`, or a prompt-injected agent, could drain the cap. A stolen device token gains openings. Agents would otherwise be the ones judging "real need". Bud's commitment model makes a local confirmation in Bud plus a cap essential. Worth it only once Gemini access is public.

## Open risks

- The API is alpha and experimental and may change (alpha13 already renames annotations). The Gemini route is gated by the EAP.
- The default-parameter behaviour of the dispatcher is unverified (see above).
- The `MainActivity` quick focus does not yet share `FocusTools.sessionRequest`. I left it untouched because the file has someone else's uncommitted edits.
- The APK grows with appfunctions, appsearch and guava; size not measured.

## Summary

1. Three AppFunctions: startFocus, focusStatus, requestOpening.
2. startFocus reuses the device session API, this phone only, 5 min to 7 days.
3. focusStatus is offline, from the cached policy.
4. requestOpening coaches and grants nothing; it lists quick open, the brake and the assistant route.
5. Service enabled only on API 36+; Android 9–15 unaffected.
6. Pinned appfunctions 1.0.0-alpha12 and KSP 2.3.12.
7. 28/28 unit tests pass; debug build succeeds.
8. Emulator/adb execution not yet done (procedure above).
9. Gemini: private preview (May 2026); not tested.
10. Server exception scope only proposed, with a cap, local confirmation and an owner opt-in.
