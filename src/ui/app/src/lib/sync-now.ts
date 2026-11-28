/**
 * Sync now, for the workspace a person is looking at: the one action the sync popup offers,
 * and the same action in Workspace → Cloud sync.
 *
 * It is `POST /api/cloud/workspace/sync`, the per-row route the workspace list already
 * uses, so a press here and a press on the list are the same request with the same answer.
 * That route names its workspace by SLUG and on purpose has no spelling for "the current
 * one"; the report names it by repository id, so the slug is read off this computer's list
 * (a local read) rather than guessed from the URL, which says nothing on a one-workspace
 * server.
 *
 * Pure apart from the three injected calls, so the flow is pinned without a browser.
 */
import { getCloudStatus, getCloudWorkspaces, syncWorkspace } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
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
  status: () => Promise<CloudSurfaceReport>;
}

export interface SyncNowResult {
  state: Extract<SyncNowState, { phase: "done" }>;
  /** The workspace's report read again after the sync, or null when that read failed. */
  report: CloudSurfaceReport | null;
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

export async function runSyncNow(report: CloudSurfaceReport, deps: SyncNowDeps): Promise<SyncNowResult> {
  let hub: HubCloudReport | null = null;
  let state: SyncNowResult["state"];
  try {
    const row = (await deps.workspaces()).workspaces.find(
      (candidate) => candidate.repositoryId !== null && candidate.repositoryId === report.repositoryId,
    );
    if (!row) {
      state = {
        phase: "done",
        ok: false,
        text: "Sync failed: this workspace is not on this computer's list of workspaces.",
      };
    } else {
      const answer = await deps.sync({ slug: row.slug });
      hub = answer.report;
      state = syncNowWords(answer.outcome);
    }
  } catch (error) {
    state = { phase: "done", ok: false, text: `Sync failed: ${describeRefusal(error).message}` };
  }
  // The pill and the facts move with the result: a sync that worked ends "Sync failing".
  const fresh = await deps.status().catch(() => null);
  return { state, report: fresh, hub };
}

/**
 * Sync now through the page's API: the list the caller already holds when it has one (the
 * settings panel does), else read; then the status of `ws`, as the caller shows it.
 */
export function syncThisWorkspace(
  report: CloudSurfaceReport,
  ws: string | undefined,
  known: HubCloudReport | null = null,
): Promise<SyncNowResult> {
  return runSyncNow(report, {
    workspaces: known === null ? getCloudWorkspaces : async () => known,
    sync: syncWorkspace,
    status: () => getCloudStatus({ ws }),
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
  return `${what}: ${cause}. Your changes are safe here and go out with the first sync that works. Sync now tries again.`;
}
