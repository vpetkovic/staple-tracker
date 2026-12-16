/**
 * THE VIEWS AS THE UNIFIED WORKFLOW NAMES THEM: three kinds of work, Tasks, Features and
 * Milestones, with Graph a way of looking at Tasks rather than a place of its own.
 *
 * Read only while the `unifiedWorkflow` experiment is on (`lib/unified-workflow.ts`). Every
 * function here takes that answer and, given `false`, returns exactly what the page drew before
 * the experiment: the labels are `VIEW_LABELS`, Graph is its own view, Plan is offered only where
 * planning is on. The view ids do not change either way (`tree`, `plan`, `milestones`, `graph`):
 * saved filters, sorts and every address key off them.
 */
import { VIEW_LABELS, isAllWorkspaces, type ViewName, type WorkspaceScope } from "./session";

/** The rail's Work zone while the experiment is on, top to bottom. */
export const WORK_VIEWS: readonly ViewName[] = ["tree", "plan", "milestones"];

/** The word for each view the experiment renames. Graph is a lens of Tasks, so it is named as one. */
const UNIFIED_LABELS: Partial<Record<ViewName, string>> = { plan: "Features" };

/** What a view is called: its rail word, the page name, the palette's "Go to". */
export function viewLabelFor(view: ViewName, unified: boolean): string {
  return (unified ? UNIFIED_LABELS[view] : undefined) ?? VIEW_LABELS[view];
}

/** The lens of Tasks a view is, while the experiment is on: the graph is Tasks › Graph. */
export function tasksLensOf(view: ViewName, unified: boolean): "graph" | null {
  return unified && view === "graph" ? "graph" : null;
}

/**
 * The page name and, for a lens, the lens's name after it: "Tasks" and "Graph" on the graph while
 * the experiment is on, else the view's own name alone.
 */
export function pageTitle(view: ViewName, unified: boolean): { name: string; lens: string | null } {
  if (tasksLensOf(view, unified) === "graph") return { name: VIEW_LABELS.tree, lens: VIEW_LABELS.graph };
  return { name: viewLabelFor(view, unified), lens: null };
}

/** The page's name as one string: "Tasks › Graph" on the graph while the experiment is on, else the view's name. */
export function pageName(view: ViewName, unified: boolean): string {
  const title = pageTitle(view, unified);
  return title.lens ? `${title.name} › ${title.lens}` : title.name;
}

/** The view whose rail row and phone tab is the place while `view` is on screen: Tasks for its Graph lens. */
export function navOwnerOf(view: ViewName, unified: boolean): ViewName {
  return tasksLensOf(view, unified) === "graph" ? "tree" : view;
}

/**
 * Is Features (the `plan` view) offered? Where planning is on, as Plan always was, and, while the
 * experiment is on, on All workspaces too: a feature is any workspace's, so the page for all of
 * them lists Features rather than hiding one of its three kinds of work.
 */
export function featuresOffered(scope: { planningEnabled: boolean | undefined; allWorkspaces: boolean }, unified: boolean): boolean {
  return scope.planningEnabled === true || (unified && scope.allWorkspaces);
}

// ---------------------------------------------------------------- the lens control

/** A lens of a page: its id in the address and its word on the control. */
export interface PageLens {
  id: string;
  label: string;
}

/** The lenses of Tasks, in order: List is the list (`tree`), Graph the graph. */
export const TASKS_LENSES: readonly PageLens[] = [
  { id: "list", label: "List" },
  { id: "graph", label: "Graph" },
];

/**
 * The lens control the shell draws beside the page name for this view, while the experiment is
 * on, or null: Tasks and its Graph show "List | Graph", named for the page ("Tasks views"). Every
 * other page draws its own (portalled into the lens slot), or none. Off, there is none anywhere.
 */
export function shellLensesFor(view: ViewName, unified: boolean): { label: string; lenses: readonly PageLens[]; active: string } | null {
  if (!unified || (view !== "tree" && view !== "graph")) return null;
  return { label: `${VIEW_LABELS.tree} views`, lenses: TASKS_LENSES, active: view === "graph" ? "graph" : "list" };
}

/**
 * The view whose filters a page shows: while the experiment is on, the Graph lens of Tasks shows
 * Tasks' own (they are the page's filters, not the lens's), so List and Graph keep one set. Off,
 * the graph keeps a set of its own, as it always did.
 */
export function filterScopeView(view: ViewName, unified: boolean): ViewName {
  return tasksLensOf(view, unified) === "graph" ? "tree" : view;
}

/** Is going from one view to the other only a change of Tasks' lens (List and Graph, experiment on)? */
export function isTasksLensSwitch(from: ViewName, to: ViewName, unified: boolean): boolean {
  return unified && from !== to && navOwnerOf(from, unified) === "tree" && navOwnerOf(to, unified) === "tree";
}

/** The view a lens of Tasks is: the graph for Graph, else the list. */
export function viewForTasksLens(lens: string): ViewName {
  return lens === "graph" ? "graph" : "tree";
}

/**
 * Can this page capture an idea (the create menu's New idea, the `I` key)? On All workspaces, yes,
 * and the capture asks which workspace; on one workspace, where its planning is on.
 */
export function ideasOffered(scope: Pick<WorkspaceScope, "mode" | "ws"> & { planningEnabled?: boolean }): boolean {
  return isAllWorkspaces(scope) || scope.planningEnabled === true;
}

// ---------------------------------------------------------------- the address

/** The search parameter that names a page's lens: `?view=tasks&lens=graph`. */
export const LENS_PARAM = "lens";

/**
 * Does the address ask for Tasks on its Graph lens (`?view=tasks&lens=graph`)? The answer is read
 * once with the address and only acted on while the experiment is on; with it off the address
 * opens Tasks, as it always did.
 */
export function asksForGraphLens(search: string): boolean {
  const params = new URLSearchParams(search);
  const view = params.get("view")?.toLowerCase();
  return (view === "tasks" || view === "tree") && params.get(LENS_PARAM)?.toLowerCase() === "graph";
}

// ---------------------------------------------------------------- old names

/**
 * The names the pages had before, so a person who still types them finds where the page went. The
 * `was` is the hint the palette shows on the right when the old name is what matched; Initiative
 * has none, because the page never says that word.
 */
export interface FormerName {
  words: string;
  was: string | null;
}

export const FORMER_NAMES: Partial<Record<ViewName, FormerName>> = {
  plan: { words: "plan", was: "Plan" },
  graph: { words: "graph", was: "Graph" },
  milestones: { words: "initiative initiatives", was: null },
};

/** The lenses of Features, in the order a feature lives, by the plan-lens ids the page already keys on. */
export const FEATURE_LENSES: ReadonlyArray<{ lens: "ideas" | "horizons" | "timeline"; label: string; former: FormerName | null }> = [
  { lens: "ideas", label: "Ideas", former: null },
  { lens: "horizons", label: "Roadmap", former: { words: "horizons horizon", was: "Horizons" } },
  { lens: "timeline", label: "Timeline", former: null },
];
