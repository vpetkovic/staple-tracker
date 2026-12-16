/**
 * The In this thread view: what one conversation follows, in the agent's thread.
 *
 * It renders a `show_thread` result (`structuredContent.thread`, built by
 * `src/mcp-thread-snapshot.ts`): one page of the conversation's followed tickets, epics,
 * milestones, ideas and linked pull requests, with what changed on each since the reader's last
 * acknowledged read. It is a list of its own, distinct from the workspace queue: Decisions and
 * blockers first (a pending gate, a review, an idea's open questions, blocked work), then what
 * changed, then the rest, then what can no longer be read.
 *
 * Everything the card does goes through the host, on a click only, and a host may ask the
 * person before any call:
 *
 *   - the snapshot time is Refresh (`show_thread` again, first page);
 *   - + opens a field that tracks another item (`follow_items`), then reads the list again;
 *   - Stop tracking (`unfollow_items`) removes one item from this conversation's selection only;
 *     the ticket, its gate and the queue are untouched;
 *   - Mark read (`mark_thread_read`) acknowledges the changes the card shows. A refresh never
 *     clears a change: only Mark read or opening the item does;
 *   - Load more reads the next page (`show_thread` with `after`), one deliberate read;
 *   - a pending gate's row offers Approve, and a ticket's page Approve, Request changes with a
 *     note, Comment, and Edit of the title and description (app-only `approve_gate_from_view`,
 *     `request_changes_from_view`, `comment_from_view`, `edit_from_view`, recorded under the
 *     person with `via: thread`). Each answer carries the ticket as it now stands, so the page and
 *     its list row redraw from it: Back returns to the list with the row updated in place.
 *
 * A write is never reported done unless its answer says so, and never lands twice. A refusal or a
 * declined prompt keeps what the person typed and says nothing changed. A lost answer is "not
 * confirmed": a gate decision names the state it saw, so a repeat is refused and the next click
 * reads the ticket first; a comment carries one retry key, so a repeat replays it; an edit names
 * the values it started from, so a repeat finds them saved and somebody else's change is refused.
 *
 * A row opens its item inside the same card. The page draws at once from what the list already
 * holds (status, gate, blockers, open questions, milestone progress, pull requests and their
 * checks, what changed), then a ticket reads its card once through `show_ticket` for its
 * criteria, gate and time figures. A refused or declined read says so and offers Try again, Stop
 * tracking and Back; nothing was changed. Back returns to the list with the same row selected and
 * focused, and the sections the person unfolded still unfolded. Rows keep their place until the
 * person refreshes.
 *
 * A host that lets views call no tools gets the list read-only (rows still open, from what was
 * loaded); a host that closed the card gets a card whose buttons are off and says how to get a
 * fresh one.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import "../shared/base.css";
import "./thread.css";
import {
  clockTime,
  disclosure,
  duration,
  formatAt,
  h,
  icon,
  mark,
  replaceKeepingFocus,
  resultText,
  snapshotControl,
  spentWords,
  startView,
  statusPill,
  type IconName,
  type ViewHost,
} from "../shared/runtime.js";
import { linksTo, openInStaple, type OpenControl, type OpenLinks } from "../shared/open-in-staple.js";

type Group = "needs_you" | "blocked" | "changed" | "unchanged" | "missing";
type Need = "gate" | "review" | "questions";
type CheckState = "passing" | "failing" | "pending";

interface PullRequest {
  resourceId: string;
  key: string;
  url: string;
  title: string | null;
  state: string | null;
  checks: { state: CheckState; failing: string[] } | null;
  fetchedAt: string | null;
  ageSeconds: number | null;
}

interface Progress {
  done: number;
  countable: number;
  percent: number | null;
  criteriaMet: number;
  criteriaTotal: number;
}

type Change =
  | { type: "comments"; count: number; latest: { author: string; preview: string; at: string } | null }
  | { type: "events"; count: number; kinds: Record<string, number> }
  | { type: "status"; from: string | null; to: string }
  | { type: "gate"; from: string | null; to: string | null }
  | { type: "milestone_progress"; from: Progress; to: Progress }
  | { type: "pull_requests"; checks: { from: CheckState | null; to: CheckState | null }; state: { from: string | null; to: string | null } | null; keys: string[] };

/** A record another names (a child, a blocker, a pull request's record): enough for its row. */
interface Related {
  id: string;
  identifier: string;
  ideaNumber?: string | null;
  title: string;
  kind: string;
  status: string;
  statusCategory: string | null;
}

type Review = "pending" | "approved" | "changes_requested" | "in_review";

interface Criterion {
  position: number;
  text: string;
  verdict: "met" | "unmet" | "unknown";
  why: string | null;
}

interface Item {
  ref: { kind: "issue" | "pull_request"; id: string };
  seq: number;
  group: Group;
  missing: { reason: string; message: string } | null;
  issue: {
    identifier: string;
    title: string;
    kind: string;
    status: string;
    statusCategory: string | null;
    assignee: string | null;
    holder: string | null;
    /** `requestedAt` is absent from an older server's snapshot. */
    gate: { state: string; owner: string | null; requestedBy: string | null; requestedAt?: string | null; resolvedBy: string | null } | null;
    unblockOwner: string | null;
    ideaNumber?: string | null;
  } | null;
  pullRequest: (PullRequest & { linkedTo: string[]; linked?: Array<Related & { review: Review | null }> }) | null;
  needsYou: Need[];
  blockedBy: { count: number; identifiers: string[]; items?: Related[] };
  openQuestions: { count: number; first: string[] } | null;
  children?: { count: number; resolved: number; items: Related[] } | null;
  milestone: Progress | null;
  milestoneCriteria?: Criterion[] | null;
  pullRequests: { count: number; items: PullRequest[] };
  read: { state: "baseline" | "read" | "unsaved" | "unknown"; at: string | null };
  changes: Change[];
  position: string | null;
  /** Opened from another item's page, not tracked here: no Stop tracking, nothing to mark read. */
  related?: true;
}

interface Card {
  asOf: string;
  workspace: string;
  kind: "selection" | "list" | "unbound";
  collection: { key: string; bound: boolean } | null;
  page: { total: number; shown: number; next: number | null };
  items: Item[];
  unresolved: string[];
  url: string | null;
  destinations?: unknown;
  /** The workspace's Plan, where the person's planning decisions are made. */
  plan?: { url: string | null; destinations?: unknown };
  queue?: { ready: number } | null;
  /** Who a plan write from the card is recorded under; a null name means this machine names nobody. */
  person?: { name: string | null };
}

/** What `get_idea` answers, as far as this card draws it. Read defensively. */
interface IdeaRead {
  idea: { number: string | null; identifier: string | null; title: string; maturity: string; stage: string; actions?: Array<{ id: string; disabledReason?: string }> };
  brief: string | null;
  questions: Array<{ text: string; resolved: boolean; deferred?: boolean }>;
  decisions: string[];
  plan: { goal: string | null; acceptance: string[]; breakdown: Array<{ key: string; title: string; estimate: string | null }> };
  missingForShaped: string[];
}

/** What `show_ticket` answers, as far as this card draws it. Read defensively. */
interface TicketRead {
  identifier: string;
  title: string;
  status: { id?: string; label: string; category: string };
  kind: { id?: string; label: string };
  priority: string;
  assignee: string | null;
  criteria: Array<{ text: string; mark: "met" | "unmet" | "open" }>;
  gate: { state: string; owner: string; requestedBy: string | null; requestedAt: string; resolvedBy?: string | null } | null;
  decision: { state: string; by: string | null; via: string | null; at: string } | null;
  /** What the page offers on the gate; absent from an older server's card. */
  actions?: { approve: boolean; requestChanges: boolean };
  /** Absent from an older server's card: the page then offers no edit and no comments. */
  description?: string | null;
  comments?: { total: number; latest: Array<{ id: string; author: string; authorType: string; body: string; truncated: boolean; at: string }> };
  /** Who a click is recorded under on this machine (humanName); null when unset. */
  person?: string | null;
  attempt: { ordinal: number; agent: string; state: string; startedAt: string } | null;
  branch: { name: string; base: string | null } | null;
  timing: { estimatedSeconds: number | null; elapsedSeconds: number | null };
  url: string | null;
  destinations?: unknown;
  asOf?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function read(result: CallToolResult): Card | null {
  const thread = isRecord(result.structuredContent) ? result.structuredContent.thread : undefined;
  return isRecord(thread) && Array.isArray(thread.items) && isRecord(thread.page) && typeof thread.asOf === "string" ? (thread as unknown as Card) : null;
}

function readIdea(result: CallToolResult): IdeaRead | null {
  const answer = result.structuredContent;
  if (!isRecord(answer) || !isRecord(answer.idea) || !Array.isArray(answer.questions) || !isRecord(answer.plan)) return null;
  const plan = answer.plan as Record<string, unknown>;
  return {
    ...(answer as unknown as IdeaRead),
    decisions: Array.isArray(answer.decisions) ? (answer.decisions as string[]) : [],
    missingForShaped: Array.isArray(answer.missingForShaped) ? (answer.missingForShaped as string[]) : [],
    plan: {
      goal: typeof plan.goal === "string" ? plan.goal : null,
      acceptance: Array.isArray(plan.acceptance) ? (plan.acceptance as string[]) : [],
      breakdown: Array.isArray(plan.breakdown) ? (plan.breakdown as IdeaRead["plan"]["breakdown"]) : [],
    },
  };
}

function readTicket(result: CallToolResult): TicketRead | null {
  const ticket = isRecord(result.structuredContent) ? result.structuredContent.ticket : undefined;
  return isRecord(ticket) && typeof ticket.identifier === "string" && Array.isArray(ticket.criteria) ? (ticket as unknown as TicketRead) : null;
}

const root = document.getElementById("view")!;

/** How many rows a group shows before "Show N more" (over rows the card already holds). */
const FOLDED_ROWS = 6;
/** A snapshot older than this asks to be refreshed before anyone decides from it. */
const STALE_MS = 30 * 60 * 1000;

type Detail =
  | { state: "reading" }
  | { state: "read"; ticket: TicketRead; at: string }
  | { state: "denied"; why: string };

type IdeaDetail =
  | { state: "reading" }
  | { state: "read"; idea: IdeaRead; at: string }
  | { state: "denied"; why: string };

/** What survives a re-render (a theme change, a note, an action) and in-card navigation. */
const state = {
  /** The card the items came from: a new one (a refresh) replaces the items. */
  card: null as Card | null,
  /** Every item loaded so far: the first page, then each Load more. */
  items: [] as Item[],
  page: { total: 0, next: null as number | null },
  /** The thread follow-up calls name once a Track saved a selection for an unbound conversation. */
  thread: null as Record<string, string> | null,
  /** The item page on screen, by row key; null for the list. */
  viewing: null as string | null,
  /** The row the person last opened: Back lands on it. */
  selected: null as string | null,
  /** Disclosures a person opened (or closed, for those open by default). */
  open: new Set<string>(),
  /** Groups a person unfolded past the first rows. */
  unfolded: new Set<string>(),
  /** Items acknowledged from this card since it was read: no longer "new", in place until a refresh. */
  acked: new Set<string>(),
  /** Each opened ticket's own read. */
  details: new Map<string, Detail>(),
  /** Each opened idea's plan, read through `get_idea` (an idea on open, a promoted epic on Review the plan). */
  ideas: new Map<string, IdeaDetail>(),
  /** Records opened from another item's page (children, blockers, a pull request's records), by row key. */
  related: new Map<string, Item>(),
  /** The pages Back returns through before the list: the page each related record was opened from. */
  trail: [] as string[],
  /** The open answer form (an idea's row key and the question's 1-based position), and drafts. */
  answering: null as { key: string; position: number | null } | null,
  answers: new Map<string, string>(),
  /** Ask a question drafts, by idea row key. */
  asking: new Map<string, string>(),
  /** The + field captures a new idea instead of tracking a reference; its draft key makes a retry add nothing. */
  capturing: false,
  captureKey: null as string | null,
  /** The Track field is open, and what is typed in it. */
  tracking: false,
  draft: "",
  note: "",
  noteTone: "info" as "info" | "error",
  /** Calls out with the host, by action (`track`, `stop:<key>`, `read:<key>`, `mark`, `more`, `refresh`). */
  pending: new Set<string>(),
  /** The last refresh failed: when, and why. The snapshot on screen stays. */
  refreshFailed: null as { at: string; why: string } | null,
  /** The host closed the view: nothing can be called again. */
  tornDown: false,
  /** The form open on an item page, one at a time: a send-back note, a comment or an edit. */
  compose: null as Compose | null,
  /** What a person typed on each item, kept across a refusal, a declined prompt or a lost answer. */
  drafts: new Map<string, Draft>(),
  /** What a person's own write did to an item, shown on its row and page until the next snapshot. */
  outcomes: new Map<string, { kind: "decision" | "comment" | "edit"; text: string }>(),
  /** Gate decisions whose answer never arrived (`decide:<key>`): the next click reads the ticket first. */
  uncertain: new Set<string>(),
  /** Items whose gate on screen a refusal said was already decided: no gate buttons until a fresh read. */
  staleGate: new Set<string>(),
  /** Edits refused as stale: the next read of the item becomes what the edit starts from. */
  rebase: new Set<string>(),
};

interface Compose {
  key: string;
  mode: "send-back" | "comment" | "edit";
  /** Where the comment form opened: in the decision band, or at the foot of the page. */
  at?: "band" | "foot";
}

interface Draft {
  note: string;
  comment: string;
  /** The retry key of the comment being sent: kept until it is confirmed; dropped when the text changes, unless an answer was lost. */
  commentKey: string | null;
  /** The words sent with `commentKey` when its answer was lost: until a send settles it, the key stays. */
  unconfirmed: string | null;
  title: string;
  description: string;
  /** The title and description the edit started from: what `edit_from_view` compares against. */
  base: { title: string; description: string } | null;
}

const keyOf = (item: Item): string => `${item.ref.kind}:${item.ref.id}`;

/** A link's host, for a tooltip. */
function hostName(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** The name an item goes by on screen and in a note. */
function nameOf(item: Item): string {
  if (item.issue) return item.issue.identifier;
  if (item.pullRequest) return item.pullRequest.key;
  return item.ref.kind === "issue" ? "a record" : "a pull request";
}

function ws(host: ViewHost): Record<string, unknown> {
  const value = host.toolArguments.ws;
  return typeof value === "string" && value.trim() !== "" ? { ws: value } : {};
}

/** The thread the card was opened with, when it named one. */
function toolThread(host: ViewHost): Record<string, string> | null {
  const thread = host.toolArguments.thread;
  if (!isRecord(thread)) return null;
  const out: Record<string, string> = {};
  for (const key of ["binding", "collection"] as const) if (typeof thread[key] === "string" && thread[key].trim() !== "") out[key] = thread[key];
  return Object.keys(out).length === 1 ? out : null;
}

/** The saved selection's key: what every write names. */
function savedThread(): Record<string, string> | null {
  const card = state.card;
  if (card?.kind === "selection" && card.collection) return { collection: card.collection.key };
  return state.thread;
}

/** The arguments a read of this list passes: the same selection (or one-off list) and workspace. */
function readArguments(host: ViewHost): Record<string, unknown> {
  const args: Record<string, unknown> = { ...ws(host) };
  const limit = host.toolArguments.limit;
  if (typeof limit === "number") args.limit = limit;
  const thread = savedThread() ?? toolThread(host);
  if (thread) args.thread = thread;
  else {
    const refs = host.toolArguments.refs;
    args.refs = Array.isArray(refs) ? refs : state.items.map((item) => item.ref.id);
  }
  return args;
}

/** A refusal's prose line, without the `ERROR(code):` prefix and the JSON envelope under it. */
function refusal(result: CallToolResult): string {
  const text = resultText(result).split("\n", 1)[0] ?? "";
  return text.replace(/^ERROR\([^)]*\):\s*/, "") || "The call failed.";
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^MCP error -?\d+:\s*/, "").trim() || "The host gave no reason.";
}

let lastHost: ViewHost | null = null;
function rerender(host: ViewHost): void {
  if (state.card) draw(host);
}

function say(host: ViewHost, note: string, tone: "info" | "error" = "info"): void {
  state.note = note;
  state.noteTone = tone;
  rerender(host);
}

const canCall = (host: ViewHost): boolean => host.canCallTools !== false && !state.tornDown;

/** Who a Track would add to: the saved selection, or the host's conversation that has none yet. */
function trackThread(host: ViewHost): Record<string, string> | null {
  const saved = savedThread();
  if (saved) return saved;
  const thread = toolThread(host);
  return state.card?.kind === "unbound" && thread?.binding ? thread : null;
}

// ---------- actions ----------

/** Read the list again (the first page) and show it. A failure keeps the snapshot on screen. */
/** A refresh asked for while one was out (after a Track, say): it runs once that one ends, with its note. */
let queuedRefresh: string | null = null;

async function refresh(host: ViewHost, after = ""): Promise<void> {
  if (state.pending.has("refresh")) {
    queuedRefresh = after || queuedRefresh || "";
    if (after) say(host, after);
    return;
  }
  try {
    await readList(host, after);
  } finally {
    const next = queuedRefresh;
    queuedRefresh = null;
    if (next !== null && !state.tornDown) await refresh(host, next);
  }
}

async function readList(host: ViewHost, after: string): Promise<void> {
  state.pending.add("refresh");
  if (!after) state.note = "";
  rerender(host);
  try {
    const result = await host.callTool("show_thread", readArguments(host));
    state.pending.delete("refresh");
    if (result.isError || read(result) === null) {
      state.refreshFailed = { at: new Date().toISOString(), why: refusal(result) };
      say(host, after, "info");
      return;
    }
    state.refreshFailed = null;
    state.note = after;
    state.noteTone = "info";
    host.show(result);
  } catch (error) {
    state.pending.delete("refresh");
    state.refreshFailed = { at: new Date().toISOString(), why: errorText(error) };
    say(host, after, "info");
  }
}

async function loadMore(host: ViewHost): Promise<void> {
  const next = state.page.next;
  if (next === null || state.pending.has("more")) return;
  state.pending.add("more");
  say(host, "Reading the next page…");
  try {
    const result = await host.callTool("show_thread", { ...readArguments(host), after: next });
    state.pending.delete("more");
    const page = result.isError ? null : read(result);
    if (page === null) {
      say(host, `The next page was not read: ${refusal(result)}`, "error");
      return;
    }
    const known = new Set(state.items.map(keyOf));
    const added = page.items.filter((item) => !known.has(keyOf(item)));
    state.items.push(...added);
    state.page = { total: page.page.total, next: page.page.next };
    state.note = `Loaded ${added.length} more.`;
    state.noteTone = "info";
    draw(host);
    const first = added[0];
    if (first) root.querySelector<HTMLElement>(`[data-row="${CSS.escape(keyOf(first))}"] [data-action="inspect"]`)?.focus();
  } catch (error) {
    state.pending.delete("more");
    say(host, `The next page was not read: ${errorText(error)}`, "error");
  }
}

async function track(host: ViewHost): Promise<void> {
  const ref = state.draft.trim();
  const thread = trackThread(host);
  if (ref === "" || thread === null || state.pending.has("track")) return;
  state.pending.add("track");
  say(host, `Asking the host to track ${ref}…`);
  try {
    const result = await host.callTool("follow_items", { thread, refs: [ref], ...ws(host) });
    state.pending.delete("track");
    if (result.isError) {
      say(host, refusal(result), "error");
      return;
    }
    const answer = (isRecord(result.structuredContent) ? result.structuredContent : {}) as { collection?: unknown; added?: unknown; alreadyFollowed?: unknown };
    if (typeof answer.collection === "string" && answer.collection !== "") state.thread = { collection: answer.collection };
    const added = Array.isArray(answer.added) && answer.added.length > 0;
    state.draft = "";
    // The field closes once something was added; otherwise it stays for the next reference.
    if (added) state.tracking = false;
    const done = added ? `Now tracking ${ref} in this thread.` : `${ref} was already tracked here; nothing changed.`;
    if (!added) {
      say(host, done);
      return;
    }
    await refresh(host, done);
  } catch (error) {
    state.pending.delete("track");
    say(host, `${ref} was not tracked: ${errorText(error)}`, "error");
  }
}

async function stopTracking(host: ViewHost, item: Item): Promise<void> {
  const key = keyOf(item);
  const thread = savedThread();
  if (thread === null || state.pending.has(`stop:${key}`)) return;
  state.pending.add(`stop:${key}`);
  say(host, `Asking the host to stop tracking ${nameOf(item)}…`);
  try {
    const result = await host.callTool("unfollow_items", { thread, refs: [item.ref.id], ...ws(host) });
    state.pending.delete(`stop:${key}`);
    if (result.isError) {
      say(host, refusal(result), "error");
      return;
    }
    const answer = (isRecord(result.structuredContent) ? result.structuredContent : {}) as { removedCount?: unknown; total?: unknown };
    const removed = typeof answer.removedCount === "number" && answer.removedCount > 0;
    // Removed or already gone from the selection: either way it is not tracked here now.
    state.items = state.items.filter((candidate) => keyOf(candidate) !== key);
    if (typeof answer.total === "number") state.page.total = answer.total;
    else if (removed) state.page.total = Math.max(0, state.page.total - 1);
    // Stopped from its page: back one page (the page it was opened from, else the list).
    if (state.viewing === key) state.viewing = state.trail.pop() ?? null;
    state.trail = state.trail.filter((page) => page !== key);
    if (state.selected === key) state.selected = null;
    state.details.delete(key);
    state.ideas.delete(key);
    say(host, removed ? `Stopped tracking ${nameOf(item)}. The item itself is untouched.` : `${nameOf(item)} was no longer tracked here; nothing changed.`);
  } catch (error) {
    state.pending.delete(`stop:${key}`);
    say(host, `${nameOf(item)} is still tracked: ${errorText(error)}`, "error");
  }
}

/** Items whose changes are on screen and not yet acknowledged from this card. */
function unread(items: readonly Item[]): Item[] {
  return items.filter((item) => item.changes.length > 0 && item.position !== null && !state.acked.has(keyOf(item)));
}

/** Acknowledge the changes the card shows for `items`. Rows keep their place until a refresh. */
async function markRead(host: ViewHost, items: Item[], quiet = false): Promise<void> {
  const thread = savedThread();
  const pendingKey = items.length === 1 ? `mark:${keyOf(items[0]!)}` : "mark";
  if (thread === null || items.length === 0 || state.pending.has(pendingKey)) return;
  state.pending.add(pendingKey);
  if (!quiet) say(host, "Asking the host to mark these read…");
  else rerender(host);
  try {
    let advanced = 0;
    let gone = 0;
    for (let start = 0; start < items.length; start += 200) {
      const chunk = items.slice(start, start + 200);
      const result = await host.callTool("mark_thread_read", {
        thread,
        items: chunk.map((item) => ({ kind: item.ref.kind, id: item.ref.id, position: item.position! })),
        ...ws(host),
      });
      if (result.isError) {
        state.pending.delete(pendingKey);
        say(host, `${advanced > 0 ? `${advanced} marked read; the rest were not: ` : "Still unread: "}${refusal(result)}`, "error");
        return;
      }
      const results = (isRecord(result.structuredContent) && Array.isArray(result.structuredContent.results) ? result.structuredContent.results : []) as Array<{
        ref?: { kind?: string; id?: string };
        outcome?: string;
      }>;
      for (const entry of results) {
        const key = `${entry.ref?.kind}:${entry.ref?.id}`;
        if (entry.outcome === "not_held") gone += 1;
        else if (entry.outcome) {
          state.acked.add(key);
          advanced += 1;
        }
      }
    }
    state.pending.delete(pendingKey);
    const words = items.length === 1 ? `${nameOf(items[0]!)} marked read.` : `${advanced} marked read.`;
    say(host, `${words}${gone > 0 ? ` ${gone} no longer tracked here.` : ""} Rows keep their place until you refresh.`);
  } catch (error) {
    state.pending.delete(pendingKey);
    say(host, `Still unread: ${errorText(error)}`, "error");
  }
}

/** Read one ticket's card through the host, for its page. A refusal is kept and shown. */
async function readDetail(host: ViewHost, item: Item): Promise<void> {
  const key = keyOf(item);
  if (!item.issue || state.pending.has(`read:${key}`)) return;
  state.pending.add(`read:${key}`);
  state.details.set(key, { state: "reading" });
  rerender(host);
  try {
    const result = await host.callTool("show_ticket", { ref: item.issue.identifier, ...ws(host) });
    state.pending.delete(`read:${key}`);
    const ticket = result.isError ? null : readTicket(result);
    if (ticket) adopt(key, ticket);
    else state.details.set(key, { state: "denied", why: refusal(result) });
  } catch (error) {
    state.pending.delete(`read:${key}`);
    state.details.set(key, { state: "denied", why: errorText(error) });
  }
  rerender(host);
}

const isIdea = (item: Item): boolean => item.issue?.kind === "idea";

/** Whether an item's page opened: its own read came back (an idea's plan, a ticket's card). */
function opened(item: Item): boolean {
  const key = keyOf(item);
  return isIdea(item) ? state.ideas.get(key)?.state === "read" : state.details.get(key)?.state === "read";
}

/** Read one idea's plan through the host (`get_idea`), for its page. A refusal is kept and shown. */
async function readIdeaDetail(host: ViewHost, item: Item): Promise<void> {
  const key = keyOf(item);
  if (!item.issue || state.pending.has(`idea:${key}`)) return;
  state.pending.add(`idea:${key}`);
  state.ideas.set(key, { state: "reading" });
  rerender(host);
  try {
    const result = await host.callTool("get_idea", { ref: item.issue.ideaNumber ?? item.issue.identifier, ...ws(host) });
    state.pending.delete(`idea:${key}`);
    const idea = result.isError ? null : readIdea(result);
    state.ideas.set(key, idea ? { state: "read", idea, at: new Date().toISOString() } : { state: "denied", why: refusal(result) });
  } catch (error) {
    state.pending.delete(`idea:${key}`);
    state.ideas.set(key, { state: "denied", why: errorText(error) });
  }
  rerender(host);
  focusAnswer();
}

/** Open a row's item in this card: drawn from what is loaded, then read fresh once, and marked read. */
function inspect(host: ViewHost, item: Item, fromPage = false): void {
  const key = keyOf(item);
  state.viewing = key;
  // The list's row Back lands on, and the pages it returns through, are the list's: a record
  // opened from a page keeps both.
  if (!fromPage) {
    state.selected = key;
    state.trail = [];
  }
  state.note = "";
  draw(host);
  if (!focusAnswer()) root.querySelector<HTMLElement>('[data-action="back"]')?.focus();
  if (!canCall(host)) return;
  void (async () => {
    if (item.issue && !opened(item)) await (isIdea(item) ? readIdeaDetail(host, item) : readDetail(host, item));
    // Answer on a promoted epic's row: its questions are in its plan, so read that too.
    if (!isIdea(item) && item.issue?.ideaNumber && state.answering?.key === key && state.ideas.get(key)?.state !== "read" && state.viewing === key) await readIdeaDetail(host, item);
    // Opening an item is one of the two acknowledgements (Mark read is the other), but only once
    // it opened: a read the person declined or the server refused shows them nothing new, so it
    // marks nothing and asks the host nothing more.
    if (item.issue && !opened(item)) return;
    if (state.viewing !== key || state.tornDown) return;
    if (savedThread() && unread([item]).length > 0) await markRead(host, [item], true);
  })();
}

/** The answer form Answer asked for, once its idea's plan is on screen: focus its field. */
function focusAnswer(): boolean {
  const field = state.answering ? root.querySelector<HTMLElement>('[data-answer-form] textarea') : null;
  field?.focus();
  return field !== null && field !== undefined;
}

/** A record another page names, as an item of its own: the one tracked here if it is, else a related page. */
function relatedItem(record: Related): Item {
  const tracked = state.items.find((item) => item.ref.kind === "issue" && item.ref.id === record.id);
  if (tracked) return tracked;
  const key = `issue:${record.id}`;
  const known = state.related.get(key);
  if (known) return known;
  const item: Item = {
    ref: { kind: "issue", id: record.id },
    seq: -1,
    group: "unchanged",
    missing: null,
    issue: {
      identifier: record.identifier,
      title: record.title,
      kind: record.kind,
      status: record.status,
      statusCategory: record.statusCategory,
      assignee: null,
      holder: null,
      gate: null,
      unblockOwner: null,
      ideaNumber: record.ideaNumber ?? null,
    },
    pullRequest: null,
    needsYou: [],
    blockedBy: { count: 0, identifiers: [] },
    openQuestions: null,
    milestone: null,
    pullRequests: { count: 0, items: [] },
    read: { state: "unsaved", at: null },
    changes: [],
    position: null,
    related: true,
  };
  state.related.set(key, item);
  return item;
}

/** Open a related record from the page on screen; Back returns to this page, on its row. */
function openRelated(host: ViewHost, record: Related): void {
  if (state.viewing) state.trail.push(state.viewing);
  state.answering = null;
  inspect(host, relatedItem(record), true);
}

/** Back one page: to the page a related record was opened from, else to the list, on the same row. */
function back(host: ViewHost): void {
  const left = state.viewing;
  const previous = state.trail.pop() ?? null;
  state.answering = null;
  state.viewing = previous;
  draw(host);
  if (previous) {
    const row = left ? root.querySelector<HTMLElement>(`[data-related-row="${CSS.escape(left)}"] [data-action="open-related"]`) : null;
    (row ?? root.querySelector<HTMLElement>('[data-action="back"]'))?.focus();
    return;
  }
  const row = state.selected ? root.querySelector<HTMLElement>(`[data-row="${CSS.escape(state.selected)}"]`) : null;
  if (row) {
    // A row folded away behind Show more is unfolded so Back always lands on it.
    row.querySelector<HTMLElement>('[data-action="inspect"]')?.focus();
  }
}

/** A random key for one New idea draft: a retry of the same draft adds nothing. */
function draftKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Capture the typed title as a raw idea, under the person, followed in this thread. */
async function captureIdea(host: ViewHost): Promise<void> {
  const title = state.draft.trim();
  const thread = trackThread(host);
  if (title === "" || thread === null || state.pending.has("capture")) return;
  state.captureKey ??= draftKey();
  state.pending.add("capture");
  say(host, "Asking the host to capture the idea…");
  try {
    const result = await host.callTool("capture_idea_from_view", { title, thread, key: state.captureKey, ...ws(host) });
    state.pending.delete("capture");
    if (result.isError) {
      say(host, `The idea was not captured: ${refusal(result)}`, "error");
      return;
    }
    const answer = (isRecord(result.structuredContent) ? result.structuredContent : {}) as {
      idea?: { number?: unknown };
      captured?: unknown;
      thread?: { collection?: unknown; tracked?: unknown };
    };
    if (typeof answer.thread?.collection === "string" && answer.thread.collection !== "") state.thread = { collection: answer.thread.collection };
    const number = typeof answer.idea?.number === "string" ? answer.idea.number : "the idea";
    state.draft = "";
    state.captureKey = null;
    state.capturing = false;
    state.tracking = false;
    const tracked = answer.thread?.tracked !== false;
    const done =
      answer.captured === false
        ? `${number} was already captured from this draft; nothing new was added.`
        : `Captured ${number}${tracked ? " and tracking it here" : ", but it is not tracked here: ask the agent to follow it"}.`;
    await refresh(host, done);
  } catch (error) {
    state.pending.delete("capture");
    say(host, `The idea was not captured: ${errorText(error)}`, "error");
  }
}

/** Ask a question on an idea, under the person. The same open question again adds nothing. */
async function askQuestion(host: ViewHost, item: Item): Promise<void> {
  const key = keyOf(item);
  const question = (state.asking.get(key) ?? "").trim();
  if (!item.issue || question === "" || state.pending.has(`ask:${key}`)) return;
  state.pending.add(`ask:${key}`);
  say(host, `Asking the host to add the question to ${nameOf(item)}…`);
  try {
    const result = await host.callTool("ask_question_from_view", { ref: item.issue.ideaNumber ?? item.issue.identifier, question, ...ws(host) });
    state.pending.delete(`ask:${key}`);
    const idea = result.isError ? null : readIdea(result);
    if (!idea) {
      say(host, `The question was not added: ${refusal(result)}`, "error");
      return;
    }
    state.ideas.set(key, { state: "read", idea, at: new Date().toISOString() });
    state.asking.delete(key);
    const asked = isRecord(result.structuredContent) && result.structuredContent.asked !== false;
    say(host, asked ? `Question added to ${nameOf(item)}. The list counts it when you refresh.` : `That question is already open on ${nameOf(item)}; nothing changed.`);
  } catch (error) {
    state.pending.delete(`ask:${key}`);
    say(host, `The question was not added: ${errorText(error)}`, "error");
  }
}

/** Answer one open question, under the person: a decision recorded and the question resolved, as one write. */
async function answerQuestion(host: ViewHost, item: Item, position: number, question: string): Promise<void> {
  const key = keyOf(item);
  const draft = `${key}#${position}`;
  const answer = (state.answers.get(draft) ?? "").trim();
  if (!item.issue || answer === "" || state.pending.has(`answer:${draft}`)) return;
  state.pending.add(`answer:${draft}`);
  say(host, "Asking the host to record the answer…");
  try {
    const result = await host.callTool("answer_question_from_view", { ref: item.issue.ideaNumber ?? item.issue.identifier, position, question, answer, ...ws(host) });
    state.pending.delete(`answer:${draft}`);
    const idea = result.isError ? null : readIdea(result);
    if (!idea) {
      say(host, `The answer was not recorded: ${refusal(result)}`, "error");
      return;
    }
    state.ideas.set(key, { state: "read", idea, at: new Date().toISOString() });
    state.answers.delete(draft);
    state.answering = null;
    const already = isRecord(result.structuredContent) && isRecord(result.structuredContent.answered) && result.structuredContent.answered.already === true;
    say(host, already ? `That answer was already recorded on ${nameOf(item)}; nothing more was added.` : `Answer recorded on ${nameOf(item)} and the question resolved. The list counts it when you refresh.`);
  } catch (error) {
    state.pending.delete(`answer:${draft}`);
    say(host, `The answer was not recorded: ${errorText(error)}`, "error");
  }
}

/** Ask the agent for the workspace queue: the queue is its own card (show_queue). */
async function askForQueue(host: ViewHost, workspace: string): Promise<void> {
  if (state.pending.has("queue")) return;
  state.pending.add("queue");
  try {
    const sent = await host.sendMessage(`Show the workspace queue for ${workspace}.`);
    state.pending.delete("queue");
    say(host, sent ? "Asked the agent for the workspace queue." : "The host did not send the message. Ask the agent: “show the queue”.", sent ? "info" : "error");
  } catch (error) {
    state.pending.delete("queue");
    say(host, `The host did not send the message (${errorText(error)}). Ask the agent: “show the queue”.`, "error");
  }
}

async function openLink(host: ViewHost, url: string): Promise<void> {
  try {
    const opened = await host.openLink(url);
    if (!opened) say(host, `The host did not open the link. Copy it instead: ${url}`, "error");
  } catch (error) {
    say(host, `The host did not open the link (${errorText(error)}). Copy it instead: ${url}`, "error");
  }
}

// ---------- a person's writes ----------

const APPROVE_TOOL = "approve_gate_from_view";
const SEND_BACK_TOOL = "request_changes_from_view";

function draftFor(key: string): Draft {
  let draft = state.drafts.get(key);
  if (!draft) {
    draft = { note: "", comment: "", commentKey: null, unconfirmed: null, title: "", description: "", base: null };
    state.drafts.set(key, draft);
  }
  return draft;
}

/** A fresh retry key for one comment (random; the frame may not be a secure context, so no randomUUID). */
function retryKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `thread-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** The refusal's error code, from its `ERROR(<code>):` prefix. */
function refusalCode(result: CallToolResult): string | null {
  return /^ERROR\(([^)]*)\)/.exec(resultText(result))?.[1] ?? null;
}

const nowTime = (host: ViewHost): string => clockTime(new Date().toISOString(), host);

/**
 * The ticket as an answer or a read now has it: its page shows it, and its row in the list is
 * updated in place (title, status, gate), so Back shows what the person just did. The row keeps
 * its place until a refresh; what changed for it is untouched.
 */
function adopt(key: string, ticket: TicketRead): void {
  state.details.set(key, { state: "read", ticket, at: ticket.asOf ?? new Date().toISOString() });
  state.staleGate.delete(key);
  if (state.rebase.has(key) && state.compose?.key === key && state.compose.mode === "edit") {
    // The person refreshed after their edit was refused as stale: it now starts from what is
    // there, which the page shows them; the typing stays. Any other answer (an approval, a
    // comment) leaves the starting point alone, so it can never hide somebody's change.
    state.rebase.delete(key);
    draftFor(key).base = { title: ticket.title, description: ticket.description ?? "" };
  }
  const index = state.items.findIndex((candidate) => keyOf(candidate) === key);
  const item = state.items[index];
  if (!item?.issue) return;
  const gate = ticket.gate;
  state.items[index] = {
    ...item,
    issue: {
      ...item.issue,
      title: ticket.title,
      status: ticket.status.id ?? item.issue.status,
      statusCategory: ticket.status.category,
      gate: gate ? { state: gate.state, owner: gate.owner, requestedBy: gate.requestedBy, requestedAt: gate.requestedAt, resolvedBy: gate.resolvedBy ?? null } : null,
    },
    needsYou: gate?.state === "pending" ? item.needsYou : item.needsYou.filter((need) => need !== "gate"),
  };
}

/** `Approved by Mira Lane`, `Sent back by …`: the gate as a ticket now has it. */
function gateWords(gate: TicketRead["gate"]): string {
  if (!gate) return "it has no gate now";
  const by = gate.resolvedBy ? ` by ${gate.resolvedBy}` : "";
  return gate.state === "approved" ? `it was approved${by}` : gate.state === "changes_requested" ? `it was sent back${by}` : `it is ${words(gate.state)}`;
}

/** Approve, or send back with the note: once, against the pending gate the card showed. */
async function decide(host: ViewHost, item: Item, tool: typeof APPROVE_TOOL | typeof SEND_BACK_TOOL): Promise<void> {
  const key = keyOf(item);
  const identifier = item.issue?.identifier;
  const pendingKey = `decide:${key}`;
  if (!identifier || state.pending.has(pendingKey) || !canCall(host)) return;
  const approve = tool === APPROVE_TOOL;
  const draft = draftFor(key);
  const note = draft.note.trim();
  if (!approve && note === "") return;
  const kept = approve ? "" : " Your note is kept.";
  // The gate cycle the card showed: one requested again since is another gate, refused.
  const shown = state.details.get(key);
  const requestedAt = (shown?.state === "read" ? shown.ticket.gate?.requestedAt : item.issue?.gate?.requestedAt) || undefined;
  state.pending.add(pendingKey);
  say(host, approve ? `Asking the host to approve the gate on ${identifier}…` : `Asking the host to send ${identifier} back…`);
  try {
    if (state.uncertain.has(pendingKey)) {
      // The last answer was lost: read what stands before deciding again.
      const read = await host.callTool("show_ticket", { ref: identifier, ...ws(host) }).catch(() => null);
      const ticket = read && !read.isError ? readTicket(read) : null;
      if (ticket) {
        adopt(key, ticket);
        if (ticket.gate?.state !== "pending") {
          state.pending.delete(pendingKey);
          state.uncertain.delete(pendingKey);
          if (state.compose?.key === key && state.compose.mode === "send-back") state.compose = null;
          if (ticket.gate) state.outcomes.set(key, { kind: "decision", text: `${ticket.gate.state === "approved" ? "Approved" : "Sent back"}${ticket.gate.resolvedBy ? ` by ${ticket.gate.resolvedBy}` : ""}` });
          say(host, `${identifier}'s gate is no longer pending: ${gateWords(ticket.gate)}. Nothing more was sent.${kept}`);
          return;
        }
      }
      // Still pending, or the read failed: the decision below names the pending gate, so it
      // cannot land twice either way.
    }
    const result = await host.callTool(tool, {
      ref: identifier,
      view: "thread",
      expected_gate_state: "pending",
      ...(requestedAt ? { expected_gate_requested_at: requestedAt } : {}),
      ...(approve ? {} : { comment: draft.note }),
      ...ws(host),
    });
    state.pending.delete(pendingKey);
    state.uncertain.delete(pendingKey);
    if (result.isError) {
      // Decided since the card read it: its buttons go until the ticket is read again.
      if (refusalCode(result) === "conflict") state.staleGate.add(key);
      say(host, `${sentence(refusal(result))}${refusalCode(result) === "conflict" ? " Refresh to see it as it stands." : " Nothing was changed."}${kept}`, "error");
      return;
    }
    const decision = isRecord(result.structuredContent) && isRecord(result.structuredContent.decision) ? result.structuredContent.decision : {};
    const by = typeof decision.by === "string" && decision.by !== "" ? decision.by : null;
    if (!approve) draft.note = "";
    if (state.compose?.key === key && state.compose.mode !== "edit") state.compose = null;
    state.outcomes.set(key, { kind: "decision", text: `${approve ? "Approved" : "Sent back"}${by ? ` by ${by}` : ""} · ${nowTime(host)} · from the thread` });
    const ticket = readTicket(result);
    if (ticket) adopt(key, ticket);
    else state.staleGate.add(key);
    say(host, `${approve ? `Approved ${identifier}.` : `Sent ${identifier} back with your note.`}${by ? ` Recorded as ${by}.` : ""} Rows keep their place until you refresh.`);
  } catch (error) {
    state.pending.delete(pendingKey);
    state.uncertain.add(pendingKey);
    say(
      host,
      `${approve ? "Approve" : "Send back"} was not confirmed: ${sentence(errorText(error))}${kept} Trying again reads ${identifier} first, so it is never decided twice.`,
      "error",
    );
  }
}

/** Post the person's comment once: its retry key makes a repeat after a lost answer a replay. */
async function postComment(host: ViewHost, item: Item): Promise<void> {
  const key = keyOf(item);
  const identifier = item.issue?.identifier;
  const pendingKey = `comment:${key}`;
  const draft = draftFor(key);
  const body = draft.comment;
  if (!identifier || body.trim() === "" || state.pending.has(pendingKey) || !canCall(host)) return;
  draft.commentKey ??= retryKey();
  // After a lost answer the key goes out with the words it was first sent with, whatever is in
  // the field now: if they landed, the server replays them and nothing is posted twice.
  const sent = draft.unconfirmed ?? body;
  state.pending.add(pendingKey);
  say(host, `Asking the host to post your comment on ${identifier}…`);
  try {
    const result = await host.callTool("comment_from_view", { ref: identifier, body: sent, idempotency_key: draft.commentKey, view: "thread", ...ws(host) });
    state.pending.delete(pendingKey);
    if (result.isError) {
      say(host, `${sentence(refusal(result))} Your comment is kept.`, "error");
      return;
    }
    const answer = isRecord(result.structuredContent) ? result.structuredContent : {};
    const by = typeof answer.by === "string" && answer.by !== "" ? answer.by : null;
    const ticket = readTicket(result);
    if (answer.replayed === true && sent.trim() !== body.trim()) {
      // The lost comment had landed; the changed words were not sent. They stay in the field,
      // and the next Comment posts them as a comment of their own.
      Object.assign(draft, { commentKey: null, unconfirmed: null });
      if (ticket) adopt(key, ticket);
      say(host, `Your earlier comment on ${identifier} had already been posted, so it was not posted twice. Your changed words were not sent; Comment again to add them.`);
      return;
    }
    Object.assign(draft, { comment: "", commentKey: null, unconfirmed: null });
    if (state.compose?.key === key && state.compose.mode === "comment") state.compose = null;
    if (ticket) adopt(key, ticket);
    state.outcomes.set(key, { kind: "comment", text: `Commented${by ? ` as ${by}` : ""} · ${nowTime(host)}` });
    say(host, answer.replayed === true ? `Your comment on ${identifier} had already been posted; it was not posted twice.` : `Commented on ${identifier}${by ? ` as ${by}` : ""}.`);
  } catch (error) {
    state.pending.delete(pendingKey);
    draft.unconfirmed = sent;
    say(host, `Your comment was not confirmed: ${sentence(errorText(error))} It is kept; Comment again sends it once, never twice.`, "error");
  }
}

/** Save the title and description against what the edit started from. */
async function saveEdit(host: ViewHost, item: Item): Promise<void> {
  const key = keyOf(item);
  const identifier = item.issue?.identifier;
  const pendingKey = `edit:${key}`;
  const draft = draftFor(key);
  const base = draft.base;
  if (!identifier || base === null || state.pending.has(pendingKey) || !canCall(host)) return;
  const patch: Record<string, string> = {};
  if (draft.title.trim() !== base.title.trim()) patch.title = draft.title.trim();
  if (draft.description.trim() !== base.description.trim()) patch.description = draft.description;
  if (draft.title.trim() === "") {
    say(host, "A title cannot be empty.", "error");
    return;
  }
  if (Object.keys(patch).length === 0) {
    state.compose = null;
    say(host, "Nothing changed; nothing was saved.");
    return;
  }
  state.pending.add(pendingKey);
  say(host, `Asking the host to save ${identifier}…`);
  try {
    const result = await host.callTool("edit_from_view", { ref: identifier, ...patch, base: { title: base.title, description: base.description }, view: "thread", ...ws(host) });
    state.pending.delete(pendingKey);
    if (result.isError) {
      const stale = refusalCode(result) === "conflict";
      if (stale) state.rebase.add(key);
      say(host, `${sentence(refusal(result))}${stale ? " Your edit is kept: refresh this item (the time above) to see theirs, then save again." : " Your edit is kept."}`, "error");
      return;
    }
    const answer = isRecord(result.structuredContent) ? result.structuredContent : {};
    const by = typeof answer.by === "string" && answer.by !== "" ? answer.by : null;
    const changed = Array.isArray(answer.changed) ? answer.changed.filter((field): field is string => typeof field === "string") : [];
    state.compose = null;
    draft.base = null;
    const ticket = readTicket(result);
    if (ticket) adopt(key, ticket);
    state.outcomes.set(key, { kind: "edit", text: `Edited${by ? ` by ${by}` : ""} · ${nowTime(host)}` });
    say(host, changed.length === 0 ? `${identifier} already read that way; nothing was written again.` : `Saved the ${changed.join(" and ")} of ${identifier}${by ? ` as ${by}` : ""}.`);
    root.querySelector<HTMLElement>('[data-action="edit"]')?.focus({ preventScroll: true });
  } catch (error) {
    state.pending.delete(pendingKey);
    say(host, `Your edit was not confirmed: ${sentence(errorText(error))} It is kept; Save again writes it once, and a save that already landed is not written twice.`, "error");
  }
}

// ---------- words ----------

const words = (text: string): string => text.replace(/_/g, " ");

/** A reason as a sentence: it ends with a stop, so another sentence can follow it. */
const sentence = (text: string): string => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

function ago(seconds: number): string {
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function checkWords(pr: PullRequest): string {
  if (!pr.checks) return "checks unknown";
  if (pr.checks.state === "failing") return `checks failing${pr.checks.failing.length > 0 ? ` (${pr.checks.failing.join(", ")})` : ""}`;
  return pr.checks.state === "passing" ? "checks passed" : "checks pending";
}

function prAge(pr: PullRequest): string {
  return pr.ageSeconds === null ? "never read here" : `checked ${ago(pr.ageSeconds)}`;
}

/** How many new things an item's changes add up to: comments and events by count, the rest one each. */
function newCount(item: Item): number {
  return item.changes.reduce((sum, change) => sum + (change.type === "comments" || change.type === "events" ? change.count : 1), 0);
}

function changeWords(change: Change): string {
  switch (change.type) {
    case "comments":
      return `${change.count} comment${change.count === 1 ? "" : "s"}${change.latest ? ` (latest from ${change.latest.author}: “${change.latest.preview.replace(/\s+/g, " ").trim()}”)` : ""}`;
    case "events":
      return `${change.count} event${change.count === 1 ? "" : "s"} (${Object.entries(change.kinds)
        .map(([kind, n]) => `${words(kind)}${n > 1 ? ` ×${n}` : ""}`)
        .join(", ")})`;
    case "status":
      return `status ${change.from ? words(change.from) : "changed"} → ${words(change.to)}`;
    case "gate":
      return `gate ${change.from ? words(change.from) : "none"} → ${change.to ? words(change.to) : "none"}`;
    case "milestone_progress":
      return `progress ${change.from.done}/${change.from.countable} → ${change.to.done}/${change.to.countable} done`;
    case "pull_requests": {
      const parts = [`pull request${change.keys.length === 1 ? "" : "s"} updated${change.keys.length > 0 ? ` (${change.keys.join(", ")})` : ""}`];
      if (change.state) parts.push(`${change.state.from ?? "unknown"} → ${change.state.to ?? "unknown"}`);
      if (change.checks.from !== change.checks.to) parts.push(`checks ${change.checks.from ?? "unknown"} → ${change.checks.to ?? "unknown"}`);
      return parts.join(", ");
    }
  }
}

/** The short form a row's meta line carries. */
function changeShort(change: Change): string {
  switch (change.type) {
    case "comments":
      return `${change.count} comment${change.count === 1 ? "" : "s"}`;
    case "events":
      return `${change.count} event${change.count === 1 ? "" : "s"}`;
    case "status":
      return `now ${words(change.to)}`;
    case "gate":
      return change.to ? `gate ${words(change.to)}` : "gate cleared";
    case "milestone_progress":
      return `${change.to.done}/${change.to.countable} done`;
    case "pull_requests":
      return change.checks.to === "failing" ? "checks failing" : change.state?.to ? `PR ${change.state.to}` : "PR updated";
  }
}

const STATUS_MARKS: Record<string, [IconName, string | null]> = {
  done: ["done", "done"],
  active: ["active", "active"],
  review: ["review", "decision"],
  blocked: ["blocked", "blocked"],
  cancelled: ["x", null],
};

/** A row's mark: one shape per meaning, so colour is never the only signal. */
function rowMark(item: Item): SVGSVGElement {
  if (item.missing) return mark("blocked", null, "Not readable");
  if (item.pullRequest) {
    const checks = item.pullRequest.checks?.state;
    return mark("pr", checks === "failing" ? "failed" : item.pullRequest.state === "merged" ? "done" : null, `Pull request${checks ? `, checks ${checks}` : ""}`);
  }
  if (item.needsYou.includes("gate")) return mark("gate", "decision", "Needs a decision");
  if (item.needsYou.includes("questions")) return mark("question", "decision", "Open question");
  if (item.needsYou.includes("review")) return mark("review", "decision", "Needs a review");
  if (item.group === "blocked") return mark("blocked", "blocked", "Blocked");
  const [name, tone] = STATUS_MARKS[item.issue?.statusCategory ?? ""] ?? ["todo", null];
  return mark(name, tone, item.issue ? words(item.issue.status) : null);
}

/** Who has it: the holder of a claim, else the assignee. */
function who(item: Item): string | null {
  return item.issue?.holder ?? item.issue?.assignee ?? null;
}

/** A row's one-line detail, in the order a person needs it. */
function rowMeta(item: Item): Array<Node | string> {
  const parts: Array<Node | string> = [];
  const fresh = !state.acked.has(keyOf(item)) && item.changes.length > 0;
  if (fresh) parts.push(h("span", { class: "view-new", "data-new": String(newCount(item)) }, `${newCount(item)} new`));
  else if (state.acked.has(keyOf(item))) parts.push(h("span", { class: "view-read", "data-read": "" }, "read"));
  const add = (part: Node | string) => {
    if (parts.length > 0) parts.push(parts.length === 1 && (fresh || state.acked.has(keyOf(item))) ? " " : " · ");
    parts.push(part);
  };
  if (item.missing) {
    add(item.missing.message);
    return parts;
  }
  if (item.pullRequest) {
    const pr = item.pullRequest;
    add(h("strong", {}, checkWords(pr)));
    if (pr.state) add(pr.state);
    add(prAge(pr));
    if (pr.linkedTo.length > 0) add(`on ${pr.linkedTo.join(", ")}`);
    return parts;
  }
  const issue = item.issue!;
  const outcome = state.outcomes.get(keyOf(item));
  if (outcome) add(h("strong", { "data-outcome": outcome.kind }, outcome.text));
  if (outcome?.kind === "decision") {
    // Decided here: what it is now, not what it waited on.
    add(words(issue.status));
  } else if (item.needsYou.includes("gate") && issue.gate) {
    add(h("strong", {}, "Approval"));
    parts.push(` waiting on ${issue.gate.owner ?? "a person"}${issue.gate.requestedBy ? `, asked by ${issue.gate.requestedBy}` : ""}`);
  } else if (item.needsYou.includes("questions") && item.openQuestions) {
    add(h("strong", {}, item.openQuestions.count === 1 ? "Question" : `${item.openQuestions.count} questions`));
    if (item.openQuestions.first[0]) parts.push(`: ${item.openQuestions.first[0]}`);
  } else if (item.needsYou.includes("review")) {
    add(h("strong", {}, "Review"));
    parts.push(` · ${words(issue.status)}`);
  } else if (item.blockedBy.count > 0) {
    add(h("strong", {}, "Blocked"));
    parts.push(` by ${item.blockedBy.identifiers.join(", ")}${item.blockedBy.count > item.blockedBy.identifiers.length ? ` and ${item.blockedBy.count - item.blockedBy.identifiers.length} more` : ""}`);
  } else if (issue.statusCategory === "blocked") {
    add(h("strong", {}, "Blocked"));
    if (issue.unblockOwner) parts.push(`, waiting on ${issue.unblockOwner}`);
  } else if (fresh) {
    add(item.changes.map(changeShort).join(" · "));
  } else {
    add(words(issue.status));
    if (who(item)) add(who(item)!);
  }
  if (item.milestone && !fresh) add(`${item.milestone.done}/${item.milestone.countable} done`);
  // The newest linked pull request, unless the change summary already says what it did.
  const pr = item.pullRequests.items[item.pullRequests.items.length - 1];
  if (pr && !(fresh && item.changes.some((change) => change.type === "pull_requests"))) add(`${pr.key.replace(/^.*#/, "PR #")} ${checkWords(pr)}`);
  return parts;
}

// ---------- the list ----------

function rowFor(host: ViewHost, item: Item, index: number, groupKey: string): HTMLElement {
  const key = keyOf(item);
  const unfolded = state.unfolded.has(groupKey);
  const name = item.missing ? (item.ref.kind === "issue" ? "Record" : "Pull request") : nameOf(item);
  const title = item.missing ? "No longer readable" : item.issue?.title ?? item.pullRequest?.title ?? "";
  const link = h(
    "button",
    {
      class: "view-row-link",
      type: "button",
      "data-action": "inspect",
      "aria-label": `Open ${name}${title ? `: ${title}` : ""} in this card`,
    },
    h("span", { class: "view-ref" }, item.pullRequest ? item.pullRequest.key.replace(/^.*#/, "PR #") : name),
    " ",
    h("span", { class: item.missing ? "view-row-title view-muted" : "view-row-title" }, title),
  );
  link.addEventListener("click", () => inspect(host, item));
  const act: Array<HTMLElement | SVGSVGElement> = [];
  if (item.missing && savedThread() && canCall(host)) act.push(stopButton(host, item));
  if (canApprove(host, item)) act.push(approveButton(host, item));
  if (item.needsYou.includes("questions") && item.issue && (isIdea(item) || item.issue.ideaNumber) && canCall(host)) {
    const answer = h(
      "button",
      { class: "view-button", type: "button", "data-action": "answer-row", "aria-label": `Answer the open question on ${nameOf(item)}`, title: "Opens the idea with the answer field ready. The host asks first before anything is recorded." },
      "Answer",
    );
    answer.addEventListener("click", () => {
      state.answering = { key, position: null };
      inspect(host, item);
    });
    act.push(answer);
  }
  act.push(icon("right", "view-icon view-chevron"));
  return h(
    "li",
    {
      class: "view-row thread-row",
      "data-row": key,
      "data-group": item.group,
      ...(item.group === "unchanged" ? { "data-quiet": "" } : {}),
      ...(state.selected === key ? { "data-selected": "" } : {}),
      ...(state.acked.has(key) ? { "data-acked": "" } : {}),
      ...(unfolded && index === FOLDED_ROWS ? { "data-fold-start": "" } : {}),
    },
    rowMark(item),
    h("p", { class: "view-row-head" }, link),
    h("p", { class: "view-row-meta" }, ...rowMeta(item)),
    h("div", { class: "view-row-act" }, ...act),
  );
}

/** A gate this card can decide: pending as last read, no refusal since, and a host that calls tools. */
function canApprove(host: ViewHost, item: Item): boolean {
  const key = keyOf(item);
  const detail = state.details.get(key);
  const gate = detail?.state === "read" ? detail.ticket.gate : item.issue?.gate;
  return canCall(host) && !state.staleGate.has(key) && item.needsYou.includes("gate") && gate?.state === "pending";
}

function approveButton(host: ViewHost, item: Item): HTMLButtonElement {
  const identifier = item.issue!.identifier;
  const button = h(
    "button",
    {
      class: "view-button view-button-primary",
      type: "button",
      "data-action": "approve",
      "aria-label": `Approve the gate on ${identifier}`,
      title: `Approve the gate on ${identifier}. The host asks first; it is recorded under your name on this machine, else the gate's owner.`,
    },
    "Approve",
  );
  button.disabled = state.pending.has(`decide:${keyOf(item)}`);
  button.addEventListener("click", () => void decide(host, item, APPROVE_TOOL));
  return button;
}

function stopButton(host: ViewHost, item: Item, label = "Stop tracking"): HTMLButtonElement {
  const button = h(
    "button",
    {
      class: "view-button",
      type: "button",
      "data-action": "stop",
      title: `Stop following ${nameOf(item)} in this thread. The item itself, its gate and the queue are untouched. The host asks first.`,
      "aria-label": `Stop tracking ${nameOf(item)}`,
    },
    label,
  );
  button.disabled = state.pending.has(`stop:${keyOf(item)}`);
  button.addEventListener("click", () => void stopTracking(host, item));
  return button;
}

/** A group of rows, folded past {@link FOLDED_ROWS}; unfolding reads nothing. */
function group(host: ViewHost, options: { key: string; label: string; items: Item[]; aside?: Node | string | null; push?: HTMLElement | null }): HTMLElement | null {
  const { key, label, items } = options;
  if (items.length === 0) return null;
  // Back lands on the row it left: a selected row past the fold keeps the group unfolded.
  const selectedAt = items.findIndex((item) => keyOf(item) === state.selected);
  if (selectedAt >= FOLDED_ROWS) state.unfolded.add(key);
  const unfolded = state.unfolded.has(key);
  const visible = unfolded ? items : items.slice(0, FOLDED_ROWS);
  let more: HTMLElement | null = null;
  if (items.length > visible.length) {
    const button = h("button", { class: "view-link", type: "button", "data-action": "show-all", "data-focus-key": `show-all:${key}` }, `Show ${items.length - visible.length} more`);
    button.addEventListener("click", () => {
      state.unfolded.add(key);
      draw(host);
      root.querySelector<HTMLElement>(`[data-group-key="${key}"] [data-fold-start] [data-action="inspect"]`)?.focus();
    });
    more = h("p", {}, button);
  }
  return h(
    "section",
    { class: "view-group", "data-group-key": key, "aria-label": label },
    h("h2", { class: "view-group-head" }, label, h("span", { class: "view-count", "data-count": String(items.length) }, String(items.length)), options.aside ? h("span", { class: "view-aside" }, options.aside) : null, options.push ?? null),
    h("ul", { class: "view-rows" }, ...visible.map((item, index) => rowFor(host, item, index, key))),
    more,
  );
}

/** The person a card's plan write is recorded under is unknown here: say how to name them. */
function personHint(card: Card): HTMLElement | null {
  if (card.person?.name !== null || card.person === undefined) return null;
  return h(
    "p",
    { class: "view-note", "data-person-missing": "" },
    icon("alert"),
    h("span", {}, "What you capture, ask or answer here is recorded under your name, and this machine has none yet. Set it, then refresh: ", h("span", { class: "view-mono" }, 'staple config set humanName "Your Name"')),
  );
}

function captureField(host: ViewHost, focus: boolean): HTMLElement {
  const hint = state.card ? personHint(state.card) : null;
  const back = h("button", { class: "view-link", type: "button", "data-action": "track-mode", title: "Track an existing ticket, idea or pull request instead" }, "Track instead");
  back.addEventListener("click", () => {
    state.capturing = false;
    draw(host);
    root.querySelector<HTMLElement>('[data-focus-key="track-field"]')?.focus();
  });
  if (hint) return h("div", { class: "thread-capture", "data-capture": "" }, hint, h("p", {}, back));
  const input = h("input", {
    class: "view-field",
    type: "text",
    "data-focus-key": "capture-field",
    "aria-label": "New idea, in a line",
    placeholder: "The idea, in a line",
    autocomplete: "off",
  });
  input.value = state.draft;
  input.addEventListener("input", () => {
    state.draft = input.value;
    // Another draft is another idea: a retry is the same text only.
    state.captureKey = null;
    button.disabled = state.pending.has("capture") || input.value.trim() === "";
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void captureIdea(host);
    } else if (event.key === "Escape") {
      state.capturing = false;
      state.tracking = false;
      draw(host);
      root.querySelector<HTMLElement>('[data-action="track-toggle"]')?.focus();
    }
  });
  const button = h(
    "button",
    { class: "view-button view-button-primary", type: "button", "data-action": "capture", title: "Capture it as a raw idea under your name and track it here. The host asks first." },
    "Capture",
  );
  button.disabled = state.pending.has("capture") || state.draft.trim() === "";
  button.addEventListener("click", () => void captureIdea(host));
  if (focus) requestAnimationFrame(() => input.focus());
  return h("div", { class: "thread-capture", "data-capture": "" }, h("div", { class: "view-field-row" }, input, button), h("p", {}, back));
}

function trackField(host: ViewHost, focus: boolean): HTMLElement {
  if (state.capturing) return captureField(host, focus);
  const input = h("input", {
    class: "view-field",
    type: "text",
    "data-focus-key": "track-field",
    "aria-label": "Reference to track",
    placeholder: "Ticket, idea or PR link",
    autocomplete: "off",
    spellcheck: "false",
  });
  input.value = state.draft;
  input.addEventListener("input", () => {
    state.draft = input.value;
    button.disabled = state.pending.has("track") || input.value.trim() === "";
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void track(host);
    } else if (event.key === "Escape" && state.tracking) {
      state.tracking = false;
      draw(host);
      root.querySelector<HTMLElement>('[data-action="track-toggle"]')?.focus();
    }
  });
  const button = h(
    "button",
    { class: "view-button view-button-primary", type: "button", "data-action": "track", title: "Follow it in this thread. The item itself is untouched. The host asks first." },
    "Track",
  );
  button.disabled = state.pending.has("track") || state.draft.trim() === "";
  button.addEventListener("click", () => void track(host));
  const capture = h("button", { class: "view-button", type: "button", "data-action": "capture-mode", title: "Capture a new idea here instead of tracking existing work" }, "New idea");
  capture.addEventListener("click", () => {
    state.capturing = true;
    state.tracking = true;
    draw(host);
    root.querySelector<HTMLElement>('[data-focus-key="capture-field"], [data-action="track-mode"]')?.focus();
  });
  if (focus) requestAnimationFrame(() => input.focus());
  return h("div", { class: "view-field-row", "data-track": "" }, input, button, capture);
}

function strip(tone: "warning" | "danger" | null, iconName: IconName, lead: string, rest: string, action: HTMLElement | null, attributes: Record<string, string> = {}): HTMLElement {
  return h(
    "div",
    { class: "view-band view-strip", ...(tone ? { "data-tone": tone } : {}), role: tone === "danger" ? "alert" : "status", ...attributes },
    h("p", { class: "view-band-line" }, icon(iconName), h("span", {}, h("strong", {}, lead), ` ${rest}`)),
    action,
  );
}

/** The strips over the list: a closed host, a host without tool calls, a failed refresh, an old snapshot. */
function strips(card: Card, host: ViewHost): Array<HTMLElement | null> {
  const time = clockTime(card.asOf, host);
  if (state.tornDown) {
    return [strip(null, "x", "The host closed this card.", `It still reads as of ${time}, but its buttons are off. Ask the agent for a fresh one: “show this thread”.`, null, { "data-closed": "" })];
  }
  if (host.canCallTools === false) {
    const sample = state.items.find((item) => item.issue)?.issue?.identifier ?? "APP-12";
    return [strip(null, "alert", "Read-only here.", `This host draws cards but does not let them call tools. Say it instead: “show ${sample}”, “stop tracking ${sample}”.`, null, { "data-toolless": "" })];
  }
  const out: Array<HTMLElement | null> = [];
  if (state.refreshFailed) {
    const retry = h("button", { class: "view-button", type: "button", "data-action": "retry-refresh" }, "Try again");
    retry.disabled = state.pending.has("refresh");
    retry.addEventListener("click", () => void refresh(host));
    out.push(
      strip(
        "danger",
        "alert",
        "Refresh failed",
        `at ${clockTime(state.refreshFailed.at, host)}: ${sentence(state.refreshFailed.why)} Still showing ${time}; unread changes are kept.`,
        retry,
        { "data-refresh-failed": "" },
      ),
    );
  } else {
    const age = Date.now() - new Date(card.asOf).getTime();
    if (age > STALE_MS) {
      const again = h("button", { class: "view-button view-button-primary", type: "button", "data-action": "refresh-stale" }, "Refresh");
      again.disabled = state.pending.has("refresh");
      again.addEventListener("click", () => void refresh(host));
      out.push(strip("warning", "clock", `${duration(age / 1000)} old.`, `Read ${formatAt(card.asOf, host, { weekday: "short", hour: "2-digit", minute: "2-digit" })}. Refresh before you decide anything here.`, again, { "data-stale": "" }));
    }
  }
  return out;
}

function emptyState(card: Card, host: ViewHost): HTMLElement {
  const canTrack = canCall(host) && trackThread(host) !== null;
  if (card.kind === "list") {
    return h(
      "div",
      { class: "view-empty", "data-empty": "list" },
      h("p", { class: "view-empty-title" }, "None of these name an item here"),
      h("p", { class: "view-muted" }, card.unresolved.length > 0 ? `Named nothing in ${card.workspace}: ${card.unresolved.join(", ")}.` : "The list was empty."),
    );
  }
  return h(
    "div",
    { class: "view-empty", "data-empty": card.kind },
    h("p", { class: "view-empty-title" }, "Nothing is tracked here yet"),
    h(
      "p",
      { class: "view-muted" },
      canTrack
        ? "Tickets this conversation creates or claims appear on their own. Add anything else by reference."
        : "Tickets this conversation creates or claims appear on their own. Ask the agent to follow anything else.",
    ),
    canTrack ? trackField(host, false) : null,
  );
}

function bar(lead: HTMLElement, snapshot: HTMLElement | null, open: HTMLElement | null, extra: HTMLElement | null = null): HTMLElement {
  return h("header", { class: "card-bar" }, h("div", { class: "card-bar-lead" }, lead), h("div", { class: "card-tools" }, extra, snapshot, open));
}

/**
 * Where an item opens in Staple, on every destination the list's links name: a ticket's detail,
 * an idea's Plan panel, and a linked pull request's owning ticket (the first it is linked on), so
 * the review is read with its ticket. Null for an item with nothing in Staple to open.
 */
function itemLinks(card: Card, item: Item): { links: OpenLinks; what: string } | null {
  // An idea with an idea number opens its Plan panel, as show_ticket's link for it does.
  if (item.issue) return { links: linksTo(card, { issue: item.issue.identifier, plan: item.issue.kind === "idea" && /^I-[A-Z]+-\d+(\+\d+)?$/.test(item.issue.identifier) }), what: item.issue.identifier };
  const owner = item.pullRequest?.linkedTo[0];
  return owner ? { links: linksTo(card, { issue: owner }), what: owner } : null;
}

function listSnapshot(card: Card, host: ViewHost): HTMLElement {
  return snapshotControl({
    asOf: card.asOf,
    host,
    reading: state.pending.has("refresh"),
    canRead: canCall(host),
    onRefresh: () => void refresh(host),
  });
}

function drawList(card: Card, host: ViewHost): HTMLElement {
  const items = state.items;
  const saved = card.kind === "selection";
  const decisions = items.filter((item) => item.group === "needs_you" || item.group === "blocked");
  const changed = items.filter((item) => item.group === "changed");
  const rest = items.filter((item) => item.group === "unchanged");
  const missing = items.filter((item) => item.group === "missing");
  const toRead = unread(items);
  const canTrack = canCall(host) && trackThread(host) !== null;

  let toggle: HTMLElement | null = null;
  if (canTrack && state.page.total > 0) {
    toggle = h(
      "button",
      {
        class: "view-button view-button-icon",
        type: "button",
        "data-action": "track-toggle",
        "aria-expanded": state.tracking ? "true" : "false",
        "aria-label": "Track an item in this thread",
        title: "Track a ticket, epic, milestone, idea or pull request here",
      },
      icon("plus"),
    );
    toggle.addEventListener("click", () => {
      state.tracking = !state.tracking;
      draw(host);
      if (!state.tracking) root.querySelector<HTMLElement>('[data-action="track-toggle"]')?.focus();
    });
  }

  let markButton: HTMLElement | null = null;
  if (saved && canCall(host) && toRead.length > 0) {
    markButton = h(
      "button",
      { class: "view-link view-push", type: "button", "data-action": "mark-read", title: "Acknowledge these changes. Opening an item marks it read too. The host asks first." },
      "Mark read",
    );
    (markButton as HTMLButtonElement).disabled = state.pending.has("mark");
    markButton.addEventListener("click", () => void markRead(host, toRead));
  }
  const readAts = [...new Set(changed.map((item) => item.read.at).filter((at): at is string => at !== null))];
  const since = readAts.length === 1 ? `since you read at ${clockTime(readAts[0]!, host)}` : "since your last read";

  // A closed card offers nothing to click: its links go too.
  const open = openInStaple({ links: card, what: `the ${card.workspace} workspace`, key: "list", host, live: !state.tornDown, rerender: () => rerender(host) });
  const empty = items.length === 0 && state.page.total === 0;
  const loaded = items.length;
  let footMore: HTMLElement | null = null;
  if (state.page.next !== null && canCall(host)) {
    const remaining = state.page.total - loaded;
    const more = h(
      "button",
      { class: "view-button", type: "button", "data-action": "load-more", title: `Reads the next ${Math.max(0, remaining)} through the host` },
      state.pending.has("more") ? "Reading…" : `Load ${Math.max(0, remaining)} more`,
    );
    (more as HTMLButtonElement).disabled = state.pending.has("more");
    more.addEventListener("click", () => void loadMore(host));
    footMore = more;
  }
  const unchangedLabel = saved ? "Unchanged" : "Other items";
  const unchangedGroup =
    rest.length > FOLDED_ROWS && (decisions.length > 0 || changed.length > 0)
      ? disclosure({
          key: "unchanged",
          open: state.open,
          attributes: { "data-group-key": "unchanged-fold" },
          summary: [unchangedLabel, h("span", { class: "view-count" }, `${rest.length}`), h("span", { class: "view-aside" }, rest.slice(0, 3).map(nameOf).join(", ") + (rest.length > 3 ? "…" : ""))],
          body: h("div", { class: "view-more-body" }, group(host, { key: "unchanged", label: unchangedLabel, items: rest })!),
        })
      : group(host, { key: "unchanged", label: unchangedLabel, items: rest });
  // A row selected inside the folded Unchanged opens it, so Back lands on the row.
  if (unchangedGroup instanceof HTMLDetailsElement && rest.some((item) => keyOf(item) === state.selected)) {
    unchangedGroup.open = true;
    state.open.add("unchanged");
  }

  return h(
    "article",
    {
      class: "view-card card-compact thread",
      "data-view": "thread",
      "data-kind": card.kind,
      "data-total": String(state.page.total),
      "aria-label": "Work tracked in this thread",
    },
    bar(h("h1", { class: "card-name" }, "In this thread"), listSnapshot(card, host), open.control, toggle),
    open.chooser,
    state.tracking && canTrack && !empty ? trackField(host, true) : null,
    ...strips(card, host),
    card.kind === "list" && !empty
      ? h("p", { class: "view-note", "data-one-off": "" }, icon("alert"), h("span", {}, "A one-off list: nothing is saved, so it keeps no read history. Ask the agent to follow these to track their changes."))
      : null,
    empty ? emptyState(card, host) : null,
    // Mark read covers every change on screen; it sits on Changed, or on the decisions when only they changed.
    group(host, { key: "decisions", label: "Decisions and blockers", items: decisions, push: changed.length === 0 ? markButton : null }),
    group(host, { key: "changed", label: "Changed", items: changed, aside: since, push: markButton }),
    unchangedGroup,
    group(host, { key: "missing", label: "Not readable", items: missing }),
    card.unresolved.length > 0 && !empty ? h("p", { class: "view-note", "data-unresolved": "" }, `Named nothing here: ${card.unresolved.join(", ")}`) : null,
    h(
      "footer",
      { class: "card-foot" },
      open.note,
      noteElement(),
      h(
        "span",
        { class: "thread-summary" },
        state.page.next !== null || loaded < state.page.total
          ? `${loaded} of ${state.page.total} ${saved ? "tracked" : "listed"} are loaded · ${card.workspace}`
          : `${state.page.total} ${saved || card.kind === "unbound" ? "tracked" : "listed"} · ${card.workspace}`,
      ),
      footMore,
      queueLink(card, host),
    ),
  );
}

/** Workspace queue · N ready: the queue is its own card, so this asks the agent to show it. */
function queueLink(card: Card, host: ViewHost): HTMLElement | null {
  if (!card.queue || !canCall(host)) return null;
  const link = h(
    "button",
    { class: "view-link thread-queue", type: "button", "data-action": "queue", title: "Ask the agent to show the workspace queue. The host may ask first." },
    `Workspace queue · ${card.queue.ready} ready`,
    icon("right"),
  );
  (link as HTMLButtonElement).disabled = state.pending.has("queue");
  link.addEventListener("click", () => void askForQueue(host, card.workspace));
  return link;
}

function noteElement(): HTMLElement | null {
  if (!state.note) return null;
  return h(
    "p",
    {
      class: "view-note thread-note",
      role: "status",
      "data-action-note": "",
      "data-focus-fallback": "",
      "data-focus-key": "note",
      tabindex: "-1",
      "data-tone": state.noteTone === "error" ? "error" : "ok",
    },
    state.noteTone === "error" ? icon("alert") : icon("check"),
    h("span", {}, state.note),
  );
}

// ---------- the item page ----------

const CRITERION_MARKS: Record<string, [IconName, string | null, string]> = {
  met: ["done", "done", "Met"],
  unmet: ["unmet", "blocked", "Not met"],
  open: ["open", null, "To check"],
};

function section(label: string, attributes: Record<string, string>, ...children: Array<Node | null>): HTMLElement {
  return h("section", { class: "view-group thread-section", "aria-label": label, ...attributes }, h("h2", { class: "view-group-head" }, label), ...children);
}

function pullRequestRows(host: ViewHost, prs: PullRequest[]): HTMLElement {
  return h(
    "ul",
    { class: "view-rows view-rows-stacked" },
    ...prs.map((pr) => {
      const open = state.tornDown ? null : h("button", { class: "view-button view-button-quiet", type: "button", "data-action": "open-pr", "aria-label": `Open ${pr.key}`, title: `Ask the host to open ${pr.key}` }, icon("external"));
      open?.addEventListener("click", () => void openLink(host, pr.url));
      return h(
        "li",
        { class: "view-row", "data-pr": pr.key },
        mark("pr", pr.checks?.state === "failing" ? "failed" : pr.state === "merged" ? "done" : null, null),
        h("p", { class: "view-row-head" }, h("span", { class: "view-ref" }, pr.key), " ", h("span", { class: "view-row-title" }, pr.title ?? "")),
        h("p", { class: "view-row-meta" }, [pr.state ?? "state unknown", checkWords(pr), prAge(pr), "provider review unknown"].join(" · ")),
        h("div", { class: "view-row-act" }, open),
      );
    }),
  );
}

/** A ticket's own read: its criteria (unless the page lists a milestone's already) and its details. */
function ticketSections(detail: Detail | undefined, criteriaShown = false): Array<HTMLElement | null> {
  if (detail?.state !== "read") return [];
  const ticket = detail.ticket;
  const out: Array<HTMLElement | null> = [];
  if (ticket.criteria.length > 0 && !criteriaShown) {
    const open = ticket.criteria.filter((criterion) => criterion.mark !== "met").length;
    out.push(
      h(
        "section",
        { class: "view-group thread-section", "aria-label": "Done when", "data-criteria": String(ticket.criteria.length) },
        h("h2", { class: "view-group-head" }, "Done when", h("span", { class: "view-count" }, open === 0 ? "all met" : `${open} to check`)),
        h(
          "ul",
          { class: "thread-criteria" },
          ...ticket.criteria.map((criterion) => {
            const [name, tone, label] = CRITERION_MARKS[criterion.mark] ?? CRITERION_MARKS.open!;
            return h("li", { "data-mark": criterion.mark }, mark(name, tone, label), h("span", {}, criterion.text));
          }),
        ),
      ),
    );
  }
  const facts: HTMLElement[] = [];
  const fact = (term: string, value: Node | string) => facts.push(h("dt", {}, term), h("dd", {}, value));
  fact("Priority", ticket.priority);
  if (ticket.attempt) fact("Attempt", `#${ticket.attempt.ordinal} ${words(ticket.attempt.state)} · ${ticket.attempt.agent}`);
  if (ticket.branch) fact("Branch", h("span", { class: "view-mono" }, ticket.branch.name));
  const spent = spentWords(ticket.timing);
  if (spent) fact("Time", h("span", { class: spent.over ? "view-over" : "", "data-time": spent.over ? "over" : "within" }, spent.text));
  if (ticket.decision) fact("Gate", `${words(ticket.decision.state)}${ticket.decision.by ? ` by ${ticket.decision.by}` : ""}`);
  const summary = [ticket.attempt ? `attempt #${ticket.attempt.ordinal}` : null, spent?.text ?? null].filter((part): part is string => part !== null).join(" · ");
  out.push(
    disclosure({
      key: `details:${ticket.identifier}`,
      open: state.open,
      summary: ["Details", h("span", { class: "view-aside" }, summary)],
      body: h("div", { class: "view-more-body" }, h("dl", { class: "view-facts" }, ...facts)),
    }),
  );
  return out;
}

/** Who a click is recorded under, as the page says it before the person clicks. */
function recordedAs(ticket: TicketRead): string {
  if (ticket.person) return `Your click is recorded as ${ticket.person}.`;
  return ticket.gate ? `Your click is recorded as ${ticket.gate.owner}, the gate's owner: no name is set on this machine.` : "";
}

/** A comment or an edit from the card needs the person's name on this machine; without it, say how. */
function canWrite(host: ViewHost, ticket: TicketRead): boolean {
  return canCall(host) && typeof ticket.person === "string" && ticket.person !== "" && ticket.comments !== undefined;
}

/** The pending gate's Approve, Request changes and Comment, or the note form a send-back opens. */
function decisionControls(host: ViewHost, item: Item, ticket: TicketRead): HTMLElement[] {
  if (!canApprove(host, item) || ticket.actions?.approve === false) return [];
  const key = keyOf(item);
  const busy = state.pending.has(`decide:${key}`);
  const detail = recordedAs(ticket);
  const said = detail ? h("p", { class: "view-band-detail", "data-recorded-as": "" }, detail) : null;
  const compose = state.compose?.key === key ? state.compose : null;
  if (compose?.mode === "send-back") {
    const draft = draftFor(key);
    const field = h("textarea", {
      class: "view-field",
      rows: "3",
      "aria-label": "Note for the next agent",
      placeholder: "What should change? This becomes a comment on the ticket.",
      "data-focus-key": `note:${key}`,
    });
    field.value = draft.note;
    field.disabled = busy;
    const send = h("button", { class: "view-button view-button-primary", type: "button", "data-action": "send-back" }, busy ? "Sending…" : "Send back");
    const cancel = h("button", { class: "view-button", type: "button", "data-action": "cancel-send-back" }, "Cancel");
    send.disabled = busy || draft.note.trim() === "";
    cancel.disabled = busy;
    field.addEventListener("input", () => {
      draft.note = field.value;
      send.disabled = state.pending.has(`decide:${key}`) || field.value.trim() === "";
    });
    field.addEventListener("keydown", (event) => {
      if (event.key === "Escape") cancel.click();
    });
    send.addEventListener("click", () => void decide(host, item, SEND_BACK_TOOL));
    cancel.addEventListener("click", () => {
      state.compose = null;
      draw(host);
      root.querySelector<HTMLElement>('[data-action="request-changes"]')?.focus({ preventScroll: true });
    });
    return [h("p", { class: "view-band-line" }, h("span", {}, h("strong", {}, "Request changes"), ` · the note becomes a comment${ticket.assignee ? ` for ${ticket.assignee}` : ""}`)), field, h("div", { class: "view-buttons" }, send, cancel), said ?? h("span", { hidden: "" })];
  }
  if (compose?.mode === "comment" && compose.at === "band") return [commentForm(host, item, ticket), said ?? h("span", { hidden: "" })];
  const approve = approveButton(host, item);
  const request = h("button", { class: "view-button", type: "button", "data-action": "request-changes" }, "Request changes");
  request.disabled = busy || ticket.actions?.requestChanges === false;
  request.addEventListener("click", () => {
    state.compose = { key, mode: "send-back" };
    state.note = "";
    draw(host);
    root.querySelector<HTMLTextAreaElement>(`[data-focus-key="note:${CSS.escape(key)}"]`)?.focus();
  });
  const buttons: HTMLElement[] = [approve, request];
  if (canWrite(host, ticket)) {
    const comment = h("button", { class: "view-button view-button-quiet", type: "button", "data-action": "comment-band" }, "Comment");
    comment.addEventListener("click", () => openComment(host, key, "band"));
    buttons.push(comment);
  }
  return [h("div", { class: "view-buttons" }, ...buttons), said ?? h("span", { hidden: "" })];
}

function openComment(host: ViewHost, key: string, at: "band" | "foot"): void {
  state.compose = { key, mode: "comment", at };
  state.note = "";
  draw(host);
  root.querySelector<HTMLTextAreaElement>(`[data-focus-key="comment:${CSS.escape(key)}"]`)?.focus();
}

function commentForm(host: ViewHost, item: Item, ticket: TicketRead): HTMLElement {
  const key = keyOf(item);
  const draft = draftFor(key);
  const busy = state.pending.has(`comment:${key}`);
  const field = h("textarea", { class: "view-field", rows: "2", "aria-label": `Comment on ${ticket.identifier}`, placeholder: "Add a comment", "data-focus-key": `comment:${key}` });
  field.value = draft.comment;
  field.disabled = busy;
  const post = h("button", { class: "view-button view-button-primary", type: "button", "data-action": "post-comment" }, busy ? "Posting…" : "Comment");
  const cancel = h("button", { class: "view-button", type: "button", "data-action": "cancel-comment" }, "Cancel");
  post.disabled = busy || draft.comment.trim() === "";
  cancel.disabled = busy;
  field.addEventListener("input", () => {
    // Other words are another comment: the retry key belongs to the text it was sent with, unless
    // that send's answer was lost, when the key must go out once more to settle it.
    if (field.value.trim() !== draft.comment.trim() && draft.unconfirmed === null) draft.commentKey = null;
    draft.comment = field.value;
    post.disabled = state.pending.has(`comment:${key}`) || field.value.trim() === "";
  });
  field.addEventListener("keydown", (event) => {
    if (event.key === "Escape") cancel.click();
  });
  post.addEventListener("click", () => void postComment(host, item));
  cancel.addEventListener("click", () => {
    const at = state.compose?.at;
    state.compose = null;
    draw(host);
    root.querySelector<HTMLElement>(`[data-action="${at === "band" ? "comment-band" : "comment"}"]`)?.focus({ preventScroll: true });
  });
  const gatePending = ticket.gate?.state === "pending";
  return h(
    "div",
    { class: "thread-compose", "data-compose": "comment" },
    h("p", { class: "view-band-line" }, icon("plus"), h("span", {}, h("strong", {}, "Comment"), ` · recorded as ${ticket.person ?? "you"}${gatePending ? "; the gate stays pending" : ""}`)),
    field,
    h("div", { class: "view-buttons" }, post, cancel),
  );
}

function editForm(host: ViewHost, item: Item, ticket: TicketRead): HTMLElement {
  const key = keyOf(item);
  const draft = draftFor(key);
  const busy = state.pending.has(`edit:${key}`);
  const title = h("input", { class: "view-field", type: "text", "aria-label": "Title", "data-focus-key": `edit-title:${key}`, autocomplete: "off" });
  title.value = draft.title;
  const description = h("textarea", { class: "view-field", rows: "5", "aria-label": "Description", placeholder: "No description yet", "data-focus-key": `edit-description:${key}` });
  description.value = draft.description;
  title.disabled = busy;
  description.disabled = busy;
  const save = h("button", { class: "view-button view-button-primary", type: "button", "data-action": "save-edit" }, busy ? "Saving…" : "Save");
  const cancel = h("button", { class: "view-button", type: "button", "data-action": "cancel-edit" }, "Cancel");
  save.disabled = busy || draft.title.trim() === "";
  cancel.disabled = busy;
  title.addEventListener("input", () => {
    draft.title = title.value;
    save.disabled = state.pending.has(`edit:${key}`) || title.value.trim() === "";
  });
  description.addEventListener("input", () => {
    draft.description = description.value;
  });
  for (const field of [title, description] as HTMLElement[]) {
    field.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel.click();
      else if (event.key === "Enter" && field === title) {
        event.preventDefault();
        save.click();
      }
    });
  }
  save.addEventListener("click", () => void saveEdit(host, item));
  cancel.addEventListener("click", () => {
    state.compose = null;
    draft.base = null;
    draw(host);
    root.querySelector<HTMLElement>('[data-action="edit"]')?.focus({ preventScroll: true });
  });
  return h(
    "section",
    { class: "thread-compose", "data-compose": "edit", "aria-label": `Edit ${ticket.identifier}` },
    h("label", { class: "thread-label" }, "Title", title),
    h("label", { class: "thread-label" }, "Description", description),
    h("div", { class: "view-buttons" }, save, cancel),
    h("p", { class: "view-band-detail" }, `Recorded as ${ticket.person ?? "you"}. If somebody changes it first, nothing is overwritten.`),
  );
}

/** The ticket's description, folded: it opens without a call. */
function descriptionSection(ticket: TicketRead): HTMLElement | null {
  if (!ticket.description) return null;
  const preview = ticket.description.replace(/\s+/g, " ").trim();
  return disclosure({
    key: `description:${ticket.identifier}`,
    open: state.open,
    attributes: { "data-description": "" },
    summary: ["Description", h("span", { class: "view-aside" }, preview.length > 60 ? `${preview.slice(0, 59)}…` : preview)],
    body: h("div", { class: "view-more-body" }, h("p", { class: "thread-text" }, ticket.description)),
  });
}

/** The newest comments the card holds, folded, oldest first; the rest are in Staple. */
function commentsSection(host: ViewHost, ticket: TicketRead): HTMLElement | null {
  const comments = ticket.comments;
  if (!comments || comments.total === 0) return null;
  const latest = comments.latest[comments.latest.length - 1];
  return disclosure({
    key: `comments:${ticket.identifier}`,
    open: state.open,
    attributes: { "data-comments": String(comments.total) },
    summary: [
      "Comments",
      h("span", { class: "view-count" }, String(comments.total)),
      latest ? h("span", { class: "view-aside" }, `latest from ${latest.author} · ${clockTime(latest.at, host)}`) : null,
    ],
    body: h(
      "div",
      { class: "view-more-body" },
      comments.total > comments.latest.length ? h("p", { class: "view-note" }, `${comments.total - comments.latest.length} earlier comment${comments.total - comments.latest.length === 1 ? "" : "s"} in Staple.`) : null,
      h(
        "ul",
        { class: "thread-comments" },
        ...comments.latest.map((comment) =>
          h(
            "li",
            { "data-comment": comment.id },
            h("p", { class: "thread-comment-by" }, h("strong", {}, comment.author), ` · ${formatAt(comment.at, host, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`),
            h("p", { class: "thread-text" }, comment.body, comment.truncated ? h("span", { class: "view-muted" }, " … (cut here; the whole comment is in Staple)") : null),
          ),
        ),
      ),
    ),
  });
}

/** Comment and Edit at the foot of a ticket's page, or why they are not offered. */
function writeButtons(host: ViewHost, item: Item, ticket: TicketRead): HTMLElement[] {
  if (!canCall(host) || ticket.comments === undefined) return [];
  if (!canWrite(host, ticket)) {
    return [h("p", { class: "view-band-detail", "data-needs-name": "" }, 'A comment or edit from this card is recorded under your name. Set it once: staple config set humanName "Your Name".')];
  }
  const key = keyOf(item);
  const out: HTMLElement[] = [];
  const commenting = state.compose?.key === key && state.compose.mode === "comment";
  if (!commenting) {
    const comment = h("button", { class: "view-button", type: "button", "data-action": "comment" }, "Comment");
    comment.addEventListener("click", () => openComment(host, key, item.needsYou.includes("gate") && canApprove(host, item) ? "band" : "foot"));
    out.push(comment);
  }
  // An idea's title and brief are edited in its plan; this card edits tickets.
  if (ticket.kind.id !== "idea") {
    const edit = h("button", { class: "view-button", type: "button", "data-action": "edit", title: `Edit the title or description of ${ticket.identifier}. The host asks first.` }, "Edit");
    edit.addEventListener("click", () => {
      const draft = draftFor(key);
      // Reopening an edit a refusal or a lost answer left keeps what was typed.
      if (draft.base === null) Object.assign(draft, { title: ticket.title, description: ticket.description ?? "", base: { title: ticket.title, description: ticket.description ?? "" } });
      state.compose = { key, mode: "edit" };
      state.note = "";
      draw(host);
      root.querySelector<HTMLInputElement>(`[data-focus-key="edit-title:${CSS.escape(key)}"]`)?.focus();
    });
    out.push(edit);
  }
  return out;
}

const REVIEW_WORDS: Record<Review, string> = {
  pending: "approval waiting",
  approved: "approved",
  changes_requested: "changes requested",
  in_review: "in review",
};

/** Rows for records a page names; each opens inside the card, and Back comes back to it. */
function relatedRows(host: ViewHost, records: ReadonlyArray<Related & { review?: Review | null }>): HTMLElement {
  return h(
    "ul",
    { class: "view-rows" },
    ...records.map((record) => {
      const key = `issue:${record.id}`;
      const link = h(
        "button",
        { class: "view-row-link", type: "button", "data-action": "open-related", "aria-label": `Open ${record.identifier}: ${record.title} in this card` },
        h("span", { class: "view-ref" }, record.identifier),
        " ",
        h("span", { class: "view-row-title" }, record.title),
      );
      link.addEventListener("click", () => openRelated(host, record));
      const [name, tone] = STATUS_MARKS[record.statusCategory ?? ""] ?? ["todo", null];
      // A gate's state is its review; a review status already says "in review" on its own.
      const meta = [words(record.status), ...(record.review && record.review !== "in_review" ? [REVIEW_WORDS[record.review]] : [])];
      return h(
        "li",
        { class: "view-row thread-row", "data-related-row": key },
        mark(name, tone, words(record.status)),
        h("p", { class: "view-row-head" }, link),
        h("p", { class: "view-row-meta" }, meta.join(" · ")),
        h("div", { class: "view-row-act" }, icon("right", "view-icon view-chevron")),
      );
    }),
  );
}

const VERDICT_MARKS: Record<Criterion["verdict"], [IconName, string | null, string]> = {
  met: ["done", "done", "Met"],
  unmet: ["unmet", "blocked", "Not met"],
  unknown: ["open", null, "Not known yet"],
};

function criteriaSection(item: Item): HTMLElement | null {
  const criteria = item.milestoneCriteria;
  if (!criteria || criteria.length === 0) return null;
  const total = item.milestone?.criteriaTotal ?? criteria.length;
  return h(
    "section",
    { class: "view-group thread-section", "aria-label": "Criteria", "data-milestone-criteria": String(criteria.length) },
    h("h2", { class: "view-group-head" }, "Criteria", h("span", { class: "view-count" }, `${item.milestone?.criteriaMet ?? 0} of ${total} met`)),
    h(
      "ul",
      { class: "thread-criteria" },
      ...criteria.map((criterion) => {
        const [name, tone, label] = VERDICT_MARKS[criterion.verdict] ?? VERDICT_MARKS.unknown;
        return h(
          "li",
          { "data-verdict": criterion.verdict },
          mark(name, tone, label),
          h("span", {}, criterion.text, criterion.why ? h("small", { class: "view-muted" }, ` · ${criterion.why}`) : null),
        );
      }),
    ),
    total > criteria.length ? h("p", { class: "view-note" }, `and ${total - criteria.length} more; Open in Staple shows them all`) : null,
  );
}

/** A followed pull request's facts, each one named, and unknown where the saved copy has none. */
function pullRequestFacts(pr: PullRequest & { linked?: Array<Related & { review: Review | null }> }): HTMLElement {
  const facts: HTMLElement[] = [];
  const fact = (term: string, value: string, unknown = false) => facts.push(h("dt", {}, term), h("dd", unknown ? { "data-unknown": "" } : {}, value));
  fact("State", pr.state ?? "unknown", pr.state === null);
  fact("Checks", pr.checks ? checkWords(pr).replace(/^checks /, "") : "unknown", pr.checks === null);
  fact("Last read", pr.ageSeconds === null ? "never read here" : ago(pr.ageSeconds), pr.ageSeconds === null);
  fact("Provider review", "unknown: not in the copy saved here", true);
  return h("dl", { class: "view-facts", "data-pr-facts": "" }, ...facts);
}

/** An idea's plan, from its `get_idea` read: what a person reviews, asks and answers from the card. */
function ideaSections(host: ViewHost, card: Card, item: Item, detail: IdeaDetail | undefined): Array<HTMLElement | null> {
  const key = keyOf(item);
  if (!detail) return [];
  if (detail.state === "reading") return [h("p", { class: "view-note", role: "status", "data-reading": "" }, `Reading the plan of ${item.issue?.ideaNumber ?? nameOf(item)} through the host…`)];
  if (detail.state === "denied") {
    const retry = canCall(host) ? h("button", { class: "view-button", type: "button", "data-action": "retry-idea" }, "Try again") : null;
    retry?.addEventListener("click", () => void readIdeaDetail(host, item));
    return [
      h(
        "div",
        { class: "view-band", "data-tone": "danger", role: "alert", "data-idea-denied": "" },
        h("p", { class: "view-band-line" }, icon("alert"), h("span", {}, h("strong", {}, "The plan can’t be read"))),
        h("p", { class: "view-band-detail" }, `${sentence(detail.why)} Nothing was changed.`),
        retry ? h("div", { class: "view-buttons" }, retry) : null,
      ),
    ];
  }
  const idea = detail.idea;
  const out: Array<HTMLElement | null> = [];
  const offers = (id: string) => !Array.isArray(idea.idea.actions) || idea.idea.actions.some((action) => action.id === id && !action.disabledReason);
  const person = canCall(host) && card.person?.name !== null;
  // What its stage offers: a dropped or delivered idea takes no questions or answers.
  const canAsk = person && offers("ask");
  const writable = canAsk && offers("decide");
  out.push(h("p", { class: "card-meta", "data-idea-stage": idea.idea.maturity }, h("span", {}, `Stage: ${words(idea.idea.stage)}`)));
  if (idea.brief?.trim()) out.push(h("p", { class: "thread-brief" }, idea.brief.trim()));
  if (idea.plan.goal?.trim()) out.push(section("Goal", { "data-goal": "" }, h("p", {}, idea.plan.goal.trim())));

  // Open questions, each with its 1-based position in the whole list (what an answer names).
  const open = idea.questions.map((question, index) => ({ ...question, position: index + 1 })).filter((question) => !question.resolved);
  const answered = idea.questions.length - open.length;
  const waiting = open.filter((question) => !question.deferred);
  if (state.answering?.key === key && state.answering.position === null) state.answering.position = (waiting[0] ?? open[0])?.position ?? null;
  const questionRows = open.map((question) => {
    const draft = `${key}#${question.position}`;
    const answering = state.answering?.key === key && state.answering.position === question.position;
    const toggle = writable
      ? h(
          "button",
          {
            class: "view-button",
            type: "button",
            "data-focus-key": `answer-toggle:${question.position}`,
            "aria-expanded": answering ? "true" : "false",
            "aria-label": `Answer: ${question.text}`,
          },
          "Answer",
        )
      : null;
    toggle?.addEventListener("click", () => {
      state.answering = answering ? null : { key, position: question.position };
      draw(host);
      if (!answering) focusAnswer();
      else root.querySelector<HTMLElement>(`[data-focus-key="answer-toggle:${question.position}"]`)?.focus();
    });
    let form: HTMLElement | null = null;
    if (answering && writable) {
      const field = h("textarea", { class: "view-field", rows: "3", "data-focus-key": `answer-field:${question.position}`, "aria-label": `Your answer to: ${question.text}` });
      field.value = state.answers.get(draft) ?? "";
      const record = h("button", { class: "view-button view-button-primary", type: "button", "data-focus-key": `answer-record:${question.position}`, title: "Records your answer as a decision and resolves the question. The host asks first." }, "Record answer");
      record.disabled = state.pending.has(`answer:${draft}`) || field.value.trim() === "";
      field.addEventListener("input", () => {
        state.answers.set(draft, field.value);
        record.disabled = state.pending.has(`answer:${draft}`) || field.value.trim() === "";
      });
      field.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          state.answering = null;
          draw(host);
          root.querySelector<HTMLElement>(`[data-focus-key="answer-toggle:${question.position}"]`)?.focus();
        }
      });
      record.addEventListener("click", () => void answerQuestion(host, item, question.position, question.text));
      form = h("div", { class: "thread-answer", "data-answer-form": String(question.position) }, field, h("div", { class: "view-buttons" }, record));
    }
    return h(
      "li",
      { "data-question": String(question.position), ...(question.deferred ? { "data-deferred": "" } : {}) },
      h("div", { class: "thread-question" }, mark("question", question.deferred ? null : "decision", question.deferred ? "Deferred question" : "Open question"), h("span", {}, question.text, question.deferred ? h("small", { class: "view-muted" }, " · deferred") : null), toggle),
      form,
    );
  });
  const askDraft = state.asking.get(key) ?? "";
  let ask: HTMLElement | null = null;
  if (canAsk) {
    const field = h("input", { class: "view-field", type: "text", "data-focus-key": "ask-field", "aria-label": `Ask a question on ${nameOf(item)}`, placeholder: "Ask a question", autocomplete: "off" });
    field.value = askDraft;
    const button = h("button", { class: "view-button", type: "button", "data-action": "ask", title: "Adds an open question under your name. The host asks first." }, "Ask");
    button.disabled = state.pending.has(`ask:${key}`) || askDraft.trim() === "";
    field.addEventListener("input", () => {
      state.asking.set(key, field.value);
      button.disabled = state.pending.has(`ask:${key}`) || field.value.trim() === "";
    });
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void askQuestion(host, item);
      }
    });
    button.addEventListener("click", () => void askQuestion(host, item));
    ask = h("div", { class: "view-field-row", "data-ask": "" }, field, button);
  }
  // Open questions need the person: the page's tinted area. With none open, a plain section.
  out.push(
    h(
      "section",
      { class: waiting.length > 0 ? "view-band thread-questions-band" : "view-group thread-section", ...(waiting.length > 0 ? { "data-tone": "warning" } : {}), "aria-label": "Questions", "data-questions": String(open.length) },
      h("h2", { class: "view-group-head" }, "Questions", h("span", { class: "view-count" }, open.length === 0 ? "none open" : `${open.length} open`), answered > 0 ? h("span", { class: "view-aside" }, `${answered} answered`) : null),
      open.length > 0 ? h("ul", { class: "thread-questions thread-question-list" }, ...questionRows) : null,
      ask,
    ),
  );
  if (canCall(host)) out.push(personHint(card));
  if (person && !offers("ask")) {
    out.push(h("p", { class: "view-note", "data-no-questions": "" }, icon("alert"), h("span", {}, `At this stage (${words(idea.idea.stage)}) it takes no questions or answers. Its stage is changed in Staple’s Plan.`)));
  }

  if (idea.decisions.length > 0) {
    out.push(
      disclosure({
        key: `decisions:${key}`,
        open: state.open,
        summary: ["Decisions", h("span", { class: "view-count" }, String(idea.decisions.length))],
        body: h("div", { class: "view-more-body" }, h("ul", { class: "thread-decisions" }, ...idea.decisions.map((decision) => h("li", {}, decision)))),
      }),
    );
  }
  if (idea.plan.breakdown.length > 0) {
    out.push(
      disclosure({
        key: `breakdown:${key}`,
        open: state.open,
        summary: ["Breakdown", h("span", { class: "view-count" }, String(idea.plan.breakdown.length))],
        body: h(
          "div",
          { class: "view-more-body" },
          h("ul", { class: "thread-breakdown" }, ...idea.plan.breakdown.map((row) => h("li", {}, h("span", { class: "view-ref" }, row.key), ` ${row.title}`, row.estimate ? h("small", { class: "view-muted" }, ` · ${row.estimate}`) : null))),
        ),
      }),
    );
  }
  if (idea.plan.acceptance.length > 0) {
    out.push(
      disclosure({
        key: `acceptance:${key}`,
        open: state.open,
        summary: ["Done when", h("span", { class: "view-count" }, String(idea.plan.acceptance.length))],
        body: h("div", { class: "view-more-body" }, h("ul", { class: "thread-acceptance" }, ...idea.plan.acceptance.map((line) => h("li", {}, line)))),
      }),
    );
  }
  // What the person decides in the Plan, not here: a direct route there, while it is still an idea.
  if (!isIdea(item)) return out;
  // Open in Staple in the bar opens this idea in the Plan; the note says so instead of a second control.
  const linked = card.url !== null || (isRecord(card.destinations) && Array.isArray(card.destinations.options) && card.destinations.options.length > 0);
  const planWords = state.tornDown || !linked ? "" : " Open in Staple opens it there.";
  out.push(
    h(
      "p",
      { class: "view-note", "data-person-only": "" },
      h(
        "span",
        {},
        idea.idea.maturity === "exploring" && idea.missingForShaped.length === 0
          ? "Its plan passes the shaped gate. Marking it shaped, scheduling it and its dates are yours, in Staple’s Plan."
          : "Marking it shaped, scheduling it and its dates are yours, in Staple’s Plan.",
        planWords,
      ),
    ),
  );
  return out;
}

function drawItem(card: Card, host: ViewHost, item: Item): HTMLElement {
  const key = keyOf(item);
  const detail = state.details.get(key);
  const backButton = h(
    "button",
    { class: "view-button view-button-quiet view-crumb", type: "button", "data-action": "back", "aria-label": "Back to In this thread", title: "Back to the list, where you left it" },
    icon("left"),
    h("span", {}, "In this thread"),
  );
  backButton.addEventListener("click", () => back(host));
  const ticket = detail?.state === "read" ? detail.ticket : null;
  const ideaDetail = state.ideas.get(key);
  // The page's own time: when the ticket (or the idea's plan) was read, else when the list was.
  const snapshot = isIdea(item)
    ? snapshotControl({
        asOf: ideaDetail?.state === "read" ? ideaDetail.at : card.asOf,
        host,
        reading: ideaDetail?.state === "reading",
        canRead: canCall(host),
        onRefresh: () => void readIdeaDetail(host, item),
      })
    : item.issue
    ? snapshotControl({
        asOf: detail?.state === "read" ? detail.at : card.asOf,
        host,
        reading: detail?.state === "reading",
        canRead: canCall(host),
        onRefresh: () => void readDetail(host, item),
      })
    : snapshotControl({ asOf: card.asOf, host, reading: false, canRead: false, onRefresh: () => undefined });
  const target = itemLinks(card, item);
  const open: OpenControl = target
    ? openInStaple({ links: target.links, what: target.what, key: `item:${key}`, host, live: !state.tornDown, rerender: () => rerender(host) })
    : { control: null, chooser: null, note: null };

  const blocks: Array<HTMLElement | null> = [];
  const stop = savedThread() && canCall(host) && !item.related ? stopButton(host, item) : null;
  const backAgain = () => {
    const button = h("button", { class: "view-button", type: "button", "data-action": "back-list" }, "Back to the list");
    button.addEventListener("click", () => back(host));
    return button;
  };

  if (item.missing) {
    blocks.push(
      h(
        "div",
        { class: "view-band", "data-tone": "danger", role: "alert", "data-unreadable": item.missing.reason },
        h("p", { class: "view-band-line" }, icon("alert"), h("span", {}, h("strong", {}, "This item can’t be read"))),
        h("p", { class: "view-band-detail" }, `${item.missing.message} The rest of the list is unaffected; nothing was changed.`),
        h("div", { class: "view-buttons" }, stop, backAgain()),
      ),
    );
  } else if (detail?.state === "denied") {
    const retry = canCall(host) ? h("button", { class: "view-button", type: "button", "data-action": "retry-read" }, "Try again") : null;
    retry?.addEventListener("click", () => void readDetail(host, item));
    blocks.push(
      h(
        "div",
        { class: "view-band", "data-tone": "danger", role: "alert", "data-denied": "" },
        h("p", { class: "view-band-line" }, icon("alert"), h("span", {}, h("strong", {}, `${nameOf(item)} can’t be read`))),
        h("p", { class: "view-band-detail" }, `${sentence(detail.why)} Nothing was changed.`),
        h("div", { class: "view-buttons" }, retry, stop, backAgain()),
      ),
    );
  }

  const title = item.issue?.title ?? item.pullRequest?.title ?? (item.missing ? "No longer readable" : "");
  const meta: Array<Node | string> = [];
  if (item.issue) {
    const status = ticket ? ticket.status : { label: words(item.issue.status), category: item.issue.statusCategory ?? "todo" };
    meta.push(statusPill(status, item.issue.gate?.state === "pending"), h("span", { class: "view-ref" }, item.issue.identifier));
    meta.push(ticket?.kind.label ?? words(item.issue.kind));
    if (who(item)) meta.push(who(item)!);
  } else if (item.pullRequest) {
    meta.push(h("span", { class: "view-ref" }, item.pullRequest.key), item.pullRequest.state ?? "state unknown", prAge(item.pullRequest));
  }

  // What needs the person: the only tinted area on the page.
  const needs: HTMLElement[] = [];
  if (item.issue?.gate && item.needsYou.includes("gate")) {
    const gate = item.issue.gate;
    needs.push(h("p", { class: "view-band-line" }, mark("gate", "decision", null), h("span", {}, h("strong", {}, "Approval"), ` waiting on ${gate.owner ?? "a person"}${gate.requestedBy ? `, asked by ${gate.requestedBy}` : ""}.`)));
    if (ticket) needs.push(...decisionControls(host, item, ticket));
  }
  if (item.needsYou.includes("review")) needs.push(h("p", { class: "view-band-line" }, mark("review", "decision", null), h("span", {}, h("strong", {}, "Review"), " waiting.")));
  // An idea's plan, once read, lists its open questions with Answer in its own tinted area.
  if (item.openQuestions && item.openQuestions.count > 0 && !(isIdea(item) && ideaDetail?.state === "read")) {
    needs.push(
      h("p", { class: "view-band-line" }, mark("question", "decision", null), h("span", {}, h("strong", {}, `${item.openQuestions.count} open question${item.openQuestions.count === 1 ? "" : "s"}`))),
      h("ul", { class: "thread-questions" }, ...item.openQuestions.first.map((question) => h("li", {}, question))),
      item.openQuestions.count > item.openQuestions.first.length ? h("p", { class: "view-band-detail" }, `and ${item.openQuestions.count - item.openQuestions.first.length} more`) : h("span", { hidden: "" }),
    );
  }
  if (needs.length > 0) blocks.push(h("div", { class: "view-band", "data-tone": "warning", "data-needs": item.needsYou.join(",") }, ...needs));
  const outcome = state.outcomes.get(key);
  if (ticket && outcome?.kind === "decision" && ticket.decision) {
    const decision = ticket.decision;
    blocks.push(
      h(
        "div",
        { class: "view-band", "data-tone": decision.state === "approved" ? "success" : undefined, "data-decided": decision.state, role: "status" },
        h(
          "p",
          { class: "view-band-line" },
          icon(decision.state === "approved" ? "check" : "gate"),
          h("span", {}, h("strong", {}, decision.state === "approved" ? "Gate approved" : "Changes requested"), `${decision.by ? ` by ${decision.by}` : ""}${decision.via ? ` · from ${decision.via === "thread" ? "the thread" : words(decision.via)}` : ""} · ${clockTime(decision.at, host)}`),
        ),
      ),
    );
  }

  if (item.changes.length > 0) {
    const acked = state.acked.has(key);
    blocks.push(
      section(
        acked ? "Changed, now marked read" : "Changed since your last read",
        { "data-changes": String(item.changes.length) },
        h("ul", { class: "thread-changes" }, ...item.changes.map((change) => h("li", { "data-change": change.type }, changeWords(change)))),
      ),
    );
  } else if (item.read.state === "baseline") {
    blocks.push(h("p", { class: "view-note" }, "First read here: changes are counted from now."));
  }
  if (item.blockedBy.count > 0) {
    const records = item.blockedBy.items ?? [];
    const more = item.blockedBy.count - (records.length > 0 ? records.length : item.blockedBy.identifiers.length);
    blocks.push(
      section(
        "Blocked by",
        { "data-blockers": String(item.blockedBy.count) },
        records.length > 0 ? relatedRows(host, records) : h("p", {}, item.blockedBy.identifiers.join(", ")),
        more > 0 ? h("p", { class: "view-note" }, `and ${more} more`) : null,
      ),
    );
  } else if (item.issue?.statusCategory === "blocked" && item.issue.unblockOwner) {
    blocks.push(section("Blocked", {}, h("p", {}, `Waiting on ${item.issue.unblockOwner}.`)));
  }
  if (item.children && item.children.count > 0) {
    const c = item.children;
    blocks.push(
      h(
        "section",
        { class: "view-group thread-section", "aria-label": "Children", "data-children": String(c.count) },
        h("h2", { class: "view-group-head" }, "Children", h("span", { class: "view-count" }, String(c.count)), h("span", { class: "view-aside" }, `${c.resolved} resolved`)),
        relatedRows(host, c.items),
        c.count > c.items.length ? h("p", { class: "view-note" }, `and ${c.count - c.items.length} more; Open in Staple shows them all`) : null,
      ),
    );
  }
  if (item.milestone) {
    const m = item.milestone;
    blocks.push(
      h(
        "dl",
        { class: "view-stats", "data-milestone": `${m.done}/${m.countable}` },
        h("div", { class: "view-stat" }, h("dt", {}, "Done"), h("dd", {}, `${m.done}`, h("small", {}, ` of ${m.countable}`))),
        h("div", { class: "view-stat" }, h("dt", {}, "Criteria met"), h("dd", {}, `${m.criteriaMet}`, h("small", {}, ` of ${m.criteriaTotal}`))),
      ),
    );
  }
  blocks.push(criteriaSection(item));
  if (item.pullRequest) {
    const pr = item.pullRequest;
    // The review itself lives with its provider; Open in Staple above opens the ticket it is linked on.
    const openPr = state.tornDown
      ? null
      : h("button", { class: "view-button", type: "button", "data-action": "open-pr", title: `Ask the host to open ${pr.key} at ${hostName(pr.url)}` }, `Open ${pr.key}`, icon("external"));
    openPr?.addEventListener("click", () => void openLink(host, pr.url));
    blocks.push(pullRequestFacts(pr), openPr ? h("div", { class: "view-buttons" }, openPr) : null);
    const linked = item.pullRequest.linked ?? [];
    if (linked.length > 0) {
      blocks.push(
        section(
          "Linked to",
          { "data-linked": String(item.pullRequest.linkedTo.length) },
          relatedRows(host, linked),
          item.pullRequest.linkedTo.length > linked.length ? h("p", { class: "view-note" }, `and ${item.pullRequest.linkedTo.length - linked.length} more`) : null,
        ),
      );
    } else if (item.pullRequest.linkedTo.length > 0) {
      blocks.push(section("Linked to", {}, h("p", {}, item.pullRequest.linkedTo.join(", "))));
    }
  }
  if (item.pullRequests.count > 0) {
    blocks.push(
      section(
        "Pull requests",
        { "data-prs": String(item.pullRequests.count) },
        pullRequestRows(host, item.pullRequests.items),
        item.pullRequests.count > item.pullRequests.items.length ? h("p", { class: "view-note" }, `and ${item.pullRequests.count - item.pullRequests.items.length} more`) : null,
      ),
    );
  }
  if (detail?.state === "reading") blocks.push(h("p", { class: "view-note", role: "status", "data-reading": "" }, `Reading ${nameOf(item)} through the host…`));
  if (isIdea(item)) blocks.push(...ideaSections(host, card, item, ideaDetail));
  else if (item.issue?.ideaNumber) {
    // An idea that became an epic: still reachable, under its idea number, with its plan a click away.
    const number = item.issue.ideaNumber;
    const review =
      canCall(host) && ideaDetail === undefined
        ? h("button", { class: "view-button", type: "button", "data-action": "review-plan", title: `Read the plan of ${number} through the host` }, "Review the plan")
        : null;
    review?.addEventListener("click", () => void readIdeaDetail(host, item));
    blocks.push(h("p", { class: "view-note", "data-from-idea": number }, h("span", {}, `From idea ${number}.`), review));
    if (ideaDetail) blocks.push(...ideaSections(host, card, item, ideaDetail));
  }
  blocks.push(...ticketSections(detail, (item.milestoneCriteria?.length ?? 0) > 0));
  if (ticket) blocks.push(descriptionSection(ticket), commentsSection(host, ticket));
  if (ticket && state.compose?.key === key && state.compose.mode === "comment" && state.compose.at !== "band") blocks.push(commentForm(host, item, ticket));
  const editing = ticket !== null && state.compose?.key === key && state.compose.mode === "edit";
  const writes = ticket && !editing ? writeButtons(host, item, ticket) : [];

  return h(
    "article",
    { class: "view-card card-compact thread thread-item", "data-view": "thread", "data-item": key, "aria-label": nameOf(item) },
    bar(backButton, snapshot, open.control),
    open.chooser,
    ...(state.tornDown || host.canCallTools === false ? strips(card, host) : []),
    title ? h("h2", { class: "card-title", "data-item-title": "" }, title) : null,
    meta.length > 0 ? h("p", { class: "card-meta" }, ...meta.map((part) => (typeof part === "string" ? h("span", {}, part) : part))) : null,
    editing ? editForm(host, item, ticket!) : null,
    ...blocks,
    // A band that already offers Stop tracking and Back leaves the footer to the note alone.
    item.missing || detail?.state === "denied"
      ? state.note || open.note
        ? h("footer", { class: "card-foot" }, open.note, noteElement())
        : null
      : h("footer", { class: "card-foot" }, open.note, noteElement(), h("div", { class: "view-buttons" }, ...writes, stop, backAgain())),
  );
}

// ---------- render ----------

function draw(host: ViewHost): void {
  const card = state.card!;
  const item = state.viewing ? (state.items.find((candidate) => keyOf(candidate) === state.viewing) ?? state.related.get(state.viewing)) : undefined;
  if (state.viewing && !item) {
    state.viewing = null;
    state.trail = [];
  }
  replaceKeepingFocus(root, item ? drawItem(card, host, item) : drawList(card, host));
}

function render(card: Card, host: ViewHost): void {
  lastHost = host;
  if (card !== state.card) {
    // A new snapshot (the first, or a refresh): its items replace the loaded ones, and what
    // was acknowledged from this card is now read on the server, so its marks go.
    state.card = card;
    state.items = [...card.items];
    state.page = { total: card.page.total, next: card.page.next };
    state.acked.clear();
    // The snapshot now says what the person's writes did; its rows replace the patched ones.
    state.outcomes.clear();
    state.staleGate.clear();
    // Related pages are drawn from the list they came from: a new list draws them afresh.
    const kept = new Set([state.viewing, ...state.trail]);
    for (const key of [...state.related.keys()]) if (!kept.has(key)) state.related.delete(key);
  }
  draw(host);
}

/**
 * A refused first read: the selection named nothing here (a stale or foreign key), or the call
 * failed. Says what happened and what to do; Try again reads the same list once more.
 */
function renderError(text: string, host: ViewHost): void {
  lastHost = host;
  const why = sentence((text.split("\n", 1)[0] ?? "").replace(/^ERROR\([^)]*\):\s*/, "") || "The call failed.");
  const retry =
    canCall(host) && Object.keys(host.toolArguments).length > 0
      ? h("button", { class: "view-button", type: "button", "data-action": "retry-first" }, "Try again")
      : null;
  retry?.addEventListener("click", () => {
    retry.disabled = true;
    host
      .callTool("show_thread", host.toolArguments)
      .then((result) => host.show(result))
      .catch((error: unknown) => renderError(errorText(error), host));
  });
  replaceKeepingFocus(
    root,
    h(
      "article",
      { class: "view-card card-compact thread", "data-view": "thread", "data-refused": "", "aria-label": "Work tracked in this thread" },
      h("header", { class: "card-bar" }, h("div", { class: "card-bar-lead" }, h("h1", { class: "card-name" }, "In this thread"))),
      h(
        "div",
        { class: "view-band", "data-tone": "danger", role: "alert" },
        h("p", { class: "view-band-line" }, icon("alert"), h("span", {}, h("strong", {}, "This list can’t be read"))),
        h("p", { class: "view-band-detail" }, `${why} Nothing was changed.`),
        h(
          "p",
          { class: "view-band-detail" },
          "Ask the agent to show this thread again with this conversation’s own identifier or a selection key it was given, or to follow items here.",
        ),
        retry ? h("div", { class: "view-buttons" }, retry) : null,
      ),
    ),
  );
}

const started = startView({ name: "thread", root, read, render, renderError });
started.onTeardown(() => {
  state.tornDown = true;
  state.tracking = false;
  if (lastHost) rerender(lastHost);
});
