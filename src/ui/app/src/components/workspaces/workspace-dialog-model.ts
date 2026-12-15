/**
 * The Add workspace dialog's arithmetic, kept pure so it is pinned without a DOM: how a typed
 * path splits into the folder being browsed and the name being typed, the ghost completion Tab
 * accepts, the breadcrumbs, a folder row's badges, the status line under the list, and how a
 * finished search groups into the checklist.
 *
 * Paths here are the page's paths: as a person types them on the computer that runs Staple,
 * `~` for its home folder or absolute. The server expands and resolves them (`POST /api/fs/list`
 * answers each listing's real path and its display form); nothing here touches a disk.
 */
import type { DiscoverCandidate, DiscoverJobView, FolderEntry, FolderListing } from "@/lib/types";

/** `name` inside the folder `dir`, as the page writes paths. */
export function joinPath(dir: string, name: string): string {
  if (dir === "/") return `/${name}`;
  return `${dir.replace(/\/+$/, "")}/${name}`;
}

/** The folder above `path`, or null at `/` and `~` (whose parent the listing names). */
export function parentPath(path: string): string | null {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  if (trimmed === "/" || trimmed === "~") return null;
  const cut = trimmed.lastIndexOf("/");
  if (cut < 0) return null;
  if (cut === 0) return "/";
  return trimmed.slice(0, cut);
}

/** The last segment of a path. */
export function baseName(path: string): string {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const cut = trimmed.lastIndexOf("/");
  return cut < 0 ? trimmed : trimmed.slice(cut + 1);
}

/** What the field's text says: a path the page can ask about, or why it cannot. */
export type TypedPath =
  | { kind: "empty" }
  | { kind: "relative" }
  /** `dir` is the folder to list, `partial` the name being typed in it ("" right after a slash). */
  | { kind: "path"; dir: string; partial: string; whole: string };

/**
 * Split the field's text. `~` and `~/` are the home folder with nothing typed yet; a trailing
 * slash means "inside this folder"; anything else is the folder above and the name typed so far.
 */
export function parseTyped(text: string): TypedPath {
  const typed = text.trim();
  if (typed === "") return { kind: "empty" };
  if (typed !== "~" && !typed.startsWith("~/") && !typed.startsWith("/")) return { kind: "relative" };
  if (typed === "~" || typed === "~/") return { kind: "path", dir: "~", partial: "", whole: "~" };
  if (typed === "/") return { kind: "path", dir: "/", partial: "", whole: "/" };
  if (typed.endsWith("/")) {
    const dir = typed.replace(/\/+$/, "") || "/";
    return { kind: "path", dir, partial: "", whole: dir };
  }
  const cut = typed.lastIndexOf("/");
  const dir = cut === 0 ? "/" : typed.slice(0, cut);
  return { kind: "path", dir, partial: typed.slice(cut + 1), whole: typed };
}

/** The folders whose name starts with `partial` (case-insensitive), in listing order. */
export function filterEntries(entries: readonly FolderEntry[], partial: string): FolderEntry[] {
  if (partial === "") return [...entries];
  const lower = partial.toLowerCase();
  return entries.filter((entry) => entry.name.toLowerCase().startsWith(lower));
}

/**
 * The ghost after the typed text: the rest of the first folder that starts with what was typed,
 * or "" when nothing is typed, nothing matches, or the name is already whole.
 */
export function ghostOf(entries: readonly FolderEntry[], partial: string): { name: string; rest: string } | null {
  if (partial === "") return null;
  const first = filterEntries(entries, partial)[0];
  if (!first || first.name.length === partial.length) return null;
  return { name: first.name, rest: first.name.slice(partial.length) };
}

/** One step of the breadcrumbs: its words and the path it goes to. */
export interface Crumb {
  label: string;
  path: string;
}

/** The breadcrumbs of a listed folder's display path, from its root (`~` or `/`) to itself. */
export function crumbsOf(displayPath: string): Crumb[] {
  const home = displayPath === "~" || displayPath.startsWith("~/");
  const root: Crumb = home ? { label: "~", path: "~" } : { label: "/", path: "/" };
  const rest = (home ? displayPath.slice(1) : displayPath).split("/").filter((part) => part !== "");
  const crumbs: Crumb[] = [root];
  let at = root.path;
  for (const part of rest) {
    at = joinPath(at, part);
    crumbs.push({ label: part, path: at });
  }
  return crumbs;
}

export type BadgeTone = "neutral" | "warn" | "ok" | "muted";

/** One word on a folder row, with what it means in full. */
export interface FolderBadge {
  key: "git" | "workspace" | "legacy" | "listed" | "denied";
  label: string;
  tone: BadgeTone;
  tooltip: string;
}

/** A folder row's badges, in the order they are drawn. */
export function folderBadges(entry: FolderEntry): FolderBadge[] {
  if (!entry.readable) return [{ key: "denied", label: "No access", tone: "muted", tooltip: "Staple cannot read this folder" }];
  const badges: FolderBadge[] = [];
  if (entry.git) badges.push({ key: "git", label: "Git", tone: "neutral", tooltip: "Git repository" });
  if (entry.registered !== null) {
    badges.push({ key: "listed", label: "On your list", tone: "ok", tooltip: `On your list as ${entry.registered}` });
  } else if (entry.workspace === "current") {
    badges.push({ key: "workspace", label: "Workspace", tone: "neutral", tooltip: "Holds a Staple workspace that is not on your list" });
  } else if (entry.workspace === "legacy") {
    badges.push({ key: "legacy", label: "Older workspace", tone: "warn", tooltip: "Keeps its tasks in .tasks, the earlier layout" });
  }
  return badges;
}

/** The row's accessible name: its name and its badges, as words. */
export function folderRowName(entry: FolderEntry): string {
  const words = folderBadges(entry).map((badge) => badge.label.toLowerCase());
  return [entry.name, ...words].join(", ");
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

/** The line under the list: how many folders, how many hidden, a filter, a cap. */
export function statusLine(listing: Pick<FolderListing, "total" | "hidden" | "truncated" | "limit">, filter: { partial: string; shown: number }, showHidden: boolean): {
  text: string;
  hidden: "show" | "hide" | null;
} {
  if (filter.partial !== "") {
    return { text: `${filter.shown.toLocaleString("en-US")} of ${plural(listing.total, "folder")} ${filter.shown === 1 && listing.total === 1 ? "starts" : "start"} with "${filter.partial}"`, hidden: null };
  }
  if (listing.truncated) return { text: `Showing the first ${listing.limit.toLocaleString("en-US")} folders. Type to narrow.`, hidden: null };
  const parts = [plural(listing.total, "folder")];
  if (showHidden) return { text: parts.join(" · "), hidden: "hide" };
  if (listing.hidden > 0) parts.push(`${listing.hidden.toLocaleString("en-US")} hidden`);
  return { text: parts.join(" · "), hidden: listing.hidden > 0 ? "show" : null };
}

/** The checklist groups of a search's results, in the order they are drawn. */
export type DiscoverGroupKey = "ready" | "moved" | "listed" | "refused";

export interface DiscoverGroup {
  key: DiscoverGroupKey;
  label: string;
  rows: DiscoverCandidate[];
  /** Rows in it can be chosen. */
  choosable: boolean;
}

const GROUP_LABELS: Record<DiscoverGroupKey, string> = {
  ready: "Ready to add",
  moved: "Moved",
  listed: "Already on your list",
  refused: "Cannot be added",
};

/**
 * A "moved" row whose listed workspace is still on this computer (`available`, the slugs that
 * open here) is a second copy, not a move: adding it would be refused, so it is never offered.
 */
function isCopy(candidate: DiscoverCandidate, available: ReadonlySet<string>): boolean {
  return candidate.state === "moved" && candidate.slug !== null && available.has(candidate.slug);
}

/** Which group a found workspace goes in. One the list refuses whatever its state reads is "Cannot be added". */
export function groupOf(candidate: DiscoverCandidate, available: ReadonlySet<string> = new Set()): DiscoverGroupKey {
  if (candidate.state === "registered") return "listed";
  if (!candidate.registrable || isCopy(candidate, available)) return "refused";
  if (candidate.state === "moved") return "moved";
  if (candidate.state === "unregistered") return "ready";
  return "refused";
}

/** The found workspaces, grouped; empty groups are left out. */
export function discoverGroups(candidates: readonly DiscoverCandidate[], available: ReadonlySet<string> = new Set()): DiscoverGroup[] {
  const order: DiscoverGroupKey[] = ["ready", "moved", "listed", "refused"];
  return order
    .map((key) => ({ key, label: GROUP_LABELS[key], rows: candidates.filter((c) => groupOf(c, available) === key), choosable: key === "ready" || key === "moved" }))
    .filter((group) => group.rows.length > 0);
}

/** What a search chooses by itself: every row that can be added. */
export function defaultChoice(candidates: readonly DiscoverCandidate[], available: ReadonlySet<string> = new Set()): Set<string> {
  return new Set(candidates.filter((c) => ["ready", "moved"].includes(groupOf(c, available))).map((c) => c.dir));
}

/**
 * "Cannot be added", in words: why one found workspace (or one a register refused, by its
 * `state`) cannot be put on the list. Worded here from the state, never the server's sentence,
 * which is written for a terminal and names things the page does not.
 */
export function refusalWords(candidate: { state: string; reason: string; slug: string | null }, available: ReadonlySet<string> = new Set()): string {
  if (candidate.state === "moved" && candidate.slug !== null && available.has(candidate.slug)) {
    return `${candidate.slug} is on your list and its folder is still there. Staple will not choose between two copies.`;
  }
  if (/unsafe place/.test(candidate.reason)) return "It is in a place that cannot be a workspace.";
  switch (candidate.state) {
    case "ambiguous":
      return "Two task databases, .staple and .tasks. Staple will not choose one.";
    case "in-migration":
      return "A move to .staple is unfinished here.";
    case "unreadable":
      return "Its database could not be read.";
    case "prefix-conflict":
      return "Its task prefix already belongs to another workspace on your list.";
    case "slug-conflict":
      return "A workspace with this name is on your list with another task prefix.";
    case "changed":
      return "The workspace in this folder changed since the search. Search again.";
    case "missing":
      return "This search did not find a workspace in that folder.";
    case "moved":
    case "registered":
      return "It is already on your list.";
    default:
      return "Staple could not put it on your list. In a terminal, staple add with this folder says why.";
  }
}

/** The search's own report, for its Details line. */
export function discoverReport(job: Pick<DiscoverJobView, "scannedDirs" | "elapsedMs" | "deniedCount" | "truncated" | "limitReached" | "maxDepth">): string {
  const seconds = (job.elapsedMs / 1000).toFixed(1);
  const parts = [`Read ${plural(job.scannedDirs, "folder")} in ${seconds} s.`];
  if (job.deniedCount > 0) parts.push(`${plural(job.deniedCount, "folder")} could not be read.`);
  if (job.truncated) parts.push(`Stopped at ${job.maxDepth} levels deep in some places.`);
  if (job.limitReached) parts.push("Stopped after reading as many folders as one search reads.");
  return parts.join(" ");
}

/** "1,284 folders read · 5 found". */
export function discoverProgress(job: Pick<DiscoverJobView, "scannedDirs" | "candidates">): string {
  return `${plural(job.scannedDirs, "folder")} read · ${job.candidates.length.toLocaleString("en-US")} found`;
}

/** The verb under a checklist: "Add 4 workspaces". */
export function addChosenVerb(count: number): string {
  return count === 1 ? "Add 1 workspace" : `Add ${count.toLocaleString("en-US")} workspaces`;
}
