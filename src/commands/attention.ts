/**
 * `staple attention` — the work waiting on a person (core/attention.ts).
 *
 *   attention [--hub] [--json]
 *   attention dismiss <ref|run-id|key> [--json]
 *
 * The same rows the web view's Attention page and the `attention` MCP tool show: every
 * surface calls `attentionList`. Printed grouped by kind, a person's stage, gates and person-owned
 * blockers first, the longest waiting first within a kind; each row names its workspace, its age and
 * the one command that acts on it.
 */
import { parseArgs } from "node:util";
import { attentionKindLabel, attentionList, scopedAttention, attentionText, dismissAttention, hubAttentionSources, type AttentionList } from "../core/attention.js";
import { primeStanding } from "../core/coordination/standing.js";
import { hideDraftIdentifiers } from "../core/plan.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";

const HELP = `staple attention [--hub] [--json]
  The work waiting on a person, one row each: tickets that reached a person's stage of
  their flow, pending and resubmitted gates, versions of a flow an agent proposed, blockers
  whose owner is a person, tickets in review, pull requests with failing checks, open
  tickets whose pull request merged, tickets made ready because their blockers in other
  workspaces closed, stopped autopilot runs, live runs whose driver stopped, claims
  silent past queue.silentClaimMinutes, urgent and stale follow-ups, completed runs
  with parked follow-ups and sync conflicts. A person's stage, gates and person-owned
  blockers come first; within a kind the longest waiting comes first. A ready ticket is
  never listed just because it is in the pickup queue: the queue is the plan (staple queue).
  A silent claim is shown, never taken over from here.
  --hub   every workspace this machine's hub knows; each row names its workspace

staple attention dismiss <ref|run-id|key>
  Use the exact row key to dismiss a follow-up notice, a completed or stopped
  run notice or a cross-workspace unblock. A person's stage, a proposed
  version, a gate, a review, a blocker, a pull request row, a silent claim and a conflict
  leave the list when someone acts on them.`;

export async function runAttentionCommand(rest: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      json: { type: "boolean" },
      hub: { type: "boolean" },
      agent: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [sub, target] = positionals;
  if (values.help === true || sub === "help") return console.log(HELP);
  const out = (payload: unknown) => console.log(JSON.stringify(payload, hideDraftIdentifiers));

  if (sub === "dismiss") {
    if (!target?.trim()) throw new StapleError("validation", "staple attention dismiss needs a ticket, a run id or a row key.");
    const { store } = resolveWorkspace({ db: values.db, ws: values.ws });
    const actor = values.agent ?? process.env.STAPLE_AGENT ?? process.env.USER ?? "user";
    const row = dismissAttention(store, target, actor);
    if (values.json) return out({ dismissed: row });
    return console.log(`dismissed ${row.ref ?? row.runId ?? row.key} (${attentionKindLabel(row.kind).toLowerCase()})`);
  }
  if (sub !== undefined) throw new StapleError("validation", `Unknown attention subcommand "${sub}". Use: staple attention [--hub] | staple attention dismiss <ref>`);
  if (values.hub && (values.ws || values.db)) throw new StapleError("validation", "--hub reads every workspace; it does not combine with --ws or --db.");

  let list: AttentionList;
  if (values.hub) {
    const opened = new Map<string, WorkspaceStore>();
    try {
      const sources = hubAttentionSources((slug) => {
        const store = resolveWorkspace({ ws: slug }).store;
        opened.set(slug, store);
        return store;
      });
      await primeStanding([...opened.values()]);
      list = attentionList(sources);
    } finally {
      for (const store of opened.values()) if (store.db.isOpen) store.db.close();
    }
  } else {
    const { store } = resolveWorkspace({ db: values.db, ws: values.ws });
    const peers: WorkspaceStore[] = [];
    try {
      await primeStanding([store]);
      list = scopedAttention(store, slug => {
        const peer = resolveWorkspace({ ws: slug }).store;
        peers.push(peer);
        return peer;
      });
    } finally {
      for (const peer of peers) peer.db.close();
    }
  }
  if (values.json) return out(list);
  console.log(attentionText(list));
}
