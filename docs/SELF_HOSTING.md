# Self-hosting Bud

This guide sets up your own Bud server and connects your devices and assistant. It is written so that a coding agent (Claude Code, Codex and similar) can follow it for you. If you are that agent, read [For agents](#for-agents) first.

What you end up with:

- a Bud server at `https://bud.<your-subdomain>.workers.dev` on your free Cloudflare account,
- your passkey as the only way to sign in,
- your assistant connected to Bud,
- Bud installed and paired on your phone and/or Mac.

Expect about ten minutes. Everything stays on free plans.

## What you need

- A computer with Git, Node 24+ and pnpm 10 (`corepack enable` provides pnpm). macOS or Linux (on Windows, use WSL).
- A Cloudflare account. The free plan is enough. If you have never used Workers, open [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) once and pick a `workers.dev` subdomain.
- A passkey-capable browser or password manager. Current phones, Macs, Windows Hello, 1Password and Bitwarden all qualify.
- An assistant that supports custom remote MCP connectors with OAuth.

## 1. Deploy the server

```sh
git clone https://github.com/strjonas/bud-focus.git
cd bud-focus
pnpm install --frozen-lockfile
pnpm self-host
```

[`pnpm self-host`](../scripts/self-host.mjs) does the following, and stops with an explanation if a step fails:

1. Signs you in to Cloudflare through Wrangler, in your browser, if you aren't signed in yet. If you have several Cloudflare accounts, rerun it with `--account-id <id>` to choose one.
2. Creates a KV namespace called `bud-oauth` for sign-in state, or reuses it if it already exists.
3. Writes `wrangler.jsonc` for your instance. It is gitignored; the template is [config/wrangler.example.jsonc](../config/wrangler.example.jsonc).
4. Builds the dashboard and deploys the Worker with its two SQLite Durable Objects.
5. Stores a one-time setup code (only its hash, as a Worker secret) and opens `https://bud.<you>.workers.dev/#setup=…`. Create your passkey there. The link works once and is also saved in `.local/owner-setup-link.txt`.

Options: `--name <worker-name>` (default `bud`), and `--origin https://bud.example.com` if you will serve it from your own domain. Passkeys are bound to the address. If you change it later, you have to create a new passkey.

To check it worked, open `https://bud.<you>.workers.dev/health`: it should report `"authenticationReady": true`. Then sign in to the dashboard with your passkey.

## 2. Connect your assistant

Add `https://bud.<you>.workers.dev/mcp` as a remote MCP server (Streamable HTTP, OAuth):

- **Claude:** Settings → Connectors → Add custom connector. Name it Bud and paste the URL.
- **Claude Code:** `claude mcp add --transport http bud https://bud.<you>.workers.dev/mcp`
- **ChatGPT:** add a custom connector or app with that URL. Your plan needs developer mode or custom connectors.
- **Others:** add a remote HTTP MCP server with that URL.

Bud's consent page asks you to sign in with your passkey, then lists the permissions. Choose **Allow scheduling and coaching** so the assistant can plan blocks, grant exceptions and create setup links. It can never remove devices, delete your account or raise Bud's limits.

Your server also serves `/llms.txt`, a short guide any assistant can read to finish the setup.

## 3. Add your devices

Tell your assistant **"Set up Bud for me."** For each device it calls `add_device` and gives you a one-time link (valid for ten minutes). On a Mac it can instead run a one-line installer, after asking you.

If you'd rather do it yourself: download the apps from **Download & setup** on your dashboard, then pair them from **Devices** by QR code, by opening the dashboard on the device itself, or by typing the ten-character code.

Your server serves the apps from the [GitHub release](https://github.com/strjonas/bud-focus/releases) that matches its version. To serve your own builds instead, package them into `.local/releases` (see [Building the apps](#building-the-apps)). To turn the fallback off, set the Worker variable `DOWNLOADS_URL` to `off`.

### Android

1. Open the setup link on the phone. The APK downloads. Allow your browser to install apps when Android asks.
2. Open Bud. It shows your server's address: check it, then tap **Pair**.
3. Turn on Bud in **Settings → Accessibility**. On Android 13 and later, the switch is greyed out the first time: go to **Settings → Apps → Bud → ⋮ → Allow restricted settings**, then try again. Android asks this for apps installed outside a store.
4. Optional: allow **Alarms & reminders**, so blocks start and end to the second.

### Mac

1. Open the setup link, or run the installer your assistant offers. The app is signed and notarized by Apple. Move it to **Applications** and open it. It lives in the menu bar.
2. Confirm the server and pair.
3. For websites in every browser: in Bud's menu choose **Block websites in every browser…** and approve the filter in System Settings. This blocks whole sites only.
4. For sections like `instagram.com/reels` in Chrome: unzip the Chrome extension into a folder you'll keep, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose that folder. The extension talks to the Bud Mac app, which has to be installed first.

Try it: ask your assistant to block `example.com` on all devices for five minutes, check that it is blocked, and let the block expire.

## Updating

```sh
git pull
pnpm install --frozen-lockfile
pnpm self-host
```

When `wrangler.jsonc` already exists, `pnpm self-host` only rebuilds and redeploys. Your passkeys, devices and schedules stay. Update the server before installing new apps. To update an app, download it again and install it over the existing one; pairing is kept.

## Costs and limits

Bud fits comfortably in Cloudflare's free Workers plan for a person or a family. If you go over a free quota, requests fail until the next day; Cloudflare does not bill you. Blocks that are already installed keep running and expiring on the devices. Don't add a payment method to work around a quota without reading [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).

## Optional: instant updates on Android

Without push, a new command reaches the phone when you open Bud or a blocked app, and otherwise within about 15 minutes. Push makes it near-instant. It needs your own Firebase project, and therefore your own APK build, because the Firebase configuration is compiled into the app:

1. Create a Firebase project on the free Spark plan with no billing account. Add an Android app with package `dev.bud.app` and save its config as `apps/android/app/google-services.json` (gitignored).
2. In Google Cloud IAM, create a service account with only the **Firebase Cloud Messaging API Admin** role. Create a JSON key and store it with `pnpm exec wrangler secret put FCM_SERVICE_ACCOUNT < key.json`, then delete the file.
3. Build and sign your APK ([below](#building-the-apps)), package it, and run `pnpm self-host` again so your server serves it.

## Optional: GitHub sign-in

Passkeys are enough. If you also want GitHub sign-in, register a GitHub OAuth app with the callback `https://bud.<you>.workers.dev/auth/github/callback` and no repository access. Set `OWNER_GITHUB_ID` (your numeric GitHub user ID) and `GITHUB_CLIENT_ID` under `vars` in `wrangler.jsonc`, then run `pnpm exec wrangler secret put GITHUB_CLIENT_SECRET`.

## Optional: accounts for other people

By default, a server has one owner. With the Worker variable `ACCOUNTS` set to `open`, anyone can create their own isolated account with a passkey, from the consent page when they connect their assistant. `SIGNUP_DAILY_LIMIT` (default 100) caps new accounts per day. Only do this on an address you will keep. Running a service for others also makes you responsible for their data: you need a privacy notice, a contact address and a way to handle deletion requests. Accounts can export and delete themselves under **Devices → Sign-in**.

## Lost your passkey

Run `pnpm owner:setup --open` in your clone. It needs your Cloudflare sign-in and creates a new one-time passkey link. Your data and devices are kept.

## Removing Bud

Unpair or uninstall the apps. Then delete the Worker with `pnpm exec wrangler delete` and its KV namespace with `pnpm exec wrangler kv namespace delete --namespace-id <id from wrangler.jsonc>`. Afterwards, check under Workers & Pages → Durable Objects in the Cloudflare dashboard that no Bud namespace is left: it holds your schedules and device list.

## Building the apps

You need this only to change the apps or to use push.

| App | Build | Package into `.local/releases` |
|---|---|---|
| Android | `pnpm setup:android` once, then `pnpm build:android:release` | `python3 scripts/package-android.py --release` |
| Mac (no website filter) | Xcode / Swift 6 on Apple Silicon | `python3 scripts/package-macos.py` |
| Mac with website filter | Requires Apple's Developer Program for the signer: Developer ID provisioning profiles in `.local/signing` and a notarytool profile named `bud` | `python3 scripts/package-macos-signed.py --check`, then without `--check` |
| Chrome extension | `pnpm build:chrome` | `python3 scripts/package-chrome.py` |

Android release signing reads `.local/signing/android.properties` (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`; see [build.gradle.kts](../apps/android/app/build.gradle.kts)). Keep that key safe: Android installs updates only when they are signed with the same key. Builds signed with a different key cannot update Bud from the releases page, so the app has to be uninstalled and paired again.

The Chrome extension's ID is pinned by the `key` in its manifest, and the Mac app only accepts that ID from Chrome. If you fork the extension with a new key, update `apps/chrome/extension-id.txt` too.

## For agents

You are setting up Bud for the person you're working with, on their own accounts.

- Run the commands in this guide yourself, from the repository root. `pnpm self-host` is safe to rerun.
- Before each external step, say in one sentence what it creates and why. Examples: "I'll sign you in to Cloudflare so I can deploy your Bud server on the free plan", "I'll create a KV namespace for sign-in state". Don't create accounts, add billing or buy anything.
- The person does these steps themselves: the Cloudflare sign-in in the browser, creating the passkey, OS permission screens (Android Accessibility and restricted settings, macOS filter approval), and loading the Chrome extension (automation cannot open `chrome://extensions`). Prepare everything else, then tell them exactly which button to press.
- Never print, paste or log secrets: the setup link in `.local/owner-setup-link.txt`, Wrangler tokens, device tokens, service-account keys. Point the person to the file instead of showing the link in chat.
- After the deploy, check `/health`. Once Bud is connected to you, call `get_focus_state` and `add_device`, and finish with a five-minute test block that you let expire.
- If something fails, report the actual error. Don't work around a refused permission through another route.
