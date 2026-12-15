/**
 * THE AUTOPILOT PAGE: every autopilot run in scope, and one run in full.
 *
 * Two panes from 900px of its own width (the run list beside the run, each scrolling on its
 * own), one pane under it (the list, or the run with a way back). The width is the page's
 * container, not the viewport: a narrow content card on a wide screen gets the one-pane page.
 * CSS lays it out (container queries on `@container/auto`); JS measures the same width only to
 * decide which run a wide page shows when none is selected, and to leave the hidden pane out
 * once it knows the page is narrow.
 *
 * `AutopilotPage` is props in: the caller owns the runs, the selection and what opening a
 * ticket means. AutopilotView.tsx is the thin wrapper that reads them from the app.
 */
import { Bot } from "lucide-react";
import { useEffect, useRef } from "react";
import { CommandLine, EmptyState, EmptyStateAction } from "@/components/plain/States";
import { Skeleton } from "@/components/ui/skeleton";
import type { AuthError } from "@/lib/api";
import { claimKey } from "@/lib/runs";
import type { RunEntry } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useElementWidth } from "@/views/plan/plan-parts";
import { ErrorState } from "@/views/ViewChrome";
import { AUTOPILOT_WIDE, autopilotState, runPaneState, shownRun } from "./autopilot-text";
import { RunDetail } from "./RunDetail";
import { RunList } from "./RunList";

export interface AutopilotPageProps {
  onAuthError?: (error: AuthError) => void;
  /** Every run in scope, newest first (as `useRuns().entries`). */
  entries: readonly RunEntry[];
  selectedRunId: string | null;
  /** The selected run is being read on its own (a link to a run the list does not hold). */
  selectedLoading?: boolean;
  /** That read failed: not found (a 404), or another failure. */
  selectedError?: Error | null;
  onSelectRun: (runId: string | null) => void;
  onOpenTicket: (workspace: string, ref: string) => void;
  /** All workspaces: each run names its workspace. */
  showWorkspace: boolean;
  loading: boolean;
  error: Error | null;
  now: Date;
}

/** The command an agent runs to start a run, as the empty page shows it. */
export const START_COMMAND = "staple run drive --scope queue --agent claude --max-tickets 5";

function NoRuns() {
  return (
    <div data-run-history-empty="" className="empty-host min-h-0 flex-1 overflow-y-auto">
      <EmptyState kind="empty" icon={Bot} title="No autopilot runs yet" action={<CommandLine text={START_COMMAND} />}>
        A run is an agent working through the queue, an epic or a milestone, ticket after ticket, until a limit you set stops it. Start one with this
        command, or ask an agent to keep working through the queue.
      </EmptyState>
    </div>
  );
}

function Loading() {
  return (
    <div role="status" aria-busy="true" data-run-loading="" className="flex min-h-0 flex-1">
      <span className="sr-only">Loading runs</span>
      <div aria-hidden className="w-full shrink-0 @min-[900px]/auto:w-[360px] @min-[900px]/auto:border-r">
        <Skeleton className="h-[34px] rounded-none" />
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2 border-b px-4 py-3">
            <Skeleton className="h-3 w-[70%]" />
            <Skeleton className="h-3 w-[45%]" />
            <Skeleton className="h-4 w-[30%] rounded-full" />
          </div>
        ))}
      </div>
      <div aria-hidden className="hidden min-w-0 flex-1 flex-col gap-5 px-7 pt-5 @min-[900px]/auto:flex">
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-[88px] rounded-xl" />
        <Skeleton className="h-[72px] rounded-xl" />
        <Skeleton className="h-40 rounded-xl" />
      </div>
    </div>
  );
}

/** One run being read: the detail pane's shape, while a link to a run outside the list loads. */
function RunLoading() {
  return (
    <div role="status" aria-busy="true" data-run-loading="run" className="flex flex-col gap-5 px-4 pt-5 @min-[900px]/auto:px-7">
      <span className="sr-only">Loading the run</span>
      <Skeleton className="h-5 w-1/2" />
      <Skeleton className="h-[88px] rounded-xl" />
      <Skeleton className="h-[72px] rounded-xl" />
      <Skeleton className="h-40 rounded-xl" />
    </div>
  );
}

function UnknownRun({ onShowAll }: { onShowAll: () => void }) {
  return (
    // No back link above it: the empty state's own action is the way back.
    <div data-run-unknown="" className="empty-host flex h-full flex-col">
      <EmptyState
        kind="missing"
        title="This run could not be found"
        action={
          <EmptyStateAction type="button" onClick={onShowAll}>
            Show all runs
          </EmptyStateAction>
        }
      />
    </div>
  );
}

/**
 * The page once its width is known (`wide`: true from 900px, false under, null before the
 * first measure, when CSS alone decides). Exported for tests, which render it with a width.
 */
export function AutopilotLayout({ wide, ...props }: AutopilotPageProps & { wide: boolean | null }) {
  const { entries, selectedRunId, selectedLoading = false, selectedError = null, onSelectRun, onOpenTicket, showWorkspace, loading, error, now } = props;
  const state = autopilotState({ count: entries.length, loading, error, selectedRunId, selectedLoading, selectedError });
  const failure = error ?? selectedError;
  if (state === "error" && failure) {
    return (
      <div className="px-4 py-3">
        <ErrorState error={failure} />
      </div>
    );
  }
  if (state === "loading") return <Loading />;
  if (state === "empty") return <NoRuns />;
  if (state === "missing") return <UnknownRun onShowAll={() => onSelectRun(null)} />;

  // A selection is the reader's; a wide page with none shows a run without selecting it.
  const hasRun = selectedRunId !== null;
  const current = shownRun(entries, selectedRunId, wide === true);
  const showList = wide !== false || !hasRun;
  const showDetail = wide !== false || hasRun;
  const pane = runPaneState({ shown: current !== null, selectedRunId, selectedLoading, selectedError });
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @min-[900px]/auto:flex-row @min-[900px]/auto:overflow-hidden" data-autopilot-panes={hasRun ? "run" : "list"}>
      {showList ? (
        <RunList
          onAuthError={props.onAuthError}
          entries={entries}
          currentRunId={current?.run.id ?? null}
          showWorkspace={showWorkspace}
          onSelectRun={onSelectRun}
          now={now}
          className={cn("shrink-0 @min-[900px]/auto:w-[360px] @min-[900px]/auto:overflow-y-auto @min-[900px]/auto:border-r", hasRun && "@max-[900px]/auto:hidden")}
        />
      ) : null}
      {showDetail ? (
        <div className={cn("min-w-0 flex-1 @min-[900px]/auto:overflow-y-auto", !hasRun && "@max-[900px]/auto:hidden")}>
          {current ? (
            <RunDetail key={current.run.id} entry={current} showWorkspace={showWorkspace} onOpenTicket={onOpenTicket} onBack={() => onSelectRun(null)} now={now} />
          ) : pane === "loading" ? (
            <RunLoading />
          ) : pane === "error" && selectedError ? (
            <div className="px-4 py-3">
              <ErrorState error={selectedError} />
            </div>
          ) : pane === "missing" ? (
            <UnknownRun onShowAll={() => onSelectRun(null)} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function AutopilotPage(props: AutopilotPageProps) {
  const { ref, width } = useElementWidth<HTMLDivElement>();
  const wide = width === null ? null : width >= AUTOPILOT_WIDE;

  // One pane swaps the list for a run and back, and takes whatever held the focus with it.
  // The run's title takes it going in; the item the reader came from takes it coming back.
  const { selectedRunId } = props;
  const previous = useRef(selectedRunId);
  const previousScope = useRef<string | null>(null);
  useEffect(() => {
    const from = previous.current;
    const fromScope = previousScope.current;
    previous.current = selectedRunId;
    const selected = props.entries.find((entry) => entry.run.id === selectedRunId);
    previousScope.current = selected && selected.run.scope.kind !== "queue" ? claimKey(selected.workspace, selected.run.scope.issueId) : null;
    if (from === selectedRunId || wide !== false) return;
    const root = ref.current;
    if (!root || (document.activeElement !== null && document.activeElement !== document.body)) return;
    if (selectedRunId !== null) {
      root.querySelector<HTMLElement>("[data-run-title]")?.focus();
    } else if (from !== null) {
      // An older run opened through History may no longer have a row in the recent list.
      const item = root.querySelector<HTMLElement>(`[data-run-item="${CSS.escape(from)}"]`);
      const history = fromScope ? root.querySelector<HTMLElement>(`[data-history-scope="${CSS.escape(fromScope)}"]`) : null;
      (item ?? history)?.focus();
    }
  }, [selectedRunId, wide, ref, props.entries]);

  return (
    <div ref={ref} data-autopilot-view="" className="@container/auto flex h-full min-h-0 flex-col">
      <AutopilotLayout {...props} wide={wide} />
    </div>
  );
}
