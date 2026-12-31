/**
 * Properties: the complete list behind the facts line (STA-810 §4), in three forms.
 *
 *   panel — the drawer: a sunken panel under the facts line, two columns, 30px rows, a 96px
 *           label column. Closed by default and remembered per person (properties-pref.ts).
 *   rail  — the expanded page: the same list in the 280px sticky rail, always open, with kind,
 *           priority and assignee at its head because the page shows no facts line.
 *   sheet — the phone: a bottom sheet, one 40px row per property, values at 15px.
 *
 * Values are plain: editable ones look like values and show their control on hover; people as
 * a disc and a name; dates relative with the exact time in the tooltip. Nothing absent is
 * drawn at full weight. The raw values (ids, status name, exact stamps) are one quiet 11px
 * footer line, from properties.ts.
 *
 * `<dl>` with a `<div>` per row (valid HTML), so a screen reader reads each row as a pair. The
 * two columns are a CONTAINER query: the drawer's width is set by the panel, not the window.
 */
import { Check, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";
import { FollowUpHint } from "@/components/coordination/follow-up";
import { Rev, SourceKindIcon, VerdictWord } from "@/components/coordination/standing";
import { BottomSheet } from "@/components/nav/BottomSheet";
import { NarrowWatches } from "@/components/relate/WatchesEditor";
import { useBackToClose } from "@/lib/back-to-close";
import { labEnabled } from "@/lib/labs";
import { useMembersCache } from "@/lib/members";
import { unifiedWorkflowOn, useUnifiedWorkflow } from "@/lib/unified-workflow";
import { useSession } from "@/lib/session";
import type { IssueDetail, UiMode } from "@/lib/types";
import { ExternalPropertySummary } from "@/integrations/ExternalPropertySummary";
import { spokenDuration } from "./analytics";
import { FlowValue } from "./FlowSection";
import { InlineAssignee, InlineHorizon, InlineKind, InlineLabels, InlinePaths, InlinePriority, InlineProject } from "./InlineProperties";
import { MilestoneDue, MilestoneValue, planOf } from "./MilestoneParts";
import { PersonChip, RelativeTime } from "./parts";
import { cn } from "./parts/cn";
import { isIdeaDetail, planRecordOf } from "./plan-record";
import { dayLabel } from "@/views/plan/plan-model";
import { detailFacts, PRIORITY_WORDS, type DetailFact } from "./properties";
import { ProvenanceChips, hasProvenance } from "./Provenance";

export type PropertyLayout = "grid" | "rail" | "sheet";

export function PropertyList({ layout, children, className }: { layout: PropertyLayout; children: ReactNode; className?: string }) {
  return (
    <div className="@container min-w-0">
      <dl
        data-property-list={layout}
        className={cn("staple-property-list m-0 grid grid-cols-1", layout === "grid" && "@lg:grid-flow-row-dense @lg:grid-cols-2 @lg:gap-x-8", className)}
      >
        {children}
      </dl>
    </div>
  );
}

/**
 * One label → value row. `span` takes the full width of the two-column panel (Branch, and a
 * value that runs long). The row's height and label width follow its list's layout
 * (detail.css, "Properties").
 */
export function PropertyRow({ label, span, children, id }: { label: string; span?: boolean; children: ReactNode; id?: string }) {
  return (
    <div data-property={id ?? label.toLowerCase()} className={cn("staple-property-row grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3", span && "@lg:col-span-2")}>
      <dt className="truncate text-label text-text-secondary">{label}</dt>
      <dd className="m-0 flex min-w-0 flex-wrap items-center gap-x-1.5 text-body text-foreground">{children}</dd>
    </div>
  );
}

/** "Nothing here", said quietly and in words rather than as a dash. */
export function EmptyValue({ children }: { children: ReactNode }) {
  // The row's size, inherited: 13px in the panel and the rail, 15px in the phone's sheet.
  return <span className="text-text-tertiary">{children}</span>;
}

/**
 * The raw facts as one quiet 11px line at the foot of Properties: ids, the status name, who
 * created it and every stamp exactly as the server sent it. Selectable, never a control.
 */
export function TechnicalDetails({ facts, className }: { facts: DetailFact[]; className?: string }) {
  return (
    <dl
      aria-label="Technical details"
      data-more-details=""
      data-technical-details=""
      className={cn("m-0 flex min-w-0 flex-wrap gap-x-4 gap-y-1 border-t border-border pt-2 text-caption text-text-tertiary", className)}
    >
      {facts.map((fact) => (
        <div key={fact.id} className="flex min-w-0 max-w-full gap-1">
          <dt className="shrink-0">{fact.label}</dt>
          <dd data-fact={fact.id} title={fact.title} className={cn("m-0 min-w-0 break-all", fact.mono && "font-mono text-caption", fact.value !== null && "text-text-secondary")}>
            {fact.value ?? "None"}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** lib/api broadcasts an auth failure on its own channel; the page handles it there. */
const ignoreMembersAuthError = () => {};

export type PropertiesForm = "panel" | "rail" | "sheet";

const LAYOUT_OF: Record<PropertiesForm, PropertyLayout> = { panel: "grid", rail: "rail", sheet: "sheet" };

/**
 * The complete list. Kind, priority and assignee lead only where there is no facts line to
 * carry them (the rail and the phone's sheet). Then where it is filed, the plan, the labels,
 * when things happened, where it came from, its code, and the raw values at the foot.
 *
 * `layout` is the older name of the form, kept for the record page (`rail`).
 */
export function Properties({
  detail,
  layout,
  form = layout === "rail" ? "rail" : layout === "sheet" ? "sheet" : "panel",
  mode,
  refresh,
}: {
  detail: IssueDetail;
  layout?: PropertyLayout;
  form?: PropertiesForm;
  mode: UiMode;
  refresh: () => void;
}) {
  const idea = isIdeaDetail(detail) ? planRecordOf(detail) : null;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-properties={form}>
      <PropertyList layout={LAYOUT_OF[form]}>{idea ? <IdeaRows detail={detail} /> : <WorkRows detail={detail} form={form} refresh={refresh} />}</PropertyList>
      <TechnicalDetails facts={detailFacts(detail, mode)} />
    </div>
  );
}

function WorkRows({ detail, form, refresh }: { detail: IssueDetail; form: PropertiesForm; refresh: () => void }) {
  const { issue, workspace } = detail;
  const editor = { issue, workspace, refresh };
  const plan = planOf(detail);
  // A shared workspace's members make the assignee a picker; without them it stays a fact.
  const session = useSession();
  const unified = unifiedWorkflowOn(session.labs);
  const roadmap = unified && !!detail.horizonPlan;
  const members = useMembersCache(workspace, session.version, ignoreMembersAuthError);
  const estimate = issue.estimatedSeconds ?? detail.timing?.estimatedSeconds ?? null;

  return (
    <>
      {form !== "panel" ? (
        <>
          <PropertyRow label="Kind">
            {roadmap ? "Milestone" : <InlineKind {...editor} />}
          </PropertyRow>
          <PropertyRow label="Priority">
            {roadmap ? PRIORITY_WORDS[issue.priority] : <InlinePriority {...editor} />}
          </PropertyRow>
          <PropertyRow label="Assignee">
            {members && !roadmap ? (
              <InlineAssignee {...editor} members={members} />
            ) : issue.assignee ? (
              <PersonChip name={issue.assignee} kind={issue.assignee === issue.checkoutAgent ? "agent" : "human"} />
            ) : (
              <EmptyValue>Unassigned</EmptyValue>
            )}
          </PropertyRow>
        </>
      ) : null}
      {detail.flow ? (
        <PropertyRow label="Flow" span>
          <FlowValue detail={detail} />
        </PropertyRow>
      ) : null}
      <PropertyRow label="Project">
        <InlineProject {...editor} />
      </PropertyRow>
      {detail.epicHorizon ? (
        <PropertyRow label={unified ? "Roadmap" : "Horizon"}>
          <InlineHorizon {...editor} epic={detail.epicHorizon} />
        </PropertyRow>
      ) : null}
      {/* A plain epic's Horizon row already names the horizon it sits on; the Milestone row would only repeat it. */}
      {detail.milestone && detail.milestone.id !== detail.epicHorizon?.effective?.id ? (
        <PropertyRow label="Milestone">
          <MilestoneValue milestone={detail.milestone} workspace={workspace} />
        </PropertyRow>
      ) : null}
      {detail.uses?.length ? (
        <PropertyRow label="Uses" span>
          <UsesValue uses={detail.uses} detail={detail} />
        </PropertyRow>
      ) : null}
      {detail.uses?.some((use) => use.watches.length) ? (
        <PropertyRow label="Watches" span>
          <span className="min-w-0 font-mono text-label wrap-anywhere" data-watches="">
            {[...new Set(detail.uses.flatMap((use) => use.watches))].join(", ")}
          </span>
        </PropertyRow>
      ) : null}
      <PropertyRow label="Paths" span={Boolean(issue.paths?.length)}>
        {roadmap ? issue.paths?.join(", ") || <EmptyValue>None</EmptyValue> : <InlinePaths key={issue.id} {...editor} />}
      </PropertyRow>
      {plan ? (
        <>
          <PropertyRow label="Due">
            <MilestoneDue detail={detail} />
          </PropertyRow>
          {plan.milestone.startDate ? (
            <PropertyRow label="Starts">
              <span>{plan.milestone.startDate}</span>
            </PropertyRow>
          ) : null}
        </>
      ) : (
        <PropertyRow label="Estimate">{estimate !== null ? <span>{spokenDuration(estimate)}</span> : <EmptyValue>No estimate</EmptyValue>}</PropertyRow>
      )}
      <PropertyRow label="Labels">
        {roadmap ? issue.labels.join(", ") || <EmptyValue>None</EmptyValue> : <InlineLabels {...editor} />}
      </PropertyRow>
      {issue.startedAt ? (
        <PropertyRow label="Started">
          <RelativeTime iso={issue.startedAt} inSentence />
        </PropertyRow>
      ) : null}
      {issue.completedAt ? (
        <PropertyRow label="Finished">
          <RelativeTime iso={issue.completedAt} inSentence />
        </PropertyRow>
      ) : null}
      {issue.cancelledAt ? (
        <PropertyRow label="Cancelled">
          <RelativeTime iso={issue.cancelledAt} inSentence />
        </PropertyRow>
      ) : null}
      <PropertyRow label="Updated">
        <RelativeTime iso={issue.updatedAt} inSentence />
      </PropertyRow>
      <PropertyRow label="Created">
        <RelativeTime iso={issue.createdAt} inSentence />
        {issue.createdBy ? <span className="text-text-tertiary">· by {issue.createdBy}</span> : null}
      </PropertyRow>
      {hasProvenance(detail) ? (
        <PropertyRow label="Came from" id="came-from" span>
          <ProvenanceChips detail={detail} variant="value" />
        </PropertyRow>
      ) : null}
      {detail.branch ? (
        <PropertyRow label="Branch" span>
          <BranchValue branch={detail.branch} />
        </PropertyRow>
      ) : null}
      <PropertyRow label="Pull requests">
        <ExternalPropertySummary detail={detail} kind="pull_request" refresh={refresh} />
      </PropertyRow>
      <PropertyRow label="Linked issues">
        <ExternalPropertySummary detail={detail} kind="issue" refresh={refresh} />
      </PropertyRow>
    </>
  );
}

/**
 * An idea's properties: its plan, read here and edited on the Plan tab where the lifecycle
 * offers it, then when it was made and where it came from.
 */
/**
 * The Uses row (I-STA-9 §4.6): each source this ticket uses, its revision pill and its verdict,
 * `FDS equipment vocabulary  r1 → r2  ● Behind`. The name opens the source's ticket.
 */
function UsesValue({ uses, detail }: { uses: NonNullable<IssueDetail["uses"]>; detail: IssueDetail }) {
  const session = useSession();
  // Narrowing an existing relation writes it, so it needs coordination on in this ticket's workspace.
  const canNarrow = labEnabled(session.labs, "coordination", detail.workspace);
  return (
    <span className="flex min-w-0 flex-col gap-1" data-uses="">
      {uses.map((use) => (
        <span key={`${use.workspace}/${use.ref}`} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5" data-use={use.ref} data-state={use.state}>
          <SourceKindIcon kind={use.kind} />
          <button
            type="button"
            className="focus-ring min-w-0 truncate rounded-sm text-left enabled:hover:underline"
            disabled={!use.workspace || (session.mode === "workspace" && use.workspace !== session.workspaces[0]?.slug)}
            onClick={() => use.workspace && session.open(use.workspace, use.ref)}
          >
            {use.source}
          </button>
          <Rev pill={use.pill} />
          {use.followUpRef || use.verifiedVia ? (
            <FollowUpHint followUpRef={use.followUpRef} verifiedVia={use.verifiedVia} revision={use.revision} workspace={detail.workspace} className="text-label" />
          ) : (
            <VerdictWord verdict={use.compatibility} figure={false} className="text-label" />
          )}
          {use.speculative ? <span className="text-caption text-text-tertiary">speculative</span> : null}
          {use.narrowed && !use.followUpRef && !use.verifiedVia ? (
            <span className="w-full text-caption text-text-tertiary" data-use-narrowed="">
              {use.narrowed.spared
                ? `${use.revision ?? "The change"} changed nothing it watches`
                : `${use.narrowed.matched} of ${use.narrowed.total} changed files match`}
            </span>
          ) : null}
          {use.hint ? <span className="w-full text-caption text-text-tertiary">{use.hint}</span> : null}
          {canNarrow && (use.kind === "paths" || use.kind === "tags") ? (
            <NarrowWatches
              ws={detail.workspace}
              consumer={detail.issue.identifier}
              producer={use.ref}
              type={use.type}
              paths={use.watches}
              suggestions={use.sourceTracks}
              ticket={detail.issue.identifier}
              onSaved={() => session.refresh()}
              trigger={
                <button type="button" className="focus-ring rounded-sm text-caption text-text-tertiary hover:text-foreground hover:underline" data-narrow-use={use.ref}>
                  Narrow what it watches
                </button>
              }
            />
          ) : null}
        </span>
      ))}
    </span>
  );
}

function IdeaRows({ detail }: { detail: IssueDetail }) {
  const unified = useUnifiedWorkflow();
  const record = planRecordOf(detail)!;
  const { idea } = record;
  return (
    <>
      <PropertyRow label={unified ? "Roadmap" : "Horizon"}>{record.horizon ? <span>◇ {record.horizon.name}</span> : <EmptyValue>Not scheduled</EmptyValue>}</PropertyRow>
      <PropertyRow label="Part of">{record.parent ? <span className="min-w-0 truncate">{record.parent.title}</span> : <EmptyValue>Top level</EmptyValue>}</PropertyRow>
      <PropertyRow label="Planned">
        {idea.planned.start || idea.planned.target ? (
          <span>{planWindowWords(idea.planned)}</span>
        ) : (
          <EmptyValue>Not planned</EmptyValue>
        )}
      </PropertyRow>
      <PropertyRow label="Updated">
        <RelativeTime iso={detail.issue.updatedAt} inSentence />
      </PropertyRow>
      <PropertyRow label="Created">
        <RelativeTime iso={detail.issue.createdAt} inSentence />
      </PropertyRow>
      {hasProvenance(detail) ? (
        <PropertyRow label="Came from" id="came-from" span>
          <ProvenanceChips detail={detail} variant="value" />
        </PropertyRow>
      ) : null}
    </>
  );
}

/** "Mar 1 – Apr 2, 2027", "from Mar 1, 2027", "by Apr 2, 2027": a planned window in words. */
export function planWindowWords(window: { start: string | null; target: string | null }): string {
  if (window.start && window.target) return `${dayLabel(window.start, false)} – ${dayLabel(window.target)}`;
  if (window.start) return `from ${dayLabel(window.start)}`;
  return window.target ? `by ${dayLabel(window.target)}` : "";
}

/**
 * The branch, set in mono, its base and where it was read from, and Copy. The note about a
 * missing GitHub connection is not here: Connections owns it, where it has an action.
 */
function BranchValue({ branch }: { branch: NonNullable<IssueDetail["branch"]> }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5" data-branch={branch.source}>
      <span className="min-w-0 font-mono text-label wrap-anywhere text-foreground">{branch.name}</span>
      {branch.base ? <span className="shrink-0 text-label text-text-tertiary">{`· base ${branch.base}`}</span> : null}
      {branch.source === "comment" ? <span className="shrink-0 text-label text-text-tertiary">· from a comment</span> : null}
      <CopyValue value={branch.name} label="Copy the branch name" />
    </span>
  );
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : "Copy"}
      data-copy-value=""
      onClick={() => {
        const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
        clipboard?.writeText(value).then(
          () => setCopied(true),
          () => setCopied(false),
        );
      }}
      className="focus-ring relative inline-flex size-6 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-foreground pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-2.5 pointer-coarse:before:content-['']"
    >
      {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
    </button>
  );
}

// ─────────────────────────────────────────────────────────────── the three forms

/** The drawer's form: a sunken panel under the facts line, open on demand. */
export function PropertiesPanel({ detail, mode, refresh, id }: { detail: IssueDetail; mode: UiMode; refresh: () => void; id?: string }) {
  return (
    <section id={id} aria-label="Properties" data-properties-panel="" className="staple-properties-panel mt-2.5 rounded-[10px] bg-surface-sunken px-4 py-3">
      <Properties detail={detail} form="panel" mode={mode} refresh={refresh} />
    </section>
  );
}

/** The expanded page's form: the sticky 280px rail, always open. */
export function PropertiesRail({ detail, mode, refresh, className }: { detail: IssueDetail; mode: UiMode; refresh: () => void; className?: string }) {
  return (
    <aside aria-label="Properties" data-detail-rail="" className={cn("staple-properties-rail", className)}>
      <h3 aria-hidden className="m-0 mb-2 text-label font-medium text-text-secondary">
        Properties
      </h3>
      <Properties detail={detail} form="rail" mode={mode} refresh={refresh} />
    </aside>
  );
}

/**
 * The phone's form: a bottom sheet over the drawer. Radix Dialog traps the focus, Escape and a
 * tap on the scrim close it, and phone Back closes it before it closes the drawer.
 */
export function PropertiesSheet({
  detail,
  mode,
  refresh,
  open,
  onOpenChange,
}: {
  detail: IssueDetail;
  mode: UiMode;
  refresh: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  useBackToClose(open, () => onOpenChange(false));
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title="Properties" name="properties" className="staple-properties-sheet">
      <div className="px-2 pb-2">
        <Properties detail={detail} form="sheet" mode={mode} refresh={refresh} />
      </div>
    </BottomSheet>
  );
}
