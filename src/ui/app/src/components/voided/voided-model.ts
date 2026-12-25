/** What the Voided section lists: tickets from `/api/issues?voided=1` and plan records from `/api/plan?voided=1`, one shape. */
import type { AllWorkspacesPlanData, PlanData } from "@/lib/plan-types";
import type { Issue, IssueRow } from "@/lib/types";

export interface VoidedEntry {
  id: string;
  workspace: string;
  /** The number it opens by: its ticket number, or its idea number. */
  ref: string;
  title: string;
  voided: NonNullable<Issue["voided"]>;
  /** The number of the record whose void took it along; null on its own void, or when that one is not listed here. */
  with: string | null;
}

export function voidedTickets(rows: readonly IssueRow[]): VoidedEntry[] {
  return inOrder(rows.flatMap(({ workspace, issue }) => (issue.voided ? [{ id: issue.id, workspace, ref: issue.identifier, title: issue.title, voided: issue.voided }] : [])));
}

export function voidedIdeas(plans: ReadonlyArray<{ workspace: string; plan: PlanData }>): VoidedEntry[] {
  return inOrder(
    plans.flatMap(({ workspace, plan }) => [
      ...plan.ideas.flatMap((idea) => (idea.voided ? [{ id: idea.id, workspace, ref: idea.identifier ?? idea.number ?? idea.id, title: idea.title, voided: idea.voided }] : [])),
      // Features lists the epics with no idea behind them too, so their voided ones are here with it.
      ...(plan.voidedEpics ?? []).map((epic) => ({ id: epic.id, workspace, ref: epic.identifier, title: epic.title, voided: epic.voided })),
    ]),
  );
}

export const plansOf = (data: AllWorkspacesPlanData) => data.workspaces.filter(({ plan }) => plan.enabled);

/** The newest void first, each record named followed by what it took along. */
function inOrder(entries: ReadonlyArray<Omit<VoidedEntry, "with">>): VoidedEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const own = (entry: Omit<VoidedEntry, "with">) => (entry.voided.root === entry.id ? 0 : 1);
  return entries
    .map((entry) => ({ ...entry, with: own(entry) === 0 ? null : (byId.get(entry.voided.root)?.ref ?? null) }))
    .sort((a, b) => b.voided.at.localeCompare(a.voided.at) || a.voided.root.localeCompare(b.voided.root) || own(a) - own(b));
}

/** The entries whose number, title, reason or person holds every word typed. */
export function matching(entries: readonly VoidedEntry[], text: string): VoidedEntry[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...entries];
  return entries.filter((entry) => {
    const said = `${entry.ref} ${entry.title} ${entry.voided.reason ?? ""} ${entry.voided.by ?? ""}`.toLowerCase();
    return words.every((word) => said.includes(word));
  });
}

/** Who voided it and why, as a tooltip or a screen reader says it: the row draws the same with its date. */
export function voidedWords(voided: NonNullable<Issue["voided"]>): string {
  return `Voided by ${voided.by ?? "somebody"} on ${voided.at.slice(0, 10)}: ${voided.reason ?? "no reason recorded"}`;
}
