// A Mac installer an assistant with terminal access can run after the user
// agrees:  curl -fsSL <origin>/install/mac | sh -s -- <setup code>
// It downloads Bud with a ticket from the one-time code, checks the code
// signature, installs it and opens the pairing link. Bud itself asks the user
// to confirm the server before pairing. Nothing here needs administrator
// rights; system extension approval stays in System Settings.
export function installScript(origin: string) {
  return `#!/bin/sh
# Bud for Mac installer. Source: ${origin}/install/mac
set -eu
ORIGIN='${origin}'
CODE="\${1:-}"
say() { printf '%s\\n' "Bud: $*"; }
fail() { printf '%s\\n' "Bud: $*" >&2; exit 1; }
[ -n "$CODE" ] || fail "missing setup code. Ask your assistant to add this Mac to Bud for a new one."
[ "$(uname -s)" = Darwin ] || fail "this installer is for macOS."
[ "$(uname -m)" = arm64 ] || fail "Bud for Mac needs an Apple Silicon Mac."
major=$(sw_vers -productVersion | cut -d. -f1)
[ "$major" -ge 14 ] || fail "Bud for Mac needs macOS 14 or later."
case "$CODE" in *[!A-Za-z0-9\\ -]*) fail "the setup code looks wrong." ;; esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
say "getting a download ticket"
body=$(printf '{"code":"%s"}' "$CODE")
ticket=$(curl -fsS -X POST -H 'Content-Type: application/json' -d "$body" "$ORIGIN/device/download-ticket" \\
  | sed -nE 's/.*"ticket":"([A-Za-z0-9_-]+)".*/\\1/p') || true
[ -n "$ticket" ] || fail "this setup code expired or is wrong. Ask your assistant for a new one."
say "downloading"
if curl -fsSL -o "$tmp/Bud.zip" "$ORIGIN/get/macos-filter?ticket=$ticket"; then notarized=1
else curl -fsSL -o "$tmp/Bud.zip" "$ORIGIN/get/macos?ticket=$ticket" || fail "download failed."; notarized=0; fi
ditto -x -k "$tmp/Bud.zip" "$tmp/x"
app="$tmp/x/Bud.app"
[ -d "$app" ] || fail "the download did not contain Bud.app."
codesign --verify --deep --strict "$app" || fail "Bud's code signature is invalid; not installing."
if [ "$notarized" = 1 ]; then
  spctl --assess --type execute "$app" 2>/dev/null || fail "Bud is not notarized by Apple; not installing."
fi

# BUD_INSTALL_DIR and BUD_NO_OPEN exist for testing the installer itself.
dest="\${BUD_INSTALL_DIR:-/Applications}"
[ -w "$dest" ] || { dest="$HOME/Applications"; mkdir -p "$dest"; }
if [ -d "$dest/Bud.app" ]; then
  say "updating the existing Bud (pairing is kept)"
  osascript -e 'tell application "Bud" to quit' >/dev/null 2>&1 || true
  sleep 1
  rm -rf "$dest/Bud.app"
fi
ditto "$app" "$dest/Bud.app"
say "installed in $dest"
[ -z "\${BUD_NO_OPEN:-}" ] || exit 0
open "$dest/Bud.app"
sleep 2
open "bud://pair?server=$(printf %s "$ORIGIN" | sed 's/:/%3A/g; s#/#%2F#g')&code=$(printf %s "$CODE" | tr ' ' '-')"
say "Bud opened. Confirm the server name in Bud's window and click Pair."
`;
}

// /llms.txt: what an assistant needs when a user says "install Bud" or
// pastes this server's address. Plain text, no secrets.
export function agentGuide(origin: string, accounts: boolean) {
  return `# Bud

> Bud blocks distracting apps and websites on the user's Android phone and Apple Silicon Mac (all browsers on the Mac). The user's own AI assistant is the interface: it plans focus time, starts blocks, and decides about unblock requests like a good friend would. Free and open source: https://github.com/strjonas/bud-focus

## If the user asked you to install or set up Bud

1. Connect Bud to yourself as a remote MCP server (Streamable HTTP, OAuth): ${origin}/mcp
   - Claude: Customize → Connectors → Add → Add custom connector, name "Bud", paste the URL.
   - ChatGPT / Codex: Plugins → Add custom MCP server (older accounts: Settings → Apps → Create app, Developer mode), OAuth.
   - Claude Code: claude mcp add --transport http bud ${origin}/mcp
   - Grok, Gemini CLI and other MCP clients: add a remote HTTP MCP server with that URL.
   If you cannot change your own connector settings, give the user exactly that step and wait.
2. The user ${accounts ? "creates their Bud with one passkey tap (no email or password) or signs in" : "signs in to this private server"}, then approves. Ask them to allow scheduling, coaching and setup links.
3. Call get_focus_state. If no device is paired, ask which devices they use and call add_device for each one. Follow the steps it returns: a link they open on that device, or, on a Mac where you can run terminal commands and they agree, a one-line installer.
4. Ask what usually distracts them, save a small profile, and offer a short first block so they see it work.

## After setup

The server's MCP instructions explain coaching: an impulse to scroll gets a warm nudge, a real need gets a short exception for only what is needed. Keep replies short; the user should rarely need Bud's own screens.

## Facts

- Platforms: Android 9+ (app), macOS 14+ on Apple Silicon (app; optional system filter for every browser), Chrome on Mac (extension, for website sections such as instagram.com/reels). iPhone is not supported yet.
- Bud stores focus schedules, profiles, goals and device status on this server. Devices check URLs and apps locally; browsing history and screen content are not uploaded.
- Help: ${origin}/guide · Downloads and assistant setup: ${origin}/download
`;
}
