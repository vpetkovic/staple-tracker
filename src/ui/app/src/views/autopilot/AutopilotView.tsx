/**
 * THE AUTOPILOT VIEW: `?view=autopilot`, `?view=autopilot&run=<run id>` for one run, and
 * `?view=autopilot&run=group:<groupKey>` for a milestone several runs work (lib/run-link.ts).
 *
 * The page (AutopilotPage.tsx) is props in; this is where the app's state meets it. The runs
 * are the root's one read (`useRuns`), the selected run is the address's (`session.run`, set
 * by `session.openRun`, so the list and a run are history steps), and a ticket opens in the
 * drawer.
 *
 * A run the list does not hold (an ended run past `/api/runs`'s limit, or one in another
 * workspace on a hub) is read on its own (`useRunEntry`) and shown beside the listed ones, so
 * a link to any run opens it.
 */
import { useMemo } from "react";
import { useNow } from "@/detail/parts";
import type { AuthError } from "@/lib/api";
import { groupKeyFromRunTarget } from "@/lib/run-link";
import { useRunEntry, useRuns } from "@/lib/runs";
import { isAllWorkspaces, useSession } from "@/lib/session";
import { runHref } from "@/lib/session-url";
import { AutopilotPage } from "./AutopilotPage";

export function AutopilotView({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const runs = useRuns();
  const session = useSession();
  const now = useNow();
  // A group is in the runs read already; only a run id is ever read on its own.
  const read = useRunEntry(groupKeyFromRunTarget(session.run) === null ? session.run : null, onAuthError);
  const linked = read.entry;
  const entries = useMemo(
    () => (linked && !runs.entries.some((entry) => entry.run.id === linked.run.id) ? [...runs.entries, linked] : runs.entries),
    [runs.entries, linked],
  );
  return (
    // Another workspace is another page: it chooses the run it opens on again.
    <AutopilotPage
      key={session.ws}
      onAuthError={onAuthError}
      entries={entries}
      groups={runs.groups}
      selectedRunId={session.run}
      selectedLoading={read.loading}
      selectedError={read.error ?? null}
      onSelectRun={session.openRun}
      hrefFor={(target) => runHref(window.location.href, target)}
      onOpenTicket={(workspace, ref) => session.open(workspace, ref)}
      showWorkspace={isAllWorkspaces(session)}
      loading={runs.loading}
      // A failed read with runs already on the page keeps them; with none, the page says what failed.
      error={runs.entries.length === 0 ? (runs.error ?? null) : null}
      now={now}
    />
  );
}
