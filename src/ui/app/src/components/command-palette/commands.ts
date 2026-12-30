/**
 * What the cmd-K palette can do, as data — owned by U7 (STA-19).
 *
 * A command here is a plain object with a discriminated `action`, never a closure. That
 * is the whole design decision in this file: ranking, contextual ordering and recency
 * are the parts most likely to be subtly wrong, and keeping them as pure functions over
 * plain data means they can be tested without React, cmdk, a DOM or a fetch. The
 * component that consumes this (CommandPalette.tsx) is deliberately a switch statement.
 *
 * Imports are relative rather than "@/…" because there is no vitest config at the repo
 * root, so the app's `@` alias — which lives in src/ui/app/vite.config.ts — does not
 * exist at test time.
 */
import { createItemsFor } from "../../lib/create-items";
import type { CreateIssueRequest } from "../../lib/shell-events";
import { planActionItems, type OfferedPlanAction } from "../../detail/plain-actions";
import { HANDOFF_RISKS, handoffRiskOf, type HandoffRisk } from "../../lib/filters";
import { readPageAddress, type SavedFilter } from "../../lib/saved-filters";
import { UNLISTED_VIEWS, selectionTarget, viewLabel, viewUsesIssueFilters, type Selection, type ViewName } from "../../lib/session";
import { SEED_SETTINGS } from "../../lib/settings";
import { hasRecordPage, type RecordNoun } from "../../lib/record-page";
import { navGroups } from "../nav/nav-model";
import type { ProjectDialogRequest, WorkspaceDialogRequest } from "../../lib/shell-events";
import { FEATURE_LENSES, FORMER_NAMES, pageName, viewLabelFor, type FormerName } from "../../lib/unified-views";
import {
  type IssueRow,
  type IssueStatus,
  type ProjectRow,
  type StatusCategory,
  type StatusId,
  type WorkspaceRef,
} from "../../lib/types";

/**
 * The fallback vocabulary — the built-in seed, ids doubling as labels.
 *
 * A module constant rather than a call, because this file's whole discipline is
 * that `buildCommands` is a pure function over the data it is handed: reading a
 * live snapshot here would make its output depend on what some other test last
 * published. `SEED_SETTINGS` is frozen data, not a snapshot.
 *
 * Labels repeat the id, which is what this loop always said before a workspace
 * vocabulary existed. The CATEGORIES are the new part, and they are why the
 * gated suppression below still works before `/api/settings` has answered.
 */
const SEED_STATUSES: readonly { id: StatusId; label: string; category: StatusCategory }[] =
  SEED_SETTINGS.statuses.map((row) => ({ id: row.id, label: row.id, category: row.category }));

/** What running a command does. The React layer switches on `type`; nothing else does. */
export type CommandAction =
  /** `page`: a feature or a milestone, opened straight to its page (unified workflow). */
  | { type: "open"; workspace: string; ref: string; page?: { noun: RecordNoun; title: string } }
  | { type: "status"; status: IssueStatus }
  | { type: "release" }
  | { type: "relate" }
  /** Opens the agent-name page; the typed text becomes the checkout actor. */
  | { type: "page"; page: PalettePage }
  /** Go to a view; `lens` opens Features (the `plan` view) on that lens (unified workflow). */
  | { type: "view"; view: ViewName; lens?: "ideas" | "horizons" | "timeline" }
  /** The year in review, the Wrapped lens of Analytics: at `year`, or the newest one. */
  | { type: "wrapped"; year?: number }
  | { type: "workspace"; ws: string }
  | { type: "assignee"; assignee: string }
  /**
   * Set one `lib/filters.ts` dimension to one selection — W5 (STA-117).
   *
   * GENERIC ON PURPOSE, and it would have been half the code to write
   * `{ type: "handoff"; risk }`. `dimension` + `values` is exactly the shape
   * `withDimension` already takes, so the React layer's case is a one-line call rather
   * than a translation, and the next dimension that wants a palette entry adds a command
   * and no action type. An action union that grows a member per feature is how a switch
   * statement becomes the thing you have to remember to update.
   *
   * It SETS rather than toggles. "Show me the handoff risks" is an absolute request; a
   * command that silently un-filtered on second use would be a command you cannot repeat.
   */
  | { type: "dimension"; dimension: string; values: readonly string[] }
  /**
   * Open the workspace vocabulary editor — O7b (STA-141).
   *
   * A `settings` action rather than a `page`, because a palette PAGE is a free-text
   * prompt the palette itself submits (`checkout`, `assignee`), and this opens a dialog
   * that outlives the palette. The React layer dispatches the same `lib/shell-events`
   * verb the header's gear does, so there is one way in with two triggers rather than
   * two ways in.
   */
  | { type: "settings"; section?: string }
  /** This computer's Staple: ask the registry now, read what is new, or open the update where it is. */
  | { type: "update"; what: "check" | "whats-new" | "open" }
  /** A plan write (`/api/plan/<verb>`), one of the actions a plan record's lifecycle state offers. */
  | { type: "plan"; verb: string; body: Record<string, unknown> }
  /** Open a saved filter: go to the view its address names, with its filters and search. */
  | { type: "savedFilter"; name: string; address: string }
  /** Add, find or locate a workspace: the dialog the switcher's "Add workspace…" opens. */
  | { type: "workspaceDialog"; request: WorkspaceDialogRequest }
  /** On a page for one workspace: go through the All workspaces door (a link, or its popover). */
  | { type: "allWorkspaces" }
  /** Make or edit a project: the dialog the rail's `+` and a project's gear open (unified workflow: the rail has neither). */
  | { type: "projectDialog"; request: ProjectDialogRequest }
  /** Create something: the create menu's items (unified workflow), through the create mount. */
  | { type: "create"; request: CreateIssueRequest };

/**
 * The palette's sub-pages. `checkout`, `assignee`, `save-filter` and `rename-filter-to` are
 * free-text prompts the palette submits on Enter; `rename-filter` and `delete-filter` list the
 * saved filters to choose one from (`pickSavedFilters`).
 */
export type PalettePage = "checkout" | "assignee" | "save-filter" | "rename-filter" | "rename-filter-to" | "delete-filter";

/** The pages whose typed text is their argument: Enter submits it. */
export const TEXT_PAGES: ReadonlySet<PalettePage> = new Set(["checkout", "assignee", "save-filter", "rename-filter-to"]);

export type CommandGroup = "issue" | "actions" | "view" | "filter" | "workspace";

export interface PaletteCommand {
  /** Stable across renders and across sessions — recency is keyed on it. */
  id: string;
  group: CommandGroup;
  label: string;
  /** Secondary text on the right. Never the only place information lives. */
  hint?: string;
  /** Extra words the fuzzy matcher should consider. Not rendered. */
  keywords: string;
  /**
   * The name the place had before (unified workflow: Plan, Graph, Horizons, Initiative). Matched
   * like the keywords; when it is what the query found, the hint says so ("was Plan").
   */
  former?: FormerName;
  action: CommandAction;
}

// ---------- fuzzy matching ----------

const WORD_BREAK = /[\s\-_/.:]/;

/**
 * Subsequence match with a score, or null when the query is not a subsequence at all.
 *
 * Null rather than a large negative number on purpose: a palette that ranks
 * non-matches last still *shows* them, and a list of seven irrelevant issues under a
 * three-letter query is how a palette stops being trusted.
 *
 * Scoring favours, in order: a whole-string hit, a prefix, consecutive runs, and
 * characters that start a word — which is what makes "btn" find "the export button"
 * and "s13" find "STA-13".
 */
export function fuzzyScore(query: string, text: string): number | null {
  if (query === "") return 0;
  const q = query.toLowerCase();
  const t = text.toLowerCase();

  if (t === q) return 1000;
  if (t.startsWith(q)) return 800 - (t.length - q.length);

  const contiguous = t.indexOf(q);
  if (contiguous >= 0) {
    // A hit at a word boundary reads as intentional; one mid-word is a coincidence.
    const boundary = contiguous === 0 || WORD_BREAK.test(t[contiguous - 1] ?? "");
    return (boundary ? 600 : 400) - contiguous;
  }

  let score = 0;
  let ti = 0;
  let run = 0;
  for (const char of q) {
    // Where the scan starts matters: a hit exactly here continues the previous run.
    // (`ti` is advanced by the scan itself, so it cannot be used for that comparison.)
    const from = ti;
    let found = -1;
    while (ti < t.length) {
      if (t[ti] === char) {
        found = ti;
        break;
      }
      ti += 1;
    }
    if (found < 0) return null;
    const atWordStart = found === 0 || WORD_BREAK.test(t[found - 1] ?? "");
    run = run > 0 && found === from ? run + 1 : 1;
    score += 10 + run * 4 + (atWordStart ? 12 : 0);
    ti = found + 1;
  }
  // Shorter haystacks win ties: "STA-1" should beat "STA-100" for the query "sta1".
  return score - Math.floor(t.length / 8);
}

// ---------- jump-to-issue ----------

export interface RankedIssue {
  row: IssueRow;
  score: number;
}

/**
 * Rank issues for the jump list.
 *
 * The identifier is weighted far above the title because an identifier is what you
 * reach for when you already know which issue you want, and a title match on the way to
 * a known identifier is noise. An empty query falls back to the natural order the server
 * returned, which is already the useful one.
 */
export function rankIssues(rows: readonly IssueRow[], query: string, limit = 12): RankedIssue[] {
  const trimmed = query.trim();
  if (trimmed === "") return rows.slice(0, limit).map((row) => ({ row, score: 0 }));

  const ranked: RankedIssue[] = [];
  for (const row of rows) {
    const byId = fuzzyScore(trimmed, row.issue.identifier);
    const byTitle = fuzzyScore(trimmed, row.issue.title);
    if (byId === null && byTitle === null) continue;
    ranked.push({ row, score: Math.max((byId ?? 0) * 2, byTitle ?? 0) });
  }
  ranked.sort((a, b) => b.score - a.score || a.row.issue.identifier.localeCompare(b.row.issue.identifier));
  return ranked.slice(0, limit);
}

export function issueCommand(row: IssueRow, showWorkspace: boolean, unified = false): PaletteCommand {
  const { issue } = row;
  // A palette result goes straight to a feature's or a milestone's page (DESIGN-SPEC §3).
  const page = unified && hasRecordPage(issue.kind);
  return {
    id: `open:${row.workspace}:${issue.identifier}`,
    group: "issue",
    label: `${issue.identifier} ${issue.title}`,
    hint: showWorkspace ? `${row.workspace} · ${issue.status}` : issue.status,
    keywords: `${issue.identifier} ${issue.title} ${issue.status} ${issue.assignee ?? ""}`,
    action: page ? { type: "open", workspace: row.workspace, ref: issue.identifier, page: { noun: issue.kind === "milestone" ? "Milestones" : "Features", title: issue.title } } : { type: "open", workspace: row.workspace, ref: issue.identifier },
  };
}

// ---------- everything that is not an issue ----------

export interface PaletteContext {
  planningEnabled?: boolean;
  /**
   * The unified workflow is on (`lib/unified-workflow.ts`): "Go to" lists Tasks, Features and
   * Milestones with their lenses, the old names find them, and projects are made and edited from
   * here. Absent is off, and every command is exactly what it was.
   */
  unified?: boolean;
  coordination?: boolean;
  /** The tracked projects in scope, for "Project settings: …" while the unified workflow is on. */
  projects?: readonly ProjectRow[];
  /** Views behind a Labs experiment that is off everywhere in scope: no "Go to" for them (`lib/labs.ts`). */
  hiddenViews?: ReadonlySet<ViewName>;
  /** The issue every action command acts on. Null means the actions group is empty. */
  selection: Selection | null;
  /** Status of the selected issue, when known — used to hide a no-op transition. */
  selectionStatus?: IssueStatus | null;
  /**
   * The workspace's CONFIGURED status ids and labels, in configured order — O7b (STA-141).
   *
   * Optional, defaulting to the built-in seven, and that default is what keeps every
   * existing test in this file passing unchanged. It is passed IN rather than read from
   * `lib/settings.ts` here for the reason stated in this file's header: these are pure
   * functions over plain data, tested with no fetch and no module state, and a
   * `buildCommands` that consulted a live snapshot would be a `buildCommands` whose
   * output depends on what some other test happened to publish.
   */
  statuses?: readonly { id: StatusId; label: string; category?: StatusCategory }[];
  /**
   * The selection's plan record, when it is one: its title and the actions its lifecycle state
   * offers (the payload's `actions`, from the core table). An unpromoted idea is not tracker
   * work, so it gets those actions and nothing else; a promoted one is an epic with them added.
   */
  planRecord?: { id: string; title: string; promoted: boolean; actions: readonly OfferedPlanAction[] } | null;
  view: ViewName;
  ws: string;
  assignee: string;
  workspaces: readonly WorkspaceRef[];
  hub: boolean;
  /**
   * The rows the palette already has in hand, used ONLY to count what a filter command
   * would select — W5 (STA-117).
   *
   * Optional, and the commands exist without it. A filter command with no count is still
   * a working command; a palette that hides it because no rows have loaded yet is a
   * palette that flickers. What the count buys is the answer BEFORE the click: an
   * orchestrator reading "Handoff risks · no worklog — none" has been told what they came
   * to find out and can close the palette, which is the §1c question answered in one
   * keystroke rather than two.
   */
  rows?: readonly IssueRow[];
  /**
   * The workspace's saved filters (`filters.saved`), or null when the page is on no one
   * workspace (All workspaces in a hub) and there is no workspace to hold them. Absent is
   * null: the commands exist only where a list was handed over.
   */
  savedFilters?: readonly SavedFilter[] | null;
  /**
   * The listed workspaces that need attention (not where the list says on this computer): one
   * "Locate …" each, and the count on "Manage workspaces". Absent is none.
   */
  needsAttention?: readonly { slug: string }[];
  /** The year the year-end cue is about, while it shows (`lib/wrapped-promo.ts`). */
  wrappedYear?: number;
}

/**
 * The two handoff-risk commands of STA-108 §3F — W5 (STA-117).
 *
 * ONE ENTRY PER RISK, not a single "handoff risks" command selecting both. The two are
 * different findings with different responses — a stale worklog means ask the agent to
 * checkpoint, a missing one means the work may not be recoverable at all — and §3F's own
 * mock lists them separately with separate counts. Selecting both is still one click away
 * through the chip's menu, which is the registry doing its job.
 *
 * The labels lead with "Handoff risk" rather than with "Worklog" so that both sort
 * together under a query for the concept, and the `keywords` carry the words somebody
 * would actually reach for — "stuck", "abandoned", "orphan" — none of which appear in any
 * label. That is what `keywords` is for: it is not rendered, so it costs nothing on the
 * row and buys the command a chance of being found by a person who does not know its name.
 *
 * A RECORD keyed by `HandoffRisk`, iterated in `HANDOFF_RISKS`' order. The value set
 * belongs to lib/filters.ts and is not re-listed here; a third risk added there stops this
 * file compiling until it has been given words, which is the failure anyone would want.
 */
const HANDOFF_COPY: Record<HandoffRisk, { label: string; keywords: string }> = {
  stale: {
    label: "Tasks whose progress notes are out of date",
    keywords: "handoff risk stale worklog behind checkpoint silent stuck resume takeover",
  },
  none: {
    label: "Tasks being worked on with no progress notes",
    keywords: "handoff risk no missing worklog never checkpointed undocumented abandoned orphan",
  },
};

/** `12 issues`, `1 issue`, or the answer itself when there are none. */
function issueCount(count: number): string {
  if (count === 0) return "none";
  return `${count} issue${count === 1 ? "" : "s"}`;
}

/**
 * Every non-issue command, in natural order. Ordering for display is a separate
 * concern — see `orderCommands`.
 */
/**
 * Every view in the navigation's order: the rail's zones, top to bottom (`navGroups`). A view with
 * no row of its own keeps its command after the workspace's pages: Graph while it is a lens of Tasks
 * (the unified workflow), after the work, and Estimates, a lens of Analytics (`UNLISTED_VIEWS`).
 */
function goToOrder(unified: boolean): readonly ViewName[] {
  return navGroups(unified).flatMap((group) => [
    ...group.items.map((entry) => entry.view),
    ...(group.id === "work" && unified ? (["graph"] as const) : []),
    ...(group.id === "agents" ? UNLISTED_VIEWS : []),
  ]);
}

/** Words the pages were once called, so muscle memory still finds them in the palette. */
const FORMER_VIEW_NAMES: Partial<Record<ViewName, string>> = {
  attention: "attention",
  calibration: "estimate accuracy calibration",
  budget: "budget limits",
};

/**
 * Where a palette write on the open issue goes: the issue the selection was pinned to, not
 * the number it was opened by — a renumber in between would otherwise aim it at another
 * issue (`selectionTarget`).
 */
export function writeTarget(selected: Selection & { actor?: string }): { ws: string; ref: string; actor?: string } {
  return { ws: selected.workspace, ref: selectionTarget(selected), ...(selected.actor ? { actor: selected.actor } : {}) };
}

export function buildCommands(context: PaletteContext): PaletteCommand[] {
  const commands: PaletteCommand[] = [];
  if (context.unified && context.coordination) commands.push({
    id: "relate", group: "actions", label: "Relate", keywords: "link ticket dependency contract checkpoint blocks", action: { type: "relate" },
  });

  const record = context.planningEnabled === true && context.selection ? (context.planRecord ?? null) : null;
  if (record) {
    // The record's one-click actions, as the drawer's buttons are; one held back is not offered.
    for (const item of planActionItems(context.selection!.workspace, record)) {
      if (item.call?.route !== "plan") continue;
      commands.push({
        id: `plan:${item.id}`,
        group: "actions",
        label: item.label,
        // An idea has no number to show, and its id is not one: its title is how a person knows it.
        hint: record.promoted ? context.selection!.ref : record.title,
        keywords: `plan idea ${item.id} ${item.label} ${record.title}`,
        action: { type: "plan", verb: item.call.verb, body: item.call.body },
      });
    }
  }

  if (context.selection && !(record && !record.promoted)) {
    const ref = context.selection.ref;
    /*
     * The CONFIGURED statuses, not a frozen list — O7b (STA-141). A workspace that
     * added `awaiting_qa` gets a "Set status → Awaiting QA" command with no change here,
     * and one that removed `blocked` stops offering a transition the store would refuse.
     *
     * The LABEL is what the row shows and the ID is what the action carries: renaming a
     * status has to change the words in the palette without changing the write. The
     * fallback repeats the id in both, which is exactly what this loop said before — it
     * carries the seed's CATEGORIES too, which is what lets the gated suppression below
     * work before `/api/settings` has answered.
     */
    const statuses = context.statuses ?? SEED_STATUSES;
    for (const status of statuses) {
      // The status it already has is not a command, it is a no-op that would occupy a
      // row and, if run, spend a round trip to be told nothing changed.
      if (context.selectionStatus === status.id) continue;
      /**
       * A GATED STATUS IS NOT A STATUS YOU SET — Q2 (STA-144), closing the follow-up
       * Q1 left here, re-keyed onto the CATEGORY by the O7 merge.
       *
       * `store.updateIssue` REFUSES every transition into or out of the `gated`
       * category, so these entries are commands that could only ever fail. The way in
       * is `gate`, which takes the one thing a status cannot carry: WHO must approve. A
       * parked issue with no named owner is a queue with nobody to drain it, which is
       * why the store makes the owner mandatory and why this loop cannot produce the
       * status.
       *
       * Keyed on the category rather than on `awaiting_approval`, so a workspace that
       * renamed the row, or added a gated status of its own, does not get an offer the
       * store will refuse. A caller that hands over statuses WITHOUT categories (the
       * pure-data test fixtures) simply gets no suppression, which is correct — it has
       * not told us any of them are gated.
       *
       * Suppressed rather than replaced with a gate command. A gate needs an owner, and
       * this palette has no way to ask for one — `checkout` already routes to a `page`
       * for exactly that reason, and adding a second page to a ticket whose scope is
       * "remove the option the store refuses" would be scope this ticket did not buy.
       * The detail panel's "Request approval" is the affordance, and it can ask.
       */
      if (status.category === "gated") continue;
      commands.push({
        id: `status:${status.id}`,
        group: "actions",
        label: `Set status → ${status.label}`,
        hint: ref,
        keywords: `status ${status.id} ${status.label} move ${ref}`,
        action: { type: "status", status: status.id as IssueStatus },
      });
    }
    commands.push({
      id: "checkout",
      group: "actions",
      // The drawer's words for the same act (detail/plain-actions.ts).
      label: "Start working on it as…",
      hint: ref,
      keywords: `checkout claim start agent assign ${ref}`,
      action: { type: "page", page: "checkout" },
    });
    commands.push({
      id: "release",
      group: "actions",
      label: "Stop working on it",
      hint: ref,
      keywords: `release unclaim give back ${ref}`,
      action: { type: "release" },
    });
  }

  if (context.unified === true) {
    pushUnifiedViews(commands, context);
  } else
  // In the navigation's order (the rail top to bottom), so the palette lists the views where
  // the reader already finds them.
  for (const view of goToOrder(false)) {
    if (view === context.view || context.hiddenViews?.has(view)) continue;
    // Workspaces is "Manage workspaces", in the Workspaces group below.
    if (view === "workspaces") continue;
    // The label is the rail's word for the view ("Tasks"); the internal value stays in
    // the keywords so a reader who still types "tree" finds it.
    commands.push({
      id: `view:${view}`,
      group: "view",
      label: `Go to ${viewLabel(view)}`,
      // The names these pages used to have still find them.
      keywords: `view switch ${view} ${viewLabel(view)} ${FORMER_VIEW_NAMES[view] ?? ""}`,
      action: { type: "view", view },
    });
  }

  // A lens of Analytics with no view of its own, so the loops above do not list it.
  if (!context.hiddenViews?.has("analytics")) {
    commands.push({ id: "wrapped", group: "view", label: "Go to Wrapped", hint: "year in review", keywords: "view switch wrapped year in review recap annual analytics summary poster", action: { type: "wrapped" } });
    // While the year-end cue shows (lib/wrapped-promo.ts), its year by name: in January that is not the newest one.
    const year = context.wrappedYear;
    if (year) commands.push({ id: "wrapped-year", group: "view", label: `Open ${year} Wrapped`, hint: "year in review", keywords: `view switch wrapped year in review recap annual ${year}`, action: { type: "wrapped", year } });
  }

  /*
   * The issue filters, only where they filter something: the Estimates report is not an issue
   * list, and the header hides the same controls there (`viewUsesIssueFilters`).
   */
  if (viewUsesIssueFilters(context.view)) pushIssueFilters(commands, context);
  pushSavedFilters(commands, context);

  /*
   * The workspace vocabulary editor — O7b (STA-141). In the `view` group rather than in
   * `filter`, because it does not narrow what you are looking at: it changes what the
   * workspace IS. Always offered, and it needs no selection.
   */
  commands.push({
    id: "settings",
    group: "view",
    label: "Settings",
    hint: "this computer and every workspace",
    keywords:
      "settings preferences workspace statuses kinds vocabulary configure reorder rename category customise cloud usage budget machine",
    action: { type: "settings" },
  });
  /*
   * The sections people come looking for by name, straight to the section — from any page,
   * All workspaces included, since Settings is global.
   */
  for (const [section, label, keywords] of [
    ["telemetry", "Settings: Usage", "usage budget telemetry claude codex plan limits tracking"],
    ["updates", "Settings: Updates", "update version channel nightly skills history roll back"],
    ["computers", "Settings: Your computers", "update policy other computers devices machines versions"],
    ["cloud", "Settings: Sync overview", "cloud sync hub connect devices backup account"],
    ["statuses", "Settings: Statuses", "statuses status vocabulary workflow states"],
    ["labs", "Settings: Labs", "labs experiments experimental try beta preview features"],
  ] as const) {
    commands.push({
      id: `settings:${section}`,
      group: "view",
      label,
      keywords: `settings ${keywords}`,
      action: { type: "settings", section },
    });
  }

  commands.push({
    id: "settings:navigation",
    group: "view",
    label: "Customize navigation",
    hint: "order the pages",
    keywords: "settings navigation customise reorder order pages menu rail sidebar tabs more move",
    action: { type: "settings", section: "navigation" },
  });

  for (const [what, label, keywords] of [
    ["check", "Check for updates", "update version release newer registry upgrade"],
    ["whats-new", "What's new", "release notes changelog highlights version update"],
    ["open", "Update Staple…", "upgrade install version release restart"],
  ] as const) {
    commands.push({ id: `update:${what}`, group: "view", label, keywords, action: { type: "update", what } });
  }

  pushWorkspaceCommands(commands, context);
  if (context.unified === true) pushProjectCommands(commands, context);
  if (context.unified === true) pushCreateCommands(commands, context);

  return commands;
}

/**
 * "Go to" while the unified workflow is on: the rail's places in its order, the lenses after the
 * work they are of ("Tasks › Graph", "Features › Roadmap"). The old names find their new place: "plan" finds Features, "graph" the
 * Graph lens, "horizons" Features › Roadmap, "initiative" Milestones (`FORMER_NAMES`).
 */
function pushUnifiedViews(commands: PaletteCommand[], context: PaletteContext): void {
  for (const view of goToOrder(true)) {
    const skip = view === context.view || context.hiddenViews?.has(view) || view === "workspaces";
    if (!skip) {
      const label = view === "graph" ? `${viewLabelFor("tree", true)} › ${viewLabelFor("graph", true)}` : viewLabelFor(view, true);
      const former = FORMER_NAMES[view];
      commands.push({
        id: `view:${view}`,
        group: "view",
        label: `Go to ${label}`,
        keywords: `view switch ${view} ${label} lens ${FORMER_VIEW_NAMES[view] ?? ""} ${former?.words ?? ""}${view === "milestones" ? " horizon" : ""}`,
        ...(former ? { former } : {}),
        action: { type: "view", view },
      });
    }
    // The lenses of Features follow Tasks › Graph, listed on Features too: a lens is elsewhere on the same page.
    if (view === "graph" && !context.hiddenViews?.has("plan")) pushFeatureLenses(commands);
  }
}

/** "Features › Ideas", "› Roadmap", "› Timeline", by the plan-lens ids the Features page keys on. */
function pushFeatureLenses(commands: PaletteCommand[]): void {
  for (const lens of FEATURE_LENSES) {
    commands.push({
      id: `view:plan:${lens.lens}`,
      group: "view",
      label: `Go to ${viewLabelFor("plan", true)} › ${lens.label}`,
      keywords: `view switch plan features lens ${lens.lens} ${lens.label} ${lens.former?.words ?? ""}`,
      ...(lens.former ? { former: lens.former } : {}),
      action: { type: "view", view: "plan", lens: lens.lens },
    });
  }
}

/**
 * The create menu's items, while the unified workflow is on, so "new epic" or "idea" finds them
 * here too. None on a page with no workspace to put anything in; New idea only where the page can
 * capture one (as the menu offers it).
 */
function pushCreateCommands(commands: PaletteCommand[], context: PaletteContext): void {
  if (context.hub && context.workspaces.length === 0) return;
  const ideas = (context.hub && context.ws === "") || context.planningEnabled === true;
  for (const item of createItemsFor({ ideas })) {
    commands.push({
      id: `create:${item.id}`,
      group: "actions",
      label: `${item.label}…`,
      ...(item.key ? { hint: item.key } : {}),
      keywords: `create new add ${item.id} ${item.hint}${item.id === "milestone" ? " horizon" : ""}`,
      action: { type: "create", request: item.request },
    });
  }
}

/**
 * Projects, while the unified workflow is on: the rail no longer lists them (they are a filter of
 * Tasks), so making one and opening one's settings are commands. A project is named with its
 * workspace when the list spans several.
 */
function pushProjectCommands(commands: PaletteCommand[], context: PaletteContext): void {
  const workspace = context.hub ? context.ws || undefined : context.workspaces[0]?.slug;
  commands.push({
    id: "project:new",
    group: "actions",
    label: "New project…",
    keywords: "project new create add folder group tasks",
    action: { type: "projectDialog", request: { mode: "create", workspace } },
  });
  const rows = context.projects ?? [];
  const spans = new Set(rows.map((row) => row.workspace)).size > 1;
  for (const row of rows) {
    commands.push({
      id: `project:edit:${row.workspace}:${row.project.id}`,
      group: "actions",
      label: `Project settings: ${row.project.name}`,
      ...(spans ? { hint: row.workspace } : {}),
      keywords: `project settings edit rename ${row.project.name} ${row.project.slug} ${row.workspace}`,
      action: { type: "projectDialog", request: { mode: "edit", row } },
    });
  }
}

/**
 * The Workspaces group: the verbs the switcher's footer and the Workspaces page offer, one
 * "Locate …" per listed workspace that is not where the list says, and the switch to each
 * workspace. A page opened for one workspace has none of them, only the door to the rest.
 */
function pushWorkspaceCommands(commands: PaletteCommand[], context: PaletteContext): void {
  if (!context.hub) {
    commands.push({
      id: "workspaces:door",
      group: "workspace",
      label: "Open All workspaces",
      keywords: "workspace all every switch other workspaces",
      action: { type: "allWorkspaces" },
    });
    return;
  }
  const attention = context.needsAttention ?? [];
  commands.push(
    {
      id: "workspaces:add",
      group: "workspace",
      label: "Add workspace…",
      keywords: "workspace add new create init folder project register",
      action: { type: "workspaceDialog", request: { mode: "folder" } },
    },
    {
      id: "workspaces:find",
      group: "workspace",
      label: "Find workspaces in a folder…",
      keywords: "workspace find discover search scan folder",
      action: { type: "workspaceDialog", request: { mode: "find" } },
    },
    {
      id: "workspaces:global",
      group: "workspace",
      label: "Create a workspace without a folder…",
      keywords: "workspace create new global no folder personal list",
      action: { type: "workspaceDialog", request: { mode: "global" } },
    },
  );
  if (context.view !== "workspaces") {
    commands.push({
      id: "view:workspaces",
      group: "workspace",
      label: "Manage workspaces",
      ...(attention.length > 0 ? { hint: `${attention.length} ${attention.length === 1 ? "needs" : "need"} attention` } : {}),
      keywords: "workspace manage list remove locate missing go to workspaces view this computer",
      action: { type: "view", view: "workspaces" },
    });
  }
  for (const row of attention) {
    commands.push({
      id: `workspaces:locate:${row.slug}`,
      group: "workspace",
      label: `Locate ${row.slug}…`,
      keywords: `workspace locate find moved missing folder ${row.slug}`,
      action: { type: "workspaceDialog", request: { mode: "locate", slug: row.slug } },
    });
  }
  if (context.ws !== "") {
    commands.push({
      id: "ws:all",
      group: "workspace",
      label: "Switch to All workspaces",
      keywords: "workspace all every hub",
      action: { type: "workspace", ws: "" },
    });
  }
  for (const workspace of context.workspaces) {
    if (workspace.slug === context.ws) continue;
    commands.push({
      id: `ws:${workspace.slug}`,
      group: "workspace",
      label: `Switch to ${workspace.slug}`,
      hint: workspace.prefix,
      keywords: `workspace ${workspace.slug} ${workspace.prefix}`,
      action: { type: "workspace", ws: workspace.slug },
    });
  }
}

// ---------- ordering ----------

/** How many command ids the palette remembers. Small: a long MRU stops being an MRU. */
export const RECENTS_LIMIT = 8;

export function rememberCommand(recents: readonly string[], id: string): string[] {
  return [id, ...recents.filter((r) => r !== id)].slice(0, RECENTS_LIMIT);
}

/**
 * Contextual first, then recent, then natural.
 *
 * "Contextual" means: acts on the issue that is open right now. If you have an issue on
 * screen, the reason you hit cmd-K is almost always to do something to it, and that
 * should not be outranked by the view switch you happened to use ten minutes ago.
 * Stable within each tier, so the natural order still shows through.
 */
export function orderCommands(
  commands: readonly PaletteCommand[],
  recents: readonly string[],
  hasSelection: boolean,
): PaletteCommand[] {
  const tier = (command: PaletteCommand): number => {
    if (hasSelection && command.group === "actions") return 0;
    if (recents.includes(command.id)) return 1;
    return 2;
  };
  return [...commands]
    .map((command, index) => ({ command, index }))
    .sort((a, b) => {
      const byTier = tier(a.command) - tier(b.command);
      if (byTier !== 0) return byTier;
      if (tier(a.command) === 1) {
        // Within the recent tier, most-recently-used first.
        return recents.indexOf(a.command.id) - recents.indexOf(b.command.id);
      }
      return a.index - b.index;
    })
    .map(({ command }) => command);
}

/** Filter the non-issue commands by the query, keeping `orderCommands`' order. */
export function filterCommands(commands: readonly PaletteCommand[], query: string): PaletteCommand[] {
  const trimmed = query.trim();
  if (trimmed === "") return [...commands];
  const scored: { command: PaletteCommand; score: number; index: number }[] = [];
  commands.forEach((command, index) => {
    const byLabel = fuzzyScore(trimmed, command.label);
    const byKeywords = fuzzyScore(trimmed, command.keywords);
    const byFormer = command.former ? fuzzyScore(trimmed, command.former.words) : null;
    if (byLabel === null && byKeywords === null && byFormer === null) return;
    // Found by the name the place used to have, and not by its own: the hint says so, once ("was Plan").
    const foundByFormer = byFormer !== null && byLabel === null && command.former?.was;
    scored.push({ command: foundByFormer ? { ...command, hint: `was ${command.former!.was}` } : command, score: Math.max(byLabel ?? 0, byKeywords ?? 0, byFormer ?? 0), index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map(({ command }) => command);
}

/**
 * The palette's two lists of commands for a query: the Workspaces group and the rest, and
 * which leads. The group leads when its best match is the palette's best match ("docs" puts
 * "Switch to docs-site" first, so Enter switches); with no query the rest lead, as before.
 * Within the group, commands that match about as well keep the group's own order (the verbs,
 * Manage, Locate, then the switches): "works" lists Add workspace… first rather than whichever
 * switch's keywords score a hair higher.
 */
export function paletteGroups(
  commands: readonly PaletteCommand[],
  query: string,
): { others: PaletteCommand[]; workspaces: PaletteCommand[]; workspacesFirst: boolean } {
  const ranked = filterCommands(commands, query);
  const others = ranked.filter((command) => command.group !== "workspace");
  let workspaces = ranked.filter((command) => command.group === "workspace");
  const trimmed = query.trim();
  if (trimmed !== "") {
    const index = new Map(commands.map((command, at) => [command.id, at]));
    const band = (command: PaletteCommand) =>
      Math.floor(Math.max(fuzzyScore(trimmed, command.label) ?? 0, fuzzyScore(trimmed, command.keywords) ?? 0) / 100);
    workspaces = [...workspaces].sort((a, b) => band(b) - band(a) || index.get(a.id)! - index.get(b.id)!);
  }
  return { others, workspaces, workspacesFirst: trimmed !== "" && ranked[0]?.group === "workspace" };
}

/** The assignee and handoff-risk filter commands. */
function pushIssueFilters(commands: PaletteCommand[], context: PaletteContext): void {
  commands.push({
    id: "filter:assignee",
    group: "filter",
    label: "Filter by assignee…",
    hint: context.assignee || undefined,
    keywords: "filter assignee who owner mine",
    action: { type: "page", page: "assignee" },
  });
  if (context.assignee !== "") {
    commands.push({
      id: "filter:assignee:clear",
      group: "filter",
      label: "Clear the assignee filter",
      hint: context.assignee,
      keywords: "clear reset assignee filter all",
      action: { type: "assignee", assignee: "" },
    });
  }

  // Handoff risk — the whole of W5's palette surface. Always offered, including when the
  // count is zero: "nothing is at risk" is the answer the orchestrator came for, and a
  // command that disappears when the board is healthy is a command nobody ever learns.
  for (const risk of HANDOFF_RISKS) {
    const copy = HANDOFF_COPY[risk];
    const rows = context.rows;
    commands.push({
      id: `filter:handoff:${risk}`,
      group: "filter",
      label: copy.label,
      hint: rows ? issueCount(rows.filter((row) => handoffRiskOf(row) === risk).length) : undefined,
      keywords: copy.keywords,
      action: { type: "dimension", dimension: "handoff", values: [risk] },
    });
  }
}

/**
 * The saved filters: one entry per filter that opens it, then saving the page as one and
 * renaming or deleting one. Save is offered only where the view is filtered (the address of a
 * report is not a filter); opening, renaming and deleting are offered from every view.
 * An entry whose address this build cannot read (a view it does not have) gets no open
 * command, but can still be renamed or deleted.
 */
function pushSavedFilters(commands: PaletteCommand[], context: PaletteContext): void {
  const list = context.savedFilters;
  if (!list) return;
  for (const saved of list) {
    const target = readPageAddress(saved.address);
    if (!target) continue;
    commands.push({
      id: `saved:open:${saved.name.toLowerCase()}`,
      group: "filter",
      label: `Saved filter: ${saved.name}`,
      hint: savedViewHint(target.view, context.unified === true),
      keywords: `saved filter named view open ${saved.name}`,
      action: { type: "savedFilter", name: saved.name, address: saved.address },
    });
  }
  if (viewUsesIssueFilters(context.view)) {
    commands.push({
      id: "saved:save",
      group: "filter",
      label: "Save current filter as…",
      hint: savedViewHint(context.view, context.unified === true),
      keywords: "save filter name view bookmark remember search",
      action: { type: "page", page: "save-filter" },
    });
  }
  if (list.length > 0) {
    commands.push({
      id: "saved:rename",
      group: "filter",
      label: "Rename a saved filter…",
      keywords: "rename saved filter name",
      action: { type: "page", page: "rename-filter" },
    });
    commands.push({
      id: "saved:delete",
      group: "filter",
      label: "Delete a saved filter…",
      keywords: "delete remove forget saved filter",
      action: { type: "page", page: "delete-filter" },
    });
  }
}

/** The page a saved filter opens, by its name: "Tasks › Graph" for the graph while the unified workflow is on. */
function savedViewHint(view: ViewName, unified: boolean): string {
  return unified ? pageName(view, true) : viewLabel(view);
}

/** The saved filters a pick page lists for the typed text, best match first; all of them for none. */
export function pickSavedFilters(list: readonly SavedFilter[], query: string): SavedFilter[] {
  const trimmed = query.trim();
  if (trimmed === "") return [...list];
  return list
    .map((saved, index) => ({ saved, index, score: fuzzyScore(trimmed, saved.name) }))
    .filter((entry): entry is { saved: SavedFilter; index: number; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.saved);
}
