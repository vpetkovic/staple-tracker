/**
 * The Queue page's words and counts: what a row's state column says, why the pinned next row
 * is the one it is, and what a container entry rolls up to. Pure functions of the rows the
 * server sent (`/api/queue`); nothing here decides order or eligibility, it only words the
 * store's answer. `queue-words.test.ts` pins them.
 */
import type { SelectOption } from "@/components/ui/searchable-select";
import { formatAgo, isStaleClaim } from "@/lib/claim";
import type { EffectiveQueueRow, IssueKind, IssueRow, IssueStatus, QueueEntry, QueueRowCoordination, QueueView } from "@/lib/types";
import { blockersOf } from "./queue-model";
import { BUCKET_OF, type QueueBucket } from "../../../../../core/queue-summary";

export type Counts = Record<QueueBucket, number>;

const EMPTY_COUNTS: Readonly<Counts> = { done: 0, active: 0, ready: 0, waiting: 0 };

/**
 * This workspace's own rows: a milestone member another workspace holds is shown for context
 * (read-only, taken from that workspace's queue) and never counted here.
 */
export function ownRows(rows: readonly EffectiveQueueRow[]): EffectiveQueueRow[] {
  return rows.some((row) => row.foreign) ? rows.filter((row) => !row.foreign) : [...rows];
}

export function countsOf(rows: readonly EffectiveQueueRow[]): Counts {
  const counts: Counts = { ...EMPTY_COUNTS };
  for (const row of rows) if (!row.foreign) counts[BUCKET_OF[row.eligibility]] += 1;
  return counts;
}

/** The four buckets in the order the words read them. */
const WORD_ORDER: readonly QueueBucket[] = ["ready", "active", "waiting", "done"];

const WIDE_WORD: Readonly<Record<QueueBucket, string>> = {
  ready: "ready",
  active: "being worked on",
  waiting: "waiting",
  done: "done",
};

const NARROW_WORD: Readonly<Record<QueueBucket, string>> = {
  ready: "ready",
  active: "working",
  waiting: "waiting",
  done: "done",
};

/** The non-zero buckets as number and word, wide or narrow: "3 ready · 4 being worked on". */
export function countParts(counts: Counts, narrow = false): Array<{ bucket: QueueBucket; count: number; word: string }> {
  const words = narrow ? NARROW_WORD : WIDE_WORD;
  return WORD_ORDER.filter((bucket) => counts[bucket] > 0).map((bucket) => ({ bucket, count: counts[bucket], word: words[bucket] }));
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * A container entry's roll-up: "10 tasks · 2 ready · 4 being worked on". The waiting count is
 * said only when nothing is ready or active, where it is the whole story.
 */
export function rollUp(rows: readonly EffectiveQueueRow[], narrow = false): string {
  const own = ownRows(rows);
  const counts = countsOf(own);
  const parts = [plural(own.length, "task")];
  if (counts.ready > 0) parts.push(`${counts.ready} ready`);
  if (counts.active > 0) parts.push(`${counts.active} ${narrow ? "working" : "being worked on"}`);
  if (counts.ready === 0 && counts.active === 0 && counts.waiting > 0) parts.push(`${counts.waiting} waiting`);
  return parts.join(" · ");
}

// ---------- the state column ----------

/** The mark beside the words: a filled dot, a hollow dot, or an amber diamond (a person's move). */
export type StateTone = "ready" | "active" | "waiting" | "person" | "done";

/**
 * A coordination cue before the words (DESIGN-SPEC §4.11): `speculative` is neutral (the
 * fast-forward glyph), `overlap` is amber (the warning triangle), `behind` the hollow amber ring
 * of May be behind. Absent on a row with no coordination facts, which reads as it always did.
 */
export type StateCue = "speculative" | "overlap" | "behind";

/** One piece of a coordination phrase: plain text, a reference the reader can follow, or words in the warn tone. */
export type WordPart = string | { ref: string } | { warn: string };

export interface RowState {
  tone: StateTone;
  /** The words, whole: what a screen reader and the title attribute say. */
  words: string;
  /** The base words before any `tail` was appended, so the renderer never doubles `tail`. */
  baseWords?: string;
  /** A claim: who holds it, and its initials for the tile. */
  holder?: string;
  initials?: string;
  /** A claim gone quiet by the app's one rule (lib/claim.ts, the Tasks list's cue): "quiet 8d". */
  quiet?: string;
  /** Named blockers, each a link in the column. */
  blockers?: string[];
  /** A coordination cue drawn before the words. */
  cue?: StateCue;
  /** A coordination phrase that replaces the base words (`Held · overlaps EXE-532`). */
  parts?: WordPart[];
  /** A coordination phrase after the base words (` · speculative, against EXE-524 r1`). */
  tail?: WordPart[];
}

/** "dux-shell" → "DS", "fable" → "F". */
export function initials(name: string): string {
  const parts = name.split(/[-_ .@]/).filter(Boolean);
  return (parts.length > 0 ? parts : [name])
    .slice(0, 2)
    .map((part) => part[0]!)
    .join("")
    .toUpperCase();
}

function holderOf(row: EffectiveQueueRow): { holder: string | null; idle: number | null } {
  const detail = row.detail ?? {};
  const heldBy = row.claim?.heldBy ?? (typeof detail.heldBy === "string" ? detail.heldBy : null);
  const idle = row.claim?.idleSeconds ?? (typeof detail.idleSeconds === "number" ? detail.idleSeconds : null);
  return { holder: heldBy, idle };
}

/**
 * The store's sentence without the reference it opens with, and with a status id spoken as
 * words: "STA-9 is in_progress, which cannot be checked out." → "In progress, which cannot be
 * checked out."
 */
export function reasonWithoutRef(row: Pick<EffectiveQueueRow, "identifier" | "reason" | "status">): string {
  let text = (row.reason ?? "").trim();
  if (text.startsWith(row.identifier)) text = text.slice(row.identifier.length).trimStart();
  if (text.startsWith("is ")) text = text.slice(3);
  text = text.replace(row.status, row.status.replace(/_/g, " "));
  if (text.endsWith(".")) text = text.slice(0, -1);
  return text.length > 0 ? text[0]!.toUpperCase() + text.slice(1) : "Cannot be taken now";
}

/** What the state column says for one task row. One vocabulary for every row on the page. */
export function rowState(row: EffectiveQueueRow): RowState {
  const base = baseState(row);
  const coordination = row.detail?.coordination;
  const state = coordination ? withCoordination(row, base, coordination) : base;
  return isReviewRow(row) && row.eligibility !== "resolved" && !state.parts && !state.tail ? append(state, reviewParts(row)) : state;
}

/** A review ticket (§4.11): a task Staple filed to check a ticket against a source's new revision. */
export const isReviewRow = (row: Pick<EffectiveQueueRow, "originKind">) => row.originKind === "source_review";

/** How the change narrows to what the checked ticket watches, when the row carries it. */
function narrowedOf(row: EffectiveQueueRow): { matched: number; total: number } | null {
  if (row.review && typeof row.review.matched === "number" && typeof row.review.total === "number") {
    return { matched: row.review.matched, total: row.review.total };
  }
  const value = (row.detail as Record<string, unknown> | undefined)?.narrowed as { matched?: unknown; total?: unknown } | undefined;
  return value && typeof value.matched === "number" && typeof value.total === "number" ? { matched: value.matched, total: value.total } : null;
}

/** "a review", and with room "a review, 2 of 9 changed files match". */
function reviewParts(row: EffectiveQueueRow): WordPart[] {
  const narrowed = narrowedOf(row);
  return [narrowed ? `a review, ${narrowed.matched} of ${narrowed.total} changed files match` : "a review"];
}

function baseState(row: EffectiveQueueRow): RowState {
  switch (row.eligibility) {
    case "eligible":
      return { tone: "ready", words: "Ready" };
    case "claimed": {
      const { holder, idle } = holderOf(row);
      const name = holder ?? "an agent";
      // The app's stale-claim rule, applied to the detail's reading too when no live claim came.
      const quiet = idle !== null && isStaleClaim({ idleSeconds: idle }) ? `quiet ${formatAgo(idle)}` : undefined;
      return {
        tone: "active",
        words: `Working · ${name}${quiet ? ` · ${quiet}` : ""}`,
        holder: name,
        initials: holder ? initials(holder) : "?",
        quiet,
      };
    }
    case "resolved":
      return { tone: "done", words: "Done" };
    case "gated":
      return { tone: "person", words: "Needs your approval" };
    case "blocked": {
      const blockers = blockersOf(row);
      return blockers.length > 0
        ? { tone: "waiting", words: `Waiting on ${blockers.join(", ")}`, blockers }
        : { tone: "person", words: "Blocked on a person" };
    }
    case "unavailable":
      return row.status === "in_review" ? { tone: "person", words: "In review" } : { tone: "waiting", words: reasonWithoutRef(row) };
    case "assigned_to_other_member":
      // The store's sentence names the member: "STA-10 is assigned to marko, another member."
      return { tone: "waiting", words: row.reason?.trim() || "Another member's" };
  }
}

// ---------- coordination (Phase 3, DESIGN-SPEC §4.11 and C8) ----------

/** "1 file", "3 files". */
export function fileCount(count: number): string {
  return plural(count, "file");
}

/** The text of a phrase's parts, as the title and a screen reader say it. */
export function partsText(parts: readonly WordPart[]): string {
  return parts.map((part) => (typeof part === "string" ? part : "ref" in part ? part.ref : part.warn)).join("");
}

/** "speculative, against EXE-524 r1": the contracts a row is built against while their producers are not done. */
function speculativeParts(speculative: NonNullable<QueueRowCoordination["speculative"]>): WordPart[] {
  const parts: WordPart[] = ["speculative, against "];
  speculative.forEach((contract, i) => {
    if (i > 0) parts.push(" and ");
    parts.push({ ref: contract.producerIdentifier });
    if (contract.revisionLabel) parts.push(` ${contract.revisionLabel}`);
  });
  return parts;
}

/** "EXE-524, FDS-9" as links. */
function refList(refs: readonly string[]): WordPart[] {
  return refs.flatMap((ref, i) => (i > 0 ? [", ", { ref }] : [{ ref }]));
}

function phrase(base: RowState, parts: WordPart[], over: Partial<RowState> = {}): RowState {
  const { holder: _holder, initials: _initials, quiet: _quiet, blockers: _blockers, ...rest } = base;
  return { ...rest, ...over, parts, words: partsText(parts) };
}

function append(base: RowState, tail: WordPart[], cue?: StateCue): RowState {
  const with_ = [" · ", ...tail];
  return { ...base, ...(cue ? { cue } : {}), baseWords: base.baseWords ?? base.words, tail: with_, words: `${base.words}${partsText(with_)}` };
}

/**
 * A row's base words with what coordination knows about it, in the spec's precedence: a hold
 * names what holds it (a Defer, an overlap under `hold`, an agreement), a claim says its
 * agreement was revoked, else that it overlaps another live claim, else that it is speculative;
 * a ready row says it overlaps before it says speculative. May be behind is said last and only
 * when nothing else was. A row with none of these keeps its base words exactly.
 */
function withCoordination(row: EffectiveQueueRow, base: RowState, c: QueueRowCoordination): RowState {
  const overlap = c.overlap;
  if (c.deferred && row.eligibility !== "claimed") {
    return phrase(base, ["Held · deferred for ", { ref: c.deferred.otherIdentifier }], { tone: "waiting" });
  }
  if (overlap?.held && row.eligibility !== "claimed") {
    return phrase(base, ["Held · overlaps ", { ref: overlap.otherIdentifier }], { tone: "waiting", cue: "overlap" });
  }
  if (c.waitsOnAgreement?.length && row.eligibility !== "claimed" && !base.blockers) {
    return phrase(base, ["Waits on agreement · ", ...refList(c.waitsOnAgreement.map((hold) => hold.producerIdentifier))], { tone: "waiting" });
  }
  if (row.eligibility === "claimed") {
    if (c.agreementRevoked?.length) return append(base, [{ warn: "agreement revoked" }]);
    if (overlap) return append(base, ["overlaps ", { ref: overlap.otherIdentifier }], "overlap");
    if (c.speculative?.length) return append(base, speculativeParts(c.speculative), "speculative");
  }
  if (row.eligibility === "eligible") {
    if (overlap) return append(base, ["overlaps ", { ref: overlap.otherIdentifier }, ` on ${fileCount(overlap.files.length)}`], "overlap");
    if (c.speculative?.length) return append(base, speculativeParts(c.speculative), "speculative");
  }
  if (c.mayBeBehind) return append(base, [`may be behind, built at ${c.mayBeBehind.fromLabel}`], "behind");
  return base;
}

/**
 * What a row's Defer would defer it for: the other ticket of the overlap it is in. Null on a row
 * with no overlap, one already deferred, and another workspace's member (read-only here).
 */
export function deferFor(row: EffectiveQueueRow | undefined): string | null {
  const coordination = row?.detail?.coordination;
  if (!row || row.foreign || !coordination?.overlap || coordination.deferred) return null;
  return coordination.overlap.otherIdentifier;
}

/** The workspace's `queue.overlapPolicy`, as the strip's tag says it and its popover explains it (C8). */
export { OVERLAP_POLICY_TEXT } from "@/lib/overlap-policy";

/**
 * The caption above a milestone stream's rows. A stream of another workspace says where its
 * work is taken: "Backend · workspace fds · taken from the fds queue".
 */
export function streamCaption(name: string, workspace: string | null, foreign: boolean): string {
  if (!foreign) return name;
  const ws = workspace ?? "not on this computer";
  return workspace ? `${name} · workspace ${ws} · taken from the ${ws} queue` : `${name} · workspace ${ws}`;
}

// ---------- the pinned next row ----------

export interface Why {
  wide: string;
  narrow: string;
}

/**
 * Why the next pick is the one it is: first in the order, or its place and what is ahead of it
 * (`skipped`, resolved rows left out); or, for a pick from after the plan, that the plan has
 * nothing ready or there is no plan.
 */
export function whyNext(next: EffectiveQueueRow, skipped: readonly EffectiveQueueRow[], hasPlan: boolean): Why {
  const why = whyNextAlone(next, skipped, hasPlan);
  // A finding riding ahead of what it blocks says so: that is why it is here at all.
  if (!next.ridesWith) return why;
  return { wide: `${why.wide} · it blocks ${next.ridesWith}`, narrow: `${why.narrow} · blocks ${next.ridesWith}` };
}

function whyNextAlone(next: EffectiveQueueRow, skipped: readonly EffectiveQueueRow[], hasPlan: boolean): Why {
  if (next.unqueued && next.band === "follow_up") {
    const text = hasPlan
      ? "The plan has nothing ready, so agents take follow-ups next, most urgent first"
      : "No plan, so agents take follow-ups first, most urgent first";
    return { wide: text, narrow: hasPlan ? "Plan has nothing ready · follow-ups next" : "No plan · follow-ups first" };
  }
  if (next.unqueued) {
    const text = hasPlan
      ? "The plan has nothing ready, so agents take this from the open work"
      : "No plan, so agents take open work in list order";
    return { wide: text, narrow: text };
  }
  const ahead = skipped.filter((row) => row.eligibility !== "resolved" && !row.unqueued);
  // A review ticket says why it is safe to take: it checks a ticket, which stays as it is.
  if (isReviewRow(next)) {
    const at = ahead.length === 0 ? "First in the order" : `#${next.position} in the order`;
    return { wide: `${at} · a review`, narrow: `${at} · a review` };
  }
  if (ahead.length === 0) return { wide: "First in the order", narrow: "First in the order" };
  const counts = countsOf(ahead);
  const parts = [
    counts.active > 0 ? `${counts.active} being worked on` : "",
    counts.waiting > 0 ? `${counts.waiting} waiting` : "",
  ].filter(Boolean);
  const at = `#${next.position} in the order`;
  if (parts.length === 0) return { wide: at, narrow: at };
  return { wide: `${at} · ahead of it: ${parts.join(", ")}`, narrow: `${at} · ahead: ${parts.join(", ")}` };
}

/** "11 waiting · 4 being worked on. Agents asking for work get none." */
export function nothingPickable(effective: readonly EffectiveQueueRow[]): string {
  const counts = countsOf(effective.filter((row) => row.eligibility !== "resolved"));
  const parts = [
    counts.waiting > 0 ? `${counts.waiting} waiting` : "",
    counts.active > 0 ? `${counts.active} being worked on` : "",
  ].filter(Boolean);
  return `${parts.length > 0 ? `${parts.join(" · ")}. ` : ""}Agents asking for work get none.`;
}

/** Is there any open work at all, planned or not. */
export function hasOpenWork(effective: readonly EffectiveQueueRow[]): boolean {
  return effective.some((row) => row.eligibility !== "resolved");
}

// ---------- entries ----------

/**
 * An entry whose work the order already reached through an EARLIER entry: its own row, or the
 * rows inside it, came out of another entry's expansion. Null when the entry stands for itself.
 */
export function coveredBy(entry: QueueEntry, view: Pick<QueueView, "effective">): { position: number; via: string; identifier: string } | null {
  for (const row of view.effective) {
    if (row.unqueued || row.via === null || row.via === entry.identifier) continue;
    const inside = row.identifier === entry.identifier || row.epicPath.includes(entry.identifier) || row.milestonePath.includes(entry.identifier);
    if (inside) return { position: row.position, via: row.via, identifier: row.identifier };
  }
  return null;
}

export function coveredWords(covered: { position: number; via: string }): string {
  return `Already in the order at #${covered.position}, inside ${covered.via}`;
}

// ---------- what a container entry expands to ----------

export type ExpansionLine =
  | { kind: "caption"; identifier: string; title: string; issueKind: IssueKind }
  | { kind: "stream"; key: string; name: string; workspace: string | null; foreign: boolean }
  | { kind: "task"; row: EffectiveQueueRow };

/**
 * A container's rows in effective order, each preceded by a caption for every epic between the
 * entry and it that the row above did not already name. Effective order is kept, so the `#n`
 * column only ever counts up: a later row under an earlier epic repeats that epic's caption
 * rather than being pulled up beside its siblings.
 */
export function expansionLines(
  rows: readonly EffectiveQueueRow[],
  root: string,
  known: ReadonlyMap<string, IssueRow>,
): ExpansionLine[] {
  const lines: ExpansionLine[] = [];
  let previous: string[] = [];
  let stream: string | null = null;
  for (const row of streamed(rows)) {
    const key = streamId(row);
    if (key !== null && key !== stream) {
      lines.push({ kind: "stream", key, name: row.streamName ?? row.streamKey!, workspace: row.workspace ?? null, foreign: row.foreign === true });
      previous = [];
    }
    stream = key;
    if (!row.ridesWith) {
      const chain = chainBelow(row, root);
      let same = 0;
      while (same < chain.length && same < previous.length && chain[same] === previous[same]) same += 1;
      for (const identifier of chain.slice(same)) {
        const issue = known.get(identifier)?.issue;
        lines.push({ kind: "caption", identifier, title: issue?.title ?? "", issueKind: issue?.kind ?? "epic" });
      }
      previous = chain;
    }
    lines.push({ kind: "task", row });
  }
  return lines;
}

/** A stream as the page tells them apart: its key, and whose workspace's rows it holds. */
function streamId(row: EffectiveQueueRow): string | null {
  return row.streamKey ? `${row.foreign ? "f" : "l"}|${row.streamKey}|${row.workspace ?? ""}` : null;
}

/**
 * A milestone's rows grouped by the stream each runs in (DESIGN-SPEC §4.11), streams in the
 * order they first appear and effective order kept inside each. Rows with no stream stay where
 * they are; rows of a list that names no stream are returned as they came.
 */
function streamed(rows: readonly EffectiveQueueRow[]): readonly EffectiveQueueRow[] {
  if (!rows.some((row) => row.streamKey)) return rows;
  const groups = new Map<string, EffectiveQueueRow[]>();
  const order: Array<EffectiveQueueRow | string> = [];
  for (const row of rows) {
    const key = streamId(row);
    if (key === null) {
      order.push(row);
      continue;
    }
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)!.push(row);
  }
  return order.flatMap((item) => (typeof item === "string" ? groups.get(item)! : [item]));
}

/**
 * The containers between a root entry and a row, outermost first, as the wire names them. A
 * root the chain does not name (a queued task with open children) has nothing between it and
 * its rows: what the chain names then sits above the root, not below it.
 */
function chainBelow(row: EffectiveQueueRow, root: string): string[] {
  const chain = [...row.milestonePath, ...row.epicPath];
  const at = chain.lastIndexOf(root);
  return at === -1 ? [] : chain.slice(at + 1);
}

// ---------- paging ----------

export const EXPANSION_PAGE = 5;
export const BAND_PAGE = 10;

/** The rows a paged list shows: the first `page`, or every row once shown whole. */
export function paged<T>(rows: readonly T[], page: number, whole: boolean): T[] {
  return whole ? [...rows] : rows.slice(0, page);
}

// ---------- the band ----------

export function bandWords(count: number, hasPlan: boolean, afterFollowUps = false): { title: string; count: string; rest: string } {
  const runsOut = hasPlan ? (afterFollowUps ? " once the plan and follow-ups run out" : " once the plan runs out") : afterFollowUps ? " once follow-ups run out" : "";
  return {
    title: hasPlan ? "After the plan" : "Open work",
    count: plural(count, "open task"),
    rest: `agents take ${count === 1 ? "it" : "these"} in list order${runsOut}`,
  };
}

/** The follow-up band's heading: findings from other work, taken after the plan, most urgent first. */
export function followUpWords(count: number, hasPlan: boolean, riderCount = 0): { title: string; count: string; rest: string } {
  const followUps = Math.max(0, count - riderCount);
  const label =
    riderCount === 0
      ? plural(count, "follow-up")
      : followUps === 0
        ? plural(riderCount, "blocker")
        : `${plural(followUps, "follow-up")} · ${plural(riderCount, "blocker")}`;
  return {
    title: "Follow-ups",
    count: label,
    rest: `found in other work · agents take ${count === 1 ? "it" : "these"}${hasPlan ? " after the plan" : " first"}, most urgent first`,
  };
}

// ---------- Add to queue ----------

/**
 * What Add to queue offers: the section's candidates without finished work, which the store
 * never queues. An option with no status is kept: nothing says it is finished.
 */
export function addableOptions(options: readonly SelectOption[], isResolved: (status: IssueStatus) => boolean): SelectOption[] {
  return options.filter((option) => !option.status || !isResolved(option.status));
}

// ---------- the move announcement ----------

export function moveAnnouncement(identifier: string, index: number, total: number): string {
  return `${identifier} is now ${index + 1} of ${total}`;
}
