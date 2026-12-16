/**
 * The runtime every staple MCP Apps view shares.
 *
 * A view is one HTML file the host renders in a sandboxed frame inside the agent's thread. It
 * cannot reach the network: everything it shows arrives through the host, over the MCP Apps
 * bridge (`App` from `@modelcontextprotocol/ext-apps`). This module does the parts every view
 * needs, so a view only turns a tool result into DOM:
 *
 *   - connect to the host, and render the tool result the host forwards (and an error result
 *     as an error, never as a blank frame);
 *   - follow the host's theme, style variables and fonts, live, when they change;
 *   - call staple tools, post messages and open links through the host (it may ask the
 *     user first);
 *   - report the content size, so the host sizes the frame (`autoResize`);
 *   - mark `<body data-ready>` once a result has painted, which tests and captures wait for.
 */
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** What a view can ask of the host it renders in. */
export interface ViewHost {
  /** The host's name, from the handshake (for example `claude-desktop`). */
  readonly hostName: string | undefined;
  /** The host context: theme, style variables, container size, locale. */
  readonly context: McpUiHostContext | undefined;
  /** The arguments the agent called the view's tool with. */
  readonly toolArguments: Record<string, unknown>;
  /** Call a staple tool through the host. A host may ask the user before a tool that writes. */
  callTool(name: string, args?: Record<string, unknown>): Promise<CallToolResult>;
  /** Post a user message into the thread. Resolves false when the host declines it. */
  sendMessage(text: string): Promise<boolean>;
  /** Ask the host to open a link (`ui/open-link`). Resolves false when the host declines it. */
  openLink(url: string): Promise<boolean>;
  /** Render a result the view fetched itself (say, after a button's tool call) as the current one. */
  show(result: CallToolResult): void;
  /**
   * Whether the host said, in the handshake, that it proxies a view's tool calls to the
   * server (`serverTools`). Undefined before the handshake has finished.
   */
  readonly canCallTools: boolean | undefined;
  /** Run `listener` when the host tears the view down (`ui/resource-teardown`). */
  onTeardown(listener: () => void): void;
}

export interface ViewOptions<T> {
  /** The view's name, as in `ui://staple/<name>`. */
  name: string;
  /** The element the view renders into. */
  root: HTMLElement;
  /** The view's data from a successful tool result, or null when the result is not this view's. */
  read(result: CallToolResult): T | null;
  /** Render the data. Called again for every result the view receives, and when the host context changes. */
  render(data: T, host: ViewHost): void;
  /**
   * Render a refused result (`isError`) the view can say more about than its text, with a next
   * step. Without it the runtime shows the result's text as an error.
   */
  renderError?(text: string, host: ViewHost): void;
}

/** The text blocks of a tool result, joined: what a host without MCP Apps would have shown. */
export function resultText(result: CallToolResult): string {
  return result.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
}

type Child = Node | string | null | undefined | false;

/**
 * Build an element. Text always goes in as text nodes, never as markup: ticket titles and
 * comments are user content, and a view must not turn them into HTML.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined) element.setAttribute(name, value);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    element.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return element;
}

function systemTheme(): "light" | "dark" {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Apply the host's theme, style variables and fonts. Without a host theme, follow the system. */
function applyContext(context: McpUiHostContext | undefined): void {
  applyDocumentTheme(context?.theme ?? systemTheme());
  const variables = context?.styles?.variables;
  if (variables) applyHostStyleVariables(variables);
  const fonts = context?.styles?.css?.fonts;
  if (fonts) applyHostFonts(fonts);
}

function renderMessage(root: HTMLElement, kind: "loading" | "error", text: string): void {
  root.replaceChildren(h("p", { class: `view-message view-message-${kind}`, role: kind === "error" ? "alert" : "status" }, text));
}

/** Mark the view painted after the browser has laid out what was just rendered. */
function markReady(): void {
  requestAnimationFrame(() => {
    document.body.dataset.ready = "true";
  });
}

/** Connect a view to its host and render every tool result it is given. */
export function startView<T>(options: ViewOptions<T>): ViewHost {
  const app = new App({ name: `staple-${options.name}`, version: "1" }, {}, { autoResize: true });
  let toolArguments: Record<string, unknown> = {};
  const teardownListeners: Array<() => void> = [];

  const host: ViewHost = {
    get hostName() {
      return app.getHostVersion()?.name;
    },
    get context() {
      return app.getHostContext();
    },
    get toolArguments() {
      return toolArguments;
    },
    callTool: (name, args = {}) => app.callServerTool({ name, arguments: args }),
    sendMessage: async (text) => {
      const answer = await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
      return answer.isError !== true;
    },
    openLink: async (url) => {
      const answer = await app.openLink({ url });
      return answer.isError !== true;
    },
    show: (result) => show(result),
    get canCallTools() {
      const capabilities = app.getHostCapabilities();
      return capabilities === undefined ? undefined : capabilities.serverTools !== undefined;
    },
    onTeardown: (listener) => {
      teardownListeners.push(listener);
    },
  };

  let shown: T | null = null;
  const show = (result: CallToolResult): void => {
    shown = result.isError ? null : options.read(result);
    if (shown !== null) options.render(shown, host);
    else if (result.isError && options.renderError) options.renderError(resultText(result) || "The tool call failed.", host);
    else if (result.isError) renderMessage(options.root, "error", resultText(result) || "The tool call failed.");
    else renderMessage(options.root, "error", resultText(result) || "This result has nothing to show.");
    markReady();
  };

  renderMessage(options.root, "loading", "Waiting for the tool result…");
  applyContext(undefined);
  // Handlers go on before connect: a host may send the result right after the handshake.
  app.ontoolinput = (params) => {
    toolArguments = params.arguments ?? {};
  };
  app.ontoolresult = show;
  app.onteardown = () => {
    for (const listener of teardownListeners) listener();
    return {};
  };
  app.onhostcontextchanged = () => {
    applyContext(app.getHostContext());
    if (shown !== null) options.render(shown, host);
  };
  app
    .connect()
    .then(() => applyContext(app.getHostContext()))
    .catch((error: unknown) => {
      renderMessage(options.root, "error", `Could not connect to the host: ${error instanceof Error ? error.message : String(error)}`);
    });
  return host;
}

/* ------------------------------------------------------------------------------------------
 * The compact card's parts, shared by the queue, ticket and progress views.
 * ---------------------------------------------------------------------------------------- */

const SVG = "http://www.w3.org/2000/svg";

/** Icon shapes on a 16-unit grid, drawn in currentColor. */
const ICONS = {
  refresh: [["path", { d: "M13.3 8a5.3 5.3 0 1 1-1.55-3.75" }], ["path", { d: "M13.3 2.4v3.1h-3.1" }]],
  external: [["path", { d: "M6.5 3.5h-3v9h9v-3" }], ["path", { d: "M9.5 3h3.5v3.5" }], ["path", { d: "M13 3 7.8 8.2" }]],
  caret: [["path", { d: "m3.5 6 4.5 4.5L12.5 6" }]],
  check: [["path", { d: "m3.5 8.5 3 3 6-7" }]],
  alert: [["path", { d: "M8 2.3 14.4 13.4H1.6z" }], ["path", { d: "M8 6.6v3.1" }], ["path", { d: "M8 11.5v.1" }]],
  gate: [["path", { d: "M8 1.9 14.1 8 8 14.1 1.9 8z", fill: "currentColor" }]],
  blocked: [["circle", { cx: "8", cy: "8", r: "5.6" }], ["path", { d: "M4.1 11.9 11.9 4.1" }]],
  active: [["circle", { cx: "8", cy: "8", r: "5.6" }], ["path", { d: "M8 2.4a5.6 5.6 0 0 1 0 11.2z", fill: "currentColor", stroke: "none" }]],
  todo: [["circle", { cx: "8", cy: "8", r: "5.6" }]],
  open: [["circle", { cx: "8", cy: "8", r: "5.6", "stroke-dasharray": "2.2 2.2" }]],
  done: [["circle", { cx: "8", cy: "8", r: "6.3", fill: "currentColor", stroke: "none" }], ["path", { d: "m5.2 8.3 1.9 1.9 3.7-4.1", stroke: "var(--view-bg)" }]],
  unmet: [["circle", { cx: "8", cy: "8", r: "5.6" }], ["path", { d: "m5.8 5.8 4.4 4.4M10.2 5.8l-4.4 4.4" }]],
  dot: [["circle", { cx: "8", cy: "8", r: "3.4", fill: "currentColor", stroke: "none" }]],
  ring: [["circle", { cx: "8", cy: "8", r: "3" }]],
  clock: [["circle", { cx: "8", cy: "8", r: "5.6" }], ["path", { d: "M8 4.9V8l2.1 1.4" }]],
  question: [["circle", { cx: "8", cy: "8", r: "5.6" }], ["path", { d: "M6.4 6.4a1.7 1.7 0 1 1 2.4 1.6c-.5.3-.8.6-.8 1.2" }], ["path", { d: "M8 11.2v.1" }]],
  pr: [
    ["circle", { cx: "4.5", cy: "3.8", r: "1.5" }],
    ["circle", { cx: "4.5", cy: "12.2", r: "1.5" }],
    ["circle", { cx: "11.5", cy: "12.2", r: "1.5" }],
    ["path", { d: "M4.5 5.3v5.4M11.5 10.7V7a2 2 0 0 0-2-2H8.2" }],
    ["path", { d: "M9.6 3.4 8 5l1.6 1.6" }],
  ],
  review: [["circle", { cx: "8", cy: "8", r: "5.6" }], ["circle", { cx: "8", cy: "8", r: "2.2", fill: "currentColor", stroke: "none" }]],
  plus: [["path", { d: "M8 3v10M3 8h10" }]],
  left: [["path", { d: "M10 3.5 5.5 8l4.5 4.5" }]],
  right: [["path", { d: "m6 3.5 4.5 4.5L6 12.5" }]],
  x: [["path", { d: "m4 4 8 8M12 4l-8 8" }]],
} satisfies Record<string, Array<[string, Record<string, string>]>>;

export type IconName = keyof typeof ICONS;

/** A decorative icon: hidden from assistive technology, the text beside it says the same. */
export function icon(name: IconName, className = "view-icon"): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  for (const [attribute, value] of Object.entries({ class: className, viewBox: "0 0 16 16", "aria-hidden": "true", focusable: "false", "data-icon": name })) {
    svg.setAttribute(attribute, value);
  }
  for (const [tag, values] of ICONS[name] as Array<[string, Record<string, string>]>) {
    const element = document.createElementNS(SVG, tag);
    for (const [attribute, value] of Object.entries(values)) element.setAttribute(attribute, value);
    svg.append(element);
  }
  return svg;
}

/** A row's state mark: an icon with a tone, named for a screen reader when `label` is given. */
export function mark(name: IconName, tone: string | null, label: string | null): SVGSVGElement {
  const svg = icon(name, "view-mark");
  if (tone) svg.setAttribute("data-tone", tone);
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
    svg.removeAttribute("aria-hidden");
  }
  return svg;
}

/** `45s`, `12m`, `2h`, `2h 05m`: a span of time as a figure. */
export function duration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${String(rest).padStart(2, "0")}m`;
}

/**
 * Time spent against the estimate, in words a person cannot read as completion: `1h 10m
 * spent, est. 3h`, `4h 20m spent, 1h 20m over est. 3h` (over: the caller draws it red),
 * `40m spent, no estimate`; null when there is nothing to say.
 */
export function spentWords(timing: { estimatedSeconds: number | null; elapsedSeconds: number | null }): { text: string; over: boolean } | null {
  const { estimatedSeconds, elapsedSeconds } = timing;
  const elapsed = elapsedSeconds ?? 0;
  if (estimatedSeconds === null) return elapsed > 0 ? { text: `${duration(elapsed)} spent, no estimate`, over: false } : null;
  if (elapsed > estimatedSeconds) {
    return { text: `${duration(elapsed)} spent, ${duration(elapsed - estimatedSeconds)} over est. ${duration(estimatedSeconds)}`, over: true };
  }
  return { text: `${duration(elapsed)} spent, est. ${duration(estimatedSeconds)}`, over: false };
}

/** An instant in the host's locale and time zone; the ISO minute when the host's are unusable. */
export function formatAt(iso: string, host: ViewHost, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const locale = typeof host.context?.locale === "string" ? host.context.locale : undefined;
  const timeZone = typeof host.context?.timeZone === "string" ? host.context.timeZone : undefined;
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

/** `14:32`: the clock time of an instant, as the card bar shows the snapshot. */
export function clockTime(iso: string, host: ViewHost): string {
  return formatAt(iso, host, { hour: "2-digit", minute: "2-digit" });
}

/**
 * The snapshot control: the time the card was read is the refresh button ("as of 14:32",
 * "14:32" on a narrow card). A host that lets views call no tools, or one that closed the
 * view, gets the time as text: no button that cannot work. While a read is out it says so.
 */
export function snapshotControl(options: {
  asOf: string;
  host: ViewHost;
  reading: boolean;
  /** False when no read can happen (no tool calls, or the view was torn down). */
  canRead: boolean;
  onRefresh: () => void;
}): HTMLElement {
  const time = clockTime(options.asOf, options.host);
  if (!options.canRead) {
    return h("span", { class: "view-snap-static", "data-snapshot": options.asOf, title: `Snapshot read at ${time}` }, icon("clock"), h("span", {}, h("span", { class: "wide-only" }, "as of "), time));
  }
  const button = h(
    "button",
    {
      class: "view-button view-snap",
      type: "button",
      "data-action": "refresh",
      "data-snapshot": options.asOf,
      "aria-label": options.reading ? "Reading again" : `Refresh. Snapshot read at ${time}`,
      title: `Snapshot read at ${time}. Refresh reads it again through the host.`,
    },
    icon("refresh"),
    options.reading ? h("span", {}, "Reading…") : h("span", {}, h("span", { class: "wide-only" }, "as of "), time),
  );
  button.disabled = options.reading;
  button.addEventListener("click", options.onRefresh);
  return button;
}

/**
 * A disclosure over content the card already holds: a native `<details>`, so Enter and Space
 * open it and opening it reads nothing. `open` remembers which ones a person opened, across
 * the re-renders a theme change or an action causes.
 */
export function disclosure(options: {
  key: string;
  open: Set<string>;
  /** Open until the person closes it. */
  openByDefault?: boolean;
  summary: Child[];
  body: HTMLElement;
  attributes?: Record<string, string | undefined>;
}): HTMLDetailsElement {
  const { key, open } = options;
  const details = h(
    "details",
    { class: "view-more", "data-key": key, ...options.attributes },
    h("summary", { "data-focus-key": `more:${key}` }, ...options.summary, icon("caret", "view-icon view-caret")),
    options.body,
  );
  const closedKey = `closed:${key}`;
  details.open = options.openByDefault ? !open.has(closedKey) : open.has(key);
  details.addEventListener("toggle", () => {
    if (options.openByDefault) {
      if (details.open) open.delete(closedKey);
      else open.add(closedKey);
    } else if (details.open) open.add(key);
    else open.delete(key);
  });
  return details;
}

/** What identifies a control across a re-render: its own focus key, else its action within its row. */
function focusKey(element: Element): string | null {
  const own = element.getAttribute("data-focus-key");
  if (own) return own;
  const action = element.getAttribute("data-action");
  if (!action) return null;
  const row = element.closest("[data-row], [data-gate], [data-pr]");
  const where = row ? `${row.getAttribute("data-row") ?? ""}|${row.getAttribute("data-gate") ?? ""}|${row.getAttribute("data-pr") ?? ""}` : "";
  return `${action}@${where}`;
}

/**
 * Replace the card, keeping keyboard focus on the same control when it is still there: a
 * re-render (a theme change, a note, an expanded lane) must not throw a keyboard user back
 * to the top of the frame. A control that is gone hands focus to the element marked
 * `data-focus-fallback` (the card's note), when there is one.
 */
let pendingFocus: string | null = null;

export function replaceKeepingFocus(root: HTMLElement, card: HTMLElement): void {
  const active = document.activeElement;
  const inside = active !== null && active !== document.body && root.contains(active);
  // A control that was disabled while its action ran gets focus back once it is usable.
  const key = inside ? focusKey(active) : active === null || active === document.body ? pendingFocus : null;
  pendingFocus = null;
  root.replaceChildren(card);
  if (key === null) return;
  for (const candidate of root.querySelectorAll<HTMLElement>("[data-focus-key], [data-action]")) {
    if (focusKey(candidate) !== key) continue;
    if ((candidate as HTMLButtonElement).disabled) pendingFocus = key;
    else candidate.focus({ preventScroll: true });
    return;
  }
  // The control is gone (Take became Sent, Approve decided the gate): the note that says
  // what happened takes focus, so the keyboard stays in the card.
  root.querySelector<HTMLElement>("[data-focus-fallback]")?.focus({ preventScroll: true });
}

/** The mark a status pill draws, by status category. */
const STATUS_MARKS: Record<string, [IconName, string | null]> = {
  done: ["done", "done"],
  active: ["active", "active"],
  review: ["ring", "active"],
  blocked: ["blocked", "blocked"],
  cancelled: ["unmet", null],
};

/** A status pill: the status's mark and label. `awaiting` draws the gate mark instead. */
export function statusPill(status: { label: string; category: string }, awaiting = false): HTMLElement {
  const [name, tone] = awaiting ? (["gate", "decision"] as [IconName, string]) : (STATUS_MARKS[status.category] ?? ["todo", null]);
  return h("span", { class: "view-status", "data-category": status.category, "data-status-pill": "" }, mark(name, tone, null), status.label);
}

/**
 * Open in Staple: asks the host to open the web UI link (`ui/open-link`). "Open ↗" on a
 * narrow card, "Open in Staple ↗" on a wide one. `refused` hears why the host did not open it,
 * so the card can say so instead of implying the page loaded.
 */
export function openInStaple(options: { url: string; host: ViewHost; what: string; refused: (why: string) => void }): HTMLButtonElement {
  const button = h(
    "button",
    { class: "view-button view-open", type: "button", "data-action": "open", "aria-label": "Open in Staple", title: `Open ${options.what} in the Staple web UI` },
    "Open",
    h("span", { class: "wide-only" }, " in Staple"),
    icon("external"),
  );
  button.addEventListener("click", () => {
    options.host.openLink(options.url).then(
      (opened) => {
        if (!opened) options.refused("The host did not open the link.");
      },
      (error: unknown) => options.refused(`The host did not open the link: ${error instanceof Error ? error.message : String(error)}`),
    );
  });
  return button;
}
