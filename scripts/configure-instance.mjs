// Generate the gitignored Wrangler configuration for your own Bud instance.
// `pnpm self-host` runs this for you after creating the KV namespace.
// This command never authenticates, provisions resources or deploys anything.
// Dry-run is the default. Pass --write to create the validated configuration.
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const usage = `Create a private Bud instance configuration (no cloud changes).

node scripts/configure-instance.mjs \\
  --name bud-yourname --account-id <32-hex-account-id> \\
  --kv-id <32-hex-namespace-id> \\
  --origin https://bud-yourname.your-subdomain.workers.dev [--write]

The default is a dry run. Output: wrangler.jsonc (gitignored)
--output .local/<filename>.jsonc writes a separate config instead.
--force with --write explicitly replaces an existing local configuration.
Never pass credentials: account/namespace IDs are resource identifiers.
Wrangler, deploy and owner:setup read wrangler.jsonc by default.`;

function fail(message) {
  throw new Error(message);
}

function optionalStat(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

function run() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log(usage);
    return;
  }
  const values = {};
  const valueFlags = new Set([
    "name",
    "account-id",
    "kv-id",
    "origin",
    "output",
  ]);
  const booleanFlags = new Set(["write", "dry-run", "force"]);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].startsWith("--") ? args[i].slice(2) : "";
    if (!valueFlags.has(flag) && !booleanFlags.has(flag))
      fail("Unknown option. Use --help.");
    if (Object.hasOwn(values, flag))
      fail("Repeated option. Use each option once.");
    if (booleanFlags.has(flag)) values[flag] = true;
    else {
      const value = args[++i];
      if (!value || value.startsWith("--"))
        fail(`Missing value for --${flag}.`);
      values[flag] = value;
    }
  }
  if (values.write && values["dry-run"]) fail("Choose --write or --dry-run.");
  if (values.force && !values.write) fail("--force requires --write.");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(values.name || ""))
    fail(
      "--name must contain 1–63 lowercase letters, digits or internal hyphens.",
    );
  for (const flag of ["account-id", "kv-id"])
    if (!/^[a-fA-F0-9]{32}$/.test(values[flag] || ""))
      fail(`--${flag} must be a 32-character hexadecimal resource ID.`);
  let origin;
  try {
    const candidate = new URL(values.origin);
    if (
      candidate.protocol !== "https:" ||
      candidate.username ||
      candidate.password ||
      candidate.pathname !== "/" ||
      candidate.search ||
      candidate.hash ||
      !candidate.hostname ||
      /\s/.test(values.origin)
    )
      throw new Error();
    origin = candidate.origin;
  } catch {
    fail(
      "--origin must be an HTTPS origin without credentials, path, query or fragment.",
    );
  }
  // wrangler.jsonc or one direct child of .local, both gitignored: no
  // tracked file overwrite or symlink traversal.
  const output = values.output || "wrangler.jsonc";
  if (
    output !== "wrangler.jsonc" &&
    !/^\.local\/[a-zA-Z0-9][a-zA-Z0-9_.-]*\.jsonc$/.test(output)
  )
    fail("--output must be wrangler.jsonc or a direct .local/<filename>.jsonc path.");
  const local = resolve(root, ".local"),
    destination = resolve(root, output);
  const localStat = optionalStat(local),
    outputStat = optionalStat(destination);
  if (localStat && (!localStat.isDirectory() || localStat.isSymbolicLink()))
    fail(".local must be a real directory.");
  if (outputStat && (!outputStat.isFile() || outputStat.isSymbolicLink()))
    fail("Output must be a regular file.");
  if (outputStat && values.write && !values.force)
    fail(
      "Output already exists. Choose another filename or explicitly use --force with --write.",
    );
  // Git clones must keep configuration local. Source archives have no Git state.
  if (optionalStat(resolve(root, ".git"))) {
    try {
      execFileSync("git", ["check-ignore", "--quiet", output], {
        cwd: root,
        stdio: "ignore",
      });
    } catch {
      fail(
        "The output is not ignored by Git. Keep .local/ ignored before generating instance configuration.",
      );
    }
  }
  const config = JSON.parse(
    readFileSync(resolve(root, "config/wrangler.example.jsonc"), "utf8"),
  );
  config.name = values.name;
  config.account_id = values["account-id"].toLowerCase();
  config.kv_namespaces[0].id = values["kv-id"].toLowerCase();
  config.vars = { PUBLIC_ORIGIN: origin };
  const fromConfig = (path) =>
    relative(dirname(destination), resolve(root, path)).split(sep).join("/");
  config.$schema = fromConfig("node_modules/wrangler/config-schema.json");
  config.main = fromConfig("apps/server/index.ts");
  config.assets.directory = fromConfig("apps/web/dist");
  if (!values.write) {
    console.log(`Dry run passed for ${values.name} (${origin}).`);
    console.log(
      `Would create ${output}; pass --write to save it. No cloud resources changed.`,
    );
    return;
  }
  mkdirSync(local, { recursive: true, mode: 0o700 });
  writeFileSync(destination, JSON.stringify(config, null, 2) + "\n", {
    flag: values.force ? "w" : "wx",
    mode: 0o600,
  });
  console.log(
    `Created ${output} for ${values.name}. No cloud resources changed.`,
  );
  if (output !== "wrangler.jsonc")
    console.log(`Pass --config ${output} to Wrangler and owner:setup commands.`);
}

try {
  run();
} catch (error) {
  // Do not echo raw arguments or configuration; an accidentally pasted secret
  // should not become a second copy in the terminal transcript.
  console.error(error.message);
  process.exitCode = 1;
}
