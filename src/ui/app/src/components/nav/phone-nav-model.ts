/** What the rail, the phone's tab bar, More, the run chip and its sheet all read, written once. */
import { liveScopes, type LiveScope } from "@/lib/nav-status";
import { useRuns } from "@/lib/runs";
import { isAllWorkspaces, useSessionNav } from "@/lib/session";
import { useUpdateState } from "@/lib/update";
import { useConnection } from "@/lib/useStaple";

/** The scopes agents work, in the page's scope. */
export function useLiveScopes(): LiveScope[] {
  const { live, groups } = useRuns();
  return liveScopes(live, groups, { allWorkspaces: isAllWorkspaces(useSessionNav()) });
}

/** The server is not answering, and not because an update is restarting it: that covers the page and says so itself. */
export function useReconnecting(): boolean {
  const connection = useConnection();
  return useUpdateState().restart === null && connection === "reconnecting";
}
