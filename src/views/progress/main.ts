/**
 * The progress view: one ticket's current attempt, in the agent's thread.
 *
 * It renders a `show_progress` result (`structuredContent.progress`, built by
 * `src/mcp-progress.ts`). The card leads with the newest milestone and how long before the
 * snapshot it was recorded, then the figures (time spent and the estimate side by side,
 * never a bar, an overrun in red; milestones; last activity), then the activity newest
 * first. Older entries the result carries fold away and open without a tool call.
 *
 * It reads nothing on its own. Hosts such as T3 Code ask the person before every call a view
 * makes, reads included, so a view that polled would ask on every tick. The snapshot time in
 * the bar is Refresh: it reads the progress once more through the host (`show_progress`) on
 * a person's click, and the view
 * says when that read fails, when the host has closed the view, and when the host does not
 * let views call tools at all (then there is no Refresh).
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import "../shared/base.css";
import "./progress.css";
import {
  disclosure,
  duration,
  h,
  icon,
  mark,
  openInStaple,
  replaceKeepingFocus,
  resultText,
  snapshotControl,
  startView,
  statusPill,
  type IconName,
  type ViewHost,
} from "../shared/runtime.js";
import { openInStapleButtons } from "../shared/open-in-staple.js";

type Kind = "started" | "milestone" | "paused" | "resumed" | "interrupted" | "ended" | "comment";

interface Entry {
  kind: Kind;
  at: string;
  actor: string | null;
  text: string;
  detail: string | null;
}

interface Progress {
  workspace: string;
  identifier: string;
  title: string;
  status: { id: string; label: string; category: string };
  assignee: string | null;
  attempt: {
    id: string;
    ordinal: number;
    agent: string;
    state: string;
    current: boolean;
    startedAt: string;
    endedAt: string | null;
    outcome: string | null;
    endReason: string | null;
  } | null;
  timeline: Entry[];
  earlier: number;
  /** The newest milestone, even when it is no longer in `timeline`; absent from an older server. */
  latestMilestone?: Entry | null;
  milestoneCount: number;
  timing: { estimatedSeconds: number | null; elapsedSeconds: number | null };
  lastActivityAt: string | null;
  live: boolean;
  asOf: string;
  url: string | null;
  /** Every Open in Staple destination, for when `url` is null; read defensively (shared/open-in-staple.ts). */
  destinations?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function read(result: CallToolResult): Progress | null {
  const data = result.structuredContent;
  if (!isRecord(data) || !isRecord(data.progress)) return null;
  const progress = data.progress;
  return typeof progress.identifier === "string" && Array.isArray(progress.timeline) ? (progress as unknown as Progress) : null;
}

const root = document.getElementById("view")!;

/** The Refresh read, for the ticket on screen. */
const reading = {
  identifier: "",
  inFlight: false,
  /** Why the last Refresh failed, in the host's or the server's words; null otherwise. */
  failed: null as string | null,
  tornDown: false,
  /** Disclosures a person opened. */
  open: new Set<string>(),
  /** Which read is current: a read that answers after another ticket arrived changes nothing. */
  token: 0,
  /** Why the host did not open Open in Staple's link; null otherwise. */
  openRefused: null as string | null,
};

/** How many entries the activity shows before the rest fold away. */
const ACTIVITY_SHOWN = 3;

let host: ViewHost | undefined;
let shown: Progress | null = null;

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  // The SDK prefixes a JSON-RPC error with its code; the host's sentence is what a person reads.
  return text.replace(/^MCP error -?\d+:\s*/, "").trim() || "The host gave no reason.";
}

/** A refusal's prose line, without the `ERROR(code):` prefix and the JSON envelope under it. */
function refusal(result: CallToolResult): string {
  const text = resultText(result).split("\n", 1)[0] ?? "";
  return text.replace(/^ERROR\([^)]*\):\s*/, "") || "The server gave no reason.";
}

/** The `ws` the agent called with, passed on so a Refresh reads the same workspace. */
function wsArgument(): Record<string, unknown> {
  const ws = host?.toolArguments.ws;
  return typeof ws === "string" && ws.trim() !== "" ? { ws } : {};
}

function rerender(): void {
  if (shown !== null && host !== undefined) render(shown, host);
}

/** Read the progress once through the host, on a person's click, and show it. */
async function refresh(): Promise<void> {
  if (shown === null || host === undefined || reading.inFlight || reading.tornDown) return;
  const identifier = shown.identifier;
  const token = ++reading.token;
  reading.inFlight = true;
  reading.failed = null;
  rerender();
  try {
    const result = await host.callTool("show_progress", { ref: identifier, ...wsArgument() });
    // Another ticket arrived while this read was out: it is already on screen, with its own state.
    if (token !== reading.token) return;
    reading.inFlight = false;
    if (reading.tornDown || identifier !== reading.identifier) return rerender();
    if (result.isError || read(result) === null) {
      reading.failed = result.isError ? `The read failed: ${refusal(result)}` : "The answer had no progress in it.";
      return rerender();
    }
    host.show(result);
  } catch (error) {
    if (token !== reading.token) return;
    reading.inFlight = false;
    if (!reading.tornDown && identifier === reading.identifier) reading.failed = errorText(error);
    rerender();
  }
}

function formatOptions(view: ViewHost): { locale: string | undefined; timeZone: string | undefined } {
  return {
    locale: typeof view.context?.locale === "string" ? view.context.locale : undefined,
    timeZone: typeof view.context?.timeZone === "string" ? view.context.timeZone : undefined,
  };
}

/**
 * One formatter per locale, zone and shape. A timeline formats two or three times per entry,
 * and building an `Intl.DateTimeFormat` each time (what `toLocaleString` does) costs far more
 * than the formatting.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify([locale ?? null, options]);
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}

function formatted(iso: string, view: ViewHost, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const { locale, timeZone } = formatOptions(view);
  try {
    return formatterFor(locale, { ...options, timeZone }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

/** The calendar day of an instant in the host's time zone, to tell today from other days. */
function day(iso: string, view: ViewHost): string {
  return formatted(iso, view, { year: "numeric", month: "2-digit", day: "2-digit" });
}

/** A timeline time: the clock alone on the day of the reading (`asOfDay`), else the date too. */
function entryTime(iso: string, asOfDay: string, view: ViewHost): string {
  return day(iso, view) === asOfDay
    ? formatted(iso, view, { hour: "2-digit", minute: "2-digit" })
    : formatted(iso, view, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** `40s ago`, `12m ago`, `2h 05m ago`, measured against the server's own clock. */
function ago(iso: string, asOf: string): string {
  const seconds = (Date.parse(asOf) - Date.parse(iso)) / 1000;
  if (!Number.isFinite(seconds)) return iso;
  return seconds < 5 ? "just now" : `${duration(seconds)} ago`;
}

const words = (value: string): string => value.replace(/_/g, " ");

/** The attempt's state, as the footer says it; `data-live` carries it for a test or a capture. */
function liveLine(progress: Progress, view: ViewHost): HTMLElement {
  const updated = formatted(progress.asOf, view, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  let state: string;
  let text: string;
  if (reading.tornDown) {
    state = "stopped";
    text = `The host closed this view · read ${updated}`;
  } else if (reading.inFlight) {
    state = "checking";
    text = "Reading…";
  } else if (reading.failed !== null) {
    state = "stopped";
    text = `Refresh failed. ${reading.failed} Last read ${updated}.`;
  } else if (!progress.live) {
    state = "idle";
    text = progress.attempt === null ? `No attempt yet · read ${updated}` : `Attempt ended · read ${updated}`;
  } else {
    state = "open";
    text = `Attempt open · read ${updated}`;
  }
  return h(
    "p",
    { class: "view-note progress-live", "data-live": state, role: "status", ...(state === "stopped" && reading.failed !== null ? { "data-tone": "error" } : {}) },
    h("span", { class: "progress-live-dot", "aria-hidden": "true" }),
    h("span", { class: "progress-live-text" }, text),
  );
}

function attemptLine(progress: Progress, view: ViewHost): HTMLElement {
  const status = statusPill(progress.status);
  const attempt = progress.attempt;
  if (attempt === null) {
    return h("p", { class: "card-meta" }, status, h("span", {}, progress.assignee ? `Assigned to ${progress.assignee} · not started` : "Not started"));
  }
  const state = `${words(attempt.state)}${attempt.outcome ? ` (${words(attempt.outcome)})` : ""}`;
  return h(
    "p",
    { class: "card-meta" },
    status,
    h(
      "span",
      { class: "progress-meta", "data-attempt": attempt.state },
      `${attempt.current ? "Attempt" : "Last attempt"} #${attempt.ordinal} · ${attempt.agent} · ${state} · since ${formatted(attempt.startedAt, view, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`,
    ),
  );
}

/**
 * The newest milestone, which the card leads with; null before the first. The payload names
 * it even when later comments pushed it out of the timeline; an older server's does not, and
 * then the timeline's newest milestone stands in.
 */
function newestMilestone(progress: Progress): Entry | null {
  if (progress.latestMilestone) return progress.latestMilestone;
  for (let index = progress.timeline.length - 1; index >= 0; index--) if (progress.timeline[index]!.kind === "milestone") return progress.timeline[index]!;
  return null;
}

/** Whether a timeline entry is the lead milestone, which the activity then leaves out. */
function isLead(entry: Entry, lead: Entry | null): boolean {
  return lead !== null && entry.kind === "milestone" && entry.at === lead.at && entry.text === lead.text;
}

/** `6m before this snapshot`: how old an entry was when the card was read. */
function beforeSnapshot(iso: string, asOf: string): string {
  const seconds = (Date.parse(asOf) - Date.parse(iso)) / 1000;
  if (!Number.isFinite(seconds)) return "";
  return seconds < 60 ? "just before this snapshot" : `${duration(seconds)} before this snapshot`;
}

function leadSection(progress: Progress, lead: Entry | null, view: ViewHost): HTMLElement | null {
  if (progress.attempt === null) return null;
  if (lead === null) {
    return h(
      "section",
      { class: "progress-lead", "data-lead": "none", "aria-label": "Latest milestone" },
      h("p", { class: "progress-lead-label" }, "Latest milestone"),
      h("p", { class: "progress-lead-text progress-lead-none" }, "None recorded yet"),
    );
  }
  const asOfDay = day(progress.asOf, view);
  return h(
    "section",
    { class: "progress-lead", "data-lead": "milestone", "data-entry": "milestone", "aria-label": "Latest milestone" },
    h(
      "p",
      { class: "progress-lead-label" },
      "Latest milestone · ",
      h("time", { datetime: lead.at }, entryTime(lead.at, asOfDay, view)),
      `, ${beforeSnapshot(lead.at, progress.asOf)}`,
    ),
    h("p", { class: "progress-lead-text progress-entry-text" }, lead.text),
    lead.detail !== null ? h("p", { class: "progress-lead-detail" }, lead.detail) : null,
  );
}

/** The figures: time spent beside the estimate (never a bar), milestones, last activity. */
function statsSection(progress: Progress, view: ViewHost): HTMLElement | null {
  if (progress.attempt === null && (progress.timing.elapsedSeconds ?? 0) === 0 && progress.timing.estimatedSeconds === null) return null;
  const { estimatedSeconds, elapsedSeconds } = progress.timing;
  const elapsed = elapsedSeconds ?? 0;
  const over = estimatedSeconds !== null && elapsed > estimatedSeconds;
  const stat = (label: string, value: HTMLElement) => h("div", { class: "view-stat" }, h("dt", {}, label), value);
  const last = progress.lastActivityAt;
  return h(
    "dl",
    { class: "view-stats", "aria-label": "Attempt figures" },
    stat(
      "Time spent",
      h(
        "dd",
        { "data-time": over ? "over" : "within", ...(over ? { class: "view-over" } : {}) },
        duration(elapsed),
        over ? h("small", { class: "view-over" }, ` ${duration(elapsed - estimatedSeconds!)} over`) : null,
      ),
    ),
    stat("Estimate", h("dd", { "data-estimate": estimatedSeconds === null ? "" : String(estimatedSeconds) }, estimatedSeconds === null ? h("small", {}, "none") : duration(estimatedSeconds))),
    stat("Milestones", h("dd", {}, h("span", { "data-milestones": String(progress.milestoneCount) }, String(progress.milestoneCount)), h("small", {}, " recorded"))),
    stat(
      "Last activity",
      last
        ? h("dd", { "data-last-activity": "" }, formatted(last, view, { hour: "2-digit", minute: "2-digit" }), h("small", {}, ` ${ago(last, progress.asOf)}`))
        : h("dd", {}, h("small", {}, "none")),
    ),
  );
}

const ENTRY_MARKS: Record<Kind, [IconName, string | null, string]> = {
  started: ["todo", "done", "Started"],
  milestone: ["dot", "active", "Milestone"],
  paused: ["ring", null, "Paused"],
  resumed: ["ring", "active", "Resumed"],
  interrupted: ["alert", "failed", "Interrupted"],
  ended: ["done", "done", "Ended"],
  comment: ["ring", null, "Comment"],
};

function entryRow(entry: Entry, asOfDay: string, view: ViewHost): HTMLElement {
  const [name, tone, label] = ENTRY_MARKS[entry.kind];
  const by = entry.kind === "comment" ? `comment by ${entry.actor ?? "someone"}` : entry.detail;
  return h(
    "li",
    { class: "progress-entry", "data-entry": entry.kind },
    mark(name, tone, label),
    h("time", { class: "progress-time", datetime: entry.at }, entryTime(entry.at, asOfDay, view)),
    h("div", { class: "progress-entry-body" }, h("p", { class: "progress-entry-text" }, entry.text), by ? h("p", { class: "progress-entry-by" }, by) : null),
  );
}

/** Everything but the lead, newest first; past the first few, folded, already loaded. */
function activitySection(progress: Progress, lead: Entry | null, view: ViewHost): HTMLElement | null {
  if (progress.attempt === null) return null;
  const asOfDay = day(progress.asOf, view);
  const entries = progress.timeline.filter((entry) => !isLead(entry, lead)).reverse();
  const shown = entries.slice(0, ACTIVITY_SHOWN);
  const folded = entries.slice(ACTIVITY_SHOWN);
  return h(
    "section",
    { class: "view-group", "aria-label": "Activity, newest first" },
    h("h2", { class: "view-group-head" }, "Activity", h("span", { class: "view-aside" }, "newest first")),
    entries.length > 0
      ? h("ol", { class: "progress-timeline", "data-timeline": "" }, ...shown.map((entry) => entryRow(entry, asOfDay, view)))
      : lead === null
        ? h("p", { class: "view-note" }, "Nothing recorded yet.")
        : null,
    folded.length > 0
      ? disclosure({
          key: "earlier",
          open: reading.open,
          summary: [h("span", { class: "view-count" }, `${folded.length} earlier ${folded.length === 1 ? "entry" : "entries"}`)],
          body: h("ol", { class: "progress-timeline view-more-body" }, ...folded.map((entry) => entryRow(entry, asOfDay, view))),
        })
      : null,
    progress.earlier > 0
      ? h("p", { class: "view-note progress-earlier" }, `${progress.earlier} older ${progress.earlier === 1 ? "entry is" : "entries are"} not in this card${progress.url ? "; Open in Staple shows them" : ""}.`)
      : null,
  );
}

function openButtons(progress: Progress, view: ViewHost): HTMLElement[] {
  // Both a local and a tailnet address and no preference: one button per destination.
  if (!progress.url) {
    return openInStapleButtons(progress, progress.identifier, (url) => {
      view.openLink(url).then(
        (opened) => {
          if (!opened) {
            reading.openRefused = "The host did not open the link.";
            rerender();
          }
        },
        (error: unknown) => {
          reading.openRefused = `The host did not open the link: ${error instanceof Error ? error.message : String(error)}`;
          rerender();
        },
      );
    }, "view-button view-open");
  }
  return [openInStaple({
    url: progress.url,
    host: view,
    what: "this ticket",
    refused: (why) => {
      reading.openRefused = why;
      rerender();
    },
  })];
}

function render(progress: Progress, view: ViewHost): void {
  host = view;
  if (progress.identifier !== reading.identifier) {
    // A read out for the ticket before stops counting: this one has its own Refresh.
    Object.assign(reading, { identifier: progress.identifier, failed: null, open: new Set<string>(), inFlight: false, openRefused: null, token: reading.token + 1 });
  }
  shown = progress;
  const lead = newestMilestone(progress);
  const snapshot = snapshotControl({
    asOf: progress.asOf,
    host: view,
    reading: reading.inFlight,
    canRead: view.canCallTools !== false && !reading.tornDown,
    onRefresh: () => void refresh(),
  });
  const open = openButtons(progress, view);
  replaceKeepingFocus(
    root,
    h(
      "article",
      {
        class: "view-card card-compact progress",
        "data-view": "progress",
        "data-ticket": progress.identifier,
        "data-as-of": progress.asOf,
        "aria-label": `${progress.identifier} ${progress.title}: progress`,
      },
      h(
        "header",
        { class: "card-bar" },
        h("div", { class: "card-bar-lead" }, h("span", { class: "view-ref progress-id" }, progress.identifier)),
        h("div", { class: "card-tools" }, snapshot, ...open),
      ),
      h("h1", { class: "card-title progress-title" }, progress.title),
      attemptLine(progress, view),
      leadSection(progress, lead, view),
      statsSection(progress, view),
      activitySection(progress, lead, view),
      h(
        "footer",
        { class: "card-foot" },
        liveLine(progress, view),
        reading.openRefused
          ? h("p", { class: "view-note progress-open-note", role: "status", "data-tone": "error", "data-action-note": "" }, icon("alert"), h("span", {}, reading.openRefused))
          : null,
      ),
    ),
  );
}

const started = startView({ name: "progress", root, read, render });
started.onTeardown(() => {
  reading.tornDown = true;
  rerender();
});
