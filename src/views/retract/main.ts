/**
 * The retract card (`ui://staple/retract`): everything one actor wrote in a time window and what
 * taking it back would do, for the person to confirm. `retract_actor` draws it with the reason the
 * agent proposes.
 *
 * It lists each item under its inverse, what stays, what they changed that nothing reverses and how
 * far this device could look. When something is in the way it names every reason instead of offering
 * the button, and Leave these standing reads the preview again around them. Take it back calls the
 * app-only `retract_actor_from_view`, with the reason as the person leaves it and the fingerprint of
 * what is on screen. When anything changed meanwhile the write is refused, and Read it again asks
 * for the preview once more. The card calls no tool without a click.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import "../shared/base.css";
import "./retract.css";
import { disclosure, h, icon, replaceKeepingFocus, resultText, startView, type ViewHost } from "../shared/runtime.js";

interface Named {
  identifier: string;
  title: string;
}

interface Shared {
  reason: string;
  actor: string;
  since: string;
  until: string | null;
  except: string[];
  counts: Record<"records" | "voided" | "scaffolds" | "comments" | "documents" | "removes" | "hidden" | "left", number>;
  records: Array<Named & { size: number; others: Array<Named & { createdBy: string | null }> }>;
  scaffolds: Array<Named & { size: number; root: { becomesIdea: boolean; number: string | null }; removes: string[]; keeps: string[] }>;
  comments: Array<Named & { excerpt: string; warning: string | null }>;
  documents: Array<Named & { key: string; to: number | null; toAuthor: string | null }>;
  covered: { comments: number; documents: number };
  onTasks: { comments: number; documents: number };
  hidden: Array<Named & { kind: string; what: string; by: string | null }>;
  removes: string[];
  left: Array<Named & { what: string; why: string }>;
  changes: { items: Array<{ kind: string; identifier: string | null; count: number }>; total: number; groups: number; disclosure: string };
}

interface Proposed extends Shared {
  kind: "proposed";
  blockers: Array<Named & { problems: string[]; leave?: boolean; needs?: string | null }>;
  fingerprint: string;
  person: string | null;
}

interface Taken extends Shared {
  kind: "taken";
  by: string;
  notes: string[];
}

type Data = Proposed | Taken;

const PREVIEW_TOOL = "retract_actor";
const RETRACT_TOOL = "retract_actor_from_view";
const LISTED = 6;

function read(result: CallToolResult): Data | null {
  const data = result.structuredContent as { reason?: unknown; person?: unknown; preview?: Record<string, unknown>; records?: unknown; by?: unknown } | undefined;
  if (typeof data?.reason !== "string") return null;
  if (data.preview && Array.isArray(data.preview.records) && typeof data.preview.fingerprint === "string") {
    return { kind: "proposed", ...data.preview, reason: data.reason, person: typeof data.person === "string" ? data.person : null } as unknown as Proposed;
  }
  return Array.isArray(data.records) && typeof data.by === "string" ? ({ kind: "taken", ...data } as unknown as Taken) : null;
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

/** The window on screen, as both tools take it: its ends are instants by now, so it is the same one. */
const windowOf = (data: Shared, except = data.except): Record<string, unknown> => ({
  target_actor: data.actor,
  since: data.since,
  ...(data.until === null ? {} : { until: data.until }),
  ...(except.length > 0 ? { except } : {}),
});

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
const total = (data: Shared): number => data.counts.records + data.counts.scaffolds + data.counts.comments + data.counts.documents;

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

const previewAgain = (host: ViewHost, data: Data, except?: string[]): Promise<void> =>
  call(host, PREVIEW_TOOL, { ...windowOf(data, except), reason: state.reason?.trim() || data.reason }, "Reading it again failed");

/** A heading over its lines, the first few in sight; nothing when there are none. `count` counts those the answer left out too. */
function group(title: string, of: string, lines: ReadonlyArray<HTMLElement | string>, count = lines.length): HTMLElement | null {
  if (lines.length === 0) return null;
  const item = (line: HTMLElement | string) => (typeof line === "string" ? h("li", {}, line) : line);
  const beyond = count - lines.length;
  const more = [...lines.slice(LISTED).map(item), ...(beyond > 0 ? [h("li", { class: "view-muted" }, `and ${beyond} more: staple retract lists them all`)] : [])];
  return h(
    "section",
    { class: "view-group", "aria-label": title },
    h("h2", { class: "view-group-head" }, title),
    h("ul", { class: "retract-list", "data-list": of }, ...lines.slice(0, LISTED).map(item)),
    more.length > 0 ? disclosure({ key: of, open: state.open, summary: [`${count - LISTED} more`], body: h("ul", { class: "retract-list view-more-body" }, ...more) }) : null,
  );
}

const line = (row: Named, ...rest: Array<HTMLElement | string | null>): HTMLElement => h("li", {}, h("span", { class: "view-ref" }, row.identifier), " ", ...rest);
const muted = (text: string): HTMLElement => h("span", { class: "view-muted" }, text);

function items(data: Shared, done: boolean): Array<HTMLElement | null> {
  const both = ({ comments, documents }: { comments: number; documents: number }) => [comments > 0 ? plural(comments, "comment") : null, documents > 0 ? plural(documents, "document") : null].filter((part) => part !== null).join(" and ");
  const [covered, onTasks] = [both(data.covered), both(data.onTasks)];
  return [
    group(
      `${done ? "Voided" : "Voids"} ${plural(data.counts.voided, "record")}`,
      "records",
      data.records.map((item) =>
        line(
          item,
          item.title,
          item.size > 1 ? muted(` and ${item.size - 1} under it`) : null,
          item.others.length > 0 ? muted(`, ${item.others.length === 1 ? `${item.others[0]!.identifier} by ${item.others[0]!.createdBy ?? "somebody"}` : `${item.others.length} by others`}`) : null,
        ),
      ),
      data.counts.records,
    ),
    group(
      `${done ? "Undid" : "Undoes"} ${plural(data.counts.scaffolds, "scaffold")}`,
      "scaffolds",
      data.scaffolds.map((item) => line(item, item.title, muted(` · ${plural(item.size, "task")} voided${item.root.becomesIdea ? `, the idea ${item.root.number ?? ""} again` : ""}`))),
      data.counts.scaffolds,
    ),
    group(
      `${done ? "Retracted" : "Retracts"} ${plural(data.counts.comments, "comment")}`,
      "comments",
      data.comments.map((item) => line(item, `“${item.excerpt}”`, item.warning === null ? null : muted(` (${item.warning})`))),
      data.counts.comments,
    ),
    group(
      `${done ? "Took back" : "Takes back"} ${plural(data.counts.documents, "document")}`,
      "documents",
      data.documents.map((item) => line(item, item.key, muted(item.to === null ? " · retracted" : ` · back to revision ${item.to}${item.toAuthor === null ? "" : ` by ${item.toAuthor}`}`))),
      data.counts.documents,
    ),
    group("Also", "removes", [
      ...(covered ? [`${covered} of theirs on what is voided ${done ? "went" : "go"} with it, and come back with it`] : []),
      ...(onTasks ? [`${onTasks} of theirs on the scaffold's tasks ${done ? "went" : "go"} with them and do not come back`] : []),
      ...data.removes,
      ...data.scaffolds.flatMap((item) => [...item.removes, ...item.keeps]),
    ]),
    group(
      "Also hidden with it",
      "hidden",
      data.hidden.map((item) => line(item, `${item.by ?? "somebody"}'s ${item.kind} `, item.kind === "comment" ? `“${item.what}”` : item.what)),
      data.counts.hidden,
    ),
    group("Not taken back", "left", data.left.map((item) => line(item, item.what, muted(`: ${item.why}`))), data.counts.left),
    h(
      "section",
      { class: "view-group", "aria-label": "Not reversed" },
      h("h2", { class: "view-group-head" }, `${plural(data.changes.total, "other change")} to put right by hand`),
      data.changes.items.length > 0
        ? disclosure({
            key: "changes",
            open: state.open,
            summary: ["Which"],
            body: h("ul", { class: "retract-list view-more-body", "data-list": "changes" }, ...data.changes.items.map((item) => h("li", {}, item.identifier === null ? null : h("span", { class: "view-ref" }, item.identifier), ` ${item.kind.replace(/_/g, " ")}${item.count > 1 ? ` ×${item.count}` : ""}`))),
          })
        : null,
      h("p", { class: "view-band-detail", "data-disclosure": "" }, data.changes.disclosure),
    ),
  ];
}

function proposedBody(data: Proposed, host: ViewHost): Array<HTMLElement | null> {
  if (total(data) === 0) {
    return [h("section", { class: "view-band", "data-retract": "nothing", "aria-label": "Nothing to take back" }, h("p", { class: "view-band-line" }, icon("check"), h("span", {}, "They wrote nothing in this window that can be taken back."))), ...items(data, false)];
  }
  if (data.blockers.length > 0) {
    // Only what standing would clear: the rest says what it needs.
    const free = data.blockers.filter((entry) => entry.leave === true).map((entry) => entry.identifier);
    const which = free.length < data.blockers.length ? free.join(", ") : free.length === 1 ? "it" : "these";
    const leave = h("button", { class: "view-button", type: "button", "data-action": "leave" }, state.busy ? "Reading it again…" : `Leave ${which} standing`);
    leave.disabled = state.busy;
    leave.addEventListener("click", () => void previewAgain(host, data, [...new Set([...data.except, ...free])]));
    return [
      h(
        "section",
        { class: "view-band", "data-retract": "refused", "aria-label": "Why it cannot be taken back" },
        h("p", { class: "view-band-line" }, icon("alert"), h("span", {}, h("strong", {}, "This cannot be taken back yet."), " It is all or none, and these are in the way:")),
        h("ul", { class: "retract-list" }, ...data.blockers.map((entry) => line(entry, `${entry.title}: ${entry.problems.join(", ")}`, entry.needs ? h("div", { class: "view-muted", "data-needs": "" }, `First: ${entry.needs}`) : null))),
        free.length > 0 ? h("div", { class: "view-buttons" }, leave) : null,
      ),
      ...items(data, false),
    ];
  }
  const field = h("textarea", { class: "view-field", rows: "2", "aria-label": "What was wrong with it", "data-retract-reason": "", "data-focus-key": "retract-reason" });
  field.value = state.reason ?? data.reason;
  field.disabled = state.busy;
  const confirm = h("button", { class: "view-button view-button-primary", type: "button", "data-action": "retract" }, state.busy ? "Asking the host…" : "Take it back");
  const settle = () => (confirm.disabled = state.busy || data.person === null || field.value.trim() === "");
  settle();
  field.addEventListener("input", () => {
    state.reason = field.value;
    settle();
  });
  confirm.addEventListener("click", () => void call(host, RETRACT_TOOL, { ...windowOf(data), reason: field.value.trim(), expect: data.fingerprint }, "Taking it back did not go through"));
  return [
    ...items(data, false),
    h(
      "section",
      { class: "view-band", "data-retract": "proposed", "data-tone": "warning", "aria-label": "Take it back" },
      h("p", { class: "view-band-line" }, icon("alert"), h("span", {}, h("strong", {}, `Take back all of it?`), " Agents stop reading it. Each thing can be restored on its own afterwards; a scaffold is made again instead.")),
      field,
      h("div", { class: "view-buttons" }, confirm),
      data.person === null ? h("p", { class: "view-band-detail" }, 'It is recorded under your name, which is not set: staple config set humanName "Your Name".') : null,
    ),
  ];
}

const minute = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function render(data: Data, host: ViewHost): void {
  shown = data;
  const taken = data.kind === "taken";
  replaceKeepingFocus(
    root,
    h(
      "article",
      { class: "view-card card-compact", "data-view": "retract", "data-actor": data.actor, "aria-label": `Take back the work of ${data.actor}` },
      h("header", { class: "card-bar" }, h("div", { class: "card-bar-lead" }, h("span", { class: "card-name" }, taken ? "Taken back" : "Take back an actor’s work"))),
      h("h1", { class: "card-title" }, data.actor),
      h("p", { class: "view-muted", "data-window": "" }, `From ${minute.format(new Date(data.since))} ${data.until === null ? "on" : `to ${minute.format(new Date(data.until))}`}${data.except.length > 0 ? `, without ${data.except.join(", ")}` : ""}`),
      ...(taken
        ? [
            h(
              "section",
              { class: "view-band", "data-retract": "taken", "data-tone": "success", "aria-label": "Taken back" },
              h("p", { class: "view-band-line" }, icon("check"), h("span", {}, h("strong", {}, `Taken back by ${data.by}`), `: ${data.reason}`)),
              h("p", { class: "view-band-detail" }, "Each thing is restored on its own, where it was; a scaffold is made again instead."),
            ),
            group("Not done", "notes", data.notes),
            ...items(data, true),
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
  if (data.kind === "taken") return null;
  const button = h("button", { class: "view-button", type: "button", "data-action": "again" }, icon("refresh"), "Read it again");
  button.disabled = state.busy;
  button.addEventListener("click", () => void previewAgain(host, data));
  return button;
}

startView({ name: "retract", root, read, render });
