/**
 * The shell's sync state for the scope it shows: one workspace's report, or the hub's list on
 * All workspaces. Read once when the scope is shown and again whenever the cloud status
 * changes on this computer (a Sync now finished, here or in Settings).
 *
 * Every answer is dropped once the scope has been left. A read that lands after the person
 * moved to another workspace would otherwise paint that workspace's pill with this one's
 * state. Both reads are local (`/api/cloud/status`, `/api/cloud/workspaces`); a failed one
 * is silent, the correct rendering of "this machine could not tell".
 */
import type { CloudSurfaceReport, HubCloudReport } from "@/lib/types";

export interface CloudStatusWatchDeps {
  status: (ws: string | undefined) => Promise<CloudSurfaceReport>;
  workspaces: () => Promise<HubCloudReport>;
  onReport: (report: CloudSurfaceReport) => void;
  onHub: (hub: HubCloudReport) => void;
  /** Subscribe to "the cloud status changed"; returns the unsubscribe. */
  subscribe: (handler: () => void) => () => void;
}

/** Start watching `scope`. Returns the stop, shaped for a `useEffect` cleanup. */
export function watchCloudStatus(scope: { all: boolean; ws: string }, deps: CloudStatusWatchDeps): () => void {
  let live = true;
  const read = () => {
    const done = scope.all
      ? deps.workspaces().then((hub) => live && deps.onHub(hub))
      : deps.status(scope.ws || undefined).then((report) => live && deps.onReport(report));
    done.catch(() => {});
  };
  read();
  const unsubscribe = deps.subscribe(read);
  return () => {
    live = false;
    unsubscribe();
  };
}
