/**
 * THE RUN LIST: the live runs under "Running now", the ended ones under "Earlier", newest
 * first in each. Parallel workers share a scope heading and keep individual run buttons.
 */
import { RunStatePill } from "@/components/autopilot/RunParts";
import type { AuthError } from "@/lib/api";
import { InitiativeControls, InitiativeHistory, InitiativeProgress } from "./Initiative";
import { groupRuns } from "@/lib/runs";
import { isLiveRun } from "@/lib/run-text";
import type { RunEntry } from "@/lib/types";
import { cn } from "@/lib/utils";
import { isWorking, listTime, runPill, runTitle, scopeLine, tally, type TallyTone } from "./autopilot-text";
import { RunDot, WorkspacePill } from "./autopilot-parts";

const TALLY_CLASS: Record<TallyTone, string> = {
  // Done is the expected outcome and stays quiet; only a failure takes a colour.
  ok: "text-text-secondary",
  risk: "text-[var(--plain-risk-fg)]",
  quiet: "text-text-tertiary group-aria-[current=true]/run:text-text-secondary",
};

function RunItem({
  entry,
  current,
  grouped,
  showWorkspace,
  onSelect,
  now,
}: {
  entry: RunEntry;
  current: boolean;
  grouped: boolean;
  showWorkspace: boolean;
  onSelect: (runId: string) => void;
  now: Date;
}) {
  const { run } = entry;
  const pill = runPill(entry);
  const title = grouped ? run.actor : runTitle(entry);
  return (
    <li>
      <button
        type="button"
        data-run-item={run.id}
        aria-current={current ? "true" : undefined}
        onClick={() => onSelect(run.id)}
        className="group/run focus-ring-inset grid w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 border-b px-4 py-2.5 text-left hover:bg-surface-hover aria-[current=true]:bg-surface-selected"
      >
        <RunDot tone={pill.tone} pulse={isWorking(entry)} className="justify-self-center" />
        <span className="truncate text-body font-medium text-foreground" title={title}>
          {title}
        </span>
        <span className="text-label whitespace-nowrap text-text-tertiary tabular-nums group-aria-[current=true]/run:text-text-secondary">{listTime(run, now)}</span>
        {!grouped ? (
          <span className="col-[2/-1] flex min-w-0 items-center gap-1.5 text-label text-text-tertiary group-aria-[current=true]/run:text-text-secondary">
            <span className="truncate">
              {scopeLine(entry)} · {run.actor}
            </span>
            {showWorkspace ? <WorkspacePill workspace={entry.workspace} /> : null}
          </span>
        ) : null}
        <span className="col-[2/-1] mt-[3px] flex min-w-0 items-center gap-2">
          <RunStatePill text={pill.text} tone={pill.tone} className="shrink" />
          <span className="ml-auto inline-flex shrink-0 gap-2 text-label whitespace-nowrap tabular-nums">
            {tally(run).map((part) => (
              <span key={part.text} className={TALLY_CLASS[part.tone]}>
                {part.text}
              </span>
            ))}
          </span>
        </span>
      </button>
    </li>
  );
}

interface Shared {
  onAuthError?: (error: AuthError) => void;
  currentRunId: string | null;
  showWorkspace: boolean;
  onSelectRun: (runId: string) => void;
  now: Date;
}

function Group({ label, groups, ...rest }: { label: string; groups: ReturnType<typeof groupRuns>["groups"] } & Shared) {
  if (groups.length === 0) return null;
  const id = `autopilot-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <section aria-labelledby={id}>
      <div className="sticky top-0 z-[2] flex h-[34px] items-center gap-2 border-b bg-surface-sunken px-4">
        <h2 id={id} className="m-0 text-label font-semibold text-text-secondary">
          {label}
        </h2>
        <span className="text-label text-text-tertiary tabular-nums">{groups.length}</span>
      </div>
      <ul className="m-0 list-none p-0">
        {groups.map(({ key, workers }) => {
          const first = workers[0];
          const grouped = workers.length > 1;
          const live = workers.filter((entry) => isLiveRun(entry.run));
          const scope = first.run.scope;
          const progress = first.scopeProgress;
          const buttons = workers.map((entry) => (
            <RunItem
              key={`${entry.workspace}/${entry.run.id}`}
              entry={entry}
              grouped={grouped}
              current={entry.run.id === rest.currentRunId}
              showWorkspace={rest.showWorkspace}
              onSelect={rest.onSelectRun}
              now={rest.now}
            />
          ));
          // Keep each worker's button mounted when a poll changes the group size.
          return (
            <li key={key} role={grouped ? undefined : "none"}>
              {grouped ? (
                <div className="px-4 pt-3 pb-1">
                  <h3 className="m-0 text-body font-semibold wrap-anywhere">{runTitle(first)}</h3>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-label text-text-secondary">
                    {scopeLine(first)} · {live.length ? `${live.length} worker${live.length === 1 ? "" : "s"}` : `${workers.length} runs`}
                    {rest.showWorkspace ? <WorkspacePill workspace={first.workspace} /> : null}
                  </div>
                  {progress ? <InitiativeProgress progress={progress} /> : null}
                  {live.length > 1 && scope.kind !== "queue" ? <InitiativeControls live={live} scopeId={scope.issueId} /> : null}
                </div>
              ) : null}
              <ul role={grouped ? "list" : "none"} aria-label={grouped ? runTitle(first) : undefined} className={cn("m-0 list-none p-0", grouped && "ml-4 border-l")}>
                {buttons}
              </ul>
              {!grouped && progress ? <div className="px-4"><InitiativeProgress progress={progress} /></div> : null}
              {scope.kind !== "queue" ? (
                <InitiativeHistory ws={first.workspace} scopeId={scope.issueId} now={rest.now} onSelectRun={rest.onSelectRun} onAuthError={rest.onAuthError} />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** `currentRunId` is the run the detail shows, marked `aria-current`. */
export function RunList({
  entries,
  onAuthError,
  currentRunId,
  showWorkspace,
  onSelectRun,
  now,
  className,
}: {
  entries: readonly RunEntry[];
  className?: string;
} & Shared) {
  const live = entries.filter((entry) => isLiveRun(entry.run));
  const ended = entries.filter((entry) => !isLiveRun(entry.run));
  const { groups } = groupRuns([...live, ...ended]);
  const shared = { currentRunId, showWorkspace, onSelectRun, now, onAuthError };
  return (
    <div data-run-list="" aria-label="Runs" role="region" className={cn("min-w-0", className)}>
      <Group label="Running now" groups={groups.filter(({ workers }) => isLiveRun(workers[0].run))} {...shared} />
      <Group label="Earlier" groups={groups.filter(({ workers }) => !isLiveRun(workers[0].run))} {...shared} />
    </div>
  );
}
