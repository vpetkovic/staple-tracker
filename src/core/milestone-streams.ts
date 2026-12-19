import { z } from "zod";
import { milestoneStreams } from "./cloud/coordination.js";
import { milestoneGroups, type StreamMember, type StreamRule } from "./milestone-references.js";
import { renumberedRanks } from "./milestones.js";
import { parseIdentifier } from "./ids.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError } from "./types.js";
import { foreignTicket } from "./workspace-tickets.js";

const text = z.string().trim().min(1);
const baseRevision = z.number().int().nonnegative().optional();
const edit = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), epic: text.optional(), workspace: text.optional(), name: text, baseRevision }).strict(),
  z.object({ action: z.literal("rm"), stream: text, baseRevision }).strict(),
  z.object({ action: z.literal("mv"), stream: text, at: z.number().int().positive().optional(),
    before: text.optional(), after: text.optional(), baseRevision }).strict(),
]);

export function parseStreamEdit(input: unknown) {
  const parsed = edit.safeParse(input);
  if (!parsed.success) throw new StapleError("validation", "Supply a stream name and target for add, a stream for rm, or a stream and a positive position for mv.");
  const request = parsed.data;
  if (request.action === "add" && !!request.epic === !!request.workspace) {
    throw new StapleError("validation", "Name exactly one epic or workspace for the stream.");
  }
  if (request.action === "mv" && [request.before, request.after, request.at].filter(v => v !== undefined).length !== 1) {
    throw new StapleError("validation", "Choose one position with --at, --before or --after.");
  }
  return request;
}

function epicTarget(store: WorkspaceStore, ref: string) {
  const prefix = parseIdentifier(ref.replace(/\+\d+$/, ""))?.prefix;
  if (prefix && prefix !== store.prefix) return foreignTicket(prefix, ref, "add");
  const repositoryId = readStoredRepositoryId(store.db);
  if (!repositoryId) throw new StapleError("validation", "Run staple init to give this workspace a repository identity.");
  const issue = store.writeTarget(ref);
  return { repositoryId, issueId: issue.id, identifier: issue.identifier, kind: issue.kind };
}

/** Edit portable definitions and their order. Display membership, current
 * ticket numbers and workspace slugs are resolved on the reading device. */
export function editedStreams(store: WorkspaceStore, owner: string, members: StreamMember[],
  request: ReturnType<typeof parseStreamEdit>, expectedEpic?: string) {
  const saved = milestoneStreams(store.db, owner);
  const { streams, ordered: display } = milestoneGroups(store, owner, members, saved);
  const byKey = new Map(saved.map(row => [row.key, row]));
  const ordered = display.map(({ workspace, members, ...rule }) => byKey.get(rule.key) ?? rule);
  const workspaces = new Map(display.filter(s => s.kind === "workspace").map(s => [s.key, s.workspace]));
  const select = (ref: string): StreamRule => {
    const key = ordered.find(s => s.key === ref);
    if (key) return key;
    const named = ordered.filter(s => s.name === ref);
    const matches = named.length ? named : ordered.filter(s => workspaces.get(s.key) === ref);
    if (matches.length > 1) throw new StapleError("conflict", "Several streams match. Use a key from milestone stream ls --json.");
    if (!matches[0]) throw new StapleError("not_found", `No stream matches "${ref}".`);
    return matches[0];
  };
  let rules = ordered;
  if (request.action === "add") {
    let rule: StreamRule;
    if (request.epic) {
      const epic = epicTarget(store, request.epic);
      if (expectedEpic && expectedEpic !== epic.issueId) throw new StapleError("conflict", "The epic changed. Choose it again.");
      if (epic.kind !== "epic") throw new StapleError("validation", `${epic.identifier} is not an epic.`);
      const prior = saved.find(s => s.repositoryId === epic.repositoryId && s.epicIssueId === epic.issueId);
      rule = { key: prior?.key ?? `epic:${epic.repositoryId}:${epic.issueId}`, kind: "epic", name: request.name,
        repositoryId: epic.repositoryId, epicIssueId: epic.issueId, epicIdentifier: epic.identifier, rank: 0 };
    } else {
      const workspace = ordered.find(s => s.kind === "workspace" && (s.key === request.workspace || workspaces.get(s.key) === request.workspace));
      if (!workspace) throw new StapleError("not_found", "Choose a workspace slug or key from milestone stream ls --json.");
      rule = { ...workspace, name: request.name };
    }
    if (byKey.get(rule.key)?.name === rule.name) return null;
    if (ordered.some(s => s.key !== rule.key && s.name === rule.name)) {
      throw new StapleError("conflict", "Another stream already uses that name.");
    }
    rules = rules.some(s => s.key === rule.key) ? rules.map(s => s.key === rule.key ? rule : s) : [...rules, rule];
    if (rule.kind === "epic" && !milestoneGroups(store, owner, members, rules).applicable.has(rule.key)) {
      throw new StapleError("validation", "First add the epic or one of its tickets to this milestone.");
    }
  } else {
    const target = select(request.stream);
    if (request.action === "rm") {
      if (!byKey.has(target.key)) throw new StapleError("validation", "A default workspace stream follows its tickets automatically.");
      rules = ordered.filter(s => s.key !== target.key);
    } else {
      const anchor = request.before ?? request.after;
      const neighbor = anchor ? select(anchor) : undefined;
      if (neighbor === target) throw new StapleError("validation", "A stream cannot move relative to itself.");
      rules = ordered.filter(s => s !== target);
      // Count the positions people see in ls, even with a dormant rule
      // between two visible groups. A named anchor may itself be dormant.
      const at = request.at && streams.filter(s => s.key !== target.key)[request.at - 1];
      const index = neighbor ? rules.indexOf(neighbor) + Number(!!request.after)
        : at ? rules.findIndex(s => s.key === at.key) : rules.length;
      rules.splice(index, 0, target);
      if (rules.every((s, i) => s === ordered[i])) return null;
    }
  }
  const ranks = renumberedRanks(rules.length);
  // Moving fixes the entire order. A name edit stores just that definition,
  // so untouched workspace defaults remain automatic.
  return rules.map((s, i) => ({ ...s, rank: ranks[i]! }))
    .filter(s => request.action === "mv" || byKey.has(s.key) || (request.action === "add" && s.name === request.name));
}
