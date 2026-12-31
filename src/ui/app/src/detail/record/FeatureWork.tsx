/**
 * A FEATURE'S WORK TAB (DESIGN-SPEC §6.3, "Work"; mockup 04b): what was done, what is being done
 * and what is planned, in order, grouped by sub-feature.
 *
 * Each section is a sub-feature (or the feature's own work, first): its header carries the track
 * glyph, its title and its standing, and while its state offers one, Scaffold. Its live tickets
 * are the task row of Tasks (`TaskList`), open ones first, finished ones folded under "N done";
 * its planned rows, the breakdown rows that are not tickets yet, are drawn as planned: a dashed
 * ring, secondary text, what each comes after and its estimate. The page's own tab, loaded with
 * the page (tabs/registry.ts).
 */
import { ChevronDown, ChevronRight, Milestone } from "lucide-react";
import { useState } from "react";
import { TaskList } from "@/components/task-list";
import { TrackGlyph } from "@/components/plain/FeatureTrack";
import { Button } from "@/components/ui/button";
import { openRecordPage } from "@/lib/record-page";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { LoadingState } from "@/views/ViewChrome";
import { DetailCard } from "../parts";
import type { TabProps } from "../tabs/registry";
import { planRecordOf } from "../plan-record";
import { featurePlacement, stateGlyphModel } from "./record-model";
import { workSummary, type PlannedRow, type WorkSection } from "./feature-work-model";
import { startScaffold, useFeatureWork } from "./use-feature-work";

export function FeatureWork({ detail, workspace, onAuthError }: TabProps) {
  const work = useFeatureWork(detail, workspace, onAuthError);
  const session = useSession();
  const { horizon, milestone } = featurePlacement(detail);
  const chip = (ref: string, title: string, roadmap = false) => (
    <button type="button" aria-label={`Open milestone ${title}`} title={`Open milestone ${title}`}
      className="focus-ring inline-flex min-h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md border px-2 font-medium hover:bg-surface-hover hover:text-foreground"
      onClick={() => openRecordPage(session, detail.workspace, ref, { crumb: { noun: "Milestones", title } })}>
      <Milestone aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{roadmap ? "◇ " : ""}{title}</span>
    </button>
  );
  return (
    <div className="flex flex-col gap-3" data-feature-work="">
      <div className="flex flex-wrap items-center gap-2 text-label text-text-secondary" data-feature-work-summary="">
        {horizon && chip(horizon.ref, horizon.name, true)}
        {milestone && chip(milestone.identifier, milestone.title)}
        {!horizon && !milestone && <span>Not on a milestone</span>}
        {horizon && (
          <button type="button" className="focus-ring min-h-7 rounded-sm underline underline-offset-2 hover:text-foreground" onClick={() => {
            session.close();
            session.openHorizon(detail.workspace, horizon.ref);
          }}>Show on Roadmap</button>
        )}
        {work.sections.length > 0 && <span className="ms-auto">{workSummary(work.sections)}</span>}
      </div>
      {work.sections.length === 0 ? (
        work.graphSettled ? (
          <p className="m-0 text-body text-text-secondary" data-feature-work-empty="">
            {planRecordOf(detail) ? "No work yet. Scaffold the plan, or add a task." : "No work yet. Add a task to it."}
          </p>
        ) : <LoadingState rows={4} />
      ) : (
        <DetailCard padded={false} className="overflow-hidden">
          {work.sections.map((section, index) => (
            <Section
              key={section.id}
              section={section}
              first={index === 0}
              onOpen={session.open}
              onOpenSub={(ref, title) => openRecordPage(session, detail.workspace, ref, { crumb: { noun: "Features", title } })}
              onScaffold={(target) => startScaffold(session, detail, target)}
            />
          ))}
        </DetailCard>
      )}
    </div>
  );
}

function Section({
  section,
  first,
  onOpen,
  onOpenSub,
  onScaffold,
}: {
  section: WorkSection;
  first: boolean;
  onOpen: (workspace: string, ref: string) => void;
  onOpenSub: (ref: string, title: string) => void;
  onScaffold: (target: { ideaId: string; ref: string }) => void;
}) {
  // A sub-feature with work open or planned starts open; one finished or not planned yet starts folded.
  // Until someone folds it, it follows what it holds (its planned rows arrive with the scoped graph).
  const [folded, setFolded] = useState<boolean | null>(null);
  const open = folded === null ? section.sub === null || section.open.length > 0 || section.planned.length > 0 : !folded;
  const setOpen = (next: (value: boolean) => boolean) => setFolded(!next(open));
  const [showDone, setShowDone] = useState(false);
  const { sub } = section;
  const title = sub?.title ?? "This feature's own work";
  const headingId = `work-section-${section.id}`;
  return (
    <section aria-labelledby={headingId} className={cn(!first && "border-t")} data-work-section={sub ? sub.ref : "own"} data-work-state={sub?.state ?? undefined}>
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 bg-surface-sunken px-3 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${headingId}-body`}
          onClick={() => setOpen((value) => !value)}
          className="focus-ring relative flex size-6 shrink-0 items-center justify-center rounded-sm text-text-tertiary hover:text-foreground pointer-coarse:min-h-0 pointer-coarse:min-w-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-2.5 pointer-coarse:before:content-['']"
          aria-label={open ? `Fold ${title}` : `Unfold ${title}`}
        >
          {open ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
        </button>
        {sub ? <TrackGlyph model={stateGlyphModel(sub.state, sub.noPlan, section.standing)} /> : null}
        <h3 id={headingId} className="m-0 min-w-0 flex-[1_1_14rem] text-body font-semibold text-foreground">
          {sub ? (
            <button type="button" onClick={() => onOpenSub(sub.ref, sub.title)} className="focus-ring relative rounded-sm text-left hover:underline pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-3.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']">
              {title}
            </button>
          ) : (
            title
          )}
          {sub && sub.numbers.length > 0 ? <span className="ml-2 font-mono text-caption font-normal text-text-tertiary">{sub.numbers.join(" · ")}</span> : null}
        </h3>
        <span className="ml-auto text-label text-text-secondary tabular-nums" data-work-standing="">
          {section.standing}
        </span>
        {section.scaffold ? (
          <Button
            size="sm"
            variant="outline"
            disabled={Boolean(section.scaffold.held)}
            title={section.scaffold.held ?? undefined}
            data-work-scaffold={section.scaffold.ref}
            onClick={() => onScaffold(section.scaffold!)}
            className="relative h-7 px-2.5 text-label pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']"
          >
            Scaffold
          </Button>
        ) : null}
      </div>
      {open ? (
        <div id={`${headingId}-body`}>
          {section.open.length > 0 ? <TaskList label={`${title}, open work`} preset="panel" rows={section.open} onOpen={onOpen} /> : null}
          {section.done.length > 0 ? (
            <>
              <button
                type="button"
                aria-expanded={showDone}
                onClick={() => setShowDone((value) => !value)}
                className="focus-ring flex min-h-9 w-full items-center gap-2 border-t px-4 text-left pointer-coarse:min-h-11 text-label text-text-secondary hover:bg-surface-hover"
                data-work-done-fold=""
              >
                {showDone ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
                <span aria-hidden className="size-2 rounded-full bg-[var(--status-task-done)]" />
                {section.done.length} done
                {showDone ? null : <span className="truncate font-mono text-caption text-text-tertiary">{section.done.slice(0, 4).map((row) => row.issue.identifier).join(", ")}</span>}
              </button>
              {showDone ? <TaskList label={`${title}, done`} preset="panel" rows={section.done} onOpen={onOpen} /> : null}
            </>
          ) : null}
          {section.planned.length > 0 ? <PlannedRows rows={section.planned} label={`${title}, planned`} /> : null}
          {section.open.length === 0 && section.done.length === 0 && section.planned.length === 0 ? (
            <p className="m-0 border-t px-4 py-2.5 text-label text-text-secondary">No tasks planned yet.</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** Planned rows: not tickets yet. A dashed ring, secondary text, what each comes after and its estimate. */
function PlannedRows({ rows, label }: { rows: readonly PlannedRow[]; label: string }) {
  return (
    <ul aria-label={label} className="m-0 list-none p-0">
      {rows.map((row) => (
        <li key={row.id} className="flex min-h-9 items-center gap-3 border-t px-4 text-body text-text-secondary" data-planned-row={row.id}>
          <span className="w-10 shrink-0 font-mono text-caption">{row.key}</span>
          <span aria-hidden className="size-3.5 shrink-0 rounded-full border-[1.5px] border-dashed border-text-tertiary" />
          <span className="sr-only">Planned, not a ticket yet:</span>
          <span className="min-w-0 flex-1 truncate">{row.title}</span>
          {row.after.length > 0 ? <span className="hidden shrink-0 text-label sm:inline">after {row.after.join(", ")}</span> : null}
          <span className="w-10 shrink-0 text-right text-label tabular-nums">{row.estimate ?? ""}</span>
        </li>
      ))}
    </ul>
  );
}
