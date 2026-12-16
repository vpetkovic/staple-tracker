/**
 * The queue view: the pickup queue in lanes, in the agent's thread.
 *
 * It renders a `show_queue` result (`structuredContent.queue`, built by
 * `src/mcp-queue.ts`): Ready in pickup order, Gated grouped by the gate that holds the
 * work, In progress with who holds each ticket and how its attempt is going. Only
 * `show_queue` declares it: hosts such as T3 Code ask the person before every call a view
 * makes, reads included, so the view reads nothing back on its own.
 *
 * The card leads with the ticket a checkout takes next (under a strict queue the row checkout
 * accepts, even when it is outside the scope on view), then the gates waiting on a person,
 * then the rest of the ready rows in pickup order. In progress, Blocked and Not takeable fold
 * away; opening one reads nothing, the rows are already in the result. The snapshot time in
 * the bar is the Refresh control.
 *
 * Take on a ready row posts "Work <REF>" into the thread as the person's message
 * (`ui/message`; the host confirms it first), which hands the ticket to the agent. Under a
 * strict queue only the row checkout accepts now offers Take. Approve on a gated row calls
 * the app-only `approve_gate_from_view` through the host (hidden from the model), which asks
 * the person before it runs it; the server records the approval under that person, not the
 * agent, and the view says so ("Approved DEMO-2 by Mira Lane · from the queue"). Its answer
 * carries the lanes after the approval, so the view redraws without a second call. The
 * snapshot time reads them again on a click.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import "../shared/base.css";
import "./queue.css";
import {
  disclosure,
  h,
  icon,
  mark,
  replaceKeepingFocus,
  resultText,
  snapshotControl,
  spentWords,
  startView,
  type ViewHost,
} from "../shared/runtime.js";
import { openInStaple } from "../shared/open-in-staple.js";

interface LaneRow {
  identifier: string;
  title: string;
  position: number;
  planPosition: number | null;
  path: string[];
}

interface ReadyRow extends LaneRow {
  takeable: boolean;
}

interface GateGroup {
  identifier: string;
  title: string;
  state: "pending" | "changes_requested" | null;
  owner: string | null;
  requestedBy: string | null;
  requestedAt: string | null;
  resolvedBy: string | null;
  /** The view a person sent it back from, while changes_requested; null for an agent. */
  resolvedVia?: string | null;
  behind: { identifier: string; owner: string } | null;
  holds: LaneRow[];
  heldTotal: number;
  approve: boolean;
}

interface WorkingRow extends LaneRow {
  heldBy: string;
  idleSeconds: number | null;
  attempt: { ordinal: number; state: string; startedAt: string } | null;
  milestoneCount: number;
  lastMilestone: string | null;
  timing: { estimatedSeconds: number | null; elapsedSeconds: number | null };
}

interface Lanes {
  workspace: string;
  revision: number;
  scope: { identifier: string; title: string; kind: string } | null;
  policy: "advisory" | "strict";
  expected: { identifier: string; title: string; position: number } | null;
  next: string | null;
  ready: ReadyRow[];
  gated: GateGroup[];
  inProgress: WorkingRow[];
  blocked: Array<{ identifier: string; title: string; blockers: string[] }>;
  unavailable: Array<{ identifier: string; title: string; status: string }>;
  totals: { ready: number; gated: number; gates: number; inProgress: number; blocked: number; unavailable: number };
  asOf: string;
  /** The web UI's queue page; null when no UI base is known (absent from an older server). */
  url?: string | null;
  /** The queue page on every destination Open in Staple may use (absent from an older server). */
  destinations?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The lanes in show_queue's answer, or in approve_gate_from_view's when it came from here. */
function read(result: CallToolResult): Lanes | null {
  const queue = isRecord(result.structuredContent) ? result.structuredContent.queue : undefined;
  return isRecord(queue) && Array.isArray(queue.ready) && Array.isArray(queue.gated) && Array.isArray(queue.inProgress)
    ? (queue as unknown as Lanes)
    : null;
}

const root = document.getElementById("view")!;

/** The app-only tool Approve calls: the server records the person, not the agent. */
const APPROVE_TOOL = "approve_gate_from_view";

/** `from the card`, `from the queue`: where a person decided, as the view says it. */
function viaWords(via: string | null | undefined): string | null {
  if (!via) return null;
  return via === "ticket_card" ? "from the card" : `from the ${via.replace(/_/g, " ")}`;
}

/** How many rows a lane shows before "Show all". */
const FOLDED_ROWS = 5;

/** What survives a re-render (a theme change re-renders). */
const state = {
  busy: false,
  note: "",
  noteTone: "info" as "info" | "error",
  /** Tickets whose Take message the host sent, until the lanes are read again. */
  sent: new Set<string>(),
  /** A Refresh read is in flight. */
  refreshing: false,
  /** Lanes a person unfolded past the first rows. */
  unfolded: new Set<string>(),
  /** Disclosures a person opened. */
  open: new Set<string>(),
  /**
   * Actions out with the host (`take:<REF>`, `approve:<REF>`). A Refresh ends the wait on
   * every other button, but these stay disabled until their own call answers, so a second
   * click never asks the person twice or reports the first one's success as a failure.
   */
  pending: new Set<string>(),
  /** The host closed the view: nothing can be read again. */
  tornDown: false,
};

/** The arguments every follow-up read passes on: the same workspace and the same scope. */
function readArguments(host: ViewHost): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const { ws, scope } = host.toolArguments;
  if (typeof ws === "string" && ws.trim() !== "") args.ws = ws;
  if (typeof scope === "string" && scope.trim() !== "") args.scope = scope;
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


let lastShown: Lanes | null = null;
function rerender(host: ViewHost): void {
  if (lastShown) render(lastShown, host);
}

function say(host: ViewHost, note: string, tone: "info" | "error" = "info"): void {
  state.note = note;
  state.noteTone = tone;
  rerender(host);
}

/**
 * Read the lanes again through the host and show them; `after` is the note to keep showing.
 * Fresh lanes say what is ready now, so the Sent marks of the last read go: a ticket the
 * agent did not take shows Take again.
 */
async function refresh(host: ViewHost, after: string): Promise<void> {
  state.refreshing = true;
  try {
    const result = await host.callTool("show_queue", readArguments(host));
    state.busy = false;
    state.refreshing = false;
    if (result.isError || read(result) === null) {
      say(host, `${after ? `${after} ` : ""}Reading the queue again failed: ${refusal(result)}`, "error");
      return;
    }
    state.sent.clear();
    state.note = after;
    state.noteTone = "info";
    host.show(result);
  } catch (error) {
    state.busy = false;
    state.refreshing = false;
    say(host, `${after ? `${after} ` : ""}Reading the queue again failed: ${errorText(error)}`, "error");
  }
}

async function take(host: ViewHost, row: { identifier: string }): Promise<void> {
  const key = `take:${row.identifier}`;
  if (state.pending.has(key)) return;
  const message = `Work ${row.identifier}`;
  state.busy = true;
  state.pending.add(key);
  say(host, `Asking the host to send “${message}”…`);
  try {
    const sent = await host.sendMessage(message);
    state.busy = false;
    if (!sent) {
      say(host, "The host did not send the message.", "error");
      return;
    }
    state.sent.add(row.identifier);
    say(host, `Sent “${message}” to the thread.`);
  } catch (error) {
    state.busy = false;
    say(host, `The message was not sent: ${errorText(error)}`, "error");
  } finally {
    state.pending.delete(key);
    rerender(host);
  }
}

async function approve(host: ViewHost, group: GateGroup): Promise<void> {
  const key = `approve:${group.identifier}`;
  if (state.pending.has(key)) return;
  state.busy = true;
  state.pending.add(key);
  say(host, `Asking the host to approve ${group.identifier}…`);
  try {
    const result = await host.callTool(APPROVE_TOOL, { ref: group.identifier, view: "queue", ...readArguments(host) });
    if (result.isError) {
      state.busy = false;
      say(host, refusal(result), "error");
      return;
    }
    const decision = (result.structuredContent as { decision?: { by?: unknown } } | undefined)?.decision;
    const by = typeof decision?.by === "string" && decision.by !== "" ? decision.by : null;
    const done = `Approved ${group.identifier}${by ? ` by ${by} · from the queue` : ""}.`;
    state.busy = false;
    if (read(result) === null) {
      // The approval went through, but the answer has no lanes: read them once, as Refresh does.
      await refresh(host, done);
      return;
    }
    // Fresh lanes say what is ready now, so the Sent marks of the last read go.
    state.sent.clear();
    state.note = done;
    state.noteTone = "info";
    host.show(result);
  } catch (error) {
    state.busy = false;
    say(host, `Approve did not go through: ${errorText(error)}`, "error");
  } finally {
    state.pending.delete(key);
    rerender(host);
  }
}

/** A row's ref and title, as plain text: in this card a row is read, not opened. */
function rowHead(row: { identifier: string; title: string }, titleClass = "view-row-title"): HTMLElement {
  return h("p", { class: "view-row-head" }, h("span", { class: "view-ref" }, row.identifier), " ", h("span", { class: titleClass }, row.title));
}

/**
 * Where a ready row sits: its effective position (the number `queue next` and an
 * out-of-order refusal speak), its plan row or the band outside the plan, and its milestone
 * and epics.
 */
function whereLine(row: LaneRow): string {
  const parts = [`pos ${row.position}`, row.planPosition === null ? "not in the plan order" : `plan ${row.planPosition}`];
  if (row.path.length > 0) parts.push(row.path.join(" › "));
  return parts.join(" · ");
}

/** Rows past {@link FOLDED_ROWS}: a Show more over what the result holds, else how many it left out. */
function moreRows(host: ViewHost, key: string, shown: number, held: number, total: number): HTMLElement | null {
  if (held > shown) {
    const all = h("button", { class: "view-link", type: "button", "data-action": "show-all", "data-focus-key": `show-all:${key}` }, `Show ${held - shown} more`);
    all.addEventListener("click", () => {
      state.unfolded.add(key);
      rerender(host);
      // The button is gone; keep the keyboard on the first row it revealed.
      const first = root.querySelector<HTMLElement>(`[data-lane-key="${key}"] [data-fold-start]`);
      (first?.querySelector<HTMLElement>("button:not(:disabled)") ?? first)?.focus({ preventScroll: true });
    });
    return h("p", {}, all);
  }
  return total > shown ? h("p", { class: "view-note" }, `${total - shown} more not shown`) : null;
}

function takeButton(host: ViewHost, row: { identifier: string }, primary: boolean): HTMLButtonElement {
  const button = h(
    "button",
    {
      class: `view-button ${primary ? "view-button-primary" : "view-button-quiet"}`,
      type: "button",
      "data-action": "take",
      title: `Post “Work ${row.identifier}” into the thread as your message. The host asks first.`,
      "aria-label": `Take ${row.identifier}`,
    },
    "Take",
  );
  button.disabled = state.busy || state.pending.has(`take:${row.identifier}`);
  button.addEventListener("click", () => void take(host, row));
  return button;
}

/** What a ready row offers: Take, Sent once its message went, or what it waits for under strict. */
function readyAction(lanes: Lanes, host: ViewHost, row: ReadyRow, primary: boolean): HTMLElement {
  if (state.sent.has(row.identifier)) return h("span", { class: "queue-sent view-note", "data-sent": "", "data-tone": "ok" }, icon("check"), "Sent");
  if (row.takeable) return takeButton(host, row, primary);
  return h("span", { class: "queue-wait view-muted", "data-waits-for": lanes.expected?.identifier ?? "" }, `after ${lanes.expected?.identifier ?? "the next row"}`);
}

/**
 * The next ticket: what checkout takes now. Under strict that is the expected plan row, which
 * a scoped view may not hold; then the hero names it, offers no Take, and every row here waits.
 */
function hero(lanes: Lanes, host: ViewHost): HTMLElement {
  const expected = lanes.expected;
  const outside = lanes.policy === "strict" && expected !== null && !lanes.ready.some((row) => row.identifier === expected.identifier);
  if (outside) {
    // Checkout accepts it now, so Take hands it to the agent, as the text answer says to.
    const sent = state.sent.has(expected.identifier);
    return h(
      "section",
      { class: "view-hero", "aria-label": "Next ticket", "data-expected-outside": expected.identifier, ...(sent ? { "data-taken": "" } : {}) },
      h("p", { class: "view-hero-head" }, h("span", { class: "view-badge" }, "Next"), " ", h("span", { class: "view-ref" }, expected.identifier), " ", h("span", { class: "view-hero-title" }, expected.title)),
      h("p", { class: "view-hero-meta" }, `pos ${expected.position} · outside this view · checkout takes it before anything here`),
      h(
        "div",
        { class: "view-row-act" },
        sent ? h("span", { class: "queue-sent view-note", "data-sent": "", "data-tone": "ok" }, icon("check"), "Sent") : takeButton(host, expected, true),
      ),
    );
  }
  const first = lanes.ready[0];
  if (!first) {
    return h("section", { class: "view-hero", "data-lane": "ready", "aria-label": "Next ticket" }, h("p", { class: "view-hero-meta queue-empty" }, "Nothing is ready to take."));
  }
  const sent = state.sent.has(first.identifier);
  return h(
    "section",
    { class: "view-hero", "data-lane": "ready", "aria-label": "Next ticket" },
    h(
      "div",
      { class: "queue-hero-row", "data-row": first.identifier, "data-next": "", ...(sent ? { "data-taken": "" } : {}) },
      h("p", { class: "view-hero-head" }, h("span", { class: "view-badge" }, "Next"), " ", h("span", { class: "view-ref" }, first.identifier), " ", h("span", { class: "view-hero-title" }, first.title)),
      h("p", { class: "view-hero-meta" }, whereLine(first)),
      h("div", { class: "view-row-act" }, readyAction(lanes, host, first, true)),
    ),
  );
}

/** The ready rows after the next one, numbered in pickup order. */
function readyGroup(lanes: Lanes, host: ViewHost): HTMLElement | null {
  const outside = !lanes.ready.some((row) => row.identifier === lanes.expected?.identifier) && lanes.policy === "strict" && lanes.expected !== null;
  const rows = outside ? lanes.ready : lanes.ready.slice(1);
  const total = outside ? lanes.totals.ready : Math.max(0, lanes.totals.ready - 1);
  if (total === 0) return null;
  const unfolded = state.unfolded.has("ready");
  const visible = unfolded ? rows : rows.slice(0, FOLDED_ROWS);
  const offset = outside ? 1 : 2;
  return h(
    "section",
    { class: "view-group", "data-lane": "ready", "data-lane-key": "ready", "aria-label": outside ? "Ready in this view" : "Ready after the next ticket" },
    h("h2", { class: "view-group-head" }, outside ? "Ready here" : "Ready after that", h("span", { class: "view-count", "data-count": String(total) }, String(total))),
    h(
      "ol",
      { class: "view-rows" },
      ...visible.map((row, index) =>
        h(
          "li",
          {
            class: "view-row",
            "data-quiet": "",
            "data-row": row.identifier,
            ...(state.sent.has(row.identifier) ? { "data-taken": "" } : {}),
            ...(unfolded && index === FOLDED_ROWS ? { "data-fold-start": "", tabindex: "-1" } : {}),
          },
          h("span", { class: "view-ordinal", "aria-hidden": "true" }, String(index + offset)),
          rowHead(row),
          h("p", { class: "view-row-meta" }, whereLine(row)),
          h("div", { class: "view-row-act" }, readyAction(lanes, host, row, false)),
        ),
      ),
    ),
    moreRows(host, "ready", visible.length, rows.length, total),
  );
}

function gateRow(group: GateGroup, host: ViewHost): HTMLElement {
  const held = group.holds.map((row) => row.identifier).filter((id) => id !== group.identifier);
  const others = group.heldTotal - group.holds.length;
  const parts: Array<HTMLElement | string> = [];
  if (group.state === "changes_requested") {
    parts.push(h("strong", {}, `changes requested${group.resolvedBy ? ` by ${group.resolvedBy}` : ""}`));
    if (viaWords(group.resolvedVia)) parts.push(viaWords(group.resolvedVia)!);
    if (group.owner) parts.push(`owner ${group.owner}`);
  } else {
    parts.push(h("strong", {}, group.owner ? `waiting on ${group.owner}` : "awaiting approval"));
    if (group.requestedBy) parts.push(`asked by ${group.requestedBy}`);
  }
  let action: HTMLElement | null = null;
  if (group.approve) {
    const button = h(
      "button",
      { class: "view-button view-button-primary", type: "button", "data-action": "approve", title: `Approve the gate on ${group.identifier}. The host asks first.`, "aria-label": `Approve ${group.identifier}` },
      "Approve",
    );
    button.disabled = state.busy || state.pending.has(`approve:${group.identifier}`);
    button.addEventListener("click", () => void approve(host, group));
    action = button;
  }
  return h(
    "li",
    { class: "view-row", "data-gate": group.identifier, "data-gate-state": group.state ?? "" },
    mark("gate", "decision", group.state === "changes_requested" ? "Sent back" : "Needs a decision"),
    rowHead(group),
    h(
      "p",
      { class: "view-row-meta queue-owner", "data-owner": group.owner ?? "" },
      ...parts.flatMap((part, index) => [index > 0 ? " · " : "", typeof part === "string" ? h("span", { class: "view-nowrap" }, part) : part]),
    ),
    held.length > 0
      ? h("p", { class: "view-row-meta", "data-holds": held.join(",") }, `holds ${held.join(", ")}${others > 0 ? ` and ${others} more` : ""}`)
      : null,
    group.behind
      ? h("p", { class: "view-row-meta", "data-behind": group.behind.identifier }, `then waits on ${group.behind.identifier} (${group.behind.owner})`)
      : null,
    action ? h("div", { class: "view-row-act" }, action) : null,
  );
}

/** The gates a person has to decide: approvals outstanding, and work sent back. */
function gatedGroup(lanes: Lanes, host: ViewHost): HTMLElement | null {
  if (lanes.totals.gates === 0) return null;
  const unfolded = state.unfolded.has("gated");
  const visible = unfolded ? lanes.gated : lanes.gated.slice(0, FOLDED_ROWS);
  return h(
    "section",
    { class: "view-group", "data-lane": "gated", "data-lane-key": "gated", "aria-label": "Waiting on a person" },
    h(
      "h2",
      { class: "view-group-head" },
      "Waiting on a person",
      h("span", { class: "view-count", "data-count": String(lanes.totals.gated), title: `${lanes.totals.gated} tickets held by ${lanes.totals.gates} gates` }, String(lanes.totals.gates)),
    ),
    h("ul", { class: "view-rows view-rows-stacked" }, ...visible.map((group, index) => {
      const row = gateRow(group, host);
      if (unfolded && index === FOLDED_ROWS) {
        row.setAttribute("data-fold-start", "");
        row.setAttribute("tabindex", "-1");
      }
      return row;
    })),
    moreRows(host, "gated", visible.length, lanes.gated.length, lanes.totals.gates),
  );
}

function workingGroup(lanes: Lanes): HTMLElement | null {
  if (lanes.totals.inProgress === 0) return null;
  const rows = lanes.inProgress.map((row) => {
    const meta: Array<HTMLElement | string> = [row.heldBy];
    if (row.attempt) meta.push(`#${row.attempt.ordinal} ${row.attempt.state.replace(/_/g, " ")}`);
    meta.push(`${row.milestoneCount} milestone${row.milestoneCount === 1 ? "" : "s"}`);
    const spent = spentWords(row.timing);
    if (spent) meta.push(h("span", { class: `view-nowrap${spent.over ? " view-over" : ""}`, "data-time": spent.over ? "over" : "within" }, spent.text));
    if (row.lastMilestone) meta.push(h("span", { class: "queue-milestone" }, `latest: ${row.lastMilestone}`));
    return h(
      "li",
      { class: "view-row", "data-row": row.identifier, "data-held-by": row.heldBy },
      mark("active", "active", "In progress"),
      rowHead(row),
      h("p", { class: "view-row-meta", "data-progress": String(row.milestoneCount) }, ...meta.flatMap((part, index) => [index > 0 ? " · " : "", part])),
    );
  });
  const more = lanes.totals.inProgress - lanes.inProgress.length;
  return disclosure({
    key: "in-progress",
    open: state.open,
    attributes: { "data-lane": "in-progress" },
    summary: [
      "In progress",
      h("span", { class: "view-count" }, String(lanes.totals.inProgress)),
      h("span", { class: "view-aside" }, lanes.inProgress.map((row) => `${row.heldBy} ${row.identifier}`).join(" · ")),
    ],
    body: h("div", { class: "view-more-body" }, h("ul", { class: "view-rows" }, ...rows), more > 0 ? h("p", { class: "view-note" }, `${more} more not shown`) : null),
  });
}

function blockedGroup(lanes: Lanes): HTMLElement | null {
  if (lanes.totals.blocked === 0) return null;
  const named = lanes.blocked.map((row) => `${row.identifier}${row.blockers.length > 0 ? ` (by ${row.blockers.join(", ")})` : ""}`);
  const more = lanes.totals.blocked - lanes.blocked.length;
  return disclosure({
    key: "blocked",
    open: state.open,
    attributes: { "data-blocked": String(lanes.totals.blocked) },
    summary: [
      "Blocked",
      h("span", { class: "view-count" }, String(lanes.totals.blocked)),
      h("span", { class: "view-aside" }, named.join(" · ")),
    ],
    body: h(
      "div",
      { class: "view-more-body" },
      h(
        "ul",
        { class: "view-rows" },
        ...lanes.blocked.map((row) =>
          h(
            "li",
            { class: "view-row", "data-quiet": "", "data-blocked-row": row.identifier },
            mark("blocked", "blocked", "Blocked"),
            rowHead(row),
            h("p", { class: "view-row-meta" }, row.blockers.length > 0 ? `Blocked by ${row.blockers.join(", ")}` : "Blocked"),
          ),
        ),
      ),
      more > 0 ? h("p", { class: "view-note" }, `${more} more not shown`) : null,
    ),
  });
}

function unavailableGroup(lanes: Lanes): HTMLElement | null {
  if (lanes.totals.unavailable === 0) return null;
  const more = lanes.totals.unavailable - lanes.unavailable.length;
  return disclosure({
    key: "unavailable",
    open: state.open,
    attributes: { "data-unavailable": String(lanes.totals.unavailable) },
    summary: [
      "Not takeable now",
      h("span", { class: "view-count" }, String(lanes.totals.unavailable)),
      h("span", { class: "view-aside" }, lanes.unavailable.map((row) => `${row.identifier} ${row.status.replace(/_/g, " ")}`).join(" · ")),
    ],
    body: h(
      "div",
      { class: "view-more-body" },
      h(
        "ul",
        { class: "view-rows" },
        ...lanes.unavailable.map((row) =>
          h(
            "li",
            { class: "view-row", "data-quiet": "" },
            mark("todo", null, row.status.replace(/_/g, " ")),
            rowHead(row),
            h("p", { class: "view-row-meta" }, row.status.replace(/_/g, " ")),
          ),
        ),
      ),
      more > 0 ? h("p", { class: "view-note" }, `${more} more not shown`) : null,
    ),
  });
}

function strictLine(lanes: Lanes): HTMLElement | null {
  if (lanes.policy !== "strict") return null;
  const text = lanes.expected
    ? lanes.ready.some((row) => row.identifier === lanes.expected!.identifier)
      ? `Strict queue: checkout takes ${lanes.expected.identifier} now; the rest wait for it.`
      : `Strict queue: checkout takes ${lanes.expected.identifier} ${lanes.expected.title} first, outside this view.`
    : "Strict queue: no plan row is ready, so any ready row can be taken.";
  return h("p", { class: "view-note queue-strict", "data-expected": lanes.expected?.identifier ?? "" }, icon("alert"), h("span", {}, text));
}

function renderLanes(lanes: Lanes, host: ViewHost): void {
  const summary = [`${lanes.totals.ready} ready`, `${lanes.totals.gated} gated`, `${lanes.totals.inProgress} in progress`];
  if (lanes.totals.blocked > 0) summary.push(`${lanes.totals.blocked} blocked`);
  const snapshot = snapshotControl({
    asOf: lanes.asOf,
    host,
    reading: state.refreshing,
    // Usable while a Take or an Approve waits on the host: a person who never answers the
    // host's question can still read the queue again, which ends the wait on this side.
    canRead: host.canCallTools !== false && !state.tornDown,
    onRefresh: () => {
      say(host, "Reading the queue again…");
      void refresh(host, "");
    },
  });
  const open = openInStaple({ links: { url: lanes.url ?? null, destinations: lanes.destinations }, what: "the queue", host, live: !state.tornDown, rerender: () => rerender(host) });
  replaceKeepingFocus(
    root,
    h(
      "article",
      {
        class: "view-card card-compact queue",
        "data-view": "queue",
        "data-policy": lanes.policy,
        "data-next": lanes.next ?? "",
        "data-revision": String(lanes.revision),
        "aria-label": "Pickup queue",
      },
      h(
        "header",
        { class: "card-bar" },
        h(
          "div",
          { class: "card-bar-lead" },
          h("h1", { class: "card-name" }, "Queue", lanes.scope ? h("span", { class: "queue-scope view-muted" }, ` · ${lanes.scope.identifier} ${lanes.scope.title}`) : null),
          h(
            "span",
            { class: "view-pill", "data-policy-pill": lanes.policy, title: lanes.policy === "strict" ? "queue.policy = strict: checkout takes the plan in order" : "queue.policy = advisory: any ready row can be taken" },
            lanes.policy,
          ),
        ),
        h(
          "div",
          { class: "card-tools" },
          snapshot,
          open.control,
        ),
      ),
      open.chooser,
      strictLine(lanes),
      hero(lanes, host),
      gatedGroup(lanes, host),
      readyGroup(lanes, host),
      workingGroup(lanes),
      blockedGroup(lanes),
      unavailableGroup(lanes),
      h(
        "footer",
        { class: "card-foot" },
        open.note,
        state.note
          ? h("p", { class: "view-note queue-note", role: "status", "data-action-note": "", "data-focus-fallback": "", "data-focus-key": "note", tabindex: "-1", "data-tone": state.noteTone === "error" ? "error" : "ok" }, state.noteTone === "error" ? icon("alert") : null, h("span", {}, state.note))
          : null,
        h("span", { class: "queue-summary" }, `${lanes.workspace} · ${summary.join(" · ")}`),
      ),
    ),
  );
}

function render(lanes: Lanes, host: ViewHost): void {
  lastShown = lanes;
  renderLanes(lanes, host);
}

const started = startView({ name: "queue", root, read, render });
started.onTeardown(() => {
  state.tornDown = true;
  rerender(started);
});
