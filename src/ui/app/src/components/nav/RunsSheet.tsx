/**
 * WHAT THE LIVE RUNS ARE DOING, on a phone: the sheet behind the top bar's run chip. One row per
 * scope agents work, in the order a person needs them, then what an agent would take next, then the
 * way to every run. Its words are `lib/nav-status.ts`'s, so it says what the rail and More say.
 *
 * It outlives the chip: when the last run ends while it is open, it says nothing is running.
 */
import { ArrowRight } from "lucide-react";
import { useNow } from "@/detail/parts/RelativeTime";
import { autopilotStatus, scopeTone, type LiveScope } from "@/lib/nav-status";
import { useQueueStatus } from "@/lib/queue-status";
import { durationText } from "@/lib/run-text";
import { isAllWorkspaces, navigateTo, scopeName, useSessionNav, VIEW_LABELS } from "@/lib/session";
import { runHref } from "@/lib/session-url";
import { cn } from "@/lib/utils";
import { BottomSheet, SHEET_LABEL_CLASS, SHEET_ROW_CLASS, SHEET_STATUS_ROW_CLASS, SheetStatusText } from "./BottomSheet";
import { viewIcon } from "./nav-model";
import { MARK_CLASS, QueueReadyMark, RunDot } from "./nav-shared";
import { useLiveScopes } from "./phone-nav-model";
import { openRunOnPlainClick } from "./top-nav-model";

export function RunsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title="Autopilot" name="runs">
      <RunsSheetBody onClose={() => onOpenChange(false)} />
    </BottomSheet>
  );
}

/** A scope as a link to what works it: the one agent's run, a shared milestone's group, or the page that lists several. */
function ScopeRow({ scope, showWorkspace, now, onOpen }: { scope: LiveScope; showWorkspace: boolean; now: Date; onOpen: () => void }) {
  const line = [showWorkspace ? scope.workspaces.join(", ") : null, scope.sentence].filter(Boolean).join(" · ");
  const elapsed = durationText(scope.startedAt, null, now);
  return (
    <li>
      <a
        href={runHref(window.location.href, scope.target)}
        data-runs-scope={scope.key}
        aria-label={`${scope.title}. ${line}. Running for ${elapsed}`}
        onClick={(event) => openRunOnPlainClick(event, onOpen)}
        className={SHEET_STATUS_ROW_CLASS}
      >
        <span aria-hidden className="flex size-5 shrink-0 items-center justify-center">
          <RunDot tone={scopeTone(scope.state)} />
        </span>
        <SheetStatusText name={scope.title} mark={<span className={MARK_CLASS}>{elapsed}</span>} line={line} />
      </a>
    </li>
  );
}

export function RunsSheetBody({ onClose }: { onClose: () => void }) {
  const session = useSessionNav();
  const all = isAllWorkspaces(session);
  const scopes = useLiveScopes();
  const { countText } = autopilotStatus(scopes);
  const queue = useQueueStatus();
  const now = useNow();
  const { next } = queue;
  const go = (navigate: () => void) => {
    onClose();
    navigate();
  };
  const openQueue = () => go(() => navigateTo(session, "queue"));
  const AutopilotIcon = viewIcon("autopilot");
  const QueueIcon = viewIcon("queue");
  return (
    <>
      {scopes.length > 0 ? (
        <section aria-labelledby="runs-now">
          <h3 id="runs-now" className={SHEET_LABEL_CLASS}>
            Running now
          </h3>
          <ul role="list">
            {scopes.map((scope) => (
              <ScopeRow key={scope.key} scope={scope} showWorkspace={all} now={now} onOpen={() => go(() => session.openRun(scope.target))} />
            ))}
          </ul>
        </section>
      ) : (
        <p data-runs-none className="m-0 px-3 pt-1.5 pb-2.5 text-body text-text-secondary">
          Nothing is running{all ? "" : ` in ${scopeName(session)}`}.
        </p>
      )}
      {next ? (
        <section aria-labelledby="runs-next">
          <div className={cn(SHEET_LABEL_CLASS, "flex items-center gap-2")}>
            <h3 id="runs-next" className="m-0 truncate text-label font-normal">
              {next.lead === "Next" ? "Next in the queue" : next.lead}
            </h3>
            <QueueReadyMark status={queue} />
          </div>
          <button type="button" data-runs-next={next.ref} aria-label={`${next.ref}, ${next.title}. ${next.why}. Opens the queue`} onClick={openQueue} className={SHEET_STATUS_ROW_CLASS}>
            <ArrowRight aria-hidden />
            <SheetStatusText name={next.title} mark={<span className={cn(MARK_CLASS, "max-w-[45%] font-mono text-caption")}>{next.ref}</span>} line={next.why} />
          </button>
        </section>
      ) : null}
      <div aria-hidden className="my-1 h-px bg-border" />
      <ul role="list">
        <li>
          <button type="button" data-runs-all onClick={() => go(() => session.openRun(null))} className={SHEET_ROW_CLASS}>
            <AutopilotIcon aria-hidden />
            <span className="truncate">All runs</span>
            {countText ? <span className={MARK_CLASS}>{countText}</span> : null}
          </button>
        </li>
        {next ? null : (
          <li>
            <button type="button" data-runs-queue onClick={openQueue} className={SHEET_ROW_CLASS}>
              <QueueIcon aria-hidden />
              <span className="truncate">{VIEW_LABELS.queue}</span>
              <QueueReadyMark status={queue} />
            </button>
          </li>
        )}
      </ul>
    </>
  );
}
