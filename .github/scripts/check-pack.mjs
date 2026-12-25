// Fails when `npm pack` would ship anything besides dist/, README, LICENSE and package.json,
// or leave out a file package.json points at (an entry point, its types, a CLI).
// Run it after a build.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const [{ files }] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json"], { encoding: "utf8" }),
);
const packed = files.map((file) => file.path);

const allowed = /^(dist\/|README\.md$|LICENSE$|package\.json$)/;
const stray = packed.filter((path) => !allowed.test(path));

const required = [
  manifest.main,
  manifest.types,
  ...Object.values(manifest.exports).flatMap((entry) => Object.values(entry)),
  ...Object.values(manifest.bin ?? {}),
].map((path) => path.replace(/^\.\//, ""));
const missing = [...new Set(required)].filter((path) => !packed.includes(path));

if (stray.length > 0) {
  console.error("Unexpected files in the package:", stray);
}
if (missing.length > 0) {
  console.error("Files missing from the package:", missing);
}
if (stray.length > 0 || missing.length > 0) {
  process.exit(1);
}
console.log(`${packed.length} files in the package, all expected.`);
