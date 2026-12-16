/**
 * Open in Staple: the one control every card (queue, ticket, progress, In this thread) draws
 * from its payload's `url` and `destinations` (core/ui-destinations.ts on the server).
 *
 *   - No destination (`STAPLE_UI_URL=off`, an unusable address): nothing is drawn. Nothing
 *     falls back to a loopback address.
 *   - One destination, used without asking: a plain "Open ↗" ("Open in Staple ↗" on a wide
 *     card). The tooltip names the address; a loopback one says it opens only on the computer
 *     running Staple.
 *   - Local and tailnet, one preferred: a split button, "Open ↗" plus a caret. The caret opens
 *     a chooser inside the card (a floating menu would be clipped by the host's frame). A wide
 *     card writes the destination beside the caret; a narrow one keeps it to the chooser, the
 *     tooltip and the note after opening.
 *   - Local and tailnet, nobody chose (or the preference names a destination that has no
 *     address): "Open" plus a caret opens the chooser. Picking one opens it; with "Remember on
 *     this machine" ticked the card also asks the host to save the choice as this machine's
 *     `openDestination` (an app-only tool, so the host can ask the person first).
 *
 * A pick holds for the card: an item opened inside the card later uses the same destination.
 * After opening, the note says what the card asked the host to do and where, never that the
 * page loaded. A host that declines, or that cannot open links at all, gets the link as plain
 * text to copy: workspace and item only, no credential (the server never puts one in a link).
 * A pick is remembered only once the host took the open: a declined one saves nothing.
 *
 * `destinations` is read defensively: a server from before it existed sends only `url`.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { h, icon, resultText, type ViewHost } from "./runtime.js";

export type DestinationId = "configured" | "local" | "tailnet";

/** What a payload carries for Open in Staple: the link used without asking, and every destination's. */
export interface OpenLinks {
  url: string | null;
  destinations?: unknown;
}

interface Option {
  id: DestinationId;
  url: string;
  loopback: boolean;
}

/** The app-only tool that saves the reader's pick as this machine's `openDestination`. */
export const REMEMBER_TOOL = "set_open_destination_from_view";

const IDS: readonly DestinationId[] = ["configured", "local", "tailnet"];

function isHttp(url: unknown): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Loopback by its host, for a server that sent only `url`. */
function loopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0" || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

/** The payload's destinations, the preferred one and why there is none. */
function readLinks(links: OpenLinks): { options: Option[]; preferred: DestinationId | null; reason: string | null } {
  const raw = links.destinations !== null && typeof links.destinations === "object" ? (links.destinations as Record<string, unknown>) : null;
  const list = Array.isArray(raw?.options) ? raw.options : [];
  const options = list.flatMap((entry): Option[] => {
    if (entry === null || typeof entry !== "object") return [];
    const { id, url, loopback } = entry as Record<string, unknown>;
    if (!IDS.includes(id as DestinationId) || !isHttp(url)) return [];
    return [{ id: id as DestinationId, url, loopback: loopback === true }];
  });
  if (options.length === 0) {
    return isHttp(links.url) ? { options: [{ id: "configured", url: links.url, loopback: loopbackUrl(links.url) }], preferred: "configured", reason: null } : { options: [], preferred: null, reason: null };
  }
  const named = raw?.preferred;
  const preferred = options.find((option) => option.id === named)?.id ?? options.find((option) => option.url === links.url)?.id ?? null;
  return { options, preferred, reason: typeof raw?.reason === "string" ? raw.reason : null };
}

/**
 * The same destinations, each pointing at one item instead of the page they name: a ticket's
 * detail (`issue=<REF>`), or an idea's Plan panel (`view=plan&issue=<REF>`). Every other field of
 * each link (its workspace, a proxy path) is kept, so local and tailnet open the same target.
 */
export function linksTo(links: OpenLinks, target: { issue: string; plan?: boolean }): OpenLinks {
  const point = (url: string): string => {
    const next = new URL(url);
    next.searchParams.set("issue", target.issue);
    if (target.plan) next.searchParams.set("view", "plan");
    return next.href;
  };
  const { options, preferred, reason } = readLinks(links);
  return {
    url: isHttp(links.url) ? point(links.url) : null,
    destinations: { preferred, reason, options: options.map((option) => ({ ...option, url: point(option.url) })) },
  };
}

const NAMES: Record<DestinationId, string> = { configured: "Staple", local: "Local", tailnet: "Tailnet" };
/** How a sentence says where: "open APP-12 on the tailnet". */
const PLACE: Record<DestinationId, string> = { configured: "", local: " locally", tailnet: " on the tailnet" };
/** The word a wide split button writes beside its caret. */
const SHORT: Record<DestinationId, string> = { configured: "", local: "local", tailnet: "tailnet" };

const LOOPBACK_NOTE = "which works only on the computer running Staple";

function where(option: Option): string {
  return `${PLACE[option.id] ? `${PLACE[option.id]},` : " at"} ${hostOf(option.url)}${option.loopback ? `, ${LOOPBACK_NOTE}` : ""}`;
}

interface Note {
  /** The control the note belongs to. */
  key: string;
  tone: "ok" | "error";
  text: string;
  /** A link to copy, when the host did not open it. */
  url: string | null;
  /** What saving the pick came to, after the open; null when nothing was saved. */
  after: { tone: "ok" | "error"; text: string } | null;
}

/** What survives a re-render: this card's pick, the open chooser, the Remember box, the last note. */
const session = {
  /** The destination the reader picked in this card. */
  chosen: null as DestinationId | null,
  /** The destination this card saved as the machine's preference. */
  saved: null as DestinationId | null,
  /** The control whose chooser is open. */
  choosing: null as string | null,
  /** The control drawn last: another one (a page opened in the card, or Back) starts without a note or open chooser. */
  shown: null as string | null,
  remember: true,
  /** An open or a save is out with the host: the choices wait for it. */
  busy: false,
  note: null as Note | null,
};

export interface OpenControl {
  /** The button (or split button) for the card's toolbar; null when there is nowhere to open. */
  control: HTMLElement | null;
  /** The chooser, drawn under the card's header while it is open. */
  chooser: HTMLElement | null;
  /** What the last open came to, for the card's footer. */
  note: HTMLElement | null;
}

const NONE: OpenControl = { control: null, chooser: null, note: null };

/**
 * The Open in Staple control for one target. `what` names it in labels and notes ("APP-12",
 * "the queue"); `key` tells two controls in one card apart (the thread's list and an item page),
 * default `what`. `live` is false once the host closed the card: nothing is drawn.
 */
export function openInStaple(options: { links: OpenLinks; what: string; key?: string; host: ViewHost; live?: boolean; rerender: () => void }): OpenControl {
  const { host, what, rerender } = options;
  const key = options.key ?? what;
  if (options.live === false) return NONE;
  if (session.shown !== key) {
    session.shown = key;
    session.choosing = null;
    if (session.note?.key !== key) session.note = null;
  }
  const { options: choices, preferred, reason } = readLinks(options.links);
  if (choices.length === 0) return NONE;
  const current = choices.find((option) => option.id === session.chosen) ?? choices.find((option) => option.id === preferred) ?? null;
  const choosing = session.choosing === key;
  const canChoose = choices.length > 1 || current === null;
  const canRemember = choices.length > 1 && host.canCallTools !== false;

  const toggle = (): void => {
    session.choosing = choosing ? null : key;
    rerender();
    focus(choosing ? "open:choose" : `open-choice:${(current ?? choices[0]!).id}`);
  };
  const pick = (option: Option): void => {
    if (session.busy) return;
    session.chosen = option.id;
    session.choosing = null;
    session.busy = true;
    const remember = canRemember && session.remember && option.id !== (session.saved ?? preferred);
    void go(option, what, key, host, rerender)
      .then((opened) => (opened && remember ? save(option, key, host, rerender) : undefined))
      .finally(() => {
        session.busy = false;
        rerender();
      });
    rerender();
    focus(current === null ? "open:choose" : "open:main");
  };
  const escape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !choosing) return;
    event.preventDefault();
    session.choosing = null;
    rerender();
    focus("open:choose");
  };

  const external = (): SVGSVGElement => icon("external");
  let control: HTMLElement;
  if (current === null) {
    // Nothing to use without asking: the button is the chooser's.
    control = h(
      "button",
      {
        class: "view-button view-open",
        type: "button",
        "data-action": "open-choose",
        "data-focus-key": "open:choose",
        "aria-expanded": choosing ? "true" : "false",
        "aria-controls": choosing ? "open-choices" : undefined,
        "aria-label": `Open ${what} in Staple: choose where`,
        title: `Choose where to open ${what}`,
      },
      "Open",
      h("span", { class: "wide-only" }, " in Staple"),
      icon("caret"),
    );
    control.addEventListener("click", toggle);
    control.addEventListener("keydown", escape);
  } else {
    const main = h(
      "button",
      {
        class: "view-button view-open",
        type: "button",
        "data-action": "open",
        "data-focus-key": "open:main",
        "data-destination": current.id,
        "aria-label": `Open ${what} in Staple${PLACE[current.id]}`,
        title: `Opens ${what} at ${hostOf(current.url)}${current.loopback ? `, ${LOOPBACK_NOTE}` : ""}`,
      },
      "Open",
      h("span", { class: "wide-only" }, " in Staple"),
      // A lone local address says so on a wide card: it opens only where Staple runs.
      !canChoose && current.loopback ? h("span", { class: "wide-only view-muted" }, " · local") : null,
      external(),
    );
    main.addEventListener("click", () => void go(current, what, key, host, rerender));
    if (!canChoose) {
      control = main;
    } else {
      const caret = h(
        "button",
        {
          class: "view-button view-dest",
          type: "button",
          "data-action": "open-choose",
          "data-focus-key": "open:choose",
          "aria-expanded": choosing ? "true" : "false",
          "aria-controls": choosing ? "open-choices" : undefined,
          "aria-label": `Destination: ${SHORT[current.id] || hostOf(current.url)}. Change`,
          title: `Destination: ${SHORT[current.id] || hostOf(current.url)}, ${hostOf(current.url)}. Change`,
        },
        SHORT[current.id] ? h("span", { class: "wide-only" }, SHORT[current.id]) : null,
        icon("caret"),
      );
      caret.addEventListener("click", toggle);
      caret.addEventListener("keydown", escape);
      control = h("span", { class: "view-split", "data-open-split": "" }, main, caret);
    }
  }

  let chooser: HTMLElement | null = null;
  if (choosing) {
    const hints = choices.map((option) => (option.loopback ? `${NAMES[option.id]} works only on the computer running Staple.` : option.id === "tailnet" ? "Tailnet works from any device on your tailnet." : `${NAMES[option.id]} opens ${hostOf(option.url)}.`));
    const box = h("input", { type: "checkbox", "data-action": "open-remember", "data-focus-key": "open:remember" }) as HTMLInputElement;
    box.checked = session.remember;
    box.disabled = session.busy;
    box.addEventListener("change", () => {
      session.remember = box.checked;
    });
    chooser = h(
      "div",
      { class: "view-band view-choose", id: "open-choices", role: "group", "aria-label": "Where Open in Staple goes", "data-open-chooser": "" },
      h("p", { class: "view-band-line" }, h("strong", {}, `Open ${what} on`)),
      ...choices.map((option) => {
        const inUse = current?.id === option.id;
        const choice = h(
          "button",
          {
            class: "view-choice",
            type: "button",
            "data-action": "open-choice",
            "data-destination": option.id,
            "data-focus-key": `open-choice:${option.id}`,
            "aria-current": inUse ? "true" : undefined,
            "aria-label": `Open ${what}${PLACE[option.id] || " at"} ${hostOf(option.url)}${inUse ? ", in use" : ""}`,
            title: option.loopback ? `Works only on the computer running Staple` : option.id === "tailnet" ? "Works from any device on your tailnet" : `Opens ${hostOf(option.url)}`,
          },
          h("b", {}, NAMES[option.id]),
          h("span", { class: "view-mono" }, hostOf(option.url)),
          inUse ? h("span", { class: "view-choice-current" }, "in use") : null,
          external(),
        );
        (choice as HTMLButtonElement).disabled = session.busy;
        choice.addEventListener("click", () => pick(option));
        return choice;
      }),
      h("p", { class: "view-band-detail" }, hints.join(" ")),
      reason === "unconfigured" && !choices.some((option) => option.id === "tailnet")
        ? h("p", { class: "view-band-detail", "data-unconfigured": "" }, "Open in Staple is set to the tailnet, but no tailnet address is set (staple config set tailnetUrl <url>). Nothing opens on its own.")
        : null,
      canRemember
        ? h("label", { class: "view-check", title: "Saves where Open in Staple goes in this Staple's settings (openDestination). The host may ask first." }, box, " Remember on this machine")
        : null,
    );
    chooser.addEventListener("keydown", escape);
  }

  return { control, chooser, note: noteFor(key) };
}

/** Focus a control of the Open in Staple group by its key, after a re-render. */
function focus(focusKey: string): void {
  document.querySelector<HTMLElement>(`[data-focus-key="${focusKey}"]`)?.focus({ preventScroll: true });
}

/** Ask the host to open the link, then say what that came to. A refusal leaves the link to copy. True when the host took it. */
async function go(option: Option, what: string, key: string, host: ViewHost, rerender: () => void): Promise<boolean> {
  if (host.canOpenLinks === false) {
    session.note = { key, tone: "error", text: "This host does not open links. Nothing was opened. Copy it instead:", url: option.url, after: null };
    rerender();
    return false;
  }
  let why = "";
  let opened = false;
  try {
    opened = await host.openLink(option.url);
  } catch (error) {
    why = error instanceof Error ? error.message : String(error);
  }
  session.note = opened
    ? { key, tone: "ok", text: `Asked the host to open ${what}${where(option)}.`, url: null, after: null }
    : { key, tone: "error", text: `The host did not open the link${why ? ` (${why})` : ""}. Nothing loaded. Copy it instead:`, url: option.url, after: null };
  rerender();
  return opened;
}

/** A refused tool result's sentence: the error envelope's message, else its first line. */
function refusal(result: CallToolResult): string {
  const text = resultText(result);
  try {
    const message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message;
    if (typeof message === "string" && message.trim() !== "") return message.trim();
  } catch {
    // Not the JSON envelope: the text as written.
  }
  return (text.split("\n", 1)[0] ?? "").replace(/^ERROR\([^)]*\):\s*/, "").trim() || "the host declined.";
}

/** Save the pick as this machine's preference, through the host. A refusal says so; the pick still holds for this card. */
async function save(option: Option, key: string, host: ViewHost, rerender: () => void): Promise<void> {
  if (option.id === "configured") return;
  let after: NonNullable<Note["after"]>;
  try {
    const result = await host.callTool(REMEMBER_TOOL, { destination: option.id });
    if (result.isError) {
      after = { tone: "error", text: `Not remembered: ${refusal(result)}` };
    } else {
      session.saved = option.id;
      after = { tone: "ok", text: `Remembered on this machine: Open in Staple goes${PLACE[option.id]} without asking.` };
    }
  } catch (error) {
    after = { tone: "error", text: `Not remembered: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (session.note?.key === key) session.note = { ...session.note, after };
  rerender();
}

function noteFor(key: string): HTMLElement | null {
  const note = session.note;
  if (!note || note.key !== key) return null;
  const line = (tone: "ok" | "error", text: string, extra: Record<string, string> = {}): HTMLElement =>
    h("div", { class: "view-note view-open-note", role: "status", "data-tone": tone, ...extra }, icon(tone === "error" ? "alert" : "check"), h("div", {}, h("p", {}, text)));
  const opened = line(note.tone, note.text, { "data-open-note": "", "data-focus-key": "open:note", tabindex: "-1" });
  if (note.url) opened.lastElementChild!.append(h("span", { class: "view-url view-mono", "data-copy-link": "" }, note.url));
  if (!note.after) return opened;
  return h("div", { class: "view-open-notes" }, opened, line(note.after.tone, note.after.text, { "data-remember-note": "" }));
}
