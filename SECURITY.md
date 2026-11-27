# Security

## Reporting a vulnerability

Please report it privately through GitHub: **Security → Report a vulnerability** on this repository. Don't open a public issue, and don't include real credentials or personal data. You'll get an answer within a week. Bud is maintained by one person in their spare time, so a fix may take longer.

Bud has not had an independent security audit.

## Security model

Bud is a self-hosted personal tool. Each server has one owner, and optionally isolated accounts for others. The design goal is that a leaked secret or a compromised component can do as little as possible.

**Sign-in.** Passkeys (WebAuthn, via SimpleWebAuthn), with single-use challenges bound to a cookie, the exact origin and RP ID. The server stores only public keys. The first passkey comes from a one-time setup link: only its SHA-256 is stored, as a Worker secret, and the code travels in the URL fragment so it never reaches server logs. Sessions are HttpOnly, Secure, SameSite cookies that last 14 days. Every write checks Origin and a CSRF token. GitHub sign-in is optional, requests no repository scopes and discards the upstream token. The local `/auth/dev-login` route only works on a localhost origin.

**Assistants.** OAuth 2.1 with PKCE via Cloudflare's maintained provider, with one-hour access tokens, audience and scope checks, and grants you can revoke in the dashboard. Read, scheduling, management (`focus:manage`) and setup links (`devices:add`) are separate scopes, and existing grants never gain scopes silently. No assistant scope can pair or remove devices, delete the account or raise limits. Coaching is a prompt, not a security boundary.

**Devices.** Pairing codes are ten characters (about 49 bits), single-use and valid for ten minutes. Twenty wrong guesses per address in ten minutes are refused before any code is checked, so a refusal reveals nothing about which codes are valid. Device tokens are stored hashed on the server and in Android Keystore or macOS Keychain on the device. Apps accept only HTTPS servers and show the server's address before pairing, because any website can open a `bud://pair` link. Push messages are only hints: devices always fetch authenticated state and report what they installed.

**Enforcement.** Devices validate every schedule themselves: a one-year horizon, at most 1,000 pending intervals, protected essential and control apps, and monotonic revisions. A compromised or buggy server therefore cannot lock you out of your phone. Installed blocks start, end and resume locally.

**Data.** Requests are size-limited while streaming (64 KiB in general, 256 KiB for authenticated app catalogs). Account export contains no credential material. App names from devices are treated as untrusted text. The Chrome native host exposes schedule and status data, never tokens or a shell, and only to Bud's pinned extension ID. Downloads need a signed-in session or a ticket derived from an unexpired pairing code. Private asset paths, including encoded aliases, return 404.

**Out of scope.** The device's owner can always defeat Bud: revoke permissions, quit or uninstall the apps, change the clock. Bud is a focus tool, not device management. A compromised Cloudflare account compromises that Bud server.

## Dependencies

Run `pnpm audit --prod` to check the server's production dependencies. Unused SDK parts are removed rather than having their advisories suppressed.
