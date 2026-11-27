// One command from a fresh clone to a running Bud server on your own free
// Cloudflare account:  pnpm self-host [--name bud] [--account-id <id>]
//
// 1. signs in to Cloudflare (browser) if needed
// 2. creates or reuses the KV namespace Bud's OAuth state lives in
// 3. writes the gitignored wrangler.jsonc for your instance
// 4. builds the dashboard and deploys to https://<name>.<you>.workers.dev
// 5. opens a one-time page where you create your passkey
//
// Running it again redeploys the existing instance (use it for updates);
// --new-passkey also makes a fresh setup link, e.g. after losing every passkey. Everything stays on Cloudflare's free plan; nothing here enables
// billing. Device apps come prebuilt from the GitHub release of this version.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const config = "wrangler.jsonc";
const wrangler = process.env.BUD_WRANGLER || "wrangler"; // tests use a fake
const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf("--" + name);
  return i >= 0 ? args[i + 1] : undefined;
};
const say = (text) => console.log("\n→ " + text);
function fail(text) {
  console.error("\nBud setup stopped: " + text);
  process.exit(1);
}
// Runs a command, shows its output, and returns stdout for parsing.
function run(command, list, { quiet = false, allowFail = false, env } = {}) {
  const viaPnpm = command === "wrangler" && wrangler === "wrangler";
  const result = spawnSync(
    viaPnpm ? "pnpm" : command === "wrangler" ? wrangler : command,
    viaPnpm ? ["exec", "wrangler", ...list] : list,
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, ...env },
      stdio: ["inherit", "pipe", "pipe"],
    },
  );
  if (!quiet) {
    process.stdout.write(result.stdout || "");
    process.stderr.write(result.stderr || "");
  }
  if (result.status !== 0 && !allowFail)
    fail(`\`${command} ${list.join(" ")}\` did not finish.`);
  return { ok: result.status === 0, out: (result.stdout || "") + (result.stderr || "") };
}
function interactive(command, list) {
  const viaPnpm = command === "wrangler" && wrangler === "wrangler";
  const result = spawnSync(
    viaPnpm ? "pnpm" : command === "wrangler" ? wrangler : command,
    viaPnpm ? ["exec", "wrangler", ...list] : list,
    { cwd: root, stdio: "inherit" },
  );
  return result.status === 0;
}
const readConfig = () =>
  JSON.parse(
    readFileSync(resolve(root, config), "utf8").replace(/^\s*\/\/.*$/gm, ""),
  );

const name = option("name") || "bud";
if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name))
  fail("--name may use lowercase letters, digits and inner hyphens.");

// 1. Cloudflare account.
say("Checking your Cloudflare sign-in");
let who = run("wrangler", ["whoami", "--json"], { quiet: true, allowFail: true });
if (!who.ok) {
  say("Sign in to Cloudflare in the browser window that opens (a free account is enough)");
  if (!interactive("wrangler", ["login"])) fail("Cloudflare sign-in did not finish.");
  who = run("wrangler", ["whoami", "--json"], { quiet: true });
}
let accounts = [];
try {
  accounts = JSON.parse(who.out.slice(who.out.indexOf("{"))).accounts || [];
} catch {
  fail("could not read your Cloudflare accounts from `wrangler whoami --json`.");
}
const wanted = option("account-id");
const account = wanted
  ? accounts.find((a) => a.id === wanted)
  : accounts.length === 1
    ? accounts[0]
    : undefined;
if (!account)
  fail(
    accounts.length
      ? "you have several Cloudflare accounts. Choose one with --account-id:\n" +
          accounts.map((a) => `  ${a.id}  ${a.name}`).join("\n")
      : "no Cloudflare account found for this sign-in.",
  );
const env = { CLOUDFLARE_ACCOUNT_ID: account.id };

// The workers.dev address, from Cloudflare's API with Wrangler's own token.
// The token stays in memory and is never printed.
async function workersDev() {
  const token = run("wrangler", ["auth", "token"], { quiet: true, env })
    .out.trim().split(/\s+/).at(-1);
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account.id}/workers/subdomain`,
    { headers: { Authorization: `Bearer ${token}` } },
  ).catch(() => undefined);
  const body = await response?.json().catch(() => undefined);
  return body?.success && body.result?.subdomain
    ? `https://${name}.${body.result.subdomain}.workers.dev`
    : undefined;
}

// 2 + 3. KV namespace and instance configuration.
const existing = existsSync(resolve(root, config));
if (existing) {
  say(`Using your existing ${config}`);
} else {
  const origin = option("origin") || (await workersDev());
  if (!origin)
    fail(
      "this Cloudflare account has no workers.dev subdomain yet. Open " +
        "https://dash.cloudflare.com → Workers & Pages once, pick a subdomain, " +
        "then run `pnpm self-host` again (or pass --origin for a custom domain).",
    );
  const title = `${name}-oauth`;
  say(`Creating storage for sign-ins (KV namespace "${title}")`);
  const list = run("wrangler", ["kv", "namespace", "list"], { quiet: true, env });
  let id;
  try {
    id = JSON.parse(list.out.slice(list.out.indexOf("["))).find(
      (n) => n.title === title,
    )?.id;
  } catch {}
  if (!id) {
    const created = run("wrangler", ["kv", "namespace", "create", title], { env });
    id = created.out.match(/\b[0-9a-f]{32}\b/)?.[0];
  }
  if (!id) fail("could not find the new KV namespace's ID in Wrangler's output.");
  run("node", [
    "scripts/configure-instance.mjs",
    "--name", name,
    "--account-id", account.id,
    "--kv-id", id,
    "--origin", origin,
    "--write",
  ]);
}
const origin = readConfig().vars?.PUBLIC_ORIGIN;

// 4. Build and deploy.
say("Building the dashboard");
run("pnpm", ["build:web"]);
say(`Deploying ${origin} (Cloudflare Workers, free plan)`);
if (!interactive("wrangler", ["deploy", "--config", config]))
  fail("the deploy did not finish. Fix the error above and run `pnpm self-host` again.");
const health = await fetch(origin + "/health")
  .then((r) => r.json())
  .catch(() => undefined);
if (health?.service !== "bud")
  console.warn(`  ${origin}/health did not answer yet; new workers.dev addresses can take a minute.`);

// 5. Owner passkey, on first setup or when asked.
if (existing && !args.includes("--new-passkey")) {
  console.log(`\nUpdated ${origin}. Your passkeys and devices are unchanged.`);
  process.exit(0);
}
say("Creating your one-time passkey setup link");
run("node", ["scripts/owner-setup-link.mjs", "--open"], { env });

console.log(`
Bud is running at ${origin}

Next:
  1. Create your passkey on the setup page. If no browser opened, open the
     link saved in .local/owner-setup-link.txt. It works once.
  2. Connect your assistant to ${origin}/mcp (remote MCP, OAuth). In Claude Code:
       claude mcp add --transport http bud ${origin}/mcp
  3. Tell it: "Set up Bud for me." It pairs your phone and Mac.
`);
