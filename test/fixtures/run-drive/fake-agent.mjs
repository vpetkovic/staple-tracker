/**
 * A fake headless agent for `staple run drive` tests: `--agent custom --command
 * "node fake-agent.mjs <mode> {ref} {brief_file}"`. Never an LLM.
 *
 *   review      write <ref>.txt, record its review, move the ticket to in_review
 *   recorded    the same, with the review recorded by `staple flow review` in place of a comment
 *   done        the same, then close the ticket
 *   unreviewed  write <ref>.txt and move the ticket to in_review with NO review comment
 *   retracted   review it, then retract that review comment before handing the ticket on
 *   uncheckpointed  review it, then hand it on with NO worklog, under another name
 *   fail    exit 3
 *   idle    exit 0 and touch nothing (the ticket stays held)
 *   sleep   start a grandchild that sleeps, record both pids in <ref>.pids, never finish
 *   stubborn  the same, but both ignore SIGTERM (only KILL ends them)
 *   background  leave a sleeping grandchild behind (pids in <ref>.pids), then do `review`
 *   mainline    move .git/refs/heads/master by writing the file, then do `review`
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const [mode, ref, briefFile] = process.argv.slice(2);

console.log(
  JSON.stringify({
    mode,
    ref,
    briefExists: existsSync(briefFile),
    cwd: process.cwd(),
    env: { STAPLE_AGENT: process.env.STAPLE_AGENT, STAPLE_DB: process.env.STAPLE_DB, STAPLE_RUN: process.env.STAPLE_RUN, STAPLE_RUN_TICKET: process.env.STAPLE_RUN_TICKET, STAPLE_RUN_INSTRUCTIONS: process.env.STAPLE_RUN_INSTRUCTIONS, STAPLE_LABS: process.env.STAPLE_LABS },
  }),
);

const cliBundle = process.env.STAPLE_TEST_CLI_BUNDLE;
const cliArgs = cliBundle && existsSync(cliBundle)
  ? [cliBundle]
  : [join(root, "node_modules/tsx/dist/cli.mjs"), join(root, "src/cli.ts")];

const staple = (...args) =>
  spawnSync(process.execPath, [...cliArgs, ...args, "--json"], {
    encoding: "utf8",
  });

const sleeper = (ignoreTerm) =>
  spawn(process.execPath, ["-e", `${ignoreTerm ? "process.on('SIGTERM', () => {});" : ""} setTimeout(() => {}, 120000)`], { stdio: "ignore" });

if (mode === "background") {
  const child = sleeper(false);
  child.unref();
  writeFileSync(`${ref}.pids`, JSON.stringify({ session: process.pid, grandchild: child.pid }));
}
if (mode === "mainline" || mode === "mainline-sleep" || mode === "mainline-handed-on") {
  mkdirSync(".git/refs/heads", { recursive: true });
  writeFileSync(".git/refs/heads/master", "2222222222222222222222222222222222222222\n");
}
if (mode === "mainline-handed-on") {
  // Moves the main line AND hands its ticket on, then lingers: nothing holds it any more.
  staple("comment", ref, "review: done");
  staple("checkpoint", ref, "--done", "Moved master.", "--next", "none", "--files", "none");
  staple("status", ref, "in_review");
}

if (["review", "recorded", "done", "unreviewed", "uncheckpointed", "retracted", "background", "mainline"].includes(mode)) {
  writeFileSync(`${ref}.txt`, `${ref}\n`);
  if (mode !== "unreviewed") {
    const reviewed = mode === "recorded"
      ? staple("flow", "review", ref, "--verdict", "pass", "--reviewer", "skeptic", "--findings", "0")
      : staple("comment", ref, `review: reproduced ${ref}.txt; nothing found`);
    if (reviewed.status !== 0) process.stderr.write(reviewed.stderr);
    if (mode === "retracted") {
      const retracted = staple("comment", "retract", JSON.parse(reviewed.stdout).id, "--reason", "reviewed the wrong file");
      if (retracted.status !== 0) process.stderr.write(retracted.stderr);
    }
  }
  if (mode !== "uncheckpointed") {
    writeFileSync(`${ref}-worklog.md`, "## Done\n- Implemented and reviewed.\n## Next\n- Await review.\n## Files touched\n- Result file.\n");
    const checkpointed = staple("doc", ref, "worklog", "--put", `${ref}-worklog.md`);
    if (checkpointed.status !== 0) process.exit(checkpointed.status ?? 1);
  }
  // The CLI refuses the holder a handoff without a worklog. An uncheckpointed session that slips
  // past it (here by handing on under another name) is still failed by the driver as no_worklog.
  const verb = mode === "done" ? ["done", ref] : ["status", ref, "in_review", ...(mode === "uncheckpointed" ? ["--agent", "someone-else"] : [])];
  const moved = staple(...verb);
  process.stderr.write(moved.stderr);
  process.exit(moved.status ?? 1);
} else if (mode === "fail") {
  process.exit(3);
} else if (mode === "idle") {
  process.exit(0);
} else if (mode === "sleep" || mode === "stubborn" || mode === "mainline-sleep" || mode === "mainline-handed-on") {
  if (mode === "stubborn") process.on("SIGTERM", () => {});
  const child = sleeper(mode === "stubborn");
  writeFileSync(`${ref}.pids`, JSON.stringify({ session: process.pid, grandchild: child.pid }));
  setTimeout(() => {}, 120000);
} else {
  console.error(`unknown mode ${mode}`);
  process.exit(64);
}
