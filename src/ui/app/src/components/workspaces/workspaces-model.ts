/**
 * The Workspaces page as data: which rows go in which group, what each cell says, what the
 * filter keeps and what a row's menu offers. Pure, so every word and rule is pinned without a
 * DOM (`workspaces-model.test.ts`); `WorkspacesView.tsx` only draws it.
 *
 * Every fact comes from one read, `GET /api/hub/workspaces` (the inventory), plus the Inbox's
 * own read for what waits on a person in each workspace (the count the switcher shows too).
 * Nothing here asks the server anything.
 */
import type { WorkspaceInventoryRow } from "@/lib/types";

export type Tone = "neutral" | "ok" | "warn" | "danger";

/** From this many workspaces the page draws its filter toolbar. */
export const FILTER_TOOLBAR_AT = 7;

/** The two groups, in page order. */
export const NEEDS_ATTENTION = "Needs attention";

export interface WorkspaceGroups {
  attention: WorkspaceInventoryRow[];
  here: WorkspaceInventoryRow[];
}

/** A row that needs a person: its folder is gone, it was never here, or it cannot be opened. */
export function needsAttention(row: Pick<WorkspaceInventoryRow, "state">): boolean {
  return row.state !== "available";
}

/** The rows split into "Needs attention" (first) and "On this computer", each in list order. */
export function groupWorkspaces(rows: readonly WorkspaceInventoryRow[]): WorkspaceGroups {
  return { attention: rows.filter(needsAttention), here: rows.filter((row) => !needsAttention(row)) };
}

/** The rows in the order the page draws them, which is the order the keyboard walks. */
export function pageOrder(groups: WorkspaceGroups): WorkspaceInventoryRow[] {
  return [...groups.attention, ...groups.here];
}

/** Whether the filter toolbar is drawn: from seven workspaces on the list. */
export function showsFilter(total: number): boolean {
  return total >= FILTER_TOOLBAR_AT;
}

/** The rows a filter keeps: its words found in the name, the prefix or the location. */
export function filterWorkspaces(rows: readonly WorkspaceInventoryRow[], query: string): WorkspaceInventoryRow[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...rows];
  return rows.filter((row) => {
    const haystack = `${row.slug} ${row.prefix} ${row.displayPath ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** "8 workspaces · 2 need attention", or "2 of 8 workspaces" while a filter narrows them. */
export function summaryWords(total: number, attention: number, shown: number | null = null): string {
  const noun = (n: number) => `${n} ${n === 1 ? "workspace" : "workspaces"}`;
  if (shown !== null && shown !== total) return `${shown} of ${noun(total)}`;
  const parts = [noun(total)];
  if (attention > 0) parts.push(`${attention} ${attention === 1 ? "needs" : "need"} attention`);
  return parts.join(" · ");
}

/**
 * A path as two spans: a head that may truncate and the last segment that never does, so a long
 * path reads "~/Workshop/personal/proj…/staple-tracker". The whole path is the cell's title.
 */
export function splitPath(path: string): { head: string; tail: string } {
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
  const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (at < 0) return { head: "", tail: trimmed };
  return { head: trimmed.slice(0, at + 1), tail: trimmed.slice(at + 1) };
}

/** What the Location cell says, and whether it is a path (drawn mono, split for truncation). */
export function locationOf(row: WorkspaceInventoryRow, machine = "this computer"): { kind: "path" | "global" | "none"; text: string } {
  if (row.state === "absent") return { kind: "none", text: `No folder on ${machine} yet` };
  if (row.layout === "global") return { kind: "global", text: "No folder · kept by Staple" };
  return { kind: "path", text: row.displayPath ?? row.folder ?? row.path ?? "" };
}

/** The chip a row that needs attention wears, in words and a tone (colour is never alone). */
export function attentionChip(row: Pick<WorkspaceInventoryRow, "state">, machine: string): { label: string; tone: Tone } {
  switch (row.state) {
    case "missing":
      return { label: "Folder not found", tone: "warn" };
    case "absent":
      return { label: `Not on ${machine}`, tone: "neutral" };
    default:
      return { label: "Cannot be opened", tone: "danger" };
  }
}

/** The one sentence under a row that needs attention. */
export function attentionSentence(row: Pick<WorkspaceInventoryRow, "state" | "problem">): string {
  switch (row.state) {
    case "missing":
      return "The folder is not where it was. An unplugged drive looks the same, so nothing was removed.";
    case "absent":
      // The list does not record which device listed a row, so the sentence names none.
      return "Another computer's list has it. Clone or copy it here, then locate it.";
    default:
      return row.problem ?? "Staple could not open its database.";
  }
}

/** The Sync column's chip: "Shared · 3", "Automatic", "Manual", "Off", or a problem; null when unknown. */
export function syncChip(sync: WorkspaceInventoryRow["sync"]): { label: string; tone: Tone } | null {
  if (sync === null) return null;
  if (sync.state === "auth_failed") return { label: "Sign in again", tone: "danger" };
  if (sync.state === "removed") return { label: "Removed", tone: "danger" };
  if (sync.state === "disconnected") return { label: "Off", tone: "neutral" };
  if (sync.members !== null && sync.members > 1) return { label: `Shared · ${sync.members}`, tone: "ok" };
  return sync.auto || sync.state === "automatic" ? { label: "Automatic", tone: "ok" } : { label: "Manual", tone: "ok" };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dayStart(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

function dateWords(at: Date, now: Date): string {
  const day = `${MONTHS[at.getMonth()]} ${at.getDate()}`;
  return at.getFullYear() === now.getFullYear() ? day : `${day}, ${at.getFullYear()}`;
}

/** "Just now", "2 min ago", "3 hours ago", "Yesterday", "Dec 6", or "Dec 6, 2025" for another year. */
export function agoWords(iso: string, now: Date = new Date()): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const seconds = Math.max(0, Math.floor((now.getTime() - at.getTime()) / 1000));
  if (seconds < 45) return "Just now";
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`;
  const days = Math.round((dayStart(now) - dayStart(at)) / 86_400_000);
  if (days <= 0) {
    const hours = Math.max(1, Math.floor(seconds / 3600));
    return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  }
  if (days === 1) return "Yesterday";
  return dateWords(at, now);
}

/**
 * The Last activity cell: the newest change to a task, else when it joined the list ("Added
 * today", "Added Dec 6"); nothing for a row this computer cannot read.
 */
export function lastActivityWords(row: Pick<WorkspaceInventoryRow, "lastActivity" | "addedAt" | "state">, now: Date = new Date()): string | null {
  if (row.lastActivity) return agoWords(row.lastActivity, now);
  // Nothing to say for a row this computer cannot read, or whose folder is gone.
  if (row.state !== "available") return null;
  const added = new Date(row.addedAt);
  if (Number.isNaN(added.getTime())) return null;
  return dayStart(added) === dayStart(now) ? "Added today" : `Added ${dateWords(added, now)}`;
}

/** What waits on a person in each workspace, from the Inbox's rows. */
export function waitingIn(rows: readonly { workspace: string; key: string }[], unseen: ReadonlySet<string>): Map<string, { count: number; fresh: boolean }> {
  const out = new Map<string, { count: number; fresh: boolean }>();
  for (const row of rows) {
    const held = out.get(row.workspace) ?? { count: 0, fresh: false };
    out.set(row.workspace, { count: held.count + 1, fresh: held.fresh || unseen.has(row.key) });
  }
  return out;
}

export type RowAction = "open" | "open-tab" | "copy-path" | "sync" | "locate" | "copy-details" | "remove";

export interface RowMenuItem {
  action: RowAction;
  label: string;
  /** Drawn after a hairline. */
  separated: boolean;
  destructive: boolean;
}

/**
 * What a row's menu offers. On this computer: Open, Open in new tab, Copy path, Sync settings…,
 * then Remove from list…. Needing attention: Locate… (or Copy details for one that cannot be
 * opened), Copy path when it had one, then Remove from list….
 */
export function rowMenu(row: WorkspaceInventoryRow): RowMenuItem[] {
  const item = (action: RowAction, label: string, separated = false, destructive = false): RowMenuItem => ({ action, label, separated, destructive });
  const copy = row.displayPath !== null && row.layout !== "global" ? [item("copy-path", "Copy path")] : [];
  if (row.state === "available") {
    return [item("open", "Open"), item("open-tab", "Open in new tab"), ...copy, item("sync", "Sync settings…"), item("remove", "Remove from list…", true, true)];
  }
  if (row.state === "unreadable") return [item("copy-details", "Copy details"), ...copy, item("remove", "Remove from list…", true, true)];
  return [item("locate", "Locate…"), ...copy, item("remove", "Remove from list…", true, true)];
}

/** What the inline removal confirmation says, once the server's preview has answered. */
export function removalWords(
  row: Pick<WorkspaceInventoryRow, "slug" | "state" | "tasks" | "layout">,
  preview: { connected: boolean; crossLinks: number },
): { question: string; detail: string; blocked: boolean } {
  const question = `Remove ${row.slug} from your list?`;
  if (preview.connected) {
    return {
      question,
      detail: `${row.slug} still syncs from this computer. Disconnect it in its sync settings first, so its credential is not left behind.`,
      blocked: true,
    };
  }
  const tasks = row.tasks === null || row.tasks === 0 ? null : `${row.tasks} ${row.tasks === 1 ? "task" : "tasks"}`;
  const kept =
    row.state !== "available"
      ? "Nothing is deleted, and you can add it again."
      : row.layout === "global"
        ? `${tasks ? `Its ${tasks} stay` : "It stays"} where Staple keeps ${tasks ? "them" : "it"}, and you can add it again.`
        : `${tasks ? `Its folder and its ${tasks} stay where they are` : "Its folder stays where it is"}, and you can add it again.`;
  const links =
    preview.crossLinks > 0
      ? ` ${preview.crossLinks} ${preview.crossLinks === 1 ? "link to another workspace names" : "links to other workspaces name"} it, and ${preview.crossLinks === 1 ? "goes" : "go"} with it.`
      : "";
  return { question, detail: kept + links, blocked: false };
}

/** The index the keyboard moves to from `index` on `key`, wrapping; null for a key it does not handle. */
export function rovingStep(index: number, count: number, key: string): number | null {
  if (count === 0) return null;
  if (key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowUp") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
