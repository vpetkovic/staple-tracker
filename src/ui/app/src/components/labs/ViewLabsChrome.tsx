/**
 * What the top bar shows of a view behind an experiment, and nothing for any other view:
 *
 *   ViewStageTag   the experiment's stage tag beside the page's name, a button that opens
 *                  Settings on Labs with that experiment's Details open. Drawn while the view
 *                  is shown (on, or on in some workspaces), not on its locked state.
 *   LabsScopeLine  on All workspaces while it is on in some workspaces only: one slim neutral
 *                  line under the top bar naming where it is on and which workspaces the view
 *                  leaves out, with Open Labs.
 *
 * The rail, the tab bar and the workspace switcher carry no mark: an experiment being on is not
 * something waiting on a person.
 */
import { FlaskConical } from "lucide-react";
import { useLabs } from "@/lib/labs";
import { currentWorkspace, useSessionNav, viewLabel } from "@/lib/session";
import { openSettings } from "@/lib/shell-events";
import { cn } from "@/lib/utils";
import { StageTag } from "./StageTag";
import { labsRequest, scopeLineText, stageTagTitle } from "./gate-copy";
import { useGateFlag } from "./gate-report";

export function ViewStageTag({ className }: { className?: string }) {
  const session = useSessionNav();
  const gate = useLabs().viewGate(session.view);
  const flag = useGateFlag(gate);
  if (gate.state !== "on" && gate.state !== "mixed") return null;
  if (!flag || (flag.stage !== "experimental" && flag.stage !== "beta")) return null;
  const here = currentWorkspace(session)?.slug;
  return (
    <StageTag
      stage={flag.stage}
      title={stageTagTitle(viewLabel(session.view))}
      describe
      onClick={() => openSettings(labsRequest(gate.flag, here))}
      className={className}
    />
  );
}

export function LabsScopeLine({ className }: { className?: string }) {
  const session = useSessionNav();
  const gate = useLabs().viewGate(session.view);
  if (gate.state !== "mixed") return null;
  return (
    <div
      data-labs-scope-line={gate.flag}
      role="note"
      className={cn("flex shrink-0 items-start gap-2 border-b bg-surface-sunken px-page py-[7px] text-label text-text-secondary", className)}
    >
      <FlaskConical aria-hidden className="mt-px size-3.5 shrink-0 text-text-tertiary" />
      <p className="m-0 min-w-0">
        {scopeLineText(viewLabel(session.view), gate.on, gate.skipped)}{" "}
        <button
          type="button"
          data-labs-scope-open
          onClick={() => openSettings(labsRequest(gate.flag, undefined))}
          className="relative min-h-0 cursor-pointer text-foreground underline underline-offset-2 focus-ring before:absolute before:-inset-x-1 before:-inset-y-2"
        >
          Open Labs
        </button>
      </p>
    </div>
  );
}
