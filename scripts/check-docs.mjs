// Keep canonical documentation nonempty, internally linked and executable.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
const root = resolve(import.meta.dirname, "..");
const files = [
  ...readdirSync(root).filter((x) => x.endsWith(".md")),
  ...readdirSync(resolve(root, "docs"), { recursive: true })
    .filter((x) => x.endsWith(".md"))
    .map((x) => "docs/" + x),
];
const scripts = JSON.parse(
  readFileSync(resolve(root, "package.json"), "utf8"),
).scripts;
const errors = [];
let links = 0;
const slug = (x) =>
  x
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/ /g, "-");
const headings = (text) =>
  [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((x) => slug(x[1]));
for (const file of files) {
  const text = readFileSync(resolve(root, file), "utf8");
  if (text.trim().length < 120 || !/^# /m.test(text))
    errors.push(`${file}: empty or incomplete document`);
  if (/\uFFFD|\x00|^(?:<<<<<<<|=======|>>>>>>>)/m.test(text))
    errors.push(`${file}: corruption or conflict marker`);
  for (const [, href] of text.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^(?:https?:|mailto:|app:|codex:)/.test(href)) continue;
    const [path, anchor] = href.split("#");
    const target = path
      ? resolve(dirname(resolve(root, file)), decodeURIComponent(path))
      : resolve(root, file);
    if (!existsSync(target)) {
      errors.push(`${file}: missing ${href}`);
      continue;
    }
    if (
      anchor &&
      target.endsWith(".md") &&
      !headings(readFileSync(target, "utf8")).includes(
        decodeURIComponent(anchor),
      )
    )
      errors.push(`${file}: missing anchor ${href}`);
    links++;
  }
  for (const [, command] of text.matchAll(/`pnpm (?:run )?([a-z][a-z\d:-]*)/g))
    if (
      !scripts[command] &&
      !["install", "add", "exec", "audit"].includes(command)
    )
      errors.push(`${file}: unknown pnpm command ${command}`);
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(
  `${files.length} documentation files and ${links} local links/anchors checked.`,
);
