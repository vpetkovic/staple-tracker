/**
 * THE RUN LIST: the live runs under "Running now", the ended ones under "Earlier", newest
 * first in each. Parallel workers share a scope heading and keep individual run links.
 *
 * A milestone worked by several runs across workspaces (`/api/runs` `groups`) is ONE item in
 * Running now (`Milestone EXE-520 · api and fds · 3 runs`); its runs are not listed again on
 * their own. It opens the group (`run=group:<key>`, lib/run-link.ts).
 */
import { RunStatePill } from "@/components/autopilot/RunParts";
import { openRunOnPlainClick } from "@/components/nav/top-nav-model";
import type { AuthError } from "@/lib/api";
import { InitiativeControls, InitiativeHistory, InitiativeProgress } from "./Initiative";
import { groupedRunIds, groupRuns, liveRunItems, useRuns, type LiveRunItem } from "@/lib/runs";
import { groupRunTarget } from "@/lib/run-link";
import { isLiveRun } from "@/lib/run-text";
import type { MilestoneRunGroup, RunEntry } from "@/lib/types";
import { cn } from "@/lib/utils";
import { isWorking, listTime, runPill, runTitle, scopeLine, tally, type TallyTone } from "./autopilot-text";
import { RunDot, WorkspacePill } from "./autopilot-parts";
import { groupListLine, groupPill, groupTitle } from "./run-group-text";

/** A milestone group as one item: its title, where it runs, its state. */
function GroupItem({ group, current, hrefFor, onSelect, now }: { group: MilestoneRunGroup; current: boolean; hrefFor: (target: string) => string; onSelect: (target: string) => void; now: Date }) {
  const target = groupRunTarget(group.groupKey);
  const pill = groupPill(group, useRuns().live);
  const title = groupTitle(group);
  return (
    <li>
      <a
        href={hrefFor(target)}
        data-run-item={target}
        data-run-group-item={group.groupKey}
        aria-current={current ? "true" : undefined}
        onClick={(event) => openRunOnPlainClick(event, () => onSelect(target))}
        className="group/run focus-ring-inset grid w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 border-b px-4 py-2.5 text-left hover:bg-surface-hover aria-[current=true]:bg-surface-selected"
      >
        <RunDot tone={pill.tone} pulse={pill.tone === "ok"} className="justify-self-center" />
        <span className="truncate text-body font-medium text-foreground" title={title}>
          {title}
        </span>
        <span className="text-label whitespace-nowrap text-text-tertiary tabular-nums group-aria-[current=true]/run:text-text-secondary">{listTime({ state: "active", startedAt: group.startedAt, endedAt: null, updatedAt: group.startedAt }, now)}</span>
        <span className="col-[2/-1] min-w-0 truncate text-label text-text-tertiary group-aria-[current=true]/run:text-text-secondary">{groupListLine(group)}</span>
        <span className="col-[2/-1] mt-[3px] flex min-w-0 items-center gap-2">
          <RunStatePill text={pill.text} tone={pill.tone} className="shrink" />
        </span>
      </a>
    </li>
  );
}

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
  hrefFor,
  onSelect,
  now,
}: {
  entry: RunEntry;
  current: boolean;
  grouped: boolean;
  showWorkspace: boolean;
  hrefFor: (target: string) => string;
  onSelect: (runId: string) => void;
  now: Date;
}) {
  const { run } = entry;
  const pill = runPill(entry);
  const title = grouped ? run.actor : runTitle(entry);
  return (
    <li>
      <a
        href={hrefFor(run.id)}
        data-run-item={run.id}
        aria-current={current ? "true" : undefined}
        onClick={(event) => openRunOnPlainClick(event, () => onSelect(run.id))}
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
      </a>
    </li>
  );
}

interface Shared {
  onAuthError?: (error: AuthError) => void;
  currentRunId: string | null;
  showWorkspace: boolean;
  /** The address of a run or a group: each item is a real link, and a plain click is `onSelectRun`. */
  hrefFor: (target: string) => string;
  onSelectRun: (runId: string) => void;
  now: Date;
}

function Group({ label, items, ...rest }: { label: string; items: readonly LiveRunItem[] } & Shared) {
  if (items.length === 0) return null;
  const id = `autopilot-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <section aria-labelledby={id}>
      <div className="sticky top-0 z-[2] flex h-[34px] items-center gap-2 border-b bg-surface-sunken px-4">
        <h2 id={id} className="m-0 text-label font-semibold text-text-secondary">
          {label}
        </h2>
        <span className="text-label text-text-tertiary tabular-nums">{items.length}</span>
      </div>
      <ul className="m-0 list-none p-0">
        {items.map((item) => {
          if (item.kind === "group") {
            return <GroupItem key={item.key} group={item.group} current={rest.currentRunId === groupRunTarget(item.group.groupKey)} hrefFor={rest.hrefFor} onSelect={rest.onSelectRun} now={rest.now} />;
          }
          const { key, workers } = item;
          const first = workers[0];
          const grouped = workers.length > 1;
          const live = workers.filter((entry) => isLiveRun(entry.run));
          const scope = first.run.scope;
          const progress = first.scopeProgress;
          const links = workers.map((entry) => (
            <RunItem
              key={`${entry.workspace}/${entry.run.id}`}
              entry={entry}
              grouped={grouped}
              current={entry.run.id === rest.currentRunId}
              showWorkspace={rest.showWorkspace}
              hrefFor={rest.hrefFor}
              onSelect={rest.onSelectRun}
              now={rest.now}
            />
          ));
          // Keep each worker's link mounted when a poll changes the group size.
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
                  {live.length > 1 && "issueId" in scope ? <InitiativeControls live={live} scopeId={scope.issueId} /> : null}
                </div>
              ) : null}
              <ul role={grouped ? "list" : "none"} aria-label={grouped ? runTitle(first) : undefined} className={cn("m-0 list-none p-0", grouped && "ml-4 border-l")}>
                {links}
              </ul>
              {!grouped && progress ? <div className="px-4"><InitiativeProgress progress={progress} /></div> : null}
              {"issueId" in scope ? (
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
  hrefFor,
  onSelectRun,
  now,
  groups = [],
  className,
}: {
  entries: readonly RunEntry[];
  /** The live milestone groups (`/api/runs` `groups`): each is one item, its runs not listed again. */
  groups?: readonly MilestoneRunGroup[];
  className?: string;
} & Shared) {
  const live = entries.filter((entry) => isLiveRun(entry.run));
  const ended = entries.filter((entry) => !isLiveRun(entry.run));
  const shared = { currentRunId, showWorkspace, hrefFor, onSelectRun, now, onAuthError };
  // A group's runs are its item; every other run is listed as before, an ended worker beside its live scope.
  const grouped = groupedRunIds(groups);
  const items = groupRuns([...live.filter((entry) => !grouped.has(entry.run.id)), ...ended]).groups
    .map(({ key, workers }): LiveRunItem => ({ kind: "runs", key, workers }));
  const running = [...liveRunItems([], groups), ...items.filter((item) => item.kind === "runs" && isLiveRun(item.workers[0].run))];
  const earlier = items.filter((item) => item.kind === "runs" && !isLiveRun(item.workers[0].run));
  return (
    <div data-run-list="" aria-label="Runs" role="region" className={cn("min-w-0", className)}>
      <Group label="Running now" items={running} {...shared} />
      <Group label="Earlier" items={earlier} {...shared} />
    </div>
  );
}
