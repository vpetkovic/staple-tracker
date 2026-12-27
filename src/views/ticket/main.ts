/**
 * The ticket card: one ticket in the agent's thread.
 *
 * It renders the card in a tool result (`structuredContent.ticket`, built by
 * `src/mcp-ticket-card.ts`). `show_ticket` answers with it, `checkout_task` carries it, and
 * so do the two gate tools below. The view never reads the ticket back through the host:
 * hosts such as T3 Code ask the person before every call a view makes, reads included.
 *
 * While the ticket's gate is pending the card offers Approve and Request changes, which
 * call the app-only `approve_gate_from_view` and `request_changes_from_view` through the host
 * (hidden from the model). They write, so the host asks the person before it runs them, and
 * the server records the decision under the person (the machine's humanName, else the gate's
 * owner), never the agent. Their answer carries the ticket as it now stands, so the card
 * redraws with the gate decided: "Gate approved by <person> · from the card". Open in Staple
 * asks the host to open the web UI's deep link.
 *
 * The decision sits beside the criteria and the evidence it is about: side by side on a wide
 * card, first on a narrow one. The attempt, branch, time spent and estimate fold into
 * Details, which opens without a tool call. The snapshot time in the bar is Refresh: it reads
 * the card again through `show_ticket`, on a click only.
 *
 * `void_issue` draws the same card with what voiding the ticket would take and the reason the agent
 * proposes: Void calls the app-only `void_from_view`, with the reason as the person leaves it. A
 * voided ticket's card says who voided it and why, and offers Restore (`restore_from_view`).
 *
 * Comments retracted on the ticket fold under Details: who retracted each, when and why, never
 * its text, since the card's answer reaches the agent. Restore calls the app-only
 * `restore_comment`, recorded under the person, and shows only while the experiment is on.
 *
 * A card read with `retracted` also lists the documents retracted on the ticket (`retracted.ts`),
 * each with Restore, the app-only `restore_document`: the person's too.
 *
 * Under the facts the card lists the ticket's pull requests (`pull-requests.ts`): a parent's
 * with its descendants', a leaf's its own. A row asks the host to open the pull request.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import "../shared/base.css";
import "./ticket.css";
import {
  disclosure,
  duration,
  formatAt,
  h,
  icon,
  mark,
  replaceKeepingFocus,
  resultText,
  snapshotControl,
  startView,
  statusPill,
  type IconName,
  type ViewHost,
} from "../shared/runtime.js";
import { openInStaple } from "../shared/open-in-staple.js";
import { pullRequestsSection } from "./pull-requests.js";
import { retractedDocumentsSection } from "./retracted.js";

type Mark = "met" | "unmet" | "open";

interface Gate {
  state: "pending" | "approved" | "changes_requested";
  owner: string;
  requestedBy: string | null;
  requestedAt: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
}

interface Retraction {
  id: string;
  author: string;
  at: string;
  retractedBy: string | null;
  retractedAt: string;
  reason: string | null;
}

interface Card {
  workspace: string;
  identifier: string;
  title: string;
  status: { id: string; label: string; category: string };
  kind: { id: string; label: string };
  priority: string;
  assignee: string | null;
  criteria: Array<{ text: string; mark: Mark }>;
  gate: Gate | null;
  /** How the gate was decided while it stands decided; `via` names the view a person clicked in. */
  decision: { state: string; by: string | null; via: string | null; at: string } | null;
  queuedBy: { identifier: string; owner: string } | null;
  attempt: {
    ordinal: number;
    agent: string;
    state: string;
    current: boolean;
    startedAt: string;
    endedAt: string | null;
    outcome: string | null;
  } | null;
  branch: { name: string; base: string | null; author: string; at: string } | null;
  timing: { estimatedSeconds: number | null; elapsedSeconds: number | null };
  url: string | null;
  /** Every Open in Staple destination, for when `url` is null; read defensively (shared/open-in-staple.ts). */
  destinations?: unknown;
  /** What was retracted on the ticket; absent from an older server's card. */
  comments?: { retracted?: { total: number; latest: Retraction[] } };
  actions: { approve: boolean; requestChanges: boolean; restoreComments?: boolean };
  /** A parent's pull requests and its descendants'; null on a ticket with no children. Read defensively. */
  subtreePullRequests?: unknown;
  /** The ticket's own pull requests, drawn when it has no subtree set. Read defensively. */
  pullRequests?: unknown;
  /** Set on a voided record; absent from an older server's card. */
  voided?: { by: string | null; at: string; reason: string | null; root: string; scaffoldUndone?: string | null; restorable: boolean } | null;
  /** The documents retracted here, on a card read with `retracted`. Read defensively (retracted.ts). */
  retracted?: unknown;
  /** When the card was read; absent from an older server's card. */
  asOf?: string;
  /** What `void_issue` proposes; on no other tool's answer. */
  proposal?: Proposal;
}

interface Proposal {
  reason: string;
  preview: {
    records: Array<{ identifier: string | null; title: string }>;
    blockers: Array<{ identifier: string | null; title: string; problems: string[] }>;
    removes: string[];
    fingerprint: string;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function read(result: CallToolResult): Card | null {
  const content = isRecord(result.structuredContent) ? result.structuredContent : {};
  const { ticket, preview, reason } = content;
  if (!isRecord(ticket) || typeof ticket.identifier !== "string" || !Array.isArray(ticket.criteria)) return null;
  const card = ticket as unknown as Card;
  if (isRecord(preview) && Array.isArray(preview.records) && Array.isArray(preview.blockers) && typeof reason === "string") {
    return { ...card, proposal: { reason, preview } as unknown as Proposal };
  }
  return card;
}

const root = document.getElementById("view")!;

/** The app-only tools the buttons call; the server records the person, not the agent. */
const APPROVE_TOOL = "approve_gate_from_view";
const SEND_BACK_TOOL = "request_changes_from_view";
const VOID_TOOL = "void_from_view";
const RESTORE_TOOL = "restore_from_view";
const RESTORE_COMMENT_TOOL = "restore_comment";
const RESTORE_DOCUMENT_TOOL = "restore_document";
type WriteTool = typeof APPROVE_TOOL | typeof SEND_BACK_TOOL | typeof VOID_TOOL | typeof RESTORE_TOOL | typeof RESTORE_COMMENT_TOOL | typeof RESTORE_DOCUMENT_TOOL;

/** What the card says while the host is asked, and what did not go through when it fails. */
const WRITES: Record<WriteTool, { asking: string; name: string }> = {
  [APPROVE_TOOL]: { asking: "Asking the host to approve the gate…", name: "Approve" },
  [SEND_BACK_TOOL]: { asking: "Asking the host to send it back…", name: "Request changes" },
  [VOID_TOOL]: { asking: "Asking the host to void it…", name: "Void" },
  [RESTORE_TOOL]: { asking: "Asking the host to restore it…", name: "Restore" },
  [RESTORE_COMMENT_TOOL]: { asking: "Asking the host to restore the comment…", name: "Restore" },
  [RESTORE_DOCUMENT_TOOL]: { asking: "Asking the host to restore the document…", name: "Restore" },
};

/** `from the card`, `from the queue`: where a person decided, as the card says it. */
function viaWords(via: string | null | undefined): string | null {
  if (!via) return null;
  return via === "ticket_card" ? "from the card" : `from the ${via.replace(/_/g, " ")}`;
}

/** The person a view's write was recorded under, from the tool's answer: a gate decision's, or a restore's. */
function decidedBy(result: CallToolResult): string | null {
  const answer = result.structuredContent as { decision?: { by?: unknown }; by?: unknown } | undefined;
  const by = answer?.decision?.by ?? answer?.by;
  return typeof by === "string" && by !== "" ? by : null;
}

/** What a void or a restore could not do as asked. */
function notesOf(result: CallToolResult): string {
  const notes = (result.structuredContent as { notes?: unknown } | undefined)?.notes;
  return Array.isArray(notes) && notes.length > 0 ? ` But ${notes.join("; ")}.` : "";
}

/** What survives a re-render (a theme change re-renders): per ticket, the open form and notes. */
const state = {
  identifier: "",
  busy: false,
  composing: false,
  draft: "",
  /** The reason for a void, as the person left it; null until they touch it. */
  reason: null as string | null,
  note: "",
  noteTone: "info" as "info" | "error",
  /**
   * A write went through but its answer carried no card, so the card on screen predates it:
   * its gate buttons stay hidden until a fresh card arrives, so nobody approves or sends back twice.
   */
  stale: false,
  /** A Refresh read is in flight. */
  refreshing: false,
  /** The host closed the view: nothing can be read again. */
  tornDown: false,
  /** Disclosures a person opened. */
  open: new Set<string>(),
};

function resetFor(identifier: string): void {
  if (state.identifier === identifier) return;
  Object.assign(state, { identifier, busy: false, composing: false, draft: "", reason: null, note: "", noteTone: "info", stale: false, refreshing: false, open: new Set<string>() });
}

/** The `ws` the agent called with, passed on so every follow-up call reads the same workspace. */
function wsArgument(host: ViewHost): Record<string, unknown> {
  const ws = host.toolArguments.ws;
  return typeof ws === "string" && ws.trim() !== "" ? { ws } : {};
}

/** A refusal's prose line, without the `ERROR(code):` prefix and the JSON envelope under it. */
function refusal(result: CallToolResult): string {
  const text = resultText(result).split("\n", 1)[0] ?? "";
  return text.replace(/^ERROR\([^)]*\):\s*/, "") || "The call failed.";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function when(iso: string, host: ViewHost): string {
  return formatAt(iso, host, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

let lastShown: Card | null = null;
function rerender(host: ViewHost): void {
  if (lastShown) render(lastShown, host);
}

/**
 * A write's answer with the retracted documents the card on screen was read with: only
 * `show_ticket` and `restore_document` list them, and no other write here changes one. Not when
 * the answer is another ticket's card. A record restored from a void takes writes again.
 */
function keepingRetracted(result: CallToolResult, tool: WriteTool): CallToolResult {
  const next = read(result);
  const shown = lastShown;
  if (next === null || shown === null || next.identifier !== shown.identifier || next.retracted !== undefined || !isRecord(shown.retracted)) return result;
  const retracted = tool === RESTORE_TOOL ? { ...shown.retracted, restore: true } : shown.retracted;
  return { ...result, structuredContent: { ...result.structuredContent, ticket: { ...next, retracted } } };
}

async function act(host: ViewHost, card: Card, tool: WriteTool, args: Record<string, unknown>, done: string): Promise<void> {
  state.busy = true;
  state.note = WRITES[tool].asking;
  state.noteTone = "info";
  rerender(host);
  try {
    // A comment is named by its own id, not by the ticket it is on.
    const target = tool === RESTORE_COMMENT_TOOL ? {} : { ref: card.identifier };
    const result = await host.callTool(tool, { ...target, ...args, ...wsArgument(host) });
    if (result.isError) {
      state.busy = false;
      state.note = refusal(result);
      state.noteTone = "error";
      rerender(host);
      return;
    }
    state.composing = false;
    state.draft = "";
    const by = decidedBy(result);
    const next = read(result);
    // The answer may be another ticket's card: a voided one's Restore brings back what it was voided with.
    if (next) resetFor(next.identifier);
    state.busy = false;
    state.note = `${by ? `${done} Recorded as ${by}.` : done}${notesOf(result)}`;
    state.noteTone = "info";
    if (next === null) {
      // The write went through, but the answer has no card to redraw from.
      state.stale = true;
      state.note += " The card below predates it.";
      rerender(host);
      return;
    }
    state.stale = false;
    host.show(keepingRetracted(result, tool));
  } catch (error) {
    state.busy = false;
    state.note = `${WRITES[tool].name} did not go through: ${errorText(error)}`;
    state.noteTone = "error";
    rerender(host);
  }
}

/** Read the card again through the host, on a person's click. */
async function refresh(host: ViewHost, card: Card): Promise<void> {
  if (state.refreshing || state.tornDown) return;
  const identifier = card.identifier;
  state.refreshing = true;
  rerender(host);
  try {
    const { proposal } = card;
    const result = await host.callTool(proposal ? "void_issue" : "show_ticket", {
      ref: identifier,
      ...(!proposal && card.retracted ? { retracted: true } : {}),
      ...(proposal ? { reason: state.reason?.trim() || proposal.reason } : {}),
      ...wsArgument(host),
    });
    state.refreshing = false;
    // Another ticket arrived while this read was out: it is already on screen.
    if (identifier !== state.identifier) return;
    if (result.isError || read(result) === null) {
      state.note = `Reading the ticket again failed: ${result.isError ? refusal(result) : "the answer had no card in it."}`;
      state.noteTone = "error";
      rerender(host);
      return;
    }
    state.stale = false;
    state.note = "";
    host.show(result);
  } catch (error) {
    state.refreshing = false;
    if (identifier !== state.identifier) return;
    state.note = `Reading the ticket again failed: ${errorText(error)}`;
    state.noteTone = "error";
    rerender(host);
  }
}

/**
 * The decision: the gate and what it waits on, with Approve and Request changes while it is
 * pending. Tinted only while it needs a person; a decided gate is a plain record.
 */
function gateSection(card: Card, host: ViewHost): HTMLElement | null {
  const gate = card.gate;
  if (gate === null) {
    if (card.queuedBy === null) return null;
    return h(
      "section",
      { class: "view-band ticket-gate", "data-gate": "queued", "aria-label": "Queued" },
      h("p", { class: "view-band-line ticket-gate-line" }, icon("clock"), h("span", {}, h("strong", {}, "Queued"), ` behind ${card.queuedBy.identifier}, waiting on ${card.queuedBy.owner}`)),
    );
  }
  const from = gate.state === "pending" ? null : viaWords(card.decision?.via);
  const decided = (label: string) => [
    h("strong", {}, label),
    gate.resolvedBy ? ` by ${gate.resolvedBy}` : "",
    from ? h("span", { class: "ticket-gate-via", "data-via": card.decision?.via ?? "" }, ` · ${from}`) : "",
  ];
  const heading =
    gate.state === "pending"
      ? [h("strong", {}, "Gate pending"), ` · waiting on ${gate.owner}`]
      : decided(gate.state === "approved" ? "Gate approved" : "Changes requested");
  const detail =
    gate.state === "pending"
      ? `Requested${gate.requestedBy ? ` by ${gate.requestedBy}` : ""} · ${when(gate.requestedAt, host)}`
      : `Owner ${gate.owner}${gate.resolvedAt ? ` · ${when(gate.resolvedAt, host)}` : ""}`;
  const actionable = !state.stale && (card.actions.approve || card.actions.requestChanges);
  const tone = gate.state === "approved" ? "success" : gate.state === "pending" ? "warning" : null;
  const section = h(
    "section",
    { class: "view-band ticket-gate", "data-gate": gate.state, "aria-label": "Decision", ...(tone ? { "data-tone": tone } : {}) },
    h("p", { class: "view-band-line ticket-gate-line" }, icon(gate.state === "approved" ? "check" : "gate"), h("span", {}, ...heading)),
    h("p", { class: "view-band-detail ticket-gate-detail" }, detail),
  );
  if (actionable) section.append(gateActions(card, host));
  return section;
}

function gateActions(card: Card, host: ViewHost): HTMLElement {
  const wrap = h("div", { class: "ticket-gate-actions" });
  if (state.composing) {
    const field = h("textarea", {
      class: "view-field ticket-note-field",
      rows: "3",
      "aria-label": "Note for the next agent",
      placeholder: "What should change? This becomes a comment on the ticket.",
      "data-note-field": "",
      "data-focus-key": "note-field",
    });
    field.value = state.draft;
    field.disabled = state.busy;
    const send = h("button", { class: "view-button view-button-primary", type: "button", "data-action": "send-back" }, "Send back");
    const cancel = h("button", { class: "view-button", type: "button", "data-action": "cancel" }, "Cancel");
    send.disabled = state.busy || state.draft.trim() === "";
    cancel.disabled = state.busy;
    field.addEventListener("input", () => {
      state.draft = field.value;
      send.disabled = state.busy || field.value.trim() === "";
    });
    send.addEventListener("click", () => {
      const comment = state.draft.trim();
      if (comment === "") return;
      void act(host, card, SEND_BACK_TOOL, { view: "ticket_card", comment }, "Sent back with your note.");
    });
    cancel.addEventListener("click", () => {
      state.composing = false;
      rerender(host);
      // Back to the button that opened the form.
      root.querySelector<HTMLElement>('[data-action="request-changes"]')?.focus({ preventScroll: true });
    });
    field.addEventListener("keydown", (event) => {
      if (event.key === "Escape") cancel.click();
    });
    wrap.append(field, h("div", { class: "view-buttons" }, send, cancel));
    return wrap;
  }
  const buttons = h("div", { class: "view-buttons" });
  if (card.actions.approve) {
    const approve = h(
      "button",
      { class: "view-button view-button-primary", type: "button", "data-action": "approve", title: `Approve the gate on ${card.identifier}. The host asks first.` },
      "Approve",
    );
    approve.disabled = state.busy;
    // The server records the person (humanName, else the gate's owner) and writes the
    // comment that says it came from the card; the host asked them first.
    approve.addEventListener("click", () => void act(host, card, APPROVE_TOOL, { view: "ticket_card" }, "Approved."));
    buttons.append(approve);
  }
  if (card.actions.requestChanges) {
    const request = h("button", { class: "view-button", type: "button", "data-action": "request-changes" }, "Request changes");
    request.disabled = state.busy;
    request.addEventListener("click", () => {
      state.composing = true;
      state.note = "";
      rerender(host);
      root.querySelector<HTMLTextAreaElement>("[data-note-field]")?.focus();
    });
    buttons.append(request);
  }
  wrap.append(buttons);
  return wrap;
}

/** `APP-3 Wrong epic`, up to `most` of them, then how many more. */
function named(rows: ReadonlyArray<{ identifier: string | null; title: string }>, most = 6): HTMLElement {
  return h(
    "ul",
    { class: "ticket-void-list" },
    ...rows.slice(0, most).map((row) => h("li", {}, row.identifier ? h("span", { class: "view-ref" }, row.identifier) : null, row.identifier ? " " : "", row.title)),
    rows.length > most ? h("li", { class: "view-muted" }, `and ${rows.length - most} more`) : null,
  );
}

/** A void: what an agent proposes, for the person to confirm; or who voided this one, and Restore. */
function voidSection(card: Card, host: ViewHost): HTMLElement | null {
  const { voided, proposal } = card;
  if (voided) {
    const restore = h("button", { class: "view-button", type: "button", "data-action": "restore", title: `Restore ${voided.root} with everything voided with it. The host asks first.` }, voided.root === card.identifier ? "Restore" : `Restore ${voided.root}`);
    restore.disabled = state.busy;
    restore.addEventListener("click", () => void act(host, { ...card, identifier: voided.root }, RESTORE_TOOL, {}, "Restored."));
    return h(
      "section",
      { class: "view-band ticket-void", "data-void": "voided", "aria-label": "Voided" },
      h("p", { class: "view-band-line" }, icon("alert"), h("span", {}, h("strong", {}, "Voided"), ` by ${voided.by ?? "somebody"} · ${when(voided.at, host)}`, ...(voided.root === card.identifier ? [] : [" with ", h("span", { class: "view-ref" }, voided.root)]))),
      h("p", { class: "view-band-detail" }, voided.reason ?? "No reason recorded."),
      voided.scaffoldUndone ? h("p", { class: "view-band-detail" }, `Its scaffold was undone. Scaffold ${voided.scaffoldUndone} again to make the task afresh.`) : null,
      voided.restorable && !state.stale ? h("div", { class: "view-buttons" }, restore) : null,
    );
  }
  if (!proposal) return null;
  const { records, blockers, removes, fingerprint } = proposal.preview;
  if (blockers.length > 0) {
    return h(
      "section",
      { class: "view-band ticket-void", "data-void": "refused", "aria-label": "Void" },
      h("p", { class: "view-band-line" }, icon("alert"), h("strong", {}, "This cannot be voided")),
      h("ul", { class: "ticket-void-list" }, ...blockers.map((entry) => h("li", {}, h("span", { class: "view-ref" }, entry.identifier ?? entry.title), ` ${entry.problems.join(", ")}`))),
    );
  }
  const field = h("textarea", { class: "view-field ticket-note-field", rows: "2", "aria-label": "Why it should never have existed", "data-void-reason": "", "data-focus-key": "void-reason" });
  field.value = state.reason ?? proposal.reason;
  field.disabled = state.busy;
  const confirm = h("button", { class: "view-button view-button-primary", type: "button", "data-action": "void" }, records.length === 1 ? "Void" : `Void all ${records.length}`);
  confirm.disabled = state.busy || field.value.trim() === "";
  field.addEventListener("input", () => {
    state.reason = field.value;
    confirm.disabled = state.busy || field.value.trim() === "";
  });
  confirm.addEventListener("click", () => void act(host, card, VOID_TOOL, { reason: field.value.trim(), expect: fingerprint }, "Voided."));
  return h(
    "section",
    { class: "view-band ticket-void", "data-void": "proposed", "data-tone": "warning", "aria-label": "Void" },
    h("p", { class: "view-band-line" }, icon("alert"), h("span", {}, h("strong", {}, "Void this?"), " It should never have existed, and leaves what agents read.")),
    records.length > 1 ? named(records) : null,
    removes.length > 0 ? h("ul", { class: "ticket-void-list view-muted" }, ...removes.map((line) => h("li", {}, line))) : null,
    field,
    state.stale ? null : h("div", { class: "view-buttons" }, confirm),
    h("p", { class: "view-band-detail" }, "Reversible: Restore brings all of it back."),
  );
}

const CRITERION_MARKS: Record<Mark, [IconName, string | null, string]> = {
  met: ["done", "done", "met"],
  unmet: ["unmet", "failed", "not met"],
  open: ["open", null, "open"],
};

function criteriaSection(card: Card): HTMLElement | null {
  if (card.criteria.length === 0) return null;
  const met = card.criteria.filter((criterion) => criterion.mark === "met").length;
  return h(
    "section",
    { class: "view-group", "aria-label": "Acceptance criteria" },
    h("h2", { class: "view-group-head" }, "Done when", h("span", { class: "view-count", "data-met": String(met) }, `${met} of ${card.criteria.length} met`)),
    h(
      "ul",
      { class: "ticket-criteria", "data-criteria": "" },
      ...card.criteria.map((criterion) => {
        const [name, tone, label] = CRITERION_MARKS[criterion.mark];
        return h("li", { "data-criterion": criterion.mark }, mark(name, tone, label), h("span", { class: "ticket-criterion-text" }, criterion.text));
      }),
    ),
  );
}

/** Attempt, branch, time spent and estimate: folded, already loaded, opened without a call. */
function detailsSection(card: Card, host: ViewHost): HTMLElement | null {
  const rows: HTMLElement[] = [];
  const aside: string[] = [];
  if (card.attempt) {
    const attempt = card.attempt;
    aside.push(`attempt #${attempt.ordinal}`);
    rows.push(
      h("dt", {}, attempt.current ? "Attempt" : "Last attempt"),
      h(
        "dd",
        { "data-attempt": attempt.state },
        `#${attempt.ordinal} · ${attempt.agent} · ${attempt.state}${attempt.outcome ? ` (${attempt.outcome})` : ""}`,
        h("span", { class: "view-muted" }, ` · since ${when(attempt.startedAt, host)}`),
      ),
    );
  }
  if (card.branch) {
    aside.push(card.branch.name);
    rows.push(
      h("dt", {}, "Branch"),
      h(
        "dd",
        { "data-branch": card.branch.name },
        h("span", { class: "view-mono" }, card.branch.name),
        card.branch.base ? h("span", { class: "view-muted" }, ` · base `, h("span", { class: "view-mono" }, card.branch.base)) : null,
      ),
    );
  }
  const { estimatedSeconds, elapsedSeconds } = card.timing;
  if (estimatedSeconds !== null || (elapsedSeconds ?? 0) > 0) {
    const elapsed = elapsedSeconds ?? 0;
    const over = estimatedSeconds !== null && elapsed > estimatedSeconds;
    aside.push(`${duration(elapsed)} spent`);
    rows.push(
      h("dt", {}, "Time spent"),
      h(
        "dd",
        { "data-time": over ? "over" : "within" },
        h("span", { class: over ? "view-over" : "" }, over ? `${duration(elapsed)}, ${duration(elapsed - estimatedSeconds!)} over` : duration(elapsed)),
      ),
      h("dt", {}, "Estimate"),
      h("dd", { "data-estimate": estimatedSeconds === null ? "" : String(estimatedSeconds) }, estimatedSeconds === null ? "none" : duration(estimatedSeconds)),
    );
  }
  if (rows.length === 0) return null;
  return disclosure({
    key: "details",
    open: state.open,
    summary: ["Details", h("span", { class: "view-aside" }, aside.join(" · "))],
    body: h("dl", { class: "view-facts view-more-body ticket-facts" }, ...rows),
  });
}

/** Comments retracted on the ticket: folded, each with who, when and why, and Restore for the person. */
function retractedSection(card: Card, host: ViewHost): HTMLElement | null {
  const { total, latest: retracted } = card.comments?.retracted ?? { total: 0, latest: [] };
  if (total === 0) return null;
  const offered = card.actions.restoreComments === true && !state.stale;
  return disclosure({
    key: "retracted",
    open: state.open,
    summary: [total === 1 ? "Retracted comment" : "Retracted comments", h("span", { class: "view-aside" }, total > retracted.length ? `the newest ${retracted.length} of ${total}` : String(total))],
    body: h(
      "ul",
      { class: "view-more-body ticket-retracted", "data-retracted": "" },
      ...retracted.map((comment) => {
        const restore = offered
          ? h("button", { class: "view-button", type: "button", "data-action": "restore-comment", "data-focus-key": `restore-${comment.id}`, "aria-label": `Restore ${comment.author}'s comment` }, "Restore")
          : null;
        if (restore) {
          restore.disabled = state.busy;
          restore.addEventListener("click", () => void act(host, card, RESTORE_COMMENT_TOOL, { view: "ticket_card", comment_id: comment.id }, "Comment restored."));
        }
        return h(
          "li",
          { "data-comment": comment.id },
          h(
            "div",
            { class: "ticket-retracted-text" },
            h("p", {}, `${comment.author}'s comment`, h("span", { class: "view-muted" }, ` · ${when(comment.at, host)}`)),
            h("p", { class: "view-muted" }, `Retracted by ${comment.retractedBy ?? "someone"} · ${when(comment.retractedAt, host)}${comment.reason ? `: ${comment.reason}` : ""}`),
          ),
          restore,
        );
      }),
    ),
  });
}

/** Ask the host to open a link; a refusal or a failure becomes the card's note. */
async function openLink(host: ViewHost, url: string): Promise<void> {
  try {
    const opened = await host.openLink(url);
    if (!opened) {
      state.note = "The host did not open the link.";
      state.noteTone = "error";
      rerender(host);
    }
  } catch (error) {
    state.note = `The host did not open the link: ${errorText(error)}`;
    state.noteTone = "error";
    rerender(host);
  }
}

function renderCard(card: Card, host: ViewHost): void {
  resetFor(card.identifier);
  const meta = [card.kind.label, `${card.priority} priority`, card.assignee ? card.assignee : "unassigned"];
  const deciding = [voidSection(card, host), gateSection(card, host)].filter((part): part is HTMLElement => part !== null);
  const snapshot = card.asOf
    ? snapshotControl({
        asOf: card.asOf,
        host,
        reading: state.refreshing,
        canRead: host.canCallTools !== false && !state.tornDown,
        onRefresh: () => void refresh(host, card),
      })
    : null;
  const open = openInStaple({ links: card, what: card.identifier, host, live: !state.tornDown, rerender: () => rerender(host) });
  const tools = [snapshot, open.control].filter((tool): tool is HTMLElement => tool !== null);
  replaceKeepingFocus(
    root,
    h(
      "article",
      { class: "view-card card-compact ticket", "data-view": "ticket", "data-ticket": card.identifier, "aria-label": `${card.identifier} ${card.title}` },
      h(
        "header",
        { class: "card-bar" },
        h("div", { class: "card-bar-lead" }, h("span", { class: "view-ref ticket-id" }, card.identifier)),
        tools.length > 0 ? h("div", { class: "card-tools" }, ...tools) : null,
      ),
      open.chooser,
      h("h1", { class: "card-title ticket-title" }, card.title),
      h("p", { class: "card-meta" }, statusPill(card.status, card.gate?.state === "pending"), h("span", { class: "ticket-meta" }, meta.join(" · "))),
      h(
        "div",
        { class: `ticket-body${deciding.length > 0 ? " ticket-body-decide" : ""}` },
        deciding.length > 0 ? h("div", { class: "ticket-decide" }, ...deciding) : null,
        h(
          "div",
          { class: "ticket-main" },
          criteriaSection(card),
          pullRequestsSection(card, (url) => void openLink(host, url)),
          detailsSection(card, host),
          retractedSection(card, host),
          retractedDocumentsSection(card.retracted, {
            when: (iso) => when(iso, host),
            busy: state.busy || state.stale,
            // Nothing on a voided record is written to until the record itself is restored.
            offered: !card.voided,
            onRestore: (row) => void act(host, card, RESTORE_DOCUMENT_TOOL, { view: "ticket_card", key: row.key, base_revision: row.revision }, `Restored ${row.key}.`),
          }),
        ),
      ),
      state.note || open.note
        ? h(
            "footer",
            { class: "card-foot" },
            open.note,
            state.note ? h("p", { class: "view-note ticket-note", role: "status", "data-action-note": "", "data-focus-fallback": "", "data-focus-key": "note", tabindex: "-1", "data-tone": state.noteTone === "error" ? "error" : "ok" }, icon(state.noteTone === "error" ? "alert" : "check"), h("span", {}, state.note)) : null,
          )
        : null,
    ),
  );
}

function render(card: Card, host: ViewHost): void {
  lastShown = card;
  renderCard(card, host);
}

const started = startView({ name: "ticket", root, read, render });
started.onTeardown(() => {
  state.tornDown = true;
  rerender(started);
});
