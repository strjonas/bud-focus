# Contributing

Thanks for helping. Bud is small on purpose, so the best contributions make it more reliable, easier to set up, or available on more devices, without adding settings.

## Before you start

- For anything larger than a fix, open an issue first, so we can agree on the approach before you spend the time.
- Read [ARCHITECTURE.md](docs/ARCHITECTURE.md) before you change enforcement, authorization or sync. Its invariants exist because each one was a real bug once.
- New device support is very welcome (iPhone, Windows, Linux, other Android browsers). It belongs in its own adapter under `apps/`, sharing rules through `packages/core` and the device API.

## Making a change

1. `pnpm install --frozen-lockfile`
2. Make a focused change and add a test that would have caught the bug.
3. Run the checks for what you touched ([TESTING.md](docs/TESTING.md)). Every pull request needs `pnpm typecheck`, `pnpm test` and `pnpm test:runtime` to pass.
4. If you changed user-visible behavior, update the README, the in-app help (`apps/web/public`) or [SELF_HOSTING.md](docs/SELF_HOSTING.md) to match.
5. In the pull request, say what you tested on real devices, if anything. "Unit tests only" is a fine answer. Just don't claim device behavior you didn't observe.

## Style

- TypeScript is formatted with Prettier; Kotlin and Swift follow the existing files.
- Comments explain why, not what.
- User-facing text is short and plain, and never shames the user.
- No analytics, no tracking, and no new third-party services in the default setup.

## License

By contributing, you agree that your contribution is licensed under [GPL-3.0](LICENSE).
