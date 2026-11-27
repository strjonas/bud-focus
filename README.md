# Bud

Bud blocks distracting apps and websites on your Android phone and your Mac. Your AI assistant is how you control it: you plan focus time with it, and when you want something unblocked, you have to ask it.

```text
You:  Block my distractions tomorrow 7 to 9, I'm studying for the math exam.
AI:   Done. Instagram, TikTok and YouTube are blocked 07:00–09:00 on your phone and Mac.

You:  unblock instagram pls
AI:   You wanted to get through the math chapter. 40 minutes left, you've got this.

You:  My landlord just messaged me about the water leak, I need to answer.
AI:   Fair. Instagram is open for 10 minutes, then focus resumes.
```

The blocking runs on each device and keeps working when the chat is closed. The assistant can't make a block go away just because you ask nicely: it opens only what a real need requires, for a few minutes. Bud runs no AI model of its own and needs no API key. It works through the assistant you already use, over MCP.

Website: **[strjonas.github.io/bud-focus](https://strjonas.github.io/bud-focus/)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/dashboard-dark.png">
  <img alt="Bud's dashboard: protected until 06:00, a 24-hour track with the night in indigo, and the coming week below" src="docs/media/dashboard.png">
</picture>

## What it does

- **Blocks** apps, whole websites, or sections like `instagram.com/reels`. Blocks are one-off or recurring like calendar events: "every night 22:00–07:00", "weekdays during class", "until my exam on Friday".
- **Coaches through your assistant.** An impulse gets a short reminder of your goal. A real need gets a short exception for just that app. Your assistant can also plan blocks from your calendar.
- **Sets itself up from the chat.** Ask your assistant to add your phone: it sends a one-time link that downloads Bud and pairs it.
- **Short videos only, if you want.** On Android, Bud can block Instagram Reels and YouTube Shorts while the rest of each app keeps working.
- **Quick open** for things you sometimes need during a block, e.g. LinkedIn for 2 minutes, then a 10-minute cooldown.
- **Block screens** that say what the time is for and when it ends, instead of silently closing the app. Restyle them yourself or ask your assistant.
- **Limited escape hatches.** You get one 2-minute emergency brake per day and one early end per week from the dashboard. Everything else goes through your assistant.

## Where it works

| Device | What Bud blocks | Needs |
|---|---|---|
| Android 9+ | Apps; Reels and Shorts inside Instagram and YouTube; websites in Chrome, Firefox, Edge, Brave, Samsung Internet, Opera, Vivaldi and DuckDuckGo | The Accessibility permission |
| Mac (Apple Silicon, macOS 14+) | Apps (hides them; nothing is lost); whole websites in every browser | Bud running in the menu bar; a one-time approval of the website filter |
| Chrome on a Mac | Website sections such as `/reels` and `/shorts` | The Bud Mac app, and the extension loaded once |
| iPhone and iPad | Not yet. A Screen Time prototype is in `apps/ios` | |

**Assistants:** anything that can add a remote MCP server with OAuth. Claude (web, desktop, Claude Code) and ChatGPT custom connectors work. Phone apps of these assistants are not yet tested, and which plans allow custom connectors is up to each provider.

## Get started

Bud is self-hosted: you run your own small server on a free Cloudflare account. It holds your schedules and talks to your devices. There is no shared Bud service yet.

**The easy way: let your coding agent do it.** In Claude Code, Codex or a similar agent that can run commands on your computer, say:

> Set up Bud for me: https://github.com/strjonas/bud-focus

It follows [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md). You sign in to Cloudflare, create a passkey, and approve each device's permission when it asks. That takes about ten minutes.

**By hand.** You need Node 24+ and pnpm 10 (`corepack enable`).

```sh
git clone https://github.com/strjonas/bud-focus.git && cd bud-focus
pnpm install --frozen-lockfile
pnpm self-host
```

`pnpm self-host` signs you in to Cloudflare, creates the storage, deploys your server to `https://bud.<you>.workers.dev` and opens a page where you create your passkey. Then:

1. Add `https://bud.<you>.workers.dev/mcp` to your assistant as a custom connector (in Claude Code: `claude mcp add --transport http bud https://bud.<you>.workers.dev/mcp`) and sign in with your passkey.
2. Tell your assistant **"Set up Bud for me."** It asks which devices you use and sends a setup link for each.
3. Try a five-minute block on something harmless and watch it expire.

The apps are prebuilt on the [releases page](https://github.com/strjonas/bud-focus/releases), and your server serves them from there. You only build them if you want to change them.

## Privacy

Your Bud server lives in your own Cloudflare account. It stores your profiles, schedules, focus goals, device status and, if you allow it, the names of apps installed on your devices. Devices check apps and URLs locally: your browsing history, messages and screen content are never uploaded. Your assistant sees what Bud's tools return, under your assistant provider's terms.

## Limits

Bud is a commitment device, not a lock. You can revoke its permission, quit the Mac app, remove the extension or uninstall Bud, and you can talk your assistant into things. It works because undoing a block takes deliberate effort.

- New commands reach Android when the phone next syncs: immediately when you open Bud or a blocked app, and otherwise within about 15 minutes. With your own Firebase project and an APK you build yourself, push makes this near-instant ([details](docs/SELF_HOSTING.md#optional-instant-updates-on-android)).
- Android installs come from a browser, so Android shows an install warning, and on Android 13+ you allow "restricted settings" once before enabling Accessibility.
- Short-video detection relies on how the Instagram and YouTube apps label their screens, so an app update can break it. Facebook Reels detection is experimental.
- There are no automatic app updates yet. Re-download from your server or the releases page.
- Bud has not had an independent security review. See [SECURITY.md](SECURITY.md).

## Development

```sh
pnpm install --frozen-lockfile
pnpm test && pnpm test:runtime && pnpm typecheck   # shared logic and the real Worker in Miniflare
pnpm dev:full                                      # Worker + dashboard on localhost:8787 (sign in at /auth/dev-login)
pnpm preview:ui                                    # dashboard with synthetic data
```

Native clients: `pnpm setup:android` (downloads Java, the Android SDK and an emulator into `.local` and accepts the SDK licenses), `pnpm test:android`, `pnpm build:android`, `pnpm test:macos`, `pnpm build:chrome`. See [TESTING.md](docs/TESTING.md) for what each check covers and how to test on devices safely.

| Directory | What it is |
|---|---|
| [apps/server](apps/server) | Cloudflare Worker: passkey accounts, OAuth MCP server, device sync, one SQLite Durable Object per account |
| [apps/web](apps/web) | React dashboard, setup and help pages |
| [apps/android](apps/android) | Kotlin app: Accessibility blocking, local schedules, pairing via Keystore |
| [apps/macos](apps/macos) | Swift menu-bar app, optional Network Extension website filter, Chrome native host |
| [apps/chrome](apps/chrome) | Chrome extension for website sections |
| [apps/ios](apps/ios) | Screen Time prototype, not usable yet |
| [packages/core](packages/core) | Scheduling, policy and rule matching shared by server, dashboard and extension |

[ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the design and its invariants, [CONTRIBUTING.md](CONTRIBUTING.md) how to send changes, and [RELEASING.md](docs/RELEASING.md) how releases are built and published.

## License

[GPL-3.0](LICENSE). The Android short-video detectors adapt code from [Curbox](https://github.com/nethical6/curbox); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
