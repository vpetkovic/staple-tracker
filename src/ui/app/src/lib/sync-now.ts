/**
 * Sync now, for the workspace a person is looking at: the one action the sync popup offers,
 * and the same action in Workspace → Cloud sync.
 *
 * It is `POST /api/cloud/workspace/sync`, the per-row route the workspace list already
 * uses, so a press here and a press on the list are the same request with the same answer.
 * That route names its workspace by SLUG and on purpose has no spelling for "the current
 * one". On a hub page the page's own `ws` is that slug. A one-workspace page has none, so
 * the slug is read off this computer's list (a local read) by the report's repository id —
 * and refused when two checkouts of one repository share it, rather than syncing whichever
 * the list names first.
 *
 * It does not hand back a report. It announces that the status changed, and each surface
 * reads its own workspace's status again, so an answer that lands after the person moved
 * to another workspace cannot paint that workspace's pill (`cloud-status-watch.ts`).
 *
 * Pure apart from the three injected calls, so the flow is pinned without a browser.
 */
import { getCloudWorkspaces, syncWorkspace } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { announceCloudStatusChanged } from "@/lib/shell-events";
import { plainAge } from "@/lib/plain-language";
import type {
  AutoSyncFailing,
  CloudSurfaceReport,
  HubActionResult,
  HubCloudReport,
} from "@/lib/types";

/** What the control shows: nothing yet, the request in flight, or how it went. */
export type SyncNowState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "done"; ok: boolean; text: string };

export interface SyncNowDeps {
  workspaces: () => Promise<HubCloudReport>;
  sync: (target: { slug: string }) => Promise<HubActionResult>;
  /** Told once the press is over, however it went: the status may have moved. */
  changed: () => void;
}

export interface SyncNowResult {
  state: Extract<SyncNowState, { phase: "done" }>;
  /** The list as the sync route answered it, or null when it was never reached. */
  hub: HubCloudReport | null;
}

/** Offered on a connected workspace, in either mode, failing or not. */
export function offersSyncNow(report: CloudSurfaceReport | null): boolean {
  return report !== null && report.mode !== "disconnected" && report.repositoryId !== null;
}

/** "Synced: pushed 12, applied 0." or "Sync failed: <the service's sentence>". */
export function syncNowWords(outcome: HubActionResult["outcome"]): SyncNowResult["state"] {
  const detail = outcome.detail.replace(/\.$/, "");
  if (outcome.status === "ok") return { phase: "done", ok: true, text: `Synced: ${detail}.` };
  if (outcome.status === "skipped") return { phase: "done", ok: false, text: `Not synced: ${detail}.` };
  return { phase: "done", ok: false, text: `Sync failed: ${detail}.` };
}

/**
 * The slug to sync, or why there is none: the page's own `ws` when it has one, else the one
 * row holding this repository.
 */
function slugFor(report: CloudSurfaceReport, ws: string, list: HubCloudReport): string | { refused: string } {
  if (ws !== "") {
    return list.workspaces.some((row) => row.slug === ws)
      ? ws
      : { refused: "this workspace is not on this computer's list of workspaces." };
  }
  const rows = list.workspaces.filter(
    (row) => row.repositoryId !== null && row.repositoryId === report.repositoryId,
  );
  if (rows.length === 1) return rows[0]!.slug;
  return rows.length === 0
    ? { refused: "this workspace is not on this computer's list of workspaces." }
    : {
        refused:
          `${rows.map((row) => row.slug).join(" and ")} are checkouts of the same repository, so this page ` +
          "cannot tell which one it is. Sync it from Settings → Sync overview.",
      };
}

export async function runSyncNow(
  report: CloudSurfaceReport,
  ws: string,
  deps: SyncNowDeps,
): Promise<SyncNowResult> {
  let hub: HubCloudReport | null = null;
  let state: SyncNowResult["state"];
  try {
    const slug = slugFor(report, ws, await deps.workspaces());
    if (typeof slug !== "string") {
      state = { phase: "done", ok: false, text: `Sync failed: ${slug.refused}` };
    } else {
      const answer = await deps.sync({ slug });
      hub = answer.report;
      state = syncNowWords(answer.outcome);
    }
  } catch (error) {
    state = { phase: "done", ok: false, text: `Sync failed: ${describeRefusal(error).message}` };
  }
  // The pill and the facts move with the result: a sync that worked ends "Sync failing".
  deps.changed();
  return { state, hub };
}

/**
 * Sync now through the page's API, with the list the caller already holds when it has one
 * (the settings panel does), else read.
 */
export function syncThisWorkspace(
  report: CloudSurfaceReport,
  ws: string,
  known: HubCloudReport | null = null,
): Promise<SyncNowResult> {
  return runSyncNow(report, ws, {
    workspaces: known === null ? getCloudWorkspaces : async () => known,
    sync: syncWorkspace,
    changed: announceCloudStatusChanged,
  });
}

/**
 * Automatic sync that keeps failing, in a person's words: since when, how many tries, the
 * cause, and the remedy. The core's `failure.summary` says the same with ISO times for a
 * terminal; a page says "9h".
 */
export function syncFailingSentence(failing: AutoSyncFailing, now: number = Date.now()): string {
  const age = (iso: string) => plainAge((now - Date.parse(iso)) / 1000);
  const what =
    failing.attempts === 1
      ? `Automatic sync failed ${age(failing.at)} ago`
      : `Automatic sync has been failing for ${age(failing.since)} (${failing.attempts} tries in a row)`;
  const cause = failing.message.replace(/\.$/, "");
  if (failing.code === "protocol_unsupported" || failing.code === "schema_ahead") {
    return `${what}: ${cause}. Your changes are safe here. Sync again after the upgrade.`;
  }
  return `${what}: ${cause}. Your changes are safe here and go out with the first sync that works. Sync now tries again.`;
}
