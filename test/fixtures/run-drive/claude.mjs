/**
 * A fake headless Claude Code session for a ticket on a flow: `node claude.mjs <mode> {ref} {brief_file}`.
 * Never an LLM. Its file name is the program its records are stamped with, and it has a session id
 * of its own, as each real one does. It does what the brief says: the stage the ticket is at, then
 * its outcome, then the next stage, until one asks for a new session, waits on a person or is the end.
 *
 *   pass     every stage passes
 *   changes  the first review sends the ticket back
 *   stay     exits at once, with the ticket as it was
 *   land     passes, and moves .git/refs/heads/master at the stage called Ship
 *   land-early  moves it at the first stage, and exits
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const [mode, ref] = process.argv.slice(2);
const env = { ...process.env, CLAUDE_CODE_SESSION_ID: randomUUID() };

function staple(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, "node_modules/tsx/dist/cli.mjs"), join(root, "src/cli.ts"), ...args, "--json"], { encoding: "utf8", env });
  if (status !== 0) {
    process.stderr.write(`${args.join(" ")}: ${stderr}`);
    process.exit(9);
  }
  return JSON.parse(stdout);
}

for (let first = true; mode !== "stay"; first = false) {
  const { issue, stage, flow } = staple("show", ref);
  if (issue.checkoutAgent !== process.env.STAPLE_AGENT || (stage.newSession && !first)) break;
  if (mode === "land-early" || (mode === "land" && stage.name === "Ship")) writeFileSync(".git/refs/heads/master", "2222222222222222222222222222222222222222\n");
  if (mode === "land-early") break;
  staple("checkpoint", ref, "--done", `Did ${stage.name}.`, "--next", "The next stage.", "--files", "none", "--branch", "feat/export");
  const outcome = mode === "changes" && stage.kind === "review" && flow.round === 1 ? "changes" : stage.outcomes[0].outcome;
  if (stage.kind === "review") {
    staple("flow", "review", ref, "--verdict", outcome, "--reviewer", stage.reviewers[0].id, "--findings", "0");
  }
  staple("flow", "record", ref, outcome);
}
