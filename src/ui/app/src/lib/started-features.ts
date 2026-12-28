/**
 * THE FEATURES IN PROGRESS, as the rail lists them under Features and the phone's More sheet leads
 * with them while the unified workflow is on.
 *
 * Which features are listed, in what order and how far along, is the server's answer
 * (`/api/plan?summary=started`, `PlanStore.startedFeatures`): started plan records and plain epics
 * alike whose work is moving (work underway or claimed, or a change in the last week), newest
 * activity first, a feature beneath a listed one left to it, at most fifty and how many more. The Features page prints the same rollup, so the two never disagree. App reads it once per
 * data change, only while the experiment is on (and, in one workspace, planning is), and hands it to the rail
 * and the sheet through `StartedFeaturesContext`; with the experiment off nothing is asked.
 *
 * This file only words the rows: the address a row opens and the count in words. A row shows the
 * whole title and lets CSS cut it with an ellipsis; the tooltip and the spoken name carry all of it.
 */
import { createContext, use } from "react";
import type { StartedFeaturesData } from "./plan-types";

/** How many features in progress the phone's More sheet lists. The rail cuts its own list (`rail-lists.ts`). */
export const SHEET_FEATURE_LIMIT = 3;

export interface RailFeature {
  workspace: string;
  /** What a row opens: its ticket number, else (an idea started through linked work) its idea number. */
  ref: string;
  /** The whole title: a row cuts it with an ellipsis where it ends, never at a colon. */
  title: string;
  /** Whole percent done, as the server rounds it. */
  percent: number;
}

export interface RailFeatures {
  features: readonly RailFeature[];
  /** How many more started features there are than are listed. */
  more: number;
}

export const NO_RAIL_FEATURES: RailFeatures = { features: [], more: 0 };

/** Provided by App: the features in progress in scope, or none (experiment off, no planning there, not answered). */
export const StartedFeaturesContext = createContext<RailFeatures>(NO_RAIL_FEATURES);

export function useStartedFeatures(): RailFeatures {
  return use(StartedFeaturesContext);
}

/**
 * The server's answer as rows. `workspace` is the one the read was for; a read of every workspace
 * names each feature's own. A feature with neither a ticket nor an idea number is left out: there
 * is nothing a row could open. An answer with no `features` list is none: a server where the
 * experiment was just turned off answers the plan itself, and the page still on its last bootstrap
 * asked for the summary (it switches at the next one).
 */
export function railFeatures(data: StartedFeaturesData | undefined, workspace: string): RailFeatures {
  if (!data || !Array.isArray(data.features)) return NO_RAIL_FEATURES;
  const features: RailFeature[] = [];
  for (const feature of data.features) {
    const ref = feature.identifier ?? feature.number;
    if (!ref) continue;
    features.push({ workspace: feature.workspace ?? workspace, ref, title: feature.title, percent: feature.percent });
  }
  return { features, more: data.more };
}

/** "3 moving", on the Features row while its list is closed and in the narrow rail's tooltip; null with none. */
export function featuresMovingWords({ features, more }: RailFeatures): string | null {
  const count = features.length + more;
  return count > 0 ? `${count} moving` : null;
}
