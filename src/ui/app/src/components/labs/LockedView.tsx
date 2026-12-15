/**
 * A VIEW WHOSE EXPERIMENT IS OFF, in place of the view. No redirect and no 404: the page keeps
 * its name in the top bar and says, in the empty state's recipe (kind `locked`), that the view
 * is off where the page is, what was kept, and where to turn it on. When it is on in another
 * workspace this window serves, a quiet last line goes there, on the same view.
 *
 * It replaces the view on the poll that brought the flag off, and the view replaces it on the
 * poll that brings it on. Nothing navigates.
 */
import { FlaskConical } from "lucide-react";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import type { OffGate } from "@/lib/labs";
import { currentWorkspace, useSessionNav, viewLabel, type ViewName } from "@/lib/session";
import { openSettings } from "@/lib/shell-events";
import { lockedCopy } from "./gate-copy";
import { useGateFlag } from "./gate-report";

export function LockedView({ view, gate }: { view: ViewName; gate: OffGate }) {
  const session = useSessionNav();
  const flag = useGateFlag(gate);
  const copy = lockedCopy(viewLabel(view), gate, flag);
  const here = currentWorkspace(session)?.slug;
  // Another workspace is reachable only from a window that serves several.
  const elsewhere = session.mode === "hub" ? copy.elsewhere : null;
  return (
    <div className="empty-host h-full min-h-0 overflow-y-auto" data-locked-view={view} data-locked-flag={gate.flag}>
      <EmptyState
        kind="locked"
        title={copy.title}
        action={
          <EmptyStateAction data-locked-open-labs onClick={() => openSettings({ section: "labs", flag: gate.flag, workspace: here })}>
            <FlaskConical aria-hidden className="size-4" />
            Open Labs settings
          </EmptyStateAction>
        }
        footer={
          elsewhere ? (
            <p className="m-0" data-locked-elsewhere>
              {elsewhere.sentence}{" "}
              <button
                type="button"
                data-locked-go={elsewhere.go}
                onClick={() => session.setWs(elsewhere.go)}
                className="relative min-h-0 cursor-pointer text-text-secondary underline underline-offset-2 hover:text-foreground focus-ring before:absolute before:-inset-x-1 before:-inset-y-2"
              >
                Go to {elsewhere.go}
              </button>
            </p>
          ) : null
        }
      >
        {copy.text}
      </EmptyState>
    </div>
  );
}
