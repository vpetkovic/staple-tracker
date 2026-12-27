/**
 * Testing a flow's draft against tickets that are finished: which to take, what is read of them, and the
 * last result. What the draft would have done with each is `flow-replay.ts`.
 *
 * - **It cannot write.** It reads through a connection of its own that SQLite opened read-only, in one
 *   snapshot, whatever the caller's connection may do.
 * - **It costs the same few statements** however many tickets it takes (`test/flow-replay.test.ts`), and
 *   takes at most {@link TESTED_MAX}.
 * - **The last results stay on this computer**, in a file beside its other machine state, and never sync:
 *   the publish dialog says what the last one found, and whether the draft has changed since.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../config/atomic.js";
import { stapleHome } from "../config/home.js";
import { openReadOnlyDb } from "./db.js";
import { floorGates } from "./flow-floor.js";
import { flowRecordsOf, flowVersions, readFlow, stageHistories, type FlowView } from "./flow-records.js";
import { replayTicket, untestable, type PastTicket, type Replay, type ReplayResult } from "./flow-replay.js";
import type { CheckFact, ReviewFact } from "./flows/gates.js";
import type { Flow } from "./flows/model.js";
import { stageRole } from "./flows/validate.js";
import { flowVersionId } from "./flows/version-id.js";
import { databaseFile } from "./run-attachment.js";
import { WorkspaceStore } from "./store.js";
import { branchesAt } from "./ticket-branch.js";
import { factsOf, onFlow, readableFlow, type FlowRow } from "./ticket-flow.js";
import { StapleError } from "./types.js";
import { standingSql, visibleSql } from "./visibility.js";

/** The most tickets one test takes. */
export const TESTED_MAX = 200;
const DEFAULT_SINCE = "30d";

export interface TestedTicket extends Replay {
  readonly ref: string;
  readonly title: string;
  readonly finishedAt: string | null;
  /** The version it was on; null where that is not known here. */
  readonly version: number | null;
}
export interface FlowTest {
  readonly flow: { readonly id: string; readonly name: string | null };
  /** The text that was tested. `versionId` is what it would be published as; `behind`, the version published since it was begun, which it has to take in first. */
  readonly draft: { readonly versionId: string; readonly revision: string; readonly savedAt: string; readonly behind: number | null };
  readonly testedAt: string;
  /** Finished on this flow `since` then, `days` back where it was asked for so, or the tickets that were named. */
  readonly scope: { readonly since: string | null; readonly days: number | null; readonly tickets: readonly string[] | null };
  /** More were finished in that time than one test takes: the newest are tested. */
  readonly capped: boolean;
  readonly counts: Readonly<Record<ReplayResult, number>>;
  /** Those the draft changes something for first, the newest first in each. */
  readonly tickets: readonly TestedTicket[];
}

/** Read through a connection that cannot write, in one snapshot. */
export function readingOnly<T>(store: WorkspaceStore, read: (store: WorkspaceStore) => T): T {
  const path = databaseFile(store.db);
  if (path === null) throw new StapleError("unavailable", "A test reads the workspace's own file, and this one has none.");
  const db = openReadOnlyDb(path);
  try {
    db.exec("BEGIN");
    const reading = new WorkspaceStore(db, store.slug, store.prefix);
    return reading.readScope(() => read(reading));
  } finally {
    db.close();
  }
}

const ORDER: readonly ReplayResult[] = ["different", "refused", "not_testable", "same"];
const countsOf = (tested: readonly Pick<TestedTicket, "result">[]): FlowTest["counts"] =>
  Object.fromEntries(ORDER.map((result) => [result, tested.filter((each) => each.result === result).length])) as FlowTest["counts"];

export interface TestScope {
  readonly tickets?: readonly string[];
  /** `30d`, or a date. */
  readonly since?: string;
}

export function testDraft(store: WorkspaceStore, flow: Pick<FlowView, "id" | "name" | "draft" | "headVersionId">, revision: string, { tickets, since }: TestScope): FlowTest {
  const title = flow.name ?? "This flow";
  if (!flow.draft) throw new StapleError("validation", `${title} has no draft to test.`, { flowId: flow.id });
  const { stored, savedAt, baseVersionId } = flow.draft;
  const draft = readableFlow(stored);
  if (!draft || draft.raw !== undefined) throw new StapleError("validation", `A newer Staple wrote the draft of ${title}. Update Staple to test it.`, { flowId: flow.id });
  if (tickets && since !== undefined) throw new StapleError("validation", "Name the tickets, or say since when. Not both.", { field: "since" });
  if (tickets && (tickets.length === 0 || tickets.length > TESTED_MAX)) throw new StapleError("validation", `Name between 1 and ${TESTED_MAX} tickets.`, { field: "tickets" });

  const behind = baseVersionId === flow.headVersionId ? null : flowVersions(store.db, flow.id).find(({ versionId }) => versionId === flow.headVersionId)?.number ?? null;
  const from = tickets ? null : startOf(since ?? DEFAULT_SINCE);
  const rows = tickets ? named(store, tickets) : finishedOn(store, flow.id, from!.at);
  const taken = rows.slice(0, TESTED_MAX);
  const tested = replayAll(store, flow.id, draft, taken);
  return {
    flow: { id: flow.id, name: flow.name }, draft: { versionId: flowVersionId(stored), revision, savedAt, behind }, testedAt: new Date().toISOString(),
    scope: { since: from?.at ?? null, days: from?.days ?? null, tickets: tickets ? taken.map(({ identifier }) => identifier) : null }, capped: rows.length > taken.length,
    counts: countsOf(tested),
    tickets: ORDER.flatMap((result) => tested.filter((each) => each.result === result)),
  };
}

// ------------------------------------------------------------------------ which tickets

interface PastRow extends FlowRow {
  readonly title: string;
  readonly completed_at: string | null;
  readonly cancelled_at: string | null;
  readonly flow_version_id: string | null;
  readonly flow_stage: string | null;
  readonly flow_state_version: number | null;
}
const finishedAt = (row: PastRow): string | null => row.completed_at ?? row.cancelled_at;

/** `30d` counts back from the start of today, so a day's tests take the same tickets. */
function startOf(since: string): { at: string; days: number | null } {
  const counted = /^(\d{1,5})d$/.exec(since.trim())?.[1];
  const days = counted === undefined ? null : Number(counted);
  const at = days === null ? Date.parse(since) : Date.parse(new Date().toISOString().slice(0, 10)) - days * 86_400_000;
  if (Number.isNaN(at)) throw new StapleError("validation", `"${since}" is not a date or a number of days, such as 2026-12-01 or 30d.`, { field: "since" });
  return { at: new Date(at).toISOString(), days };
}

/** One more than a test takes, which says that there are more. */
function finishedOn(store: WorkspaceStore, flowId: string, since: string): PastRow[] {
  const closed = store.getStatuses().map(({ id }) => id).filter((id) => store.isResolvedStatus(id));
  return store.stmt(`SELECT * FROM issues WHERE flow_id = ? AND ${visibleSql(store.db)} AND status IN (SELECT value FROM json_each(?)) AND COALESCE(completed_at, cancelled_at) >= ?
      ORDER BY COALESCE(completed_at, cancelled_at) DESC, id LIMIT ?`).all(flowId, JSON.stringify(closed), since, TESTED_MAX + 1) as unknown as PastRow[];
}

function named(store: WorkspaceStore, refs: readonly string[]): PastRow[] {
  const wanted = refs.map((ref) => ref.trim().toUpperCase());
  const held = new Map((store.stmt("SELECT * FROM issues WHERE identifier IN (SELECT value FROM json_each(?))").all(JSON.stringify(wanted)) as unknown as PastRow[]).map((row) => [row.identifier, row]));
  // One known by a number it has since given up is looked up by itself.
  const rows = wanted.map((ref) => held.get(ref) ?? (store.stmt("SELECT * FROM issues WHERE id = ?").get(store.getIssue(ref).id) as unknown as PastRow));
  const open = rows.filter(({ status }) => !store.isResolvedStatus(status)).map(({ identifier }) => identifier);
  if (open.length) throw new StapleError("validation", `Only a finished ticket can be tested. ${open.join(", ")} ${open.length === 1 ? "is" : "are"} not.`, { tickets: open });
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

// ------------------------------------------------------------------------ what is read of them

function byTicket<T extends { readonly issueId: string }>(rows: readonly T[]): Map<string, T[]> {
  const own = new Map<string, T[]>();
  for (const row of rows) own.set(row.issueId, [...(own.get(row.issueId) ?? []), row]);
  return own;
}

function replayAll(store: WorkspaceStore, flowId: string, draft: Flow, rows: readonly PastRow[]): TestedTicket[] {
  if (rows.length === 0) return [];
  const { db } = store;
  const ids = rows.map(({ id }) => id);
  const lines = byTicket(stageHistories(db, ids));
  const reviews = new Map<string, ReviewFact>();
  const checks = new Map<string, CheckFact>();
  for (const { id, type, actor, session, provider, data } of flowRecordsOf(db, ids)) {
    const stamp = { session, provider, sharedSession: data.sharedSession === true, process: data.process ?? null };
    if (type === "review") reviews.set(id, { id, reviewer: data.reviewer, verdict: data.verdict, ...stamp });
    else if (type === "evidence") checks.set(id, { id, actor, command: data.command, exitCode: data.exitCode });
  }
  // A review that was a comment says no more than who wrote it.
  const written = [...lines.values()].flat().flatMap(({ reviewIds }) => reviewIds ?? []).filter((id) => !reviews.has(id));
  for (const { id, author } of store.stmt("SELECT id, author FROM comments WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(written)) as Array<{ id: string; author: string }>) {
    reviews.set(id, { id, reviewer: author, verdict: null, session: null, sharedSession: false, process: null, provider: null });
  }
  const plans = byTicket(store.stmt(`SELECT issue_id AS issueId, created_at AS at, (trim(body, ' ' || char(9, 10, 13)) = '' OR NOT ${standingSql(db, "document_revisions")}) AS none FROM document_revisions
      WHERE key = 'plan' AND issue_id IN (SELECT value FROM json_each(?)) ORDER BY revision`).all(JSON.stringify(ids)) as Array<{ issueId: string; at: string; none: number }>);
  const branchAt = branchesAt(store, ids);
  const versions = new Map(flowVersions(db, flowId).map((version) => [version.versionId, { number: version.number, flow: readableFlow(version.stored) }]));
  const floors = new Map(draft.stages.map((stage) => [stage.id, floorGates(store, stage)]));

  const closedAt = (row: PastRow): PastTicket["closedAt"] => {
    const stage = versions.get(row.flow_version_id!)?.flow?.stages.find(({ id }) => id === row.flow_stage);
    return stage && stageRole(stage) === "exit" ? null : { id: row.flow_stage!, name: stage?.name ?? row.flow_stage! };
  };
  const past = (row: PastRow, own: PastTicket["lines"], joined: boolean): PastTicket => ({
    ref: row.identifier, now: factsOf(row), lines: own, joinedAt: joined ? own[0]!.toStage : null, closedAt: closedAt(row), reviews, checks,
    planAt: (at) => {
      const last = (plans.get(row.id) ?? []).filter((revision) => revision.at <= at).at(-1);
      return last && !last.none ? last.at : null;
    },
    branchAt: (at) => branchAt(row.id, at),
    stageName: ({ versionId }, id) => versions.get(versionId)?.flow?.stages.find((stage) => stage.id === id)?.name ?? id,
  });
  const replay = (row: PastRow): Replay => {
    const all = lines.get(row.id) ?? [];
    if (!row.flow_id) return untestable("It was finished with no flow on it, so no outcome was recorded for it.");
    if (!onFlow(store, row)) return untestable("It was voided, so nothing recorded of it is gone by.");
    if (row.flow_id !== flowId) return untestable("It was worked on another flow, whose stages are not this one's.");
    if (all.length === 0 || all.at(-1)!.stateVersion < row.flow_state_version!) return untestable("Not all of its history has synced to this computer.");
    // A person can have moved it here from no flow, or another: what came before is not of this one.
    const own = all.slice(Math.max(0, ...all.map(({ kind, detail }, index) => (kind === "move" && (detail?.from as { flowId?: string } | null | undefined)?.flowId !== flowId ? index : 0))));
    const joined = own[0]!.kind !== "enter";
    return replayTicket(draft, past(row, own, joined), (stage) => floors.get(stage.id) ?? []);
  };
  return rows.map((row) => ({ ref: row.identifier, title: row.title, finishedAt: finishedAt(row), version: versions.get(row.flow_version_id ?? "")?.number ?? null, ...replay(row) }));
}

// ------------------------------------------------------------------------ the last results

/** A result with the text it was of, to count what changed since. */
export interface LastTest {
  readonly test: FlowTest;
  readonly stored: string;
}
/** A person who undoes a change is back at the draft they tested before it. */
const KEPT = 5;

const lastTestsPath = (store: WorkspaceStore, flowId: string): string =>
  join(stapleHome(), "flow-tests", `${createHash("sha256").update(databaseFile(store.db) ?? "").digest("hex").slice(0, 16)}-${flowId}.json`);

/** The last tests of a flow's draft on this computer: one for each text it had, the newest first. */
export function lastTests(store: WorkspaceStore, flowId: string): LastTest[] {
  if (!readFlow(store.db, flowId)) return [];
  const all = keptTests(store, flowId);
  const refs = [...new Set(all.flatMap(({ test }) => test.tickets.map(({ ref }) => ref)))];
  const hidden = new Set((store.stmt(`SELECT identifier FROM issues WHERE identifier IN (SELECT value FROM json_each(?)) AND NOT ${visibleSql(store.db)}`).all(JSON.stringify(refs)) as Array<{ identifier: string }>).map(({ identifier }) => identifier));
  return hidden.size === 0 ? all : all.map((last) => ({ ...last, test: withoutTickets(last.test, hidden) }));
}

/** A result without the tickets voided since it was kept. */
function withoutTickets(test: FlowTest, hidden: ReadonlySet<string>): FlowTest {
  const tickets = test.tickets.filter(({ ref }) => !hidden.has(ref));
  return { ...test, tickets, counts: countsOf(tickets), scope: { ...test.scope, tickets: test.scope.tickets?.filter((ref) => !hidden.has(ref)) ?? null } };
}

function keptTests(store: WorkspaceStore, flowId: string): LastTest[] {
  try {
    const held = JSON.parse(readFileSync(lastTestsPath(store, flowId), "utf8")) as unknown;
    return Array.isArray(held) ? held.filter((each) => LAST_TEST.safeParse(each).success) as LastTest[] : [];
  } catch {
    // Not there yet, or not whole: there is nothing in it that testing again does not bring back.
    return [];
  }
}
/** What a reader of a kept result goes by. One another build wrote otherwise is as good as none. */
const LAST_TEST = z.object({
  stored: z.string(),
  test: z.object({
    flow: z.object({ id: z.string() }), draft: z.object({ versionId: z.string() }), testedAt: z.string(), capped: z.boolean(),
    scope: z.object({ since: z.string().nullable(), days: z.number().nullable(), tickets: z.array(z.string()).nullable() }),
    counts: z.object({ same: z.number(), different: z.number(), refused: z.number(), not_testable: z.number() }),
    tickets: z.array(z.object({ ref: z.string(), result: z.string(), path: z.array(z.unknown()), missing: z.array(z.unknown()), untested: z.array(z.unknown()), because: z.array(z.string()), currentValues: z.array(z.unknown()) })),
  }),
});

/** Whether one test took less than another: fewer of the days or of the tickets, or tickets by name and not all of them. */
function isNarrower({ scope: one }: FlowTest, { scope: other }: FlowTest): boolean {
  if (one.tickets && other.tickets) return one.tickets.length < other.tickets.length && one.tickets.every((ref) => other.tickets!.includes(ref));
  if (one.tickets || other.tickets) return one.tickets !== null;
  return one.days !== null && other.days !== null ? one.days < other.days : one.since! > other.since!;
}

/** Keep a result, unless a fuller one of the same text is kept. Where it cannot be written, the test is as good without. */
export function keepTest(store: WorkspaceStore, test: FlowTest, stored: string): void {
  const all = keptTests(store, test.flow.id);
  const before = all.find((each) => each.stored === stored);
  if (before && isNarrower(test, before.test)) return;
  try {
    writeFileAtomic(lastTestsPath(store, test.flow.id), JSON.stringify([{ test, stored }, ...all.filter((each) => each !== before)].slice(0, KEPT)));
  } catch (error) {
    console.error(`staple: could not keep the result of this test (${error instanceof Error ? error.message : String(error)}); publishing will not show it.`);
  }
}
