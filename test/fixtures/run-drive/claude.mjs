/**
 * A fake headless Claude Code session for a ticket on a flow: `node claude.mjs <mode> {ref} {brief_file}`.
 * Never an LLM. Its file name is the program its records are stamped with, and it has a session id
 * of its own, as each real one does. It does what the brief says: the stage the ticket is at, then
 * its outcome, then the next stage, until one asks for a new session, waits on a person or is the end.
 *
 *   pass     every stage passes
 *   changes  the first review sends the ticket back
 *   stay     exits at once, with the ticket as it was
 *   bounce   every review sends the ticket back
 *   retry    the first session checkpoints and dies; the ones after it pass
 *
 * The rest move .git/refs/heads/master to the merge the tests link, and wait for the driver to see it:
 *
 *   land          at the stage called Ship, once its gates are met, and records it as merged
 *   land-pass     the same, but records the stage as passed
 *   land-fail     the same, but records it as failed
 *   land-ungated  at Ship before its branch is recorded, then records both
 *   land-build    at Build, then goes on and records it as merged at Ship
 *   land-exit     at the first stage, and exits
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const [mode, ref] = process.argv.slice(2);
const env = { ...process.env, CLAUDE_CODE_SESSION_ID: randomUUID() };
const cliBundle = process.env.STAPLE_TEST_CLI_BUNDLE;
const cliArgs = cliBundle && existsSync(cliBundle)
  ? [cliBundle]
  : [join(root, "node_modules/tsx/dist/cli.mjs"), join(root, "src/cli.ts")];

function staple(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [...cliArgs, ...args, "--json"], { encoding: "utf8", env });
  if (status !== 0) {
    process.stderr.write(`${args.join(" ")}: ${stderr}`);
    process.exit(9);
  }
  return JSON.parse(stdout);
}

async function land() {
  writeFileSync(".git/refs/heads/master", `${"2".repeat(40)}\n`);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
}

for (let first = true; mode !== "stay"; first = false) {
  const { issue, stage, flow } = staple("show", ref);
  if (issue.checkoutAgent !== process.env.STAPLE_AGENT || (stage.newSession && !first)) break;
  if (mode === "land-exit" || (mode === "land-build" && stage.name === "Build")) await land();
  if (mode === "land-exit") break;
  const ships = mode.startsWith("land") && stage.name === "Ship";
  if (ships && mode === "land-ungated") await land();
  staple("checkpoint", ref, "--done", `Did ${stage.name}.`, "--next", "The next stage.", "--files", "none", ...(mode === "land-ungated" && !ships ? [] : ["--branch", "feat/export"]));
  if (mode === "retry" && !existsSync("retried")) {
    writeFileSync("retried", "");
    process.exit(1);
  }
  if (ships && ["land", "land-pass", "land-fail"].includes(mode)) await land();
  const back = stage.kind === "review" && (mode === "bounce" || (mode === "changes" && flow.round === 1));
  const outcome = back ? "changes" : ships ? { "land-pass": "pass", "land-fail": "fail" }[mode] ?? "merged" : stage.outcomes[0].outcome;
  if (stage.kind === "review") {
    staple("flow", "review", ref, "--verdict", outcome, "--reviewer", stage.reviewers[0].id, "--findings", "0");
  }
  staple("flow", "record", ref, outcome);
  if (mode === "land-fail" && ships) break;
}
