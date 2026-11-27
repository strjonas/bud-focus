# Working on Bud (for coding agents)

- Setting Bud up for a user rather than changing it? Follow [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md), including its "For agents" section.
- Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before you change enforcement, authorization or sync, and keep its invariants.
- Run the checks in [docs/TESTING.md](docs/TESTING.md) for the parts you touched. `pnpm typecheck`, `pnpm test` and `pnpm test:runtime` must pass.
- The version lives in `package.json` (`version`, plus `build` for native build numbers), `packages/core/version.ts` and the Chrome manifest; `tests/version.test.ts` checks they agree. Building and publishing a release: [docs/RELEASING.md](docs/RELEASING.md).
- Test on devices only with disposable targets (`example.com`, the `testtarget` Android app) and short blocks that expire on their own. Never uninstall Bud, clear its data or force-stop it on someone's real device, and never select a physical phone implicitly with adb.
- Never print or commit secrets, tokens, pairing codes, setup links, signing keys or `wrangler.jsonc`.
- Keep docs short and true. Distinguish what is implemented, what was observed on a device and what is untested.
- If `CLAUDE.local.md` exists, it holds the maintainer's private notes. Follow it, and never copy its contents into tracked files.
