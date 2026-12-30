/**
 * The MCP Apps views `staple mcp` serves.
 *
 * A view is one self-contained HTML file (script and styles inlined, no network) that an
 * MCP Apps host renders in a sandboxed frame inside the agent's thread. A tool links to its
 * view by declaring `_meta.ui.resourceUri`; the host reads that `ui://` resource, renders it,
 * and hands it the tool's result. Hosts without MCP Apps ignore all of this and show the
 * tool's text content, which is why every view tool still answers in plain text.
 *
 * The HTML is built by `scripts/build-views.ts` (`npm run build:views`) from `src/views/`.
 * `readViewHtml` caches the file contents in memory keyed by `mtimeMs` and `size`, so repeat
 * `resources/read` calls avoid disk reads while a rebuilt view is still served without a restart:
 *
 *   packaged   <dir of staple.mjs>/views/<name>.html   (build:package copies it there)
 *   source     src/views/dist/<name>.html              (tsx src/mcp.ts)
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from "@modelcontextprotocol/ext-apps/server";
import { StapleError } from "./core/types.js";

export { RESOURCE_MIME_TYPE };

export interface ViewDefinition {
  /** The file name under the views directory, and the last segment of the URI. */
  name: string;
  /** Shown by hosts that list resources. */
  title: string;
  description: string;
}

/** Every view staple serves. `scripts/build-views.ts` builds one `src/views/<name>/` per entry. */
export const VIEWS: readonly ViewDefinition[] = [
  {
    name: "about",
    title: "About this staple server",
    description: "Placeholder view: the server version, the workspace, its tickets by status, and the host it renders in.",
  },
  {
    name: "ticket",
    title: "Ticket card",
    description:
      "One ticket: status, kind, assignee, acceptance criteria with their marks, the gate and its owner, the current attempt, the branch pointer and estimate against elapsed. Approve and Request changes while a gate is pending, and Restore on a retracted comment (app-only tools, recorded under the person, not the agent); Open in Staple.",
  },
  {
    name: "progress",
    title: "Live progress",
    description:
      "One ticket's current attempt, live: a timeline of its milestones and comments, estimate against elapsed, status and last activity. Refreshes itself through the host with a read while the attempt is open, and says so when the host stops answering.",
  },
  {
    name: "queue",
    title: "Queue",
    description:
      "The pickup queue in lanes: Ready in pickup order, Gated with the gate's owner, In progress with each holder and its attempt. Take posts \"Work <REF>\" into the thread; Approve on a gated row calls the app-only approve_gate_from_view through the host, recorded under the person. Shows the one row checkout accepts under a strict queue.",
  },
  {
    name: "unscaffold",
    title: "Undo a scaffold",
    description:
      "What undoing an idea's scaffold would take: the tasks it voids, what it takes back and what it leaves, or every reason it cannot. The person changes the reason and confirms (the app-only unscaffold_from_view, recorded under the person, not the agent).",
  },
  {
    name: "retract",
    title: "Take back an actor's work",
    description:
      "Everything one actor wrote in a time window and what taking it back would do: records voided, scaffolds undone, comments retracted, documents put back, what is left and what it cannot reverse, or every reason it cannot. The person changes the reason, leaves out what stands and confirms (the app-only retract_actor_from_view, recorded under the person, not the agent).",
  },
  {
    name: "thread",
    title: "In this thread",
    description:
      "What one conversation follows: decisions and blockers, then what changed since the last read, then the rest. Track and stop tracking items, refresh, mark changes read, and open a row inside the card with Back to the same row; every write goes through the host.",
  },
];

export function viewUri(name: string): string {
  return `ui://staple/${name}`;
}

/** The view a `ui://` URI names, or undefined when staple serves no such view. */
export function viewForUri(uri: string): ViewDefinition | undefined {
  return VIEWS.find((view) => viewUri(view.name) === uri);
}

/** The `_meta` a tool declares to show `name`. Unknown names fail at startup, not in a host. */
export function viewToolMeta(name: string): { ui: { resourceUri: string } } {
  if (!VIEWS.some((view) => view.name === name)) throw new Error(`staple serves no view named "${name}"`);
  return { ui: { resourceUri: viewUri(name) } };
}

/**
 * The `ui://` URI a tool's `_meta` declares, from the current key or the deprecated flat one.
 * Returns undefined for a tool without a view.
 */
export function declaredViewUri(meta: Record<string, unknown> | undefined): string | undefined {
  const ui = meta?.ui as { resourceUri?: unknown } | undefined;
  const uri = typeof ui?.resourceUri === "string" ? ui.resourceUri : meta?.[RESOURCE_URI_META_KEY];
  return typeof uri === "string" ? uri : undefined;
}

/**
 * A tool's `_meta` with both spellings of the view URI. Hosts built before `_meta.ui` read
 * the flat `ui/resourceUri` key; the reference server helper writes both, and so does this.
 */
export function normalizedViewMeta(meta: Record<string, unknown>, uri: string): Record<string, unknown> {
  const ui = (meta.ui ?? {}) as Record<string, unknown>;
  return { ...meta, ui: { ...ui, resourceUri: uri }, [RESOURCE_URI_META_KEY]: uri };
}

type ToolCallback = (...args: unknown[]) => unknown;

/**
 * Link a tool to its view, for the `registerTool` wrapper in `src/mcp.ts`.
 *
 * A tool shows an MCP Apps view by declaring `_meta.ui.resourceUri` (`viewToolMeta`). The URI
 * must name a view this server serves, or this throws and the server refuses to start. The
 * declaration gets the legacy `ui/resourceUri` key too, and every result (an error result
 * included: the view renders it as an error) carries the same `_meta.ui.resourceUri`, so a
 * host or proxy that only sees the result still knows which view renders it. Other keys the
 * result already has under `_meta` and `_meta.ui` are kept. The text content is untouched:
 * it is all a host without MCP Apps shows. A tool without a view comes back as it went in.
 */
export function linkToolView<C extends object>(name: string, config: C, cb: ToolCallback): [C, ToolCallback] {
  const meta = (config as { _meta?: Record<string, unknown> })._meta;
  const uri = declaredViewUri(meta);
  if (uri === undefined) return [config, cb];
  if (viewForUri(uri) === undefined) throw new Error(`tool ${name} declares ${uri}, which is not a view staple serves`);
  const stamp = (value: unknown) => {
    if (value === null || typeof value !== "object") return value;
    const result = value as { _meta?: Record<string, unknown> };
    const ui = (result._meta?.ui ?? {}) as Record<string, unknown>;
    return { ...result, _meta: { ...result._meta, ui: { ...ui, resourceUri: uri } } };
  };
  const stamped: ToolCallback = (...args: unknown[]) => {
    const result = cb(...args);
    return result instanceof Promise ? result.then(stamp) : stamp(result);
  };
  return [{ ...config, _meta: normalizedViewMeta(meta ?? {}, uri) }, stamped];
}

/**
 * Where the built view files are, given the directory the running module lives in. The
 * packaged layout wins when it holds the first view; otherwise this is a source checkout.
 */
export function resolveViewsDir(runtimeDir: string): string {
  const packaged = resolve(runtimeDir, "views");
  if (existsSync(join(packaged, `${VIEWS[0]!.name}.html`))) return packaged;
  const parentPackaged = resolve(runtimeDir, "..", "views");
  if (existsSync(join(parentPackaged, `${VIEWS[0]!.name}.html`))) return parentPackaged;
  return resolve(runtimeDir, "views", "dist");
}

export const VIEWS_DIR = resolveViewsDir(dirname(fileURLToPath(import.meta.url)));

const viewHtmlCache = new Map<string, { mtimeMs: number; size: number; html: string }>();

/** The built HTML of one view. Cached by `mtimeMs` and `size`; a missing build is an instruction, not a stack trace. */
export function readViewHtml(name: string, dir = VIEWS_DIR): string {
  const file = join(dir, `${name}.html`);
  let stats: { mtimeMs: number; size: number };
  try {
    stats = statSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      viewHtmlCache.delete(file);
      throw new StapleError("not_found", `The "${name}" view is not built (expected ${file}). Run \`npm run build:views\`.`);
    }
    throw error;
  }
  const cached = viewHtmlCache.get(file);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.html;
  }
  const html = readFileSync(file, "utf8");
  viewHtmlCache.set(file, { mtimeMs: stats.mtimeMs, size: stats.size, html });
  return html;
}
