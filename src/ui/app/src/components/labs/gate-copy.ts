/**
 * The words a view behind an experiment says, as pure functions: the locked state, the line on
 * All workspaces that names the workspaces it left out, and the stage tag's title. Plain and
 * exact: the view and the workspace by name, what is kept, where to turn it on.
 *
 * `flag` is the experiment's own entry in the Labs report, or null until it has been read: the
 * sentence then says "an experiment" rather than wait for a name.
 */
import { listWords, type OffGate } from "@/lib/labs";
import type { SettingsRequest } from "@/lib/shell-events";
import type { LabFlagReport } from "@/lib/types";

export interface LockedCopy {
  title: string;
  text: string;
  /** "It is on in staple." with the workspace to go to, or null. */
  elsewhere: { sentence: string; go: string } | null;
}

function partOf(view: string, flag: Pick<LabFlagReport, "title"> | null): string {
  // An experiment named for its view is that view, not a part of it.
  if (flag?.title === view) return `${view} is an experiment`;
  return flag ? `${view} is part of ${flag.title}, an experiment` : `${view} is part of an experiment`;
}

function kept(flag: Pick<LabFlagReport, "whenOff"> | null): string {
  return flag ? `Nothing was removed. ${flag.whenOff}` : "Nothing was removed.";
}

/** The locked state of `view` (its label, "Flows") while its experiment is off where the page is. */
export function lockedCopy(view: string, gate: OffGate, flag: Pick<LabFlagReport, "title" | "whenOff"> | null): LockedCopy {
  if (gate.scope === "computer") {
    return { title: `${view} is off on this computer`, text: `${partOf(view, flag)} that is turned off on this computer. ${kept(flag)}`, elsewhere: null };
  }
  if (gate.ws === null) {
    return {
      title: `${view} is off in every workspace`,
      text: `${partOf(view, flag)} that is turned off in every workspace on this computer. Turn it on for one workspace in Labs, and ${view} shows that workspace.`,
      elsewhere: null,
    };
  }
  const first = gate.onElsewhere[0];
  return {
    title: `${view} is off in ${gate.ws}`,
    text: `${partOf(view, flag)} that is turned off in this workspace. ${kept(flag)}`,
    elsewhere: first === undefined ? null : { sentence: `It is on in ${listWords(gate.onElsewhere)}.`, go: first },
  };
}

/** The line under the top bar on All workspaces while the experiment is on in some workspaces only. */
export function scopeLineText(view: string, on: readonly string[], skipped: readonly string[]): string {
  return `${view} is on in ${listWords(on)} only. ${listWords(skipped)} ${skipped.length === 1 ? "is" : "are"} not shown.`;
}

/**
 * Where "Open Labs" lands from a gated view: that experiment's row with its Details open, in the
 * workspace the page is on, or on Labs' All workspaces list when the page is on All workspaces
 * (never the workspace this browser happened to remember).
 */
export function labsRequest(flag: string, here: string | undefined): SettingsRequest {
  return here ? { section: "labs", flag, workspace: here } : { section: "labs", flag, labsAll: true };
}

/** The stage tag's title beside the page's name. */
export function stageTagTitle(view: string): string {
  return `${view} is an experiment. Open Labs`;
}
