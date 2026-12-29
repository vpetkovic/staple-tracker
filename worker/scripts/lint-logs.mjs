/**
 * The static half of the redaction guarantee.
 *
 * Redaction here is structural: `src/log.ts` exposes a closed record of primitives, so
 * a credential cannot be logged through it because there is no parameter it would fit
 * in. Only log.ts may send service events to the console
 * — one `console.error(err)` elsewhere and the guarantee is gone, silently.
 *
 * The dynamic half is test/redaction.test.ts, which spies on the real console during
 * real authenticated requests. This is the half that catches the console call added on
 * a Friday to a path no test happens to drive.
 *
 * Run: npm run lint:logs
 */
import { readdir, readFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
// The operator must be able to pipe the one-time enrollment secret. Exempt
// exactly one call in this one function. A second call still fails the check.
const PRINTER = /^function printSecret\(secret: string\) \{\s*console\.log\(secret\);\s*\}/m;
const offenders = [];
for (const path of await readdir(SRC, { recursive: true })) {
  const name = path.split(sep).join("/");
  if (!/\.[jt]s$/.test(name) || name === "log.ts") continue;
  let source = await readFile(join(SRC, path), "utf8");
  if (name === "operator/repos.ts") source = source.replace(PRINTER, match => match.replace("console", "allowed"));
  const code = source.replace(/\/\*[\s\S]*?\*\/|^[ \t]*\/\/.*$/gm, comment => comment.replace(/[^\n]/g, ""));
  for (const match of code.matchAll(/\bconsole\b/g)) {
    offenders.push(`src/${name}:${code.slice(0, match.index).split("\n").length}`);
  }
}

if (offenders.length > 0) {
  console.error("console.* is only permitted in src/log.ts and the operator secret printer.\n");
  for (const offender of offenders) console.error(`  ${offender}`);
  console.error(
    "\nRoute the message through log() instead, adding a field to LogFields if it needs one.",
  );
  process.exit(1);
}

console.log(`ok — only approved console calls`);
