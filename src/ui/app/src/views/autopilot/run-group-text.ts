/**
 * A grouped milestone run's words (DESIGN-SPEC §4.12, board 9-07): presentation only, over the
 * `/api/runs` `groups` payload. Every count, state and reason is the server's; this file arranges
 * them into the page's lines and builds the payloads its Defer, Proceed and Take it anyway send.
 *
 * Words: two tickets changing one file are an Overlap, never a conflict (conflict is a sync
 * conflict); an agent lets go of a ticket at its next handoff.
 */
import { milestoneDoing } from "@/lib/nav-status";
import { clockText, durationText, liveStateText, type LiveState, type RunTone } from "@/lib/run-text";
import type {
  GroupedOverlap,
  GroupedRun,
  GroupedTicketTaken,
  GroupedTiles,
  HeldBeforeTake,
  MilestoneRunGroup,
  OverlapDecisionInput,
  OverlapFileProvenance,
  RunEntry,
  SpeculativeContract,
} from "@/lib/types";
import { timeOfDay } from "./autopilot-text";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "a and b", "a, b and c". */
export function andList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The group's name: the milestone's title, else its identifier. */
export function groupTitle(group: Pick<MilestoneRunGroup, "milestone">): string {
  return group.milestone.title?.trim() || group.milestone.identifier || "Milestone";
}

/** "3 at work". */
export function atWorkText(n: number): string {
  return `${n} at work`;
}

/**
 * The group's state, by the reading the rail has (`milestoneDoing`): `Working · 3 at work` while any
 * run works, otherwise as a single run's item says it: what it waits on, `Paused` or `Stopping`.
 */
export function groupPill(group: Pick<MilestoneRunGroup, "state" | "runs" | "tiles">, live: readonly RunEntry[]): { text: string; tone: RunTone } {
  const { state, agents, text, tone } = milestoneDoing(group, live);
  return { text: state === "working" && agents > 0 ? `Working · ${atWorkText(agents)}` : text, tone };
}

/** The Running now item's line: `Milestone EXE-520 · exercises-api and fds · 3 runs`. */
export function groupListLine(group: Pick<MilestoneRunGroup, "milestone" | "workspaces" | "runs">): string {
  const ref = group.milestone.identifier ? `Milestone ${group.milestone.identifier}` : "Milestone";
  return [ref, andList(group.workspaces.map((ws) => ws.slug)), plural(group.runs.length, "run")].filter(Boolean).join(" · ");
}

/** `started by Vlad at 09:12`; without a person, `started at 09:12`. */
export function startedLine(group: Pick<MilestoneRunGroup, "startedBy" | "startedAt">, now: Date): string {
  return `started${group.startedBy ? ` by ${group.startedBy}` : ""} at ${clockText(group.startedAt, now)}`;
}

/** A workspace the group needs that this computer cannot read. */
export function absentNote(absent: Pick<MilestoneRunGroup["absentWorkspaces"][number], "slug">): string {
  return `${absent.slug ?? "A workspace"} is not on this computer — its work is not shown here and this run waits on it`;
}

/** The panel of runs, titled with the state the header has, in a single run's words (`nowEyebrow`). */
export const PANEL_WORD: Readonly<Record<LiveState, string>> = { working: "Working now", waiting: "Waiting", paused: "Paused", stopping: "Stopping" };

/** `Working now · 3 runs`, `Waiting · 1 run` (drawn in capitals). */
export function panelTitle(state: LiveState, n: number): string {
  return `${PANEL_WORD[state]} · ${plural(n, "run")}`;
}

/**
 * What a run with no ticket is doing: its own state while the page holds it (`entry`), and otherwise
 * what the milestone's answer says of it. One at work is between tickets.
 */
export function idleText(run: Pick<GroupedRun, "state">, entry: RunEntry | undefined): string {
  const picking = "Picking the next ticket";
  if (entry === undefined) return run.state === "paused" ? "Paused" : picking;
  const { state, text } = liveStateText(entry);
  return state === "working" ? picking : text;
}

/** A count of seconds, compact as every duration on the page: "40s", "12m", "2h 59m". */
export function secondsText(seconds: number): string {
  return durationText(new Date(0).toISOString(), new Date(Math.max(0, seconds) * 1000).toISOString());
}

/** The runs in stream order (the server's), streamless runs last, then by workspace. */
export function streamOrder(runs: readonly GroupedRun[]): GroupedRun[] {
  return runs.map((run, index) => ({ run, index })).sort((a, b) => Number(a.run.stream === null) - Number(b.run.stream === null) || a.index - b.index).map(({ run }) => run);
}

/** "against FDS-12 r2", the cue's title for a speculative ticket. */
export function speculativeTitle(contracts: readonly Pick<SpeculativeContract, "producerIdentifier" | "revisionLabel">[]): string {
  return `Speculative, against ${andList(contracts.map((c) => `${c.producerIdentifier}${c.revisionLabel ? ` ${c.revisionLabel}` : ""}`))}`;
}

// ---------------------------------------------------------------- the overlap panel

/** `Two runs are changing the same file`, or `Two runs are changing 3 files`. */
export function overlapHeading(files: readonly string[]): string {
  return files.length === 1 ? "Two runs are changing the same file" : `Two runs are changing ${files.length} files`;
}

const SOURCE_WORDS: Record<OverlapFileProvenance["source"], string> = { branch: "branch", worklog: "worklog", declared: "declared paths" };

/** One side's evidence for a file: `worklog, 10:42`, `branch vp/exe-532`, `declared paths`. */
export function provenanceText(file: Pick<OverlapFileProvenance, "source" | "branchName" | "at"> | undefined): string | null {
  if (!file) return null;
  if (file.source === "branch") return file.branchName ? `branch ${file.branchName}` : "branch";
  const at = file.at ? timeOfDay(file.at) : "";
  return at ? `${SOURCE_WORDS[file.source]}, ${at}` : SOURCE_WORDS[file.source];
}

/** The newest evidence time across both sides, else null. */
function foundAt(overlap: Pick<GroupedOverlap, "provenance">): string | null {
  const times = overlap.provenance.flatMap((row) => [row.issue.at, row.other.at]).filter((at): at is string => !!at);
  return times.sort().at(-1) ?? null;
}

const sideName = (side: GroupedOverlap["tickets"][number]) => side.agent ?? side.identifier;

/**
 * `Found at 10:42 from opus's worklog and codex's branch. The policy is warn, so both keep working.`
 * The provenance list is the issue side first, as `tickets` is.
 */
export function overlapProvenanceLine(overlap: Pick<GroupedOverlap, "provenance" | "tickets" | "policy">): string {
  const first = overlap.provenance[0];
  const at = foundAt(overlap);
  const [a, b] = overlap.tickets;
  const source = (file: OverlapFileProvenance | undefined) => (file ? SOURCE_WORDS[file.source] : "work");
  const found = first ? `Found${at ? ` at ${timeOfDay(at)}` : ""} from ${sideName(a)}'s ${source(first.issue)} and ${sideName(b)}'s ${source(first.other)}. ` : "";
  const policy = overlap.policy === "hold"
    ? "The policy is hold, so both keep working and no new ticket that changes these files is handed out."
    : "The policy is warn, so both keep working.";
  return `${found}${policy}`;
}

/** Each side's provenance line on its row, from the first shared file. */
export function sideProvenance(overlap: Pick<GroupedOverlap, "provenance">, side: 0 | 1): string | null {
  const first = overlap.provenance[0];
  return provenanceText(side === 0 ? first?.issue : first?.other);
}

export const DEFER_CAPTION = "Deferring asks the agent to release the ticket at its next handoff, and holds it until the other is done.";

/** The hold card's body: `EXE-533 would change a file that EXE-532 is changing, so no run took it.` */
export function heldBody(held: Pick<HeldBeforeTake, "candidate" | "liveClaim" | "files">): string {
  const what = held.files.length === 1 ? "a file" : "files";
  return `${held.candidate.identifier} would change ${what} that ${held.liveClaim.identifier} is changing, so no run took it.`;
}

/** `It is handed out when EXE-532 is done or released.` */
export function heldFoot(held: Pick<HeldBeforeTake, "liveClaim">): string {
  return `It is handed out when ${held.liveClaim.identifier} is done or released.`;
}

/** The candidate's note on its row: `released by opus`, else its branch. */
export function candidateNote(held: Pick<HeldBeforeTake, "candidate">): string | null {
  if (held.candidate.releasedBy) return `released by ${held.candidate.releasedBy}`;
  return held.candidate.branch ? `branch ${held.candidate.branch}` : null;
}

/** Defer one side of an overlap: recorded in that side's workspace, naming the other side. */
export function deferPayload(overlap: Pick<GroupedOverlap, "tickets" | "files">, side: 0 | 1): OverlapDecisionInput {
  const self = overlap.tickets[side];
  const other = overlap.tickets[side === 0 ? 1 : 0];
  return {
    ws: self.workspace,
    issueId: self.issueId,
    otherRepositoryId: other.repositoryId,
    otherIssueId: other.issueId,
    otherIdentifier: other.identifier,
    files: [...overlap.files],
    decision: "defer",
  };
}

/** Proceed anyway: the pair is recorded as a person's decision, from the first side. */
export function proceedPayload(overlap: Pick<GroupedOverlap, "tickets" | "files">): OverlapDecisionInput {
  return { ...deferPayload(overlap, 0), decision: "proceed" };
}

/**
 * Take it anyway, on a ticket the hold kept back: Proceed for the candidate against the live
 * claim, so a run can take it. Null when the live claim's workspace is not one the group names
 * (its repository is then unknown here).
 */
export function takeAnywayPayload(group: Pick<MilestoneRunGroup, "workspaces">, held: Pick<HeldBeforeTake, "candidate" | "liveClaim" | "files">): OverlapDecisionInput | null {
  const repositoryId = group.workspaces.find((ws) => ws.slug === held.liveClaim.workspace)?.repositoryId;
  if (!repositoryId) return null;
  return {
    ws: held.candidate.workspace,
    issueId: held.candidate.issueId,
    otherRepositoryId: repositoryId,
    otherIssueId: held.liveClaim.issueId,
    otherIdentifier: held.liveClaim.identifier,
    files: [...held.files],
    decision: "proceed",
  };
}

// ---------------------------------------------------------------- tiles and lists

export interface GroupTile {
  key: "done" | "atWork" | "ready" | "held" | "review" | "time";
  label: string;
  value: string;
  of?: string;
  note?: string;
}

/** The six tiles: Done, At work, Ready, Held by the graph, In review, Time. */
export function groupTiles(tiles: GroupedTiles): GroupTile[] {
  return [
    { key: "done", label: "Done", value: String(tiles.done), of: ` of ${tiles.openTotal + tiles.done}` },
    { key: "atWork", label: "At work", value: String(tiles.atWork) },
    { key: "ready", label: "Ready", value: String(tiles.ready) },
    { key: "held", label: "Held by the graph", value: String(tiles.heldByGraph) },
    { key: "review", label: "In review", value: String(tiles.inReview), ...(tiles.inReviewRefs.length ? { note: tiles.inReviewRefs.join(", ") } : {}) },
    {
      key: "time",
      label: "Time",
      value: secondsText(tiles.elapsedSeconds),
      ...(tiles.budgetSeconds !== null ? { of: ` of ${secondsText(tiles.budgetSeconds)}` } : {}),
    },
  ];
}

/** Every ticket the group's runs took, oldest first, numbered in that order. */
export function takenInOrder(taken: readonly GroupedTicketTaken[]): Array<GroupedTicketTaken & { seq: number }> {
  return [...taken]
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt) || a.identifier.localeCompare(b.identifier))
    .map((ticket, index) => ({ ...ticket, seq: index + 1 }));
}

const OUTCOME = { done: "Done", failed: "Failed", open: "In progress" } as const;

export function takenOutcome(ticket: Pick<GroupedTicketTaken, "outcome">): { key: keyof typeof OUTCOME; word: string } {
  const key = ticket.outcome ?? "open";
  return { key, word: OUTCOME[key] };
}

/** `Held by the graph · 4`. */
export function heldByGraphLabel(n: number): string {
  return `Held by the graph · ${n}`;
}
