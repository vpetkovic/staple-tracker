/**
 * `staple catchup` — read-only catch-up briefing for stale, drifted, or paused work (core/catchup.ts).
 *
 *   catchup [<ref>] [--all] [--behind <n>] [--json]
 *
 * Read-only and zero-network: reads the workspace database and local git refs only.
 * Never fetches, rebases, closes pull requests, steals claims, or changes ticket status.
 */
import { parseArgs } from "node:util";
import { DEFAULT_BEHIND_THRESHOLD, catchupReport, catchupText } from "../core/catchup.js";
import { acknowledgeRenumbers } from "../core/identifier-moves.js";
import { hideDraftIdentifiers } from "../core/plan.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";

const HELP = `staple catchup [<ref>] [--all] [--behind <n>] [--json]
  Read-only catch-up briefing for stale, drifted, or paused work.
  Inspects linked pull requests (merged, closed without merging, failing checks),
  local git drift against the default branch, overlapping files between the default
  branch and the ticket's worklog or branch, silent claims, worklog standing,
  unresolved blockers, and open tickets that depend on this one (blocks).
  Read-only and zero-network: never fetches, rebases, or mutates tickets or PRs.

  <ref>         brief one ticket, or an epic/parent together with its open descendants
                (omit to scan the workspace for open tickets with catch-up signals)
  --all         in workspace mode, include open tickets with no signals too
  --behind <n>  commits behind the default branch to flag drift (default ${DEFAULT_BEHIND_THRESHOLD})
  --json        machine-readable JSON (same shape as MCP catch_up)`;

export function runCatchupCommand(rest: string[]): void {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      json: { type: "boolean" },
      all: { type: "boolean" },
      behind: { type: "string" },
      "ack-renumber": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [ref, ...extra] = positionals;
  if (values.help === true || ref === "help") return console.log(HELP);
  if (extra.length > 0) {
    throw new StapleError("validation", `staple catchup takes at most one ticket or epic ref; got ${[ref, ...extra].join(" ")}.`);
  }
  let behindThreshold: number | undefined;
  if (values.behind !== undefined) {
    if (!/^[1-9][0-9]*$/.test(values.behind.trim())) {
      throw new StapleError("validation", `--behind expects a positive integer; got "${values.behind}".`);
    }
    behindThreshold = Number(values.behind.trim());
  }
  if (values["ack-renumber"]) acknowledgeRenumbers();
  const { store } = resolveWorkspace({ db: values.db, ws: values.ws });
  try {
    const report = catchupReport(store, {
      ...(ref !== undefined ? { ref } : {}),
      ...(values.all ? { all: true } : {}),
      ...(behindThreshold !== undefined ? { behindThreshold } : {}),
    });
    if (values.json) return console.log(JSON.stringify(report, hideDraftIdentifiers));
    console.log(catchupText(report));
  } finally {
    if (store.db.isOpen) store.db.close();
  }
}
