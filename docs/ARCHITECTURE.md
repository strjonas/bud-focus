# Architecture and decisions

How Bud works and why it is built this way. Exact schemas and ceilings live in the source, mainly `packages/core/policy.ts` and `packages/core/schedule.ts`.

## System

```mermaid
flowchart LR
  GUI[Web dashboard] --> API[Cloudflare Worker]
  AI[Desktop or phone assistant] --> MCP[OAuth HTTPS MCP]
  MCP --> API
  API --> State[Account Durable Object / SQLite, one per account]
  API --> Dir[Directory Durable Object: codes, challenges, limits]
  API --> KV[OAuth KV]
  API --> FCM[Firebase push hint]
  FCM -.optional.-> Android[Kotlin Android app]
  Android --> API
  State -->|WebSocket hint| Mac[Swift Mac helper / native host]
  Mac --> API
  Mac --> Chrome[Chrome extension]
```

Each account signs in with a passkey (WebAuthn); the deployment owner may also use GitHub. Neither is a source host or repository integration. The Worker serves the React/Vite GUI, account API, device API, MCP and protected downloads. Each account's Durable Object stores its bounded application model as JSON in a SQLite row; a single Directory object holds only what must be found before the account is known. OAuth data uses KV. These are managed Cloudflare resources, not a separate VPS/database service.

MCP runs on the remote server. A phone assistant calls that HTTPS endpoint; it does not need to run a local MCP process or maintain a direct socket to Bud. Assistant availability on each actual client still requires a client test.

The backend does not run a model. The external assistant interprets the request and invokes tools. Server initialization instructions and state responses provide coaching; fixed validation remains in Bud.

## Design language

Bud's world is committed time, so the hero is **the day**: a 24-hour track with protected hours as night-indigo bands, brief openings as highlighter-lime marks and a needle for now, under one sentence ("Protected until 07:00." / "Free until 22:00."). The next six days follow as thin tracks. Starting a block is a sentence with inline choices ("Block [Social] for [50 minutes] on [all my devices].").

- Palette: overcast paper, ink, night indigo (protected), lime (open briefly, now); dark mode inverts to night. No cream, no middle-dot meta strings, no all-caps labels.
- Type: one family, Recursive (OFL, vendored in `apps/web/public/fonts`, `apps/chrome/public/fonts` and the Android `res/font`): casual sans for words, its monospace for every time.
- Shared code: [day.ts](../packages/core/day.ts) computes the bands; Android draws them natively in `DayTrackView` ([Look.kt](../apps/android/app/src/main/java/dev/bud/app/Look.kt)). Palettes live in `style.css` and the Android `colors.xml`.
- Long app/site lists show three targets and expand into platform groups; the daily surface points to the assistant before revealing emergency controls. The setup prompt is shared between the dashboard and MCP (`packages/core/setup.ts`); computer-use capabilities and policy determine which steps the agent can do. Optional app-name sharing does not block onboarding completion.
- Pause and early end sit behind "⋯" (dashboard, Android), stating their limit and pointing to the assistant for real needs.

**Block screens** replace "send to Home": what this time is for, the day or a slow breathing circle, when it is free again, and, for quick-open targets, an "Open for N min" button or the remaining cooldown. The web renderer [blockscreen.ts](../packages/core/blockscreen.ts) serves the Chrome block page and the dashboard preview; Android's `BlockActivity` and the Mac block window draw the same layout. Their look comes from owner tokens (`blockScreen`: background, ink, accent, font, motif, message) that the dashboard edits and assistants set with `style_block_screen`. Tokens rather than free CSS keep every platform consistent and leave no injection surface; text is always set as text. `BlockActivity` runs in the accessibility service's process, so any error in it falls back to Home and can never stop blocking.

## Accounts

A deployment always has its owner account (the object named `owner` or `github:<id>`, unchanged from before accounts). With `ACCOUNTS=open` (hosted mode) anyone can create an account by creating a passkey: no email, password or username. Unset, the deployment stays single-owner and sign-up is refused.

- **Isolation:** every account is its own Durable Object (`u_` + 128 random bits). Session cookies, device tokens and account-held passkey bindings carry their account as `<account>~<secret>`; the secret is verified inside that account's object, so a secret replayed under another account fails. Older unprefixed credentials belong to the owner. OAuth grants are issued with the account as user id; the MCP handler serves only that account. [accounts.ts](../apps/server/accounts.ts)
- **Directory** ([directory.ts](../apps/server/directory.ts)): pairing code hash → account (10 minutes), passkey sign-in and sign-up challenges (5 minutes, single use), download tickets (10 minutes) and rate-limit counters. It stores no focus data.
- **Sign-up** keeps its challenge in the Directory until the passkey verifies, then creates the account; abandoned attempts store nothing. Five attempts per address per hour and `SIGNUP_DAILY_LIMIT` (default 100) per day protect the free quota. The account table is created on first write, so probing random ids stores nothing.
- **Sign-in** needs no username: the passkey's user handle is the account id (the owner's is `bud-owner`).
- **Export and deletion:** `/api/export` returns the account's data without credential material; `/api/delete-account` (explicit confirmation) revokes all assistant grants and deletes the object's storage. The owner account is removed with the deployment, not through this route.
- **Recovery:** a hosted account depends on its synced passkeys. Adding a second passkey is supported; there is no email recovery.

## Owner sign-in

Passkeys are the default because they are free, need no third-party account, and are built into current phones, Macs and password managers. [passkeys.ts](../apps/server/passkeys.ts) uses the maintained SimpleWebAuthn library. Challenges are stored in the owner object, bound to the browser by a short-lived cookie and consumed once. Credentials are discoverable (no username), and only public keys and counters are stored.

- **Bootstrap:** `pnpm owner:setup` ([script](../scripts/owner-setup-link.mjs)) stores the SHA-256 of a random code as the Worker secret `OWNER_SETUP_HASH` and opens or saves `/#setup=<code>`. The fragment never reaches the server; the code is posted once, creates one passkey and signs the owner in. Rerunning it is also the recovery path, which requires Cloudflare account access.
- **Optional GitHub:** when `OWNER_GITHUB_ID`, client ID and secret are set, GitHub sign-in stays available. Existing GitHub instances keep their Durable Object name and OAuth user ID; passkey-only instances use `owner` ([types.ts](../apps/server/types.ts)). The last passkey cannot be removed without another sign-in method.
- **Sessions** last 14 days (HttpOnly, Secure, SameSite cookie). Writes require Origin and CSRF checks; adding a passkey while signed in does too.
- **Local testing:** `/auth/dev-login` exists only when `DEV_LOGIN=local` and the origin is `http://localhost` or `127.0.0.1` (`pnpm dev:full`). It lets agents test the real dashboard locally; it is refused on any https origin.

## Pairing and setup links

The dashboard creates a ten-character code (31-symbol alphabet without look-alikes, about 49 bits), valid once for ten minutes. Case, spaces and dashes are ignored. Twenty wrong attempts within ten minutes void every outstanding code, so guessing stays impractical. Three ways in: scan the QR code, open the link on the device itself ("Pair this phone"/"Pair this Mac"), or type the host and code. Apps accept a host without `https://`, but only HTTPS.

Pairing codes are registered in the Directory, so a device redeems one without knowing the account. On a hosted deployment an unknown code never reaches an account object; each address may send twenty wrong codes per ten minutes, and an address over that limit is refused before any code is checked, so the refusal reveals nothing about validity. Download tickets share the limit on every deployment. A single-owner deployment keeps the original guess-voiding behaviour in the owner object.

**Setup links** make "put Bud on my phone" one tap. An assistant with the `devices:add` scope calls `add_device`, which creates a pairing code and returns `/pair#<code>`. That page detects the device, exchanges the code (by POST, never in a URL) for a short download ticket, downloads the right build via `/get/<id>?ticket=` and opens `bud://pair`. The app still shows the server and asks before pairing. On a Mac where the assistant can run commands, `add_device` also offers [`/install/mac`](../apps/server/install.ts): it downloads the notarized build with the ticket, refuses an invalid signature or missing notarization, installs to `/Applications` (or `~/Applications`) and opens the pairing link. `/llms.txt` tells any assistant how to connect and set up Bud on this deployment.

## Assistant interface

Assistant usage costs the user, so the interface is compact:

- **Tools:** `get_focus_state`, `find_apps`, `block`, `change_block`, `save_profile`, `delete_profile`, `style_block_screen`, `add_device`, `verify_connection`. Targets are short strings (`tiktok.com`, `instagram.com/reels`, `android:<package>`, `mac:<bundle id>`, `instagram-reels`; [schedule.ts](../packages/core/schedule.ts)). Exceptions accept app names.
- **`block`** takes any number of blocks in one atomic call: profile and/or targets, local start ("2026-10-08T22:00" in the owner's zone) with end or minutes, optional `repeat` (daily, weekdays, weekends or days) with an inclusive `until`, goal, devices (default: every device that can block the targets), `quick` and `tag`. `replaceTag` ends the earlier not-yet-started blocks with that tag first, so re-planning from a calendar replaces instead of piling up.
- **State** ([agent-view.ts](../apps/server/agent-view.ts)): local time, active blocks, upcoming one-off blocks, one line per recurring schedule, profiles, devices with problems. A block equal to its profile names the profile instead of listing its targets. On a real account this cut each call from 57 KB to 2.4 KB. Results are one or two lines of text.
- **Day view in the assistant** ([widget.ts](../apps/server/widget.ts)): `get_focus_state` and `block` link an MCP App (`ui://bud/day.html`, plus ChatGPT's earlier `text/html+skybridge` template). Hosts that render MCP Apps show the day track, the week and device status inline. Its data travels in the result's `_meta`, which hosts give the view and not the model, so it costs no assistant usage; the view holds no user data itself and loads only Bud's font from this origin.
- **Coaching** ([coaching.ts](../apps/server/coaching.ts)) is in the server instructions; `get_focus_state` carries only a one-line reminder. Prompts: `focus_now`, `plan_focus`, `plan_from_calendar`, `focus_status`, `finish_setup`.
- Consent lists requested scopes; a separate **Allow scheduling and coaching** button explicitly grants all Bud scopes when a client initially requests read-only access. Ordinary approval keeps only the requested scopes. Existing grants never gain permissions silently.
- Tools declare their scopes (`_meta.securitySchemes`). ChatGPT gets a missing-scope challenge inside the tool result (`_meta["mcp/www_authenticate"]`, full scope set); other clients get the HTTP challenge.

[status.ts](../packages/core/status.ts) holds target labels and device readiness shared by the dashboard and the assistant view. Sessions carry an optional `goal`; it is display and coaching data only. The owner timezone is the zone of the latest committed block.

## Enforcement and delivery

| Adapter | Local behavior | Update and recovery paths |
|---|---|---|
| Android | Accessibility returns to Home for selected apps, a detected Reels viewer, or a blocked site shown in a supported browser's address bar ([WebRules.kt](../apps/android/app/src/main/java/dev/bud/app/WebRules.kt)); cached rule/deadline evaluation | Optional FCM hint → authenticated fetch; JobScheduler fallback; AlarmManager boundaries and service timer; recovery on boot/package/time events and app resume |
| Mac apps | Hide a selected foreground app, preserving its process and unsaved work | Authenticated WebSocket hints, 30-second recovery fetch, startup/wake sync; cached rules and local reevaluation |
| Mac, every browser (opt-in) | Content-filter system extension drops connections to blocked whole sites, by the connection's host name or the TLS server name; QUIC is dropped only while a website block is active, so browsers fall back to TLS | The app converts the schedule into a `FilterPlan` ([FilterPlan.swift](../apps/macos/Sources/BudFilterCore/FilterPlan.swift)) with its own time windows and exceptions and saves it in the filter configuration; the extension decides per connection, even if the app is closed. Present only in Developer ID builds ([package-macos-signed.py](../scripts/package-macos-signed.py)); reported as `systemWebFilter` |
| Chrome | Domain/path redirects plus SPA navigation checks; cached policy and alarm boundaries | Pinned native messaging host supplies state; extension reports a separate installation receipt. An unpacked copy compares its loaded `version_name` build stamp with the folder's manifest every minute and calls `chrome.runtime.reload()` when the folder was rebuilt |

The GUI owns the filter receipt flag (including explicit false); the Chrome native host omits it. Filter configuration saves are serialized and coalesce to the latest plan. Existing approved extensions are activated on app update. The Mac filter receives its plan through NE configuration and has no custom IPC service. Packaging omits the optional `NEMachServiceName`: declaring it would require a matching App Group entitlement ([Apple DTS clarification](https://developer.apple.com/forums/thread/128550)). This is independent of Apple notarization; activation validates the extension category separately.

Android website blocking reads the address bar only when it is not being edited, so typing or searching is never interrupted; a host-only bar cannot match a path rule. Android reports `webBlocking` in its receipt; the server offers website targets for that device only then. Without Firebase config the Android build has no push and relies on the periodic job and app opening. Android fallback jobs are nominally every 15 minutes, not an exact scheduling guarantee. Precise alarms require the corresponding permission. Cached intervals avoid needing a push at their start. FCM is best effort; offline/force-stopped/permission-disabled devices may miss a new command. Mac app hiding requires the helper to be running. The activated system filter evaluates its installed plan and deadlines independently of the menu app. Before Android's first unlock after a reboot is not a verified enforcement case.

Acceptance, device installation and current enforcement are different observations. A sent push is not a receipt; a Mac receipt is not a Chrome receipt; a receipt is point-in-time evidence. Check the relevant adapter and timestamp before claiming a command works.

## Standing defaults

A standing default uses the existing daily 24-hour series without `until`; no manual quick-open permission is added. It renews automatically on the server and keeps both local midnight boundaries across DST. Clients cache 14 days, so this is not an indefinite offline policy. Nightly whole-app rules remain separate commitments. Assistant exceptions cover all overlapping occurrences of the same series through their deadline, atomically; other commitments still enforce and require an explicit separate exception when appropriate.

Selective Android features bind each supported feature to its own package. Shorts and Facebook Reels require the new `shortVideoVersion: 1` device receipt before scheduling, preventing old clients rejecting their policy. Instagram/YouTube viewer IDs and Facebook's release/language-sensitive accessibility description come from the attributed Curbox source. Detectors do not block a generic navigation tab or store/upload screen content. Detectors are unit-tested on synthetic screens; an app update can change the IDs they rely on. Mac selective website paths require Chrome; the system filter cannot see HTTPS paths.

## Invariants

- A commitment freezes its targets. Editing/deleting a profile affects future creation, not installed commitments.
- Snapshot versions and per-session revisions are monotonic. Cancellation uses explicit ended tombstones; omission does not cancel a cached commitment.
- Manual emergency brakes atomically revise all existing blocks active now or starting in the next two minutes, across devices. Each exception clips to the block’s start/end. One owner allowance is consumed, with one version/broadcast; old clients requesting five minutes receive only two. New commitments deliberately started during a brake remain commitments.
- Pauses expire locally. A targeted exception removes only matching targets from that session; an overlapping session may still block them.
- A recurring schedule (`series`: local start time, minutes, weekdays, from, optional inclusive until) is stored once and expanded into explicit intervals 14 days ahead, keeping both the local start and end across DST. Expansion looks back by the duration to restore running multi-day occurrences. Expansion runs on each write, on every device fetch and on a Durable Object alarm every 6 hours. Changing a schedule ends its not-yet-started occurrences with explicit tombstones and expands a new revision; an already running occurrence keeps its frozen rules without being cloned. Distant creation and every edit validate the selected clients, targets and safety bounds before saving. Batches validate as a whole; retries use idempotency keys.
- Policy 3: no product limit on length, horizon or continuity; one year and 1,000 pending intervals remain as sanity bounds. Devices still reporting policy 2 keep the seven-day limits, and the server applies the strictest limits among the selected devices.
- Quick open (`rule.quick`: minutes, cooldown) is decided on each device and never synced: Android and the Chrome extension keep per-target open/cooldown times locally, the Mac app in memory. Every overlapping commitment must permit the opening: the shortest opening and longest cooldown apply; a strict block always wins, including when installed during an existing opening. Android conservatively hides the button when different target kinds overlap. The system-wide Mac filter cannot show a button, so it keeps quick targets blocked.
- Synchronous load/validate/save mutations in the owner object avoid external network waits during model changes. Notify devices after acceptance; clients fetch authoritative state rather than trusting push payloads.
- Native clients independently validate ceilings, protected targets and revision semantics. Legacy clients retain their older limits. Website revisions require Chrome policy 2; helper policy 2 alone is insufficient.
- `/download` is a public introduction/connection page; package bytes remain owner-only. Browser file navigation without a session redirects there with a validated package choice, while API requests retain 401. Shared strict return-path validation keeps GitHub/passkey sign-in on known same-origin download destinations; an explicit start intent initiates one file navigation after sign-in. A missing package returns browser users to an in-page explanation.
- Account sign-in controls pairing codes, revocation and downloads; an unexpired pairing code also yields a short download ticket. The dashboard QR code points to the public `/pair` page with the one-use code in the URL fragment (never sent to the server); it hands the code to the Android or Mac app through a `bud://pair` link. The apps accept only HTTPS servers, ignore links once paired, and show the server host for explicit confirmation, because any website can open such a link. A paired phone may manage its own bounded sessions/catalog and Android profile targets, end a schedule containing that phone with the shared weekly allowance, and use the shared emergency brake; it is not an owner or MCP credential.
- Management OAuth allows assistant profile/session changes, not account administration or hard-limit changes. `devices:add` lets an assistant create one-time setup links, so "put Bud on my phone" works from the chat; it cannot pair by itself, remove devices or delete the account. A leaked link pairs at most one device within ten minutes, and new devices are listed to the assistant and in the dashboard. Existing grants do not silently acquire either scope. Catalog labels are untrusted data.
- JSON bodies are bounded while streaming: 64 KiB for general/anonymous requests, 256 KiB for device catalogs only after authentication (multilingual app names need more UTF-8 bytes). WebAuthn binding hashes complete before reading the model, preserving synchronous load/save mutations. Chrome native messages are capped at 1 MiB; oversized snapshots now send an explicit installation error with no new state/receipt, retaining the extension cache. Efficient delivery of larger policies remains unimplemented.

## Why these choices

| Decision | Reason and trade-off |
|---|---|
| Kotlin/Swift enforcement, shared web GUI | Platform enforcement needs native integration. Flutter would not remove that requirement. Native screens also provide useful setup, phone picking and quick focus; a second full shared UI framework is unnecessary now. |
| Owned Android engine | Bud needs its own profiles, cached future intervals, revision/exception semantics and health receipts. The initial Curbox API bridge proposal was superseded; Bud does not require a running Curbox app. Reels detector IDs/checks were adapted under GPL-3.0; see [third-party notices](../THIRD_PARTY_NOTICES.md). |
| Workers + SQLite Durable Object + KV | Small deployment, coordinated owner state, free quota gates and no OS maintenance. Cloudflare-specific auth/storage remains a portability cost; another hosting adapter is future work. |
| One Durable Object per account + a small Directory | Accounts were added without changing the model, its revision semantics or the native clients: each account keeps the single-writer guarantees the owner object had. The Directory is the only shared state and holds nothing personal. Credentials name their account so routing needs no lookup. |
| Maintained OAuth provider and MCP server SDK | Avoid a custom token protocol. The server uses HTTP with legacy stateless compatibility. Unused Agents/client dependencies were removed after an advisory; see [SECURITY.md](../SECURITY.md). |
| Local installed schedules and deadlines | A missed notification must not determine expiry or restart an exception indefinitely. New commands still need connectivity and installation confirmation. |
| GitHub releases before stores | A signed APK, a notarized Mac app and a Chrome extension ZIP cost nothing to publish. Stores add review, trust and updates, and are future work. |

## Boundaries for further work

Other Mac browsers are covered only by the optional signed system filter. Unsupported Android browsers and Apple mobile platforms remain outside current coverage. A system-wide Mac web filter (Network Extension content filter) needs Apple's paid developer program for whoever signs the app; Chrome policies set without device management are ignored on macOS; `/etc/hosts` would need a root helper, blocks whole domains only and can be bypassed by browser secure DNS. Android blocking uses the address bar because a VPN-based filter would conflict with another blocker or VPN on the phone. Reels detection depends on Instagram's visible resource IDs and breaks when Instagram changes them. App hiding/accessibility are personal focus controls: disabling permissions, quitting, uninstalling or clock changes can defeat protection. Do not describe them as device-management lockdown.

No persistent server retry queue/alarm delivery mechanism is implemented; current recovery is client fetch/reconnect plus receipts. No logical account export/restore or general server-adapter implementation is provided yet. These are open work, not features to infer from managed hosting.
