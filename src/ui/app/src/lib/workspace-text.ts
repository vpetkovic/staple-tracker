/**
 * What the Add workspace dialog says about a folder: each of the seventeen classifications of
 * `POST /api/hub/workspaces/inspect` in words (eyebrow, lead, verb, consent sentence), as
 * `lib/run-text.ts` does for runs. Pure, so every verdict's words are pinned without a DOM.
 *
 * The server's `reason` is the detail; the page words its own copy from `classification`, and
 * falls back to the reason only where the copy deck has no sentence of its own (a conflict, a
 * folder that needs repair).
 */
import type { WorkspaceVerdict } from "./types";

/** The eyebrow's icon, by name; the component maps it to a glyph. */
export type VerdictIcon =
  | "folder-plus"
  | "folder-check"
  | "history"
  | "git-branch"
  | "folder-tree"
  | "ban"
  | "triangle-alert"
  | "map-pin"
  | "database"
  | "circle-check"
  | "loader";

/** What the verb does when pressed. */
export type VerdictAction =
  /** Redeem the ticket: add (or locate) exactly what was previewed. */
  | { kind: "confirm" }
  /** Go to a workspace already on the list. */
  | { kind: "open"; slug: string }
  /** Point the browser at another folder (the main checkout, the owning workspace). */
  | { kind: "browse"; path: string }
  /** Nothing can be done here; the verb is drawn and disabled. */
  | { kind: "none" };

export interface VerdictWords {
  eyebrow: string;
  icon: VerdictIcon;
  /** The sentence that leads the pane, when the identity block does not say it all. */
  lead: string | null;
  /** The sentence under the lead. */
  sub: string | null;
  verb: string;
  action: VerdictAction;
  /** The consent sentence in the footer. */
  footer: string;
  /** A field error, for a path that is not a readable folder: the pane stays empty. */
  fieldError: string | null;
}

/** The name a path ends in. */
function lastSegment(path: string | null | undefined): string {
  if (!path) return "";
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || trimmed;
}

const UNSAFE_LEAD: Record<string, string> = {
  home: "Your home folder cannot be a workspace.",
  root: "The whole disk cannot be a workspace.",
  staple_home: "Staple's own folder cannot be a workspace.",
  workspace_data: "A folder inside a workspace's data cannot be a workspace.",
};

/** What the dialog says about one verdict. `options.migrate` is the legacy box, checked. */
export function verdictWords(verdict: WorkspaceVerdict, options: { migrate?: boolean } = {}): VerdictWords {
  const slug = verdict.workspace?.slug ?? verdict.listed?.slug ?? "";
  const locate = verdict.intent === "locate";
  const confirm: VerdictAction = { kind: "confirm" };
  const none: VerdictAction = { kind: "none" };
  const base = { lead: null, sub: null, fieldError: null } satisfies Partial<VerdictWords>;
  const created = "Nothing is written until you choose Create workspace.";
  /** An existing workspace's consent: nothing changes, or only the files the preview lists are written. */
  const keeps = (verb: string) => (verdict.writes.length > 0 ? `Nothing is written until you choose ${verb}. Only the files listed are added.` : "Nothing in the folder changes.");
  switch (verdict.classification) {
    case "create":
      return verdict.workspace?.layout === "global"
        ? { ...base, eyebrow: "New workspace, no folder", icon: "database", verb: "Create workspace", action: confirm, footer: created }
        : { ...base, eyebrow: "New workspace", icon: "folder-plus", verb: "Create workspace", action: confirm, footer: created };
    case "git_subdir":
      return {
        ...base,
        eyebrow: "New workspace",
        icon: "folder-plus",
        lead: `This folder is inside the Git repository ${lastSegment(verdict.redirect?.path)}. Most people add the repository's root.`,
        verb: "Create workspace",
        action: confirm,
        footer: created,
      };
    case "name_taken":
      return {
        ...base,
        eyebrow: verdict.workspace?.layout === "global" || verdict.path === null ? "New workspace, no folder" : "New workspace",
        icon: verdict.path === null ? "database" : "folder-plus",
        lead: verdict.listed ? `${verdict.listed.slug} is already on your list.` : verdict.reason,
        verb: "Create workspace",
        action: none,
        footer: "Choose another name to continue.",
      };
    case "register":
      return { ...base, eyebrow: "Existing workspace", icon: "folder-check", verb: "Add to list", action: confirm, footer: keeps("Add to list") };
    case "registered":
      return {
        ...base,
        eyebrow: "On your list",
        icon: "folder-check",
        verb: `Open ${slug}`,
        action: slug ? { kind: "open", slug } : none,
        footer: "It is already on your list.",
      };
    case "legacy":
      return {
        ...base,
        eyebrow: "Older workspace",
        icon: "history",
        verb: options.migrate ? "Move and add" : "Add to list",
        action: confirm,
        footer: options.migrate ? "The database moves to .staple, and a backup copy of the old one is kept." : keeps("Add to list"),
      };
    case "resume":
      return {
        ...base,
        eyebrow: "Unfinished move",
        icon: "history",
        lead: "A move to .staple was interrupted here.",
        verb: "Finish the move",
        action: confirm,
        footer: "Picks up where it stopped.",
      };
    case "absent_match":
      return {
        ...base,
        eyebrow: "On your list, not attached",
        icon: "map-pin",
        lead: locate ? `This is ${slug}.` : null,
        verb: "Attach here",
        action: confirm,
        footer: keeps("Attach here"),
      };
    case "absent_mismatch":
      return {
        ...base,
        eyebrow: "A different workspace",
        icon: "ban",
        lead: locate ? "This folder holds a different workspace." : `${slug} on your list is another workspace with the same name.`,
        sub: locate ? `${verdict.listed?.slug ?? slug} on your list has another sync identity, so Staple will not attach it.` : null,
        verb: "Attach here",
        action: none,
        footer: locate ? "Locate needs a folder that already holds this workspace." : "Remove the listed one first if this should take its name.",
      };
    case "moved":
      return {
        ...base,
        eyebrow: "Moved workspace",
        icon: "map-pin",
        lead: verdict.listed?.path ? `Was at ${folderOfDatabase(verdict.listed.path)}` : null,
        verb: "Use this location",
        action: confirm,
        footer: keeps("Use this location"),
      };
    case "worktree": {
      const owner = verdict.redirect?.workspace ?? null;
      const main = verdict.redirect?.path ?? null;
      return {
        ...base,
        eyebrow: "Git worktree",
        icon: "git-branch",
        lead: main ? `This folder is a worktree of ${lastSegment(main)}.` : "This folder is a Git worktree whose main checkout cannot be found.",
        sub: "A workspace lives in the repository's main checkout, and every worktree uses it from there. Nothing needs adding here.",
        verb: owner ? `Open ${owner.slug}` : "Go to the main checkout",
        action: owner ? { kind: "open", slug: owner.slug } : main ? { kind: "browse", path: main } : none,
        footer: "A workspace lives in the main checkout and every worktree uses it.",
      };
    }
    case "inside_workspace": {
      const owner = verdict.redirect?.workspace ?? null;
      const name = owner?.slug ?? lastSegment(verdict.redirect?.path);
      return {
        ...base,
        eyebrow: "Inside a workspace",
        icon: "folder-tree",
        lead: `This folder is part of ${name}.`,
        sub: "Tasks for anything in it already belong there.",
        verb: owner ? `Open ${owner.slug}` : `Go to ${name}`,
        action: owner ? { kind: "open", slug: owner.slug } : verdict.redirect?.path ? { kind: "browse", path: verdict.redirect.path } : none,
        footer: `Tasks for this folder already belong to ${name}.`,
      };
    }
    case "conflict":
      return locate
        ? { ...base, eyebrow: "A different workspace", icon: "ban", lead: verdict.reason, verb: "Use this location", action: none, footer: "Locate needs a folder that already holds this workspace." }
        : {
            ...base,
            eyebrow: "Cannot be added",
            icon: "ban",
            lead: verdict.reason,
            verb: "Add to list",
            action: none,
            footer: /prefix/i.test(verdict.reason) ? "Two workspaces cannot share a prefix." : "Two workspaces cannot share a name.",
          };
    case "blocked":
      return {
        ...base,
        eyebrow: "Needs repair first",
        icon: "triangle-alert",
        lead: verdict.reason,
        verb: locate ? "Use this location" : "Add to list",
        action: none,
        footer: "Staple will not choose one for you.",
      };
    case "unsafe":
      return {
        ...base,
        eyebrow: "Not a project folder",
        icon: "ban",
        lead: UNSAFE_LEAD[verdict.unsafe?.kind ?? ""] ?? "This folder cannot be a workspace.",
        sub: "A workspace tracks one project, and Staple writes a .staple folder into it. Choose the project's folder inside it.",
        verb: "Create workspace",
        action: none,
        footer: "Choose a folder inside it, or create a workspace without a folder.",
      };
    case "not_found":
      return {
        ...base,
        eyebrow: "",
        icon: "ban",
        verb: locate ? "Attach here" : "Create workspace",
        action: none,
        footer: "",
        fieldError:
          verdict.cause === "not_directory"
            ? "This is a file, not a folder."
            : verdict.cause === "no_workspace"
              ? `No workspace in this folder. Locate needs a folder that already holds ${verdict.listed?.slug ?? "it"}.`
              : "No folder at this path.",
      };
    case "denied":
      return { ...base, eyebrow: "", icon: "ban", verb: locate ? "Attach here" : "Create workspace", action: none, footer: "", fieldError: "Staple cannot read this folder." };
  }
}

/** "Tasks are numbered VIT-1, VIT-2, and so on". */
export function numberingLine(prefix: string): string {
  return `Tasks are numbered ${prefix}-1, ${prefix}-2, and so on`;
}

/** The task prefix's Details line: "VIT is free", or who holds the natural one. */
export function prefixLine(prefix: WorkspaceVerdict["prefix"]): string | null {
  if (!prefix) return null;
  if (prefix.allocated === prefix.natural) return `${prefix.allocated} is free`;
  return prefix.heldBy ? `${prefix.natural} belongs to ${prefix.heldBy}, so this one gets ${prefix.allocated}` : `${prefix.natural} is taken, so this one gets ${prefix.allocated}`;
}

/** "23 tasks · last change December 1". */
export function statsLine(stats: WorkspaceVerdict["stats"], now: Date = new Date()): string | null {
  if (!stats) return null;
  const tasks = `${stats.tasks.toLocaleString("en-US")} ${stats.tasks === 1 ? "task" : "tasks"}`;
  if (!stats.lastChange) return tasks;
  const when = new Date(stats.lastChange);
  if (Number.isNaN(when.getTime())) return tasks;
  const sameYear = when.getFullYear() === now.getFullYear();
  const date = when.toLocaleDateString("en-US", sameYear ? { month: "long", day: "numeric" } : { month: "long", day: "numeric", year: "numeric" });
  return `${tasks} · last change ${date}`;
}

/** What each file the add writes is for. */
export const WRITE_CAPTIONS: Record<"database" | "guide" | "gitignore" | "manifest", string> = {
  database: "Your tasks, in one file",
  guide: "How coding agents use this workspace",
  gitignore: "Keeps the database out of Git",
  manifest: "Its identity, so a clone finds it again",
};

/** The project folder a registered database path belongs to. */
export function folderOfDatabase(path: string): string {
  return path.replace(/\/(\.staple\/staple|\.tasks\/tasks)\.db$/, "");
}

/** The `.gitignore` line, switched off. */
export const GITIGNORE_OFF = "The database would be committed with your code";

/** A file the add writes, as the preview names it: relative to the folder when it is in it. */
export function writeLabel(path: string, folder: string | null, home?: string): string {
  if (folder && path.startsWith(`${folder}/`)) return path.slice(folder.length + 1);
  if (home && path.startsWith(`${home}/`)) return `~/${path.slice(home.length + 1)}`;
  return path;
}

