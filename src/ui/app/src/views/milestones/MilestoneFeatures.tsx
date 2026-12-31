import type { ReactNode } from "react";
import { getPlan, type AuthError } from "@/lib/api";
import { openRecordPage } from "@/lib/record-page";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/useStaple";
import { PlanTree } from "@/views/plan/PlanTree";
import { planOpener, rowContextOf } from "@/views/plan/plan-board";
import { unifiedSection } from "@/views/plan/roadmap-model";
import { ErrorState } from "@/views/ViewChrome";

/** Only an expanded Features line or the active Features tab needs the plan's plain epics. */
export function MilestoneFeatures({ workspace, id, name, onAuthError, children }: {
  workspace: string;
  id: string;
  name: string;
  onAuthError: (error: AuthError) => void;
  children?: ReactNode;
}) {
  const session = useSession();
  const { data, error } = useResource(() => getPlan({ ws: workspace }), [workspace, session.version], onAuthError, workspace);
  const rows = data && unifiedSection(data, id);
  return (
    <div className="@container/plan">
      {error && <ErrorState error={error} />}
      {data && rows ? (
        rows.length === 0 ? <p className="m-0 px-4 py-3 text-label text-text-secondary">No features scheduled yet.</p> : (
          <PlanTree
            track
            label={`Features on ${name}`}
            groups={[{ key: id, label: null, rows }]}
            context={rowContextOf(data)}
            onOpen={planOpener(session, workspace, data, true)}
            onOpenFeature={feature => session.open(workspace, feature.identifier)}
            onOpenPage={row => openRecordPage(session, workspace, row.ref ?? row.id, { crumb: { noun: "Features", title: row.title } })}
          />
        )
      ) : children ?? (!error && <p className="m-0 px-4 py-3 text-label text-text-tertiary">Loading features…</p>)}
    </div>
  );
}
