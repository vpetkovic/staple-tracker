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
 *   - Load more reads the next page (`show_thread` with `after`), one deliberate read.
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
    gate: { state: string; owner: string | null; requestedBy: string | null; resolvedBy: string | null } | null;
    unblockOwner: string | null;
  } | null;
  ideaNumber?: string | null;
  pullRequest: (PullRequest & { linkedTo: string[] }) | null;
  needsYou: Need[];
  blockedBy: { count: number; identifiers: string[] };
  openQuestions: { count: number; first: string[] } | null;
  milestone: Progress | null;
  pullRequests: { count: number; items: PullRequest[] };
  read: { state: "baseline" | "read" | "unsaved" | "unknown"; at: string | null };
  changes: Change[];
  position: string | null;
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
}

/** What `show_ticket` answers, as far as this card draws it. Read defensively. */
interface TicketRead {
  identifier: string;
  title: string;
  status: { label: string; category: string };
  kind: { label: string };
  priority: string;
  assignee: string | null;
  criteria: Array<{ text: string; mark: "met" | "unmet" | "open" }>;
  gate: { state: string; owner: string; requestedBy: string | null; requestedAt: string } | null;
  decision: { state: string; by: string | null; via: string | null; at: string } | null;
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
};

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
    if (state.viewing === key) state.viewing = null;
    if (state.selected === key) state.selected = null;
    state.details.delete(key);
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
    state.details.set(key, ticket ? { state: "read", ticket, at: ticket.asOf ?? new Date().toISOString() } : { state: "denied", why: refusal(result) });
  } catch (error) {
    state.pending.delete(`read:${key}`);
    state.details.set(key, { state: "denied", why: errorText(error) });
  }
  rerender(host);
}

/** Open a row's item in this card: drawn from what is loaded, then read fresh once, and marked read. */
function inspect(host: ViewHost, item: Item): void {
  const key = keyOf(item);
  state.viewing = key;
  state.selected = key;
  state.note = "";
  draw(host);
  root.querySelector<HTMLElement>('[data-action="back"]')?.focus();
  if (!canCall(host)) return;
  void (async () => {
    if (item.issue && state.details.get(key)?.state !== "read") await readDetail(host, item);
    // Opening an item is one of the two acknowledgements (Mark read is the other), but only once
    // it opened: a read the person declined or the server refused shows them nothing new, so it
    // marks nothing and asks the host nothing more.
    if (item.issue && state.details.get(key)?.state !== "read") return;
    if (state.viewing !== key || state.tornDown) return;
    if (savedThread() && unread([item]).length > 0) await markRead(host, [item], true);
  })();
}

/** Back to the list, on the same row, with the same sections open. */
function back(host: ViewHost): void {
  state.viewing = null;
  draw(host);
  const row = state.selected ? root.querySelector<HTMLElement>(`[data-row="${CSS.escape(state.selected)}"]`) : null;
  if (row) {
    // A row folded away behind Show more is unfolded so Back always lands on it.
    row.querySelector<HTMLElement>('[data-action="inspect"]')?.focus();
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
  if (item.needsYou.includes("gate") && issue.gate) {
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

function trackField(host: ViewHost, focus: boolean): HTMLElement {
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
  if (focus) requestAnimationFrame(() => input.focus());
  return h("div", { class: "view-field-row", "data-track": "" }, input, button);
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
    ),
  );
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
        h("p", { class: "view-row-meta" }, [pr.state ?? "state unknown", checkWords(pr), prAge(pr)].join(" · ")),
        h("div", { class: "view-row-act" }, open),
      );
    }),
  );
}

function ticketSections(detail: Detail | undefined): Array<HTMLElement | null> {
  if (detail?.state !== "read") return [];
  const ticket = detail.ticket;
  const out: Array<HTMLElement | null> = [];
  if (ticket.criteria.length > 0) {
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
  // The page's own time: when the ticket was read, else when the list was.
  const snapshot = item.issue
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
  const stop = savedThread() && canCall(host) ? stopButton(host, item) : null;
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
  }
  if (item.needsYou.includes("review")) needs.push(h("p", { class: "view-band-line" }, mark("review", "decision", null), h("span", {}, h("strong", {}, "Review"), " waiting.")));
  if (item.openQuestions && item.openQuestions.count > 0) {
    needs.push(
      h("p", { class: "view-band-line" }, mark("question", "decision", null), h("span", {}, h("strong", {}, `${item.openQuestions.count} open question${item.openQuestions.count === 1 ? "" : "s"}`))),
      h("ul", { class: "thread-questions" }, ...item.openQuestions.first.map((question) => h("li", {}, question))),
      item.openQuestions.count > item.openQuestions.first.length ? h("p", { class: "view-band-detail" }, `and ${item.openQuestions.count - item.openQuestions.first.length} more`) : h("span", { hidden: "" }),
    );
  }
  if (needs.length > 0) blocks.push(h("div", { class: "view-band", "data-tone": "warning", "data-needs": item.needsYou.join(",") }, ...needs));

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
    blocks.push(
      section(
        "Blocked by",
        { "data-blockers": String(item.blockedBy.count) },
        h("p", {}, item.blockedBy.identifiers.join(", "), item.blockedBy.count > item.blockedBy.identifiers.length ? ` and ${item.blockedBy.count - item.blockedBy.identifiers.length} more` : ""),
      ),
    );
  } else if (item.issue?.statusCategory === "blocked" && item.issue.unblockOwner) {
    blocks.push(section("Blocked", {}, h("p", {}, `Waiting on ${item.issue.unblockOwner}.`)));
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
  if (item.pullRequest) {
    const pr = item.pullRequest;
    // The review itself lives with its provider; Open in Staple above opens the ticket it is linked on.
    const openPr = state.tornDown
      ? null
      : h("button", { class: "view-button", type: "button", "data-action": "open-pr", title: `Ask the host to open ${pr.key} at ${hostName(pr.url)}` }, `Open ${pr.key}`, icon("external"));
    openPr?.addEventListener("click", () => void openLink(host, pr.url));
    if (pr.linkedTo.length > 0) blocks.push(section("Linked to", {}, h("p", {}, pr.linkedTo.join(", "))));
    blocks.push(section("Checks", {}, h("p", {}, checkWords(pr)), openPr ? h("div", { class: "view-buttons" }, openPr) : null));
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
  blocks.push(...ticketSections(detail));

  return h(
    "article",
    { class: "view-card card-compact thread thread-item", "data-view": "thread", "data-item": key, "aria-label": nameOf(item) },
    bar(backButton, snapshot, open.control),
    open.chooser,
    ...(state.tornDown || host.canCallTools === false ? strips(card, host) : []),
    title ? h("h2", { class: "card-title", "data-item-title": "" }, title) : null,
    meta.length > 0 ? h("p", { class: "card-meta" }, ...meta.map((part) => (typeof part === "string" ? h("span", {}, part) : part))) : null,
    ...blocks,
    // A band that already offers Stop tracking and Back leaves the footer to the note alone.
    item.missing || detail?.state === "denied"
      ? state.note || open.note
        ? h("footer", { class: "card-foot" }, open.note, noteElement())
        : null
      : h("footer", { class: "card-foot" }, open.note, noteElement(), h("div", { class: "view-buttons" }, stop, backAgain())),
  );
}

// ---------- render ----------

function draw(host: ViewHost): void {
  const card = state.card!;
  const item = state.viewing ? state.items.find((candidate) => keyOf(candidate) === state.viewing) : undefined;
  if (state.viewing && !item) state.viewing = null;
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
