/**
 * THE PHONE'S RUN CHIP, in the top bar beside the workspace: a phone has no rail to see a run in, so
 * while one is live the bar says so, with the count and the dot the rail wears at desk width. A tap
 * opens what the runs are doing (`RunsSheet.tsx`). With nothing live there is no chip, and none while
 * Autopilot is one of the tabs, which wears the dot itself.
 *
 * While the server does not answer the chip's place says *Reconnecting* instead: a status, not a
 * control, in a region that is always there so a screen reader hears the word arrive.
 */
import { useState } from "react";
import { useBackToClose } from "@/lib/back-to-close";
import { useLabs } from "@/lib/labs";
import { autopilotStatus, type LiveScope } from "@/lib/nav-status";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { cn } from "@/lib/utils";
import { ConnectionDot, RunDot, useFocusOnClose } from "./nav-shared";
import { useLiveScopes, useReconnecting } from "./phone-nav-model";
import { RunsSheet } from "./RunsSheet";
import { phoneTabs } from "./top-nav-model";

/** A 32px pill on the bar. */
const CHIP_CLASS = "mr-0.5 inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border bg-card px-2.5 text-label whitespace-nowrap";

/** "4 live"; under 360px of width the number alone. Its name adds what is not working. */
export function RunChip({ scopes, open, onOpen }: { scopes: readonly LiveScope[]; open: boolean; onOpen: () => void }) {
  const { count, countText, tone } = autopilotStatus(scopes);
  if (tone === null) return null;
  const held = (["waiting", "paused"] as const).map((state) => ({ state, n: scopes.filter((scope) => scope.state === state).length })).filter(({ n }) => n > 0);
  return (
    <button
      type="button"
      data-run-chip={tone}
      data-nav-mark
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={["Autopilot", countText, ...held.map(({ state, n }) => `${n} ${state}`)].join(", ")}
      onClick={onOpen}
      // 44px of touch round it, measured from inside its border.
      className={cn(CHIP_CLASS, "relative font-medium text-foreground tabular-nums focus-ring hover:bg-surface-hover active:bg-surface-hover pointer-coarse:min-h-0 before:absolute before:-inset-x-0.5 before:-inset-y-[7px] before:content-['']")}
    >
      <RunDot tone={tone} />
      <span>
        {count}
        <span className="max-[359.98px]:hidden"> live</span>
      </span>
    </button>
  );
}

/** The chip's place in the bar: what is live, or that the server is not answering. */
export function PhoneRunStatus() {
  const scopes = useLiveScopes();
  const reconnecting = useReconnecting();
  const autopilotIsTab = phoneTabs(useLabs().hiddenViews, useUnifiedWorkflow()).includes("autopilot");
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useBackToClose(open, close);
  // The chip may be gone by the time its sheet closes: the last run ended, or the server stopped answering.
  useFocusOnClose(open, () => document.querySelector<HTMLElement>("[data-run-chip]") ?? document.querySelector<HTMLElement>("[data-bar-search]"));
  return (
    <div className="flex shrink-0 items-center">
      <span role="status" aria-live="polite" data-phone-connection className="flex">
        {reconnecting ? (
          <span className={cn(CHIP_CLASS, "text-text-secondary")}>
            <ConnectionDot />
            Reconnecting
          </span>
        ) : null}
      </span>
      {reconnecting || autopilotIsTab ? null : <RunChip scopes={scopes} open={open} onOpen={() => setOpen(true)} />}
      {/* Beside the chip, not in it: the sheet stays when the last run ends. */}
      <RunsSheet open={open} onOpenChange={setOpen} />
    </div>
  );
}
