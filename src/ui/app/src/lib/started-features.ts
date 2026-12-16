/**
 * THE FEATURES IN PROGRESS, as the rail and the phone's More sheet list them under Features while
 * the unified workflow is on.
 *
 * Which features are started, in what order and how far along, is the server's answer
 * (`/api/plan?summary=started`, `PlanStore.startedFeatures`): plan records and plain epics alike,
 * newest activity first, a feature beneath a started one left to it, at most four and how many
 * more. The Features page prints the same rollup, so the two never disagree. App reads it once per
 * data change, only while the experiment is on and Features is offered, and hands it to the rail
 * and the sheet through `StartedFeaturesContext`; with the experiment off nothing is asked.
 *
 * This file only words the rows: the short title, the address a row opens, the count in words.
 */
import { createContext, use } from "react";
import type { StartedFeaturesData } from "./plan-types";

/** How many started features the phone's More sheet lists (the rail lists what the server sends, at most four). */
export const SHEET_FEATURE_LIMIT = 3;

export interface RailFeature {
  workspace: string;
  /** What a row opens: its ticket number, else (an idea started through linked work) its idea number. */
  ref: string;
  title: string;
  /** The title up to its first colon: what a 28px row has room for. */
  shortTitle: string;
  /** Whole percent done, as the server rounds it. */
  percent: number;
}

export interface RailFeatures {
  features: readonly RailFeature[];
  /** How many more started features there are than are listed. */
  more: number;
}

export const NO_RAIL_FEATURES: RailFeatures = { features: [], more: 0 };

/** Provided by App: the features in progress in scope, or none (experiment off, not offered, not answered). */
export const StartedFeaturesContext = createContext<RailFeatures>(NO_RAIL_FEATURES);

export function useStartedFeatures(): RailFeatures {
  return use(StartedFeaturesContext);
}

/** The title up to its first colon, trimmed; the whole title when that would leave nothing. */
export function shortFeatureTitle(title: string): string {
  const colon = title.indexOf(":");
  const head = colon < 0 ? title : title.slice(0, colon);
  return head.trim() || title.trim();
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
    features.push({ workspace: feature.workspace ?? workspace, ref, title: feature.title, shortTitle: shortFeatureTitle(feature.title), percent: feature.percent });
  }
  return { features, more: data.more };
}

/** "3 in progress", for the narrow rail's tooltip and the row's spoken name; null with none. */
export function featuresInProgressWords(count: number): string | null {
  return count > 0 ? `${count} in progress` : null;
}
