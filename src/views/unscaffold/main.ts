/**
 * The undo card (`ui://staple/unscaffold`): what undoing an idea's scaffold would take, for the
 * person to confirm. `unscaffold_idea` draws it with the reason the agent proposes.
 *
 * It lists the tasks that would be voided, what else goes and what stays; or, when it cannot be
 * undone, every reason, and no button. Undo scaffold calls the app-only `unscaffold_from_view`,
 * with the reason as the person leaves it and the fingerprint of what is on screen, and the card
 * then says what became of it. When anything changed meanwhile the write is refused, and Read it
 * again asks for the preview once more. The card calls no tool without a click.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import "../shared/base.css";
import "./unscaffold.css";
import { disclosure, h, icon, replaceKeepingFocus, resultText, startView, type ViewHost } from "../shared/runtime.js";

interface UndoRecord {
  title: string;
  identifier: string | null;
  number: string | null;
  becomesIdea: boolean;
}

interface Shared {
  reason: string;
  root: UndoRecord;
  subIdeas: UndoRecord[];
  records: Array<{ identifier: string | null; title: string }>;
  removes: string[];
  keeps: string[];
}

interface Proposed extends Shared {
  kind: "proposed";
  blockers: Array<{ identifier: string | null; title: string; problems: string[] }>;
  fingerprint: string;
  person: string | null;
}

interface Undone extends Shared {
  kind: "undone";
  by: string;
  notes: string[];
}

type Data = Proposed | Undone;

const PREVIEW_TOOL = "unscaffold_idea";
const UNDO_TOOL = "unscaffold_from_view";
const LISTED = 8;

function read(result: CallToolResult): Data | null {
  const data = result.structuredContent as { reason?: unknown; person?: unknown; preview?: Record<string, unknown>; records?: unknown; by?: unknown } | undefined;
  if (typeof data?.reason !== "string") return null;
  if (data.preview && Array.isArray(data.preview.records) && typeof data.preview.fingerprint === "string") {
    return { kind: "proposed", ...data.preview, reason: data.reason, person: typeof data.person === "string" ? data.person : null } as unknown as Proposed;
  }
  return Array.isArray(data.records) && typeof data.by === "string" ? ({ kind: "undone", ...data } as unknown as Undone) : null;
}

const root = document.getElementById("view")!;

/** What survives a re-render: a theme change draws the card again. */
const state = {
  busy: false,
  /** The reason as the person left it; null until they touch it. */
  reason: null as string | null,
  problem: "",
  open: new Set<string>(),
};

let shown: Data | null = null;
function rerender(host: ViewHost): void {
  if (shown) render(shown, host);
}

function wsArgument(host: ViewHost): Record<string, unknown> {
  const ws = host.toolArguments.ws;
  return typeof ws === "string" && ws.trim() !== "" ? { ws } : {};
}

const nameOf = (record: UndoRecord): string => record.identifier ?? record.number ?? "";
const tasks = (count: number): string => (count === 1 ? "1 task" : `${count} tasks`);

/** Call one tool on a click and draw its answer, or say why it was refused and draw this card again. */
async function call(host: ViewHost, tool: string, args: Record<string, unknown>, failed: string): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  state.problem = "";
  rerender(host);
  try {
    const result = await host.callTool(tool, { ...args, ...wsArgument(host) });
    state.busy = false;
    if (!result.isError && read(result) !== null) {
      host.show(result);
      return;
    }
    state.problem = (resultText(result).split("\n", 1)[0] ?? "").replace(/^ERROR\([^)]*\):\s*/, "") || `${failed}: the answer had nothing in it.`;
  } catch (error) {
    state.busy = false;
    state.problem = `${failed}: ${error instanceof Error ? error.message : String(error)}`;
  }
  rerender(host);
}

function named(rows: ReadonlyArray<{ identifier: string | null; title: string }>, of: string): HTMLElement {
  const line = (row: { identifier: string | null; title: string }) => h("li", {}, row.identifier ? h("span", { class: "view-ref" }, row.identifier) : null, row.identifier ? " " : "", row.title);
  if (rows.length <= LISTED) return h("ul", { class: "undo-list", "data-list": of }, ...rows.map(line));
  return h(
    "div",
    {},
    h("ul", { class: "undo-list", "data-list": of }, ...rows.slice(0, LISTED).map(line)),
    disclosure({ key: of, open: state.open, summary: [`${rows.length - LISTED} more`], body: h("ul", { class: "undo-list view-more-body" }, ...rows.slice(LISTED).map(line)) }),
  );
}

/** A heading and its sentences; nothing when there are none. */
function group(title: string, of: string, lines: readonly string[]): HTMLElement | null {
  if (lines.length === 0) return null;
  return h("section", { class: "view-group", "aria-label": title }, h("h2", { class: "view-group-head" }, title), h("ul", { class: "undo-list view-muted", "data-list": of }, ...lines.map((line) => h("li", {}, line))));
}

const becomes = (data: Shared): string[] =>
  [data.root, ...data.subIdeas].filter((record) => record.becomesIdea).map((record) => `${nameOf(record)} “${record.title}” is the idea ${record.number} again`);

function proposedBody(data: Proposed, host: ViewHost): Array<HTMLElement | null> {
  if (data.blockers.length > 0) {
    return [
      h(
        "section",
        { class: "view-band", "data-undo": "refused", "aria-label": "Why it cannot be undone" },
        h("p", { class: "view-band-line" }, icon("alert"), h("strong", {}, "This cannot be undone yet")),
        h("ul", { class: "undo-list" }, ...data.blockers.map((entry) => h("li", {}, h("span", { class: "view-ref" }, entry.identifier ?? ""), ` ${entry.title}: ${entry.problems.join(", ")}`))),
      ),
    ];
  }
  const field = h("textarea", { class: "view-field", rows: "2", "aria-label": "What was wrong with it", "data-undo-reason": "", "data-focus-key": "undo-reason" });
  field.value = state.reason ?? data.reason;
  field.disabled = state.busy;
  const confirm = h("button", { class: "view-button view-button-primary", type: "button", "data-action": "undo" }, state.busy ? "Asking the host…" : "Undo scaffold");
  const settle = () => (confirm.disabled = state.busy || data.person === null || field.value.trim() === "");
  settle();
  field.addEventListener("input", () => {
    state.reason = field.value;
    settle();
  });
  confirm.addEventListener("click", () => void call(host, UNDO_TOOL, { ref: nameOf(data.root), reason: field.value.trim(), expect: data.fingerprint }, "Undo scaffold did not go through"));
  return [
    data.records.length > 0
      ? h("section", { class: "view-group", "aria-label": "Voided" }, h("h2", { class: "view-group-head" }, `Voids ${tasks(data.records.length)}`), named(data.records, "records"))
      : null,
    group("Also", "removes", [...becomes(data), ...data.removes]),
    group("Stays", "keeps", data.keeps),
    h(
      "section",
      { class: "view-band", "data-undo": "proposed", "data-tone": "warning", "aria-label": "Undo the scaffold" },
      h("p", { class: "view-band-line" }, icon("alert"), h("span", {}, h("strong", {}, "Undo this scaffold?"), " The plan stays. Scaffolding again makes fresh tickets; these ones do not come back.")),
      field,
      h("div", { class: "view-buttons" }, confirm),
      data.person === null ? h("p", { class: "view-band-detail" }, 'It is recorded under your name, which is not set: staple config set humanName "Your Name".') : null,
    ),
  ];
}

function render(data: Data, host: ViewHost): void {
  shown = data;
  const undone = data.kind === "undone";
  const subject = nameOf(data.root);
  replaceKeepingFocus(
    root,
    h(
      "article",
      { class: "view-card card-compact", "data-view": "unscaffold", "data-idea": subject, "aria-label": `Undo the scaffold of ${subject} ${data.root.title}` },
      h("header", { class: "card-bar" }, h("div", { class: "card-bar-lead" }, h("span", { class: "card-name" }, undone ? "Scaffold undone" : "Undo a scaffold"), h("span", { class: "view-ref" }, subject))),
      h("h1", { class: "card-title" }, data.root.title),
      ...(undone
        ? [
            h(
              "section",
              { class: "view-band", "data-undo": "undone", "data-tone": "success", "aria-label": "Scaffold undone" },
              h("p", { class: "view-band-line" }, icon("check"), h("span", {}, h("strong", {}, `${tasks(data.records.length)} voided`), ` by ${data.by}: ${data.reason}`)),
              h("ul", { class: "undo-list" }, ...becomes(data).map((line) => h("li", {}, line))),
              h("p", { class: "view-band-detail" }, "Correct its plan, then scaffold it again."),
            ),
            group("Stays", "keeps", data.keeps),
            group("Not done", "notes", data.notes),
          ]
        : proposedBody(data, host)),
      state.problem
        ? h(
            "footer",
            { class: "card-foot" },
            h("p", { class: "view-note", role: "status", "data-problem": "", "data-focus-fallback": "", "data-focus-key": "problem", tabindex: "-1", "data-tone": "error" }, icon("alert"), h("span", {}, state.problem)),
            again(data, host),
          )
        : null,
    ),
  );
}

/** Read the preview again: what the refused write was confirmed against may be out of date. */
function again(data: Data, host: ViewHost): HTMLElement | null {
  if (data.kind === "undone") return null;
  const button = h("button", { class: "view-button", type: "button", "data-action": "again" }, icon("refresh"), "Read it again");
  button.disabled = state.busy;
  button.addEventListener("click", () => void call(host, PREVIEW_TOOL, { ref: nameOf(data.root), reason: state.reason?.trim() || data.reason }, "Reading it again failed"));
  return button;
}

startView({ name: "unscaffold", root, read, render });
