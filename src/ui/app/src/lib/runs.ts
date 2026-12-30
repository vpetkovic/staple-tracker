/**
 * The page's autopilot runs: ONE read of `GET /api/runs` per fingerprint change, held at the
 * root (App.tsx) and handed down through this context, so the rail banner, the phone strip,
 * the row badges, the detail's notice and the history all read the same answer.
 *
 * It rides the existing poll and nothing else. Every run write emits an event (the fingerprint
 * moves), and a driver attaching or dying is in the fingerprint too (`driverFingerprint` in
 * server.ts), so the banner follows a run within one refresh with no timer of its own.
 *
 * `claimed` is the badge's join, done here once rather than per row: every ticket a LIVE run
 * took and has not recorded yet, keyed by workspace and issue id. A run that ended holds
 * nothing (core settles its open ticket), so its rows wear no badge.
 */
import { createContext, use, useCallback, useContext } from "react";
import { AuthError, getRun } from "./api";
import { isLiveRun } from "./run-text";
import { useSession } from "./session";
import type { MilestoneRunGroup, RunEntry } from "./types";
import { deepEqual, useResource } from "./useStaple";

type RunGroup = [RunEntry, ...RunEntry[]];

/** The narrow run slice that task rows need: live ticket claims and scope workers, without `now`/`loading`/`error`. */
export interface RunsMarks {
  claimed: ReadonlyMap<string, RunEntry>;
  scopes: ReadonlyMap<string, Readonly<RunGroup>>;
}

export const EMPTY_CLAIMED: ReadonlyMap<string, RunEntry> = new Map();
export const EMPTY_SCOPES: ReadonlyMap<string, Readonly<RunGroup>> = new Map();
export const EMPTY_RUNS_MARKS: RunsMarks = { claimed: EMPTY_CLAIMED, scopes: EMPTY_SCOPES };
export const EMPTY_AUTOPILOT_TREE: ReadonlyMap<string, { entry: RunEntry; refs: string[] }> = new Map();

/** How a row is on autopilot: its own ticket, the scope a run works, or a folded parent of a ticket. */
export type AutopilotMark =
  | { kind: "ticket"; entry: RunEntry }
  | { kind: "scope"; entry: RunEntry; workers: readonly RunEntry[] }
  | { kind: "inside"; entry: RunEntry; refs: readonly string[] };

export interface RunsState {
  /** Every run the page read, newest first. */
  entries: readonly RunEntry[];
  /** The live ones (active or paused), newest first. */
  live: readonly RunEntry[];
  /** `claimKey(workspace, issueId)` → the live run working that issue. */
  claimed: ReadonlyMap<string, RunEntry>;
  /** `claimKey(workspace, scopeIssueId)` → all live workers on that epic or milestone. */
  scopes: ReadonlyMap<string, Readonly<RunGroup>>;
  /**
   * The live runs working one milestone across workspaces, each read as one group (`/api/runs`
   * `groups`, DESIGN-SPEC §4.12). A run in a group is listed under the group, never on its own.
   */
  groups: readonly MilestoneRunGroup[];
  /** Every run id some group holds: what the list and the rail leave out of their standalone items. */
  groupedRunIds: ReadonlySet<string>;
  /** Refetch everything now: after a Stop, so the banner does not wait for the poll. */
  refresh: () => void;
  /** The server's clock at the last read (`/api/runs` `now`); null before the first. */
  now: string | null;
  /** The first read is still out: nothing has answered yet. */
  loading: boolean;
  /** What the last read failed with; `entries` keeps what an earlier read answered. */
  error: Error | undefined;
}

export function claimKey(workspace: string, issueId: string): string {
  return `${workspace}/${issueId}`;
}

/** Keep the newest-first order. A queue has no shared initiative. Earlier workers belong to the same scope. */
export function groupRuns(entries: readonly RunEntry[]) {
  const groups: { key: string; workers: RunGroup }[] = [];
  const scopes = new Map<string, RunGroup>();
  for (const entry of entries) {
    const { scope } = entry.run;
    const key = "issueId" in scope ? claimKey(entry.workspace, scope.issueId) : null;
    const workers = key === null ? undefined : scopes.get(key);
    if (workers) {
      workers.push(entry);
    } else {
      const group: RunGroup = [entry];
      groups.push({ key: key ?? `run/${entry.workspace}/${entry.run.id}`, workers: group });
      if (key !== null) scopes.set(key, group);
    }
  }
  return { groups, scopes };
}

export function buildRunsState(
  entries: readonly RunEntry[],
  refresh: () => void = () => {},
  now: string | null = null,
  read: Pick<RunsState, "loading" | "error"> = { loading: false, error: undefined },
  groups: readonly MilestoneRunGroup[] = [],
): RunsState {
  const live = entries.filter((entry) => isLiveRun(entry.run));
  let claimed: ReadonlyMap<string, RunEntry> = EMPTY_CLAIMED;
  let scopes: ReadonlyMap<string, Readonly<RunGroup>> = EMPTY_SCOPES;
  if (live.length > 0) {
    const claimedMap = new Map<string, RunEntry>();
    for (const entry of live) {
      for (const ticket of entry.run.tickets) {
        if (ticket.outcome === null) claimedMap.set(claimKey(entry.workspace, ticket.issueId), entry);
      }
    }
    if (claimedMap.size > 0) claimed = claimedMap;
    const grouped = groupRuns(live);
    if (grouped.scopes.size > 0) scopes = grouped.scopes;
  }
  return { entries, live, claimed, scopes, groups, groupedRunIds: groupedRunIds(groups), refresh, now, loading: read.loading, error: read.error };
}

/** Every run id the groups hold. */
export function groupedRunIds(groups: readonly MilestoneRunGroup[]): Set<string> {
  return new Set(groups.flatMap((group) => group.runs.map((run) => run.runId)));
}

/** One live item of the run list: a milestone group, or a scope's runs as before. */
export type LiveRunItem =
  | { kind: "group"; key: string; group: MilestoneRunGroup }
  | { kind: "runs"; key: string; workers: readonly [RunEntry, ...RunEntry[]] };

/**
 * THE LIVE ITEMS, as the list's Running now shows them and the navigation counts them (`liveScopes`): each milestone
 * group once, newest first, then every live run no group holds, grouped by scope as before.
 * A run in a group never appears on its own as well.
 */
export function liveRunItems(live: readonly RunEntry[], groups: readonly MilestoneRunGroup[]): LiveRunItem[] {
  const grouped = groupedRunIds(groups);
  const standalone = groupRuns(live.filter((entry) => !grouped.has(entry.run.id))).groups;
  return [
    ...groups.map((group): LiveRunItem => ({ kind: "group", key: `group/${group.groupKey}`, group })),
    ...standalone.map(({ key, workers }): LiveRunItem => ({ kind: "runs", key, workers })),
  ];
}

/**
 * THE FOLD'S HALF: which rows have a live run's open ticket somewhere underneath, keyed like
 * `claimed`, with the refs being worked. Walks up from each claimed ticket over the parent
 * links of `rows` AS THE LIST HAS THEM, so a milestone the list nests its members under
 * (views/tree/milestone-placement.ts rewrites `parentId` on the list's copy) lights up for a
 * run working any member's descendant, exactly as the fold hides it. A cycle stops the walk.
 */
export function autopilotAncestors(
  rows: readonly { workspace: string; issue: { id: string; parentId: string | null } }[],
  claimed: ReadonlyMap<string, RunEntry>,
): ReadonlyMap<string, { entry: RunEntry; refs: string[] }> {
  if (claimed.size === 0) return EMPTY_AUTOPILOT_TREE;
  const out = new Map<string, { entry: RunEntry; refs: string[] }>();
  const parentOf = new Map<string, string | null>();
  for (const row of rows) parentOf.set(claimKey(row.workspace, row.issue.id), row.issue.parentId);
  for (const [key, entry] of claimed) {
    const slash = key.indexOf("/");
    const workspace = key.slice(0, slash);
    const ticket = entry.run.tickets.find((candidate) => candidate.outcome === null && claimKey(workspace, candidate.issueId) === key);
    const ref = ticket?.identifier ?? key.slice(slash + 1);
    const seen = new Set<string>([key]);
    let parent = parentOf.get(key) ?? null;
    while (parent !== null) {
      const up = claimKey(workspace, parent);
      if (seen.has(up)) break;
      seen.add(up);
      const mark = out.get(up);
      if (mark) {
        if (!mark.refs.includes(ref)) mark.refs.push(ref);
      } else out.set(up, { entry, refs: [ref] });
      parent = parentOf.get(up) ?? null;
    }
  }
  return out;
}

/** The list's fold map, provided by the task list (TreeView) over the rows it nests; empty elsewhere. */
export const AutopilotTreeContext = createContext<ReadonlyMap<string, { entry: RunEntry; refs: string[] }>>(EMPTY_AUTOPILOT_TREE);

/**
 * Dedicated context for row-level autopilot badges (`claimed` + `scopes` only).
 * Kept separate from `RunsContext` so a poll that refreshes `/api/runs` `now` without changing
 * live claims never wakes up memoized task rows. Null when not explicitly provided (e.g. unit
 * tests wrapping only `RunsContext`), in which case `useRunMarks()` falls back to `RunsContext`.
 */
export const RunsMarksContext = createContext<RunsMarks | null>(null);

function sameMapValues<V>(left: ReadonlyMap<string, V>, right: ReadonlyMap<string, V>): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, val] of left) {
    if (!right.has(key) || !deepEqual(val, right.get(key))) return false;
  }
  return true;
}

/** Preserve `prev` identity across polls when `claimed` and `scopes` are unchanged. */
export function reconcileRunsMarks(prev: RunsMarks, next: RunsMarks): RunsMarks {
  if (next.claimed.size === 0 && next.scopes.size === 0) return EMPTY_RUNS_MARKS;
  if (sameMapValues(prev.claimed, next.claimed) && sameMapValues(prev.scopes, next.scopes)) {
    return prev;
  }
  return { claimed: next.claimed, scopes: next.scopes };
}

/** Read only `claimed` and `scopes`, avoiding re-renders from `RunsContext` `now`/`loading`/`error` ticks. */
export function useRunMarks(): RunsMarks {
  const marks = useContext(RunsMarksContext);
  return marks ?? use(RunsContext);
}

/**
 * Is this row on autopilot, and how: its own open ticket first; then the scope a live run
 * works (shown folded or not, because that container IS what is on autopilot); then, only
 * while FOLDED, a parent hiding a ticket being worked. An expanded parent says nothing: the
 * child row under it carries the badge.
 */
export function useAutopilotMark(workspace: string, issueId: string, folded = false): AutopilotMark | null {
  const marks = useRunMarks();
  const tree = useContext(AutopilotTreeContext);
  const key = claimKey(workspace, issueId);
  const own = marks.claimed.get(key);
  if (own) return { kind: "ticket", entry: own };
  const scope = marks.scopes.get(key);
  if (scope) return { kind: "scope", entry: scope[0], workers: scope };
  const inside = folded ? tree.get(key) : undefined;
  return inside ? { kind: "inside", entry: inside.entry, refs: inside.refs } : null;
}

export const EMPTY_RUNS: RunsState = buildRunsState([]);

export const RunsContext = createContext<RunsState>(EMPTY_RUNS);

export function useRuns(): RunsState {
  return useContext(RunsContext);
}

/** The live run working this issue, or null. */
export function useRunClaim(workspace: string, issueId: string): RunEntry | null {
  return useRunMarks().claimed.get(claimKey(workspace, issueId)) ?? null;
}

/**
 * The run the Autopilot page shows when its address names none (a wide page's second pane):
 * the newest live run, else the newest run. Shown, never written to the address: the address
 * says what the reader chose, and the reader chose the page.
 */
export function defaultRun(entries: readonly RunEntry[]): RunEntry | null {
  return entries.find((entry) => isLiveRun(entry.run)) ?? entries[0] ?? null;
}

export interface RunRead {
  /** The run, or null: no id, still loading, or not found (`error` says which). */
  entry: RunEntry | null;
  error: Error | undefined;
  loading: boolean;
}

/**
 * ONE RUN BY ID, for `?view=autopilot&run=`. The page's own read when it lists the run, so a
 * listed run follows the poll with every other surface; otherwise `/api/run`, which serves
 * an ended run past the list's limit and, on a hub, finds the workspace that holds it (a
 * link carries only the id). That read follows the poll too. An unknown id is a 404 in
 * `error`. What a previous id loaded is never answered for the next.
 */
export function useRunEntry(runId: string | null, onAuthError: (error: AuthError) => void): RunRead {
  const { entries } = useRuns();
  const { version } = useSession();
  const listed = runId === null ? null : (entries.find((entry) => entry.run.id === runId) ?? null);
  const fetch = runId !== null && listed === null;
  // Each answer names the id it answers, the refusal included, so a link followed after a
  // not-found one is not told the first was not found while its own read is under way.
  const load = useCallback(
    (): Promise<RunAnswer | null> =>
      fetch && runId !== null
        ? getRun({ id: runId }).then(
            (entry): RunAnswer => ({ id: runId, entry, error: undefined }),
            (error: unknown): RunAnswer => {
              if (error instanceof AuthError) throw error;
              return { id: runId, entry: null, error: error instanceof Error ? error : new Error(String(error)) };
            },
          )
        : Promise.resolve(null),
    [fetch, runId],
  );
  const fetched = useResource(load, [fetch, runId, version], onAuthError);
  if (runId === null) return { entry: null, error: undefined, loading: false };
  if (listed) return { entry: listed, error: undefined, loading: false };
  return runAnswerFor(runId, fetched.data ?? null);
}

interface RunAnswer {
  id: string;
  entry: RunEntry | null;
  error: Error | undefined;
}

/** What the read says about `runId`: its answer when it is the one for this id, else still loading. */
export function runAnswerFor(runId: string, answer: RunAnswer | null): RunRead {
  if (answer === null || answer.id !== runId) return { entry: null, error: undefined, loading: true };
  return { entry: answer.entry, error: answer.error, loading: false };
}

/**
 * The identifier a run's ticket has NOW, from the one the run recorded when it took it: a
 * renumber from another device moves it, and the old number may name another issue since.
 * Joined through the ticket's issueId and the entry's `issues`; the recorded one when the
 * issue is gone (the detail then says so).
 */
export function currentRef(entry: Pick<RunEntry, "run" | "issues">, recorded: string): string {
  const ticket = entry.run.tickets.find((candidate) => candidate.identifier === recorded);
  return (ticket && entry.issues.find((issue) => issue.issueId === ticket.issueId)?.identifier) ?? recorded;
}
