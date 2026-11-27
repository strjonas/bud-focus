// Creates a one-time owner setup link: the opened page registers a passkey for
// this Bud server. Only the code's SHA-256 is stored, as the Worker secret
// OWNER_SETUP_HASH. Running it again replaces an unused link; it also serves
// as recovery when every passkey is lost (it needs Cloudflare account access).
//
// Usage: node scripts/owner-setup-link.mjs [--config wrangler.jsonc] [--open]
// Without --open the link is written to .local/owner-setup-link.txt (mode 600),
// never printed, so an agent can run this without the code entering a chat.
import { createHash, randomBytes } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const config = args.includes("--config")
  ? args[args.indexOf("--config") + 1]
  : "wrangler.jsonc";
const text = readFileSync(config, "utf8").replace(/^\s*\/\/.*$/gm, "");
const origin = JSON.parse(text).vars?.PUBLIC_ORIGIN;
if (!/^https:\/\/[^/]+$/.test(origin || ""))
  throw new Error(`Set vars.PUBLIC_ORIGIN (https origin) in ${config} first.`);

const code = randomBytes(32).toString("base64url");
const digest = createHash("sha256").update(code).digest("base64url");
// BUD_WRANGLER lets tests substitute a fake Wrangler.
const wrangler = process.env.BUD_WRANGLER
  ? [process.env.BUD_WRANGLER]
  : ["pnpm", "exec", "wrangler"];
const put = spawnSync(
  wrangler[0],
  [...wrangler.slice(1), "secret", "put", "OWNER_SETUP_HASH", "--config", config],
  { input: digest, stdio: ["pipe", "inherit", "inherit"] },
);
if (put.status !== 0) throw new Error("Storing OWNER_SETUP_HASH failed.");

const link = `${origin}/#setup=${code}`;
mkdirSync(".local", { recursive: true });
writeFileSync(".local/owner-setup-link.txt", link + "\n", { mode: 0o600 });
const opener =
  { darwin: "open", win32: "explorer" }[process.platform] || "xdg-open";
let opened = false;
if (args.includes("--open") && !process.env.BUD_NO_OPEN)
  try {
    execFileSync(opener, [link], { stdio: "ignore" });
    opened = true;
  } catch {}
if (opened) {
  console.log("Opened the setup page in your browser. Create your passkey there.");
} else {
  console.log(
    "Setup link saved to .local/owner-setup-link.txt. Open it on the device that should hold your passkey; it works once.",
  );
}
