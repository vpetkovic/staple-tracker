/**
 * The merge behind the activity timeline — pure, so it can be tested without a DOM.
 *
 * Three sources, and they overlap:
 *
 *   comments    detail.comments        author + authorType + the full body
 *   events      GET /api/events?issue=  status changes, checkouts, blocker wakes, …
 *   revisions   GET /api/revisions      key + revision + change summary + author
 *
 * `comment_added` and `doc_updated` events are lossy duplicates of rows in the other
 * two sources — a 120-character preview instead of a body, no author on the revision —
 * so they are dropped in favour of the richer record. `doc_updated` is still used as a
 * *correlation* key: it is the only thing that knows who wrote a revision through an
 * actor rather than an author field, so its actor fills the gap when the revision row
 * has none.
 *
 * One document key is promoted and only one: a revision of `worklog` becomes a
 * `checkpoint` entry, because it answers a question no other row on this issue answers —
 * "could somebody else pick this up right now". Promoting a second key would be the
 * beginning of promoting all of them, at which point the timeline is a document log with
 * some comments lost in it.
 *
 * Everything else about an event is rendered from `describeEvent`, which fails soft: an
 * event kind this file has never heard of still gets a row, because a timeline that
 * silently drops what it does not recognise is worse than one that says
 * "some_new_event".
 *
 * The inputs are declared structurally rather than imported from lib/types.
 *
 * This module is pure and is unit-tested from test/, which compiles under the Node
 * tsconfig where the app's `@/*` alias does not exist. Naming only the fields the merge
 * reads keeps the module importable from both compilations, and makes it obvious at a
 * glance how little of a comment or an event this actually needs. IssueComment,
 * StapleEvent and DocumentRevision from lib/types all satisfy these.
 */
export interface TimelineComment {
  id: string;
  author: string;
  authorType: string;
  body: string;
  createdAt: string;
  /** Its retry key: a comment with one says who wrote it, a gate decision or a caller. */
  idempotencyKey?: string | null;
  /** Set on a retracted comment, shown only when the reader asks for them. */
  deletedAt?: string | null;
  retractedBy?: string | null;
  retractionReason?: string | null;
}

export interface TimelineEvent {
  seq: number;
  kind: string;
  actor: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
  /** The member whose device made it, in a shared workspace (server-stamped, never typed). */
  member?: { memberId: string; name: string; removed: boolean };
}

export interface TimelineRevision {
  key: string;
  revision: number;
  author: string | null;
  changeSummary: string | null;
  createdAt: string;
  /** This revision retracted the document; its summary is the reason. */
  retracted?: boolean;
}

export type TimelineKind = "comment" | "status" | "blocker" | "revision" | "checkpoint" | "lifecycle";

/**
 * The one document key that reads as a handoff rather than as an edit.
 *
 * Canonical definition lives in `src/core/types.ts` and is mirrored into
 * `src/ui/app/src/lib/{types,worklog}.ts`; this module cannot import any of them,
 * because it compiles under the Node tsconfig for `test/` where the `@/*` alias does
 * not exist. Hence a local literal — and hence `buildTimeline`'s optional `worklogKey`,
 * so a caller that CAN see the canonical constant passes it in and the duplication
 * stops mattering.
 */
const WORKLOG_KEY = "worklog";

export interface TimelineEntry {
  /** Stable across refetches, so React keys do not thrash. */
  id: string;
  kind: TimelineKind;
  at: string;
  /** Who did it, as best any source knows. */
  actor: string | null;
  /** One line, already phrased. */
  summary: string;
  /** Longer content, rendered as markdown (comment bodies only, today). */
  body?: string;
  /** Set on comment entries so the UI can distinguish a human from an agent. */
  authorType?: string;
  /** Set on comment entries: what a retraction names. */
  commentId?: string;
  /** True on a comment with a retry key. Without one, a gate decision may have written it. */
  keyed?: boolean;
  /** Set on a retracted comment: who took it out, when and why. */
  retraction?: { by: string | null; at: string; reason: string | null };
  /** Set on status entries so the rail can borrow --status-task-*. */
  status?: string;
  /** The status a status entry moved FROM, when the event recorded it. */
  from?: string;
  /** Set on revision and checkpoint entries, and on a document taken back: which document, at which revision. */
  document?: { key: string; revision: number };
  /** Distinguish e.g. checkout from release, both lifecycle events. */
  eventKind?: string;
  /** Join file events to the current attachment metadata without relying on a filename. */
  attachmentId?: string;
  /** Extra chips: blocker identifiers, document key + revision. */
  chips?: string[];
  /** The member behind an event entry, when the workspace has a member list here. */
  member?: { memberId: string; name: string; removed: boolean };
}

const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);

const asIdentifiers = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .map((item) =>
          typeof item === "string"
            ? item
            : asString((item as Record<string, unknown> | null)?.identifier),
        )
        .filter((item): item is string => item !== null)
    : [];

/**
 * A status id as words, for the one place this module has to name a status without the
 * workspace's configured labels: `in_progress` -> `In progress`. The UI swaps in the
 * configured label when it renders; the sentence here is what a test (and a fallback) reads.
 */
export function humanizeStatus(id: string): string {
  const words = id.replace(/_/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : id;
}

/** The events that narrate one document revision each: an ordinary write, or one that takes the document back. */
const WROTE_A_REVISION: ReadonlySet<string> = new Set(["doc_updated", "document_reverted", "document_retracted", "retraction_restored"]);

const retractedWords = (key: string, reason: string | null): string => `retracted ${key}${reason ? `: ${reason}` : ""}`;

/** An estimate in words: `8 hours`, `90 minutes`, `2½ hours` — the way it was typed, near enough. */
function estimateWords(seconds: number): string {
  if (seconds < 3600 || seconds % 1800 !== 0) {
    const minutes = Math.round(seconds / 60);
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  }
  const hours = seconds / 3600;
  const text = Number.isInteger(hours) ? String(hours) : `${Math.floor(hours)}½`;
  return `${text} ${hours === 1 ? "hour" : "hours"}`;
}

/**
 * One event -> one row's worth of prose, or null when the event is a lossy duplicate
 * of something a richer source already contributes.
 */
export function describeEvent(
  event: TimelineEvent,
  /** What the record is called: an unpromoted idea is captured, not created as a task. */
  noun: "task" | "idea" = "task",
): Pick<TimelineEntry, "kind" | "summary" | "status" | "from" | "chips" | "document"> | null {
  const payload = event.payload ?? {};
  switch (event.kind) {
    // Dropped: the comment thread and the revision list carry more than these do.
    case "comment_added":
    case "doc_updated":
      return null;

    case "status_changed": {
      const from = asString(payload.from);
      const to = asString(payload.to);
      // Plain words, not an arrow between two ids: the row says where the task went,
      // and the status it left is kept for the tooltip.
      return {
        kind: "status",
        status: to ?? undefined,
        from: from ?? undefined,
        summary: to ? `moved to ${humanizeStatus(to)}` : "changed the status",
      };
    }

    // Each names the status it left the record on; the void is what happened to it.
    case "issue_voided": {
      const reason = asString(payload.reason);
      return { kind: "lifecycle", summary: reason ? `voided it: ${reason}` : "voided it" };
    }
    case "idea_unscaffolded": {
      const reason = asString(payload.reason);
      return { kind: "lifecycle", summary: reason ? `undid its scaffold: ${reason}` : "undid its scaffold" };
    }

    case "issue_created":
      return { kind: "lifecycle", summary: noun === "idea" ? "captured this idea" : "created this task" };

    case "checkout":
      return { kind: "lifecycle", summary: "started working on it" };

    case "release":
      return { kind: "lifecycle", summary: "stopped working on it" };

    case "blockers_changed": {
      const blockers = asIdentifiers(payload.blockedBy);
      return {
        kind: "blocker",
        summary: blockers.length === 0 ? "no longer waits on anything" : "now waits on",
        chips: blockers,
      };
    }

    case "blockers_resolved": {
      const blockers = asIdentifiers(payload.blockers);
      return {
        kind: "blocker",
        summary: "everything it waited on is finished, so it is ready to pick up",
        chips: blockers,
      };
    }

    case "children_complete": {
      const children = asIdentifiers(payload.children);
      return {
        kind: "blocker",
        summary: "all sub-tasks are finished",
        chips: children,
      };
    }

    case "document_reverted":
    case "document_retracted":
    case "retraction_restored": {
      const key = asString(payload.key);
      const reason = asString(payload.reason);
      // One event for all that comes back: a void's names the status it left the record on.
      if (event.kind === "retraction_restored" && key === null && payload.to !== undefined) return { kind: "lifecycle", summary: "restored it after a void" };
      if (event.kind === "retraction_restored" && asString(payload.commentId)) return { kind: "lifecycle", summary: "restored a retracted comment" };
      if (key === null) return { kind: "lifecycle", summary: event.kind === "retraction_restored" ? "restored what was retracted" : event.kind.replace(/_/g, " ") };
      // Named, so the row is found among the documents as its revision's is.
      const document = typeof payload.revision === "number" ? { document: { key, revision: payload.revision } } : {};
      if (event.kind === "document_retracted") return { kind: "lifecycle", summary: retractedWords(key, reason), ...document };
      const summary = event.kind === "document_reverted" ? `reverted ${key} to revision ${String(payload.to)}` : `restored ${key}`;
      return { kind: "lifecycle", summary: `${summary}${reason ? `: ${reason}` : ""}`, ...document };
    }

    // The rest of the log, in words a reader who never saw the event table can follow.
    case "attempt_started":
      return { kind: "lifecycle", summary: "began a work session" };
    case "attempt_ended":
      return { kind: "lifecycle", summary: "ended a work session" };
    case "estimate_changed": {
      const to = typeof payload.to === "number" ? payload.to : null;
      return { kind: "lifecycle", summary: to === null ? "removed the estimate" : `set the estimate to ${estimateWords(to)}` };
    }
    case "criterion_marked": {
      const verdict = asString(payload.verdict);
      const words = verdict === "met" ? "as met" : verdict === "unmet" ? "as not met" : "as unknown";
      const criterion = asString(payload.criterion);
      return { kind: "lifecycle", summary: criterion ? `marked “${criterion}” ${words}` : `marked a criterion ${words}` };
    }
    case "gate_requested":
      return { kind: "lifecycle", summary: "asked for a review" };
    case "gate_approved":
      return { kind: "lifecycle", summary: "approved the review" };
    case "claim_released_stale":
      return { kind: "lifecycle", summary: "released a claim that had gone quiet" };
    case "queue_enqueued":
      return { kind: "lifecycle", summary: "added it to the queue" };
    case "queue_dequeued":
      return { kind: "lifecycle", summary: "took it off the queue" };
    case "review_recorded":
      return { kind: "lifecycle", summary: payload.verdict === "pass" ? "recorded a review: pass" : "recorded a review: changes needed" };
    case "evidence_recorded":
      return { kind: "lifecycle", summary: payload.exitCode === 0 ? "recorded a check that passed" : `recorded a check that failed (exit ${String(payload.exitCode)})` };
    case "finding_recorded":
      return { kind: "lifecycle", summary: `answered finding ${String(payload.number)} of a review: ${String(payload.disposition).replace("-", " ")}` };
    case "comment_retracted":
      return { kind: "lifecycle", summary: "retracted a comment" };
    case "file_attached": {
      const name = asString(payload.filename);
      return { kind: "lifecycle", summary: name ? `attached ${name}` : "attached a file" };
    }
    case "file_removed": {
      const name = asString(payload.filename);
      return { kind: "lifecycle", summary: name ? `removed ${name}` : "removed a file" };
    }

    default:
      // Fail soft: an unrecognised kind is still history.
      return { kind: "lifecycle", summary: event.kind.replace(/_/g, " ") };
  }
}

/**
 * Merge the three sources into one chronological thread, oldest first.
 *
 * The view chooses its reading order when grouping by day.
 *
 * The tiebreak matters: comments and events written inside one transaction share a
 * timestamp to the second, so ties fall back to a fixed kind order (creation before
 * the things that follow from it) and then to the source's own sequence.
 */
export function buildTimeline(input: {
  comments: readonly TimelineComment[];
  events: readonly TimelineEvent[];
  revisions: readonly TimelineRevision[];
  /** Override for the worklog key; defaults to the local mirror of the canonical one. */
  worklogKey?: string;
  /** What the record is called in its rows: a task, or an unpromoted idea. */
  noun?: "task" | "idea";
}): TimelineEntry[] {
  const worklogKey = input.worklogKey ?? WORKLOG_KEY;
  // doc_updated is dropped from the thread but is the only place a revision's *actor*
  // is recorded, so keep it as a lookup for revisions whose author column is null.
  const revisionActors = new Map<string, string>();
  // The same lookup gives a revision its member: revisions carry no origin device, the
  // event that recorded them does.
  const revisionMembers = new Map<string, NonNullable<TimelineEvent["member"]>>();
  // And a comment its member, from the `comment_added` event that names it.
  const commentMembers = new Map<string, NonNullable<TimelineEvent["member"]>>();
  for (const event of input.events) {
    if (event.kind === "comment_added" && event.member) {
      const commentId = asString(event.payload?.commentId);
      if (commentId) commentMembers.set(commentId, event.member);
    }
    if (!WROTE_A_REVISION.has(event.kind)) continue;
    const key = asString(event.payload?.key);
    const revision = event.payload?.revision;
    if (!key || typeof revision !== "number") continue;
    if (event.actor) revisionActors.set(`${key}@${revision}`, event.actor);
    if (event.member) revisionMembers.set(`${key}@${revision}`, event.member);
  }

  const entries: Array<TimelineEntry & { order: number; seq: number }> = [];

  for (const comment of input.comments) {
    entries.push({
      id: `comment:${comment.id}`,
      kind: "comment",
      at: comment.createdAt,
      actor: comment.author,
      authorType: comment.authorType,
      summary: "commented",
      body: comment.body,
      commentId: comment.id,
      ...(comment.idempotencyKey ? { keyed: true } : {}),
      ...(comment.deletedAt ? { retraction: { by: comment.retractedBy ?? null, at: comment.deletedAt, reason: comment.retractionReason ?? null } } : {}),
      ...(commentMembers.has(comment.id) ? { member: commentMembers.get(comment.id)! } : {}),
      order: 2,
      seq: 0,
    });
  }

  // A document taken back is one row: its revision's, or its event's when the revision is not
  // listed, which is while the document is retracted.
  const listed = new Set(input.revisions.map((revision) => `${revision.key}@${revision.revision}`));
  for (const event of input.events) {
    if (WROTE_A_REVISION.has(event.kind) && listed.has(`${asString(event.payload?.key)}@${String(event.payload?.revision)}`)) continue;
    const described = describeEvent(event, input.noun);
    if (!described) continue;
    entries.push({
      id: `event:${event.seq}`,
      at: event.createdAt,
      actor: event.actor,
      ...described,
      eventKind: event.kind,
      ...(event.kind === "file_attached" && typeof event.payload?.id === "string" ? { attachmentId: event.payload.id } : {}),
      ...(event.member ? { member: event.member } : {}),
      order: event.kind === "issue_created" ? 0 : 1,
      seq: event.seq,
    });
  }

  /**
   * A worklog revision is not a louder document edit, it is a different event: the
   * moment an agent left something the next reader could resume from. It gets its own
   * kind so the rail, the `data-timeline-kind` hook and these tests all key off one
   * fact, and its own phrasing so a milestone checkpoint is not mistakable for a typo
   * fix. When the store has no change summary the words degrade to exactly what this
   * row said before — never to an empty line, which would be a worse row than the
   * generic one it replaced.
   *
   * Every other key keeps the kind, the words, the chip and the ordering it has today.
   * An issue with three documents must not bury its own comments under promoted rows.
   */
  for (const revision of input.revisions) {
    const id = `${revision.key}@${revision.revision}`;
    const isCheckpoint = revision.key === worklogKey;
    const written = revision.changeSummary ?? `wrote ${revision.key}`;
    entries.push({
      id: `revision:${id}`,
      at: revision.createdAt,
      actor: revision.author ?? revisionActors.get(id) ?? null,
      // A retraction is what happened to the document, not one more edit of it: a row of its own,
      // never folded into "updated 3 revisions".
      ...(revision.retracted
        ? { kind: "lifecycle" as const, summary: retractedWords(revision.key, revision.changeSummary) }
        : {
            kind: isCheckpoint ? ("checkpoint" as const) : ("revision" as const),
            summary: isCheckpoint ? `checkpoint · ${written}` : written,
            chips: [`${revision.key} r${revision.revision}`],
          }),
      document: { key: revision.key, revision: revision.revision },
      ...(revisionMembers.has(id) ? { member: revisionMembers.get(id)! } : {}),
      // Same slot as any revision: promotion changes how a row reads, not when it
      // happened, so a checkpoint and the status change beside it keep their order.
      order: 3,
      seq: revision.revision,
    });
  }

  entries.sort(
    (a, b) => a.at.localeCompare(b.at) || a.order - b.order || a.seq - b.seq || a.id.localeCompare(b.id),
  );

  return entries.map(({ order: _order, seq: _seq, ...entry }) => entry);
}

/**
 * The timeline, cut into calendar days — "Today", "Yesterday", a weekday within the last
 * week, then a short date ("Sep 12", with the year only when it is not this year).
 *
 * Pass the chronological merge from buildTimeline. The Activity preference controls
 * both day order and within-day order, leaving the original merge intact. A day is a
 * calendar day in `timeZone` (the viewer's by default), not a rolling 24 hours, so
 * something at 23:50 yesterday reads "Yesterday" at 00:10 today.
 */
export interface TimelineDay {
  /** `YYYY-MM-DD` in the zone — stable, and the React key. */
  key: string;
  label: string;
  /** True for the group that holds today's entries. */
  today: boolean;
  entries: TimelineEntry[];
}

function calendarKey(at: Date, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export function dayLabel(iso: string, options: { now?: Date; timeZone?: string } = {}): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "Earlier";
  const now = options.now ?? new Date();
  const { timeZone } = options;
  const days = Math.round(
    (Date.parse(`${calendarKey(now, timeZone)}T00:00:00Z`) - Date.parse(`${calendarKey(at, timeZone)}T00:00:00Z`)) /
      86_400_000,
  );
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(at);
  const year = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(d);
  const monthDay = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(at);
  return year(at) === year(now) ? monthDay : `${monthDay}, ${year(at)}`;
}

interface TimelineOptions {
  now?: Date;
  timeZone?: string;
  order?: "newest" | "oldest";
}

export function groupByDay(
  entries: readonly TimelineEntry[],
  options: TimelineOptions = {},
): TimelineDay[] {
  const now = options.now ?? new Date();
  const todayKey = calendarKey(now, options.timeZone);
  const days: TimelineDay[] = [];
  for (const entry of options.order === "newest" ? [...entries].reverse() : entries) {
    const at = new Date(entry.at);
    const key = Number.isNaN(at.getTime()) ? "unknown" : calendarKey(at, options.timeZone);
    const last = days.at(-1);
    if (last && last.key === key) {
      last.entries.push(entry);
      continue;
    }
    days.push({ key, label: dayLabel(entry.at, { now, timeZone: options.timeZone }), today: key === todayKey, entries: [entry] });
  }
  return days;
}

export interface TimelineRun {
  summary: string;
  /** Display order, including every attachment id and original change summary. */
  entries: TimelineEntry[];
}

function runSummary(entries: TimelineEntry[]): string {
  const first = entries[0]!;
  if (entries.length === 1) return first.summary;
  if (first.kind === "checkpoint") return `saved ${entries.length} checkpoints`;
  if (first.kind === "revision") {
    const keys = [...new Set(entries.flatMap(entry => entry.document ? [entry.document.key] : []))];
    const names = new Intl.ListFormat("en", { type: "conjunction" }).format(keys);
    return `updated ${names} · ${entries.length} revisions`;
  }
  if (first.eventKind === "file_attached") return `attached ${entries.length} files`;
  if (first.eventKind === "file_removed") return `removed ${entries.length} files`;
  if (first.kind === "status") return `changed status ${entries.length} times`;
  return `${first.summary} × ${entries.length}`;
}

/** A recorded review, check or answer says what it came to, so only two that came to the same fold. */
const sameOutcome = (one: TimelineEntry, other: TimelineEntry): boolean => !one.eventKind?.endsWith("_recorded") || one.summary === other.summary;

/** Fold one day at a time. A comment always breaks a run, even from the same person. */
export function foldTimelineRuns(entries: readonly TimelineEntry[]): TimelineRun[] {
  const groups: TimelineEntry[][] = [];
  for (const entry of entries) {
    const group = groups.at(-1);
    const previous = group?.[0];
    if (
      group && previous && entry.kind !== "comment" &&
      previous.kind === entry.kind && previous.eventKind === entry.eventKind && sameOutcome(previous, entry) &&
      previous.actor === entry.actor && previous.member?.memberId === entry.member?.memberId
    ) {
      group.push(entry);
    } else {
      groups.push([entry]);
    }
  }
  return groups.map(entries => ({ entries, summary: runSummary(entries) }));
}

/** Activity reads newest first. Fold within each day so midnight always breaks a run. */
export function groupActivityDays(entries: readonly TimelineEntry[], options: TimelineOptions = {}) {
  return groupByDay(entries, { ...options, order: options.order ?? "newest" }).map(day => ({
    ...day,
    runs: foldTimelineRuns(day.entries),
  }));
}
