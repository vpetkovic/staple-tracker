/**
 * Find in a folder's right pane: what a search does, the search as it runs (live counts, found
 * rows as they arrive, Stop), and the grouped checklist of what it found (Ready to add, Moved,
 * Already on your list, Cannot be added), then what was added.
 *
 * The search is the server's job (`POST /api/hub/discover`: bounded, sliced, cancellable); this
 * reads it every few hundred milliseconds while it runs and stops it when the dialog closes.
 * Nothing is added until the person chooses, and adding changes the list only.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Ban, Check } from "lucide-react";
import { Details, Notice, StateChip } from "@/settings/page/blocks";
import { cancelDiscover, discoverStatus, registerDiscovered, startDiscover } from "@/lib/api";
import type { DiscoverCandidate, DiscoverJobView, DiscoverRegisterResult } from "@/lib/types";
import { describeRefusal } from "@/lib/refusal";
import { cn } from "@/lib/utils";
import { writeLabel } from "@/lib/workspace-text";
import { Eyebrow, WorkspaceTile } from "./InspectPreview";
import { addChosenVerb, defaultChoice, discoverGroups, discoverProgress, discoverReport, refusalWords, type DiscoverGroup } from "./workspace-dialog-model";

export type DiscoverStage =
  | { stage: "choose"; error: string | null }
  | { stage: "searching"; job: DiscoverJobView | null }
  | { stage: "results"; job: DiscoverJobView; chosen: Set<string>; adding: boolean; error: string | null }
  | { stage: "done"; result: DiscoverRegisterResult };

const POLL_MS = 300;

/** The search's life: start, read while running, stop, choose, add. */
export function useDiscover(onAdded: () => void, available: ReadonlySet<string>) {
  const [stage, setStage] = useState<DiscoverStage>({ stage: "choose", error: null });
  const jobId = useRef<string | null>(null);
  const timer = useRef<number | null>(null);
  const alive = useRef(true);
  const current = useRef(stage);
  current.current = stage;
  const availableRef = useRef(available);
  availableRef.current = available;

  const clearTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };

  const settle = useCallback((job: DiscoverJobView) => {
    if (!alive.current) return;
    if (job.state === "running") {
      setStage({ stage: "searching", job });
      timer.current = window.setTimeout(() => {
        discoverStatus(job.id).then(({ job: next }) => settle(next), (error: unknown) => alive.current && setStage({ stage: "choose", error: describeRefusal(error).message }));
      }, POLL_MS);
      return;
    }
    if (job.state === "failed") {
      setStage({ stage: "choose", error: job.error ?? "The search stopped." });
      return;
    }
    setStage({ stage: "results", job, chosen: defaultChoice(job.candidates, availableRef.current), adding: false, error: null });
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimer();
      // A search left running when the dialog closes is stopped: nobody will read it.
      if (jobId.current) void cancelDiscover(jobId.current).catch(() => undefined);
    };
  }, []);

  const start = useCallback(
    (path: string) => {
      clearTimer();
      setStage({ stage: "searching", job: null });
      startDiscover(path).then(
        ({ job }) => {
          jobId.current = job.state === "running" ? job.id : null;
          settle(job);
        },
        (error: unknown) => alive.current && setStage({ stage: "choose", error: describeRefusal(error).message }),
      );
    },
    [settle],
  );

  const stop = useCallback(() => {
    const id = jobId.current;
    if (!id) return;
    clearTimer();
    jobId.current = null;
    cancelDiscover(id).then(({ job }) => settle(job), (error: unknown) => alive.current && setStage({ stage: "choose", error: describeRefusal(error).message }));
  }, [settle]);

  const reset = useCallback(() => {
    clearTimer();
    if (jobId.current) void cancelDiscover(jobId.current).catch(() => undefined);
    jobId.current = null;
    setStage({ stage: "choose", error: null });
  }, []);

  const toggle = useCallback((dirs: readonly string[], on: boolean) => {
    setStage((s) => {
      if (s.stage !== "results") return s;
      const chosen = new Set(s.chosen);
      for (const dir of dirs) {
        if (on) chosen.add(dir);
        else chosen.delete(dir);
      }
      return { ...s, chosen };
    });
  }, []);

  const add = useCallback(() => {
    const s = current.current;
    if (s.stage !== "results" || s.chosen.size === 0 || s.adding) return;
    const dirs = [...s.chosen];
    setStage({ ...s, adding: true, error: null });
    registerDiscovered(s.job.id, dirs).then(
      (result) => {
        if (!alive.current) return;
        setStage({ stage: "done", result });
        if (result.registered.length > 0) onAdded();
      },
      (error: unknown) => alive.current && setStage((now) => (now.stage === "results" ? { ...now, adding: false, error: describeRefusal(error).message } : now)),
    );
  }, [onAdded]);

  return { stage, start, stop, reset, toggle, add };
}

/** A found folder as a person reads it: under the home folder with `~`. A listed database names its folder. */
function shownPath(path: string, home: string | null): string {
  const folder = path.replace(/\/(\.staple\/staple|\.tasks\/tasks)\.db$/, "");
  return writeLabel(folder, null, home ?? undefined);
}

function FoundRow({ candidate, home, available, refused = false, chosen, choosable, onToggle }: { candidate: DiscoverCandidate; home: string | null; available: ReadonlySet<string>; refused?: boolean; chosen?: boolean; choosable?: boolean; onToggle?: (on: boolean) => void }) {
  const name = candidate.slug ?? candidate.dir.slice(candidate.dir.lastIndexOf("/") + 1);
  const listed = candidate.state === "registered";
  const body = (
    <>
      {choosable ? (
        <input
          type="checkbox"
          data-found-check={candidate.dir}
          checked={chosen === true}
          onChange={(event) => onToggle?.(event.target.checked)}
          aria-label={`Add ${name}`}
          className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]"
        />
      ) : refused ? (
        <Ban aria-hidden className="mt-0.5 size-4 shrink-0 text-text-tertiary" />
      ) : (
        <WorkspaceTile name={candidate.prefix ?? name} size="sm" />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-body font-medium text-foreground">{name}</span>
          {candidate.prefix ? <span className="shrink-0 font-mono text-caption text-text-tertiary">{candidate.prefix}</span> : null}
        </span>
        <span title={candidate.dir} className="truncate font-mono text-caption text-text-tertiary">
          {shownPath(candidate.dir, home)}
        </span>
        {candidate.state === "moved" && candidate.registeredPath && !refused ? (
          <span className="text-label text-text-secondary">
            On your list at <span className="font-mono">{shownPath(candidate.registeredPath, home)}</span>. Adding updates its location.
          </span>
        ) : null}
        {refused ? <span className="text-label text-text-secondary">{refusalWords(candidate, available)}</span> : null}
      </span>
      {listed ? <StateChip tone="ok">On your list</StateChip> : candidate.layout === "legacy" && !refused ? <StateChip tone="warn">Older workspace</StateChip> : null}
    </>
  );
  return (
    <li data-found={candidate.dir} data-found-state={candidate.state} className="px-3 py-2">
      {choosable ? <label className="flex cursor-pointer items-start gap-2.5">{body}</label> : <div className="flex items-start gap-2.5">{body}</div>}
    </li>
  );
}

function GroupBlock({ group, chosen, home, available, onToggle }: { group: DiscoverGroup; chosen: Set<string>; home: string | null; available: ReadonlySet<string>; onToggle: (dirs: readonly string[], on: boolean) => void }) {
  const dirs = group.rows.map((row) => row.dir);
  const all = dirs.every((dir) => chosen.has(dir));
  const some = !all && dirs.some((dir) => chosen.has(dir));
  if (group.key === "listed") {
    return (
      <div data-found-group={group.key} className="flex flex-col gap-1.5">
        <p className="m-0 pl-6 text-body font-medium text-foreground">
          {group.label} <span className="font-normal text-text-tertiary">{group.rows.length}</span>
        </p>
        <Details summary={group.rows.map((row) => row.slug ?? row.dir).join(", ")} className="rounded-lg border px-3 py-2">
          <ul className="m-0 list-none divide-y p-0">
            {group.rows.map((row) => (
              <FoundRow key={row.dir} candidate={row} home={home} available={available} />
            ))}
          </ul>
        </Details>
      </div>
    );
  }
  return (
    <div data-found-group={group.key} className="flex flex-col gap-1.5">
      {group.choosable ? (
        <label className="flex cursor-pointer items-center gap-2.5 text-body font-medium text-foreground">
          <input
            type="checkbox"
            data-group-check={group.key}
            checked={all}
            ref={(el) => {
              if (el) el.indeterminate = some;
            }}
            onChange={(event) => onToggle(dirs, event.target.checked)}
            className="size-4 accent-[var(--primary)]"
          />
          {group.label} <span className="font-normal text-text-tertiary">{group.rows.length}</span>
        </label>
      ) : (
        <p className="m-0 pl-6 text-body font-medium text-foreground">
          {group.label} <span className="font-normal text-text-tertiary">{group.rows.length}</span>
        </p>
      )}
      <ul className="m-0 list-none divide-y rounded-lg border p-0">
        {group.rows.map((row) => (
          <FoundRow key={row.dir} candidate={row} home={home} available={available} refused={group.key === "refused"} choosable={group.choosable} chosen={chosen.has(row.dir)} onToggle={(on) => onToggle([row.dir], on)} />
        ))}
      </ul>
    </div>
  );
}

/** The verb and consent sentence for a stage, for the dialog's footer. */
export function discoverFooter(stage: DiscoverStage): { verb: string; footer: string; enabled: boolean; kind: "search" | "stop" | "add" | "done" } {
  switch (stage.stage) {
    case "choose":
      return { verb: "Search this folder", footer: "Nothing is added until you choose what to add.", enabled: true, kind: "search" };
    case "searching":
      return { verb: "Stop", footer: "Nothing is added until you choose what to add.", enabled: stage.job !== null, kind: "stop" };
    case "results":
      // Nothing it found can be added: there is nothing to choose, only to finish.
      if (!stage.job.candidates.some((c) => c.registrable && c.state !== "registered")) return { verb: "Done", footer: "Nothing was added. No folder was changed.", enabled: true, kind: "done" };
      return { verb: addChosenVerb(stage.chosen.size), footer: "Adding changes your list only. No folder is changed.", enabled: stage.chosen.size > 0 && !stage.adding, kind: "add" };
    case "done":
      return { verb: "Done", footer: "Adding changed your list only. No folder was changed.", enabled: true, kind: "done" };
  }
}

export function DiscoverPane({ stage, root, home, available, onToggle, onChange, onAddFolder }: { stage: DiscoverStage; root: string | null; home: string | null; available: ReadonlySet<string>; onToggle: (dirs: readonly string[], on: boolean) => void; onChange: () => void; onAddFolder: () => void }) {
  if (stage.stage === "choose") {
    return (
      <div data-discover="choose" className="flex flex-col gap-3">
        <Eyebrow icon="folder-check">Find workspaces</Eyebrow>
        <p className="m-0 text-body text-text-secondary">
          Staple reads the folders under <span className="font-mono text-foreground">{root ?? "the folder you choose"}</span>, six levels deep. It skips node_modules, build output and hidden folders. Nothing is added until you choose what to add.
        </p>
        {stage.error ? (
          <Notice tone="danger" icon={Ban}>
            {stage.error}
          </Notice>
        ) : null}
      </div>
    );
  }
  if (stage.stage === "searching") {
    const job = stage.job;
    const ratio = job ? Math.min(1, job.scannedDirs / Math.max(1, job.maxDirs)) : 0;
    return (
      <div data-discover="searching" className="flex flex-col gap-3">
        <Eyebrow icon="loader">Searching…</Eyebrow>
        <p className="m-0 text-body text-foreground">
          Searching <span className="font-mono">{job?.displayRoot ?? root}</span>…
        </p>
        <div role="progressbar" aria-label="Folders read" aria-valuemin={0} aria-valuemax={job?.maxDirs ?? 0} aria-valuenow={job?.scannedDirs ?? 0} className="h-1 overflow-hidden rounded-full bg-surface-active">
          <div className="h-full rounded-full bg-[var(--ds-blue-700,var(--primary))] transition-[width] motion-reduce:transition-none" style={{ width: `${Math.max(4, ratio * 100)}%` }} />
        </div>
        <p data-discover-progress aria-live="polite" className="m-0 text-label text-text-tertiary">
          {job ? discoverProgress(job) : "Starting…"}
        </p>
        {job && job.candidates.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <p className="m-0 text-body font-medium text-foreground">Found so far</p>
            <ul className="m-0 list-none divide-y rounded-lg border p-0">
              {job.candidates.map((candidate) => (
                <FoundRow key={candidate.dir} candidate={candidate} home={home} available={available} />
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    );
  }
  if (stage.stage === "results") {
    const job = stage.job;
    const groups = discoverGroups(job.candidates, available);
    return (
      <div data-discover="results" className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Eyebrow icon={job.state === "cancelled" ? "ban" : "circle-check"}>{job.state === "cancelled" ? "Stopped. What was found so far:" : `Searched ${job.displayRoot}`}</Eyebrow>
          <button type="button" data-discover-change onClick={onChange} className="text-label text-text-secondary underline underline-offset-2 hover:text-foreground focus-ring">
            Change
          </button>
        </div>
        {groups.length === 0 ? (
          <div data-discover-empty className="flex flex-col items-start gap-2">
            <p className="m-0 text-body text-text-secondary">
              No workspaces under <span className="font-mono">{job.displayRoot}</span>. To make one, add a folder.
            </p>
            <button type="button" onClick={onAddFolder} className="text-label text-foreground underline underline-offset-2 focus-ring">
              Add a folder
            </button>
          </div>
        ) : (
          <div className="-mr-2 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-2">
            {groups.map((group) => (
              <GroupBlock key={group.key} group={group} chosen={stage.chosen} home={home} available={available} onToggle={onToggle} />
            ))}
          </div>
        )}
        {stage.error ? (
          <Notice tone="danger" icon={Ban}>
            {stage.error}
          </Notice>
        ) : null}
        <Details summary={discoverReport(job)} className="shrink-0">
          {job.denied.length > 0 ? (
            <ul className="m-0 list-none p-0 font-mono text-caption text-text-tertiary">
              {job.denied.map((entry) => (
                <li key={entry.path}>{entry.path}</li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-label text-text-tertiary">Every folder it reached could be read.</p>
          )}
        </Details>
      </div>
    );
  }
  const { result } = stage;
  return (
    <div data-discover="done" className="flex flex-col gap-3">
      <Eyebrow icon="circle-check" tone="ok">
        {result.registered.length === 1 ? "Added 1 workspace" : `Added ${result.registered.length} workspaces`}
      </Eyebrow>
      {result.registered.length > 0 ? (
        <ul className="m-0 list-none divide-y rounded-lg border p-0">
          {result.registered.map((row) => (
            <li key={row.dir} data-added={row.slug} className="flex items-center gap-2.5 px-3 py-2">
              <Check aria-hidden className="size-4 text-[var(--plain-ok-fg)]" />
              <span className="text-body font-medium text-foreground">{row.slug}</span>
              <span className="font-mono text-caption text-text-tertiary">{row.prefix}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {result.failed.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-body font-medium text-foreground">Not added</p>
          <ul className="m-0 list-none divide-y rounded-lg border p-0">
            {result.failed.map((row) => (
              <li key={row.dir} data-not-added={row.dir} className={cn("flex flex-col gap-0.5 px-3 py-2")}>
                <span className="text-body text-foreground">{row.slug ?? row.dir}</span>
                <span className="text-label text-text-secondary">{refusalWords({ state: row.state, reason: row.reason, slug: row.slug }, available)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
