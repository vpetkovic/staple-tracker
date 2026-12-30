/**
 * The Plan tab: an idea's plan as the person shapes it, in the shared drawer, read as a document
 * (STA-810 §5, Plan).
 *
 * What it needs first leads ("Where it stands", PlanStanding.tsx, a sunken fill), then one
 * compact line for its schedule, then its work once started, then a line of section links that
 * sticks under the tab strip, and the plan's sections (PlanSections.tsx) under the shared
 * heading, the decisions, the sub-ideas, what it waits on, its research, its open questions, and
 * the rare actions last. The layout follows the tab's own width with a container query
 * (`@container/plantab`), compact under 512px of content, which is a 560px drawer less its
 * gutters: the drawer can be a full page or a phone's sheet.
 *
 * Horizon, Part of and Planned read on the header's facts line and in Properties; they are edited
 * here, so the schedule line stays, as one quiet line of editors rather than a property grid.
 *
 * Every editor here renders only when the record's lifecycle state offers its action (`offers`,
 * from the core table through the payload): a raw idea shows no horizon or dates to set, a
 * shipped one shows its plan read-only, and nothing is offered that the store would refuse.
 * Maturity moves and promotion are the header's buttons. What is derived (stage, progress,
 * actual dates, lateness) is shown, never edited.
 */
import { ChevronDown, Link2, Octagon, Unlink } from "lucide-react";
import "./documents-plan.css";
import { useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import type { BlockerRefData, IdeaDetailData, PlanData } from "@/lib/plan-types";
import { useSession } from "@/lib/session";
import { useDelivery, usePlanTab } from "./use-plan-tab";
import { cn } from "@/lib/utils";
import { dayLabel, descendantsOf } from "@/views/plan/plan-model";
import { Flag, Progress, StateGlyph } from "@/views/plan/plan-parts";
import { offers } from "../plain-actions";
import { STATE_WORDS, type PlanWrite } from "../plan-record";
import { DetailRow, DetailRows, SectionHeading } from "../parts";
import { AddLine, FoldButton, PlanSectionsView, Section } from "./PlanSections";
import { Questions, WhereItStands } from "./PlanStanding";
import { datedDecision, planSectionsOf, type PlanSectionEntry, type PlanSectionId } from "./plan-tab-model";
import type { TabProps } from "./registry";
import { useTabOverflow } from "./use-tab-overflow";
import { useFieldText, useUnifiedWorkflow } from "@/lib/unified-workflow";

export function PlanTab(props: TabProps) {
  const { workspace } = props;
  const { record, plan, write, refusal, notice, rootRef, stick, jump, scaffold } = usePlanTab(props);
  if (!record) return null;
  const { idea } = record;
  // Started or shipped: the work in the tracker is what it is now, so it comes right under the properties.
  const workFirst = idea.state === "started" || idea.state === "shipped";
  return (
    <div ref={rootRef} className="@container/plantab staple-plan-tab min-w-0 space-y-7" style={{ "--plan-stick": `${stick}px` } as CSSProperties} data-plan-tab={idea.id} data-plan-state={idea.state}>
      {refusal ? <GuardRefusal refusal={refusal} /> : null}
      <div className="min-w-0 space-y-3">
        <WhereItStands record={record} write={write} onJump={jump} scaffold={scaffold} />
        <Fields record={record} plan={plan} write={write} />
        {notice ? <p role="status" className="text-body text-text-secondary">{notice}</p> : null}
      </div>
      {workFirst ? <Work record={record} write={write} /> : null}
      <SectionNav record={record} onJump={jump} />
      <PlanSectionsView record={record} write={write} />
      <Decisions record={record} write={write} />
      <SubIdeas record={record} workspace={workspace} />
      <Blockers record={record} workspace={workspace} write={write} />
      {workFirst ? null : <Work record={record} write={write} />}
      <Research record={record} write={write} />
      <Questions record={record} write={write} />
      <RareActions record={record} write={write} />
    </div>
  );
}

/**
 * One link per section in plan order, on one sticky line under the tab strip: in the text colour
 * where the section has content, starred where shaping requires it, with a count for lists. Any
 * trailing sections that do not fit fold under More, matching the drawer's main tab strip at every
 * width (never wrapping onto an orphan second line on desktop or clipping off-screen on phone).
 */
const PLAN_CHIP_CLASS =
  "focus-ring-inset relative inline-flex h-[34px] min-h-0 shrink-0 items-center gap-1 rounded-md px-2 text-label whitespace-nowrap hover:text-foreground disabled:cursor-default disabled:hover:text-text-tertiary pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:content-['']";

function PlanChipLabel({ entry, decorative = false }: { entry: PlanSectionEntry; decorative?: boolean }) {
  return (
    <>
      {entry.label}
      {entry.star ? (
        <>
          <span aria-hidden className="text-[10px] text-flag-todo">
            ★
          </span>
          {decorative ? null : <span className="sr-only">, required</span>}
        </>
      ) : null}
      {entry.count !== null ? <span className="text-text-tertiary tabular-nums">{entry.count}</span> : null}
      {decorative || entry.filled ? null : <span className="sr-only">, not written</span>}
    </>
  );
}

function SectionNav({ record, onJump }: { record: IdeaDetailData; onJump: (id: PlanSectionId) => void }) {
  const { completeness: c, idea } = record;
  const entries = useMemo(() => planSectionsOf(record), [record]);
  const { containerRef, measureRef, overflowIds } = useTabOverflow(entries);
  const pendingJump = useRef<PlanSectionId | null>(null);
  const overflow = entries.filter((entry) => overflowIds.includes(entry.id));
  const reachable = (entry: PlanSectionEntry) => entry.filled || offers(idea, entry.id === "decisions" ? "decide" : "edit");

  return (
    <nav
      aria-label="Plan sections"
      className="staple-plan-nav staple-plan-subnav sticky z-[5] border-b border-border bg-card"
      data-plan-section-nav
      data-plan-completeness={`${c.starred}/${c.starredTotal}`}
      data-overflow={overflow.length ? "" : undefined}
    >
      <span className="sr-only">
        {c.starred} of {c.starredTotal} required sections, {c.filled} of {c.total} in all
      </span>
      <div ref={containerRef} className="staple-plan-subnav-row flex min-w-0 items-center gap-x-0.5">
        {entries.map((entry) => (
          <button
            key={entry.id}
            type="button"
            disabled={!reachable(entry)}
            hidden={overflowIds.includes(entry.id) || undefined}
            onClick={() => onJump(entry.id)}
            data-plan-chip={entry.id}
            data-filled={entry.filled ? "" : undefined}
            data-required={entry.star ? "" : undefined}
            title={reachable(entry) ? undefined : "Not written"}
            className={cn(PLAN_CHIP_CLASS, entry.filled ? "text-text-secondary" : "text-text-tertiary")}
          >
            <PlanChipLabel entry={entry} />
          </button>
        ))}

        {overflow.length ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-plan-sections-more=""
                aria-label={`More sections, ${overflow.length}`}
                className={cn(PLAN_CHIP_CLASS, "ml-auto text-text-secondary")}
              >
                More
                <span className="text-text-tertiary tabular-nums">{overflow.length}</span>
                <ChevronDown aria-hidden className="size-3.5 text-text-tertiary" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="min-w-[12.5rem] p-1"
              onCloseAutoFocus={(event) => {
                const target = pendingJump.current;
                if (!target) return;
                pendingJump.current = null;
                // Jump after Radix tears down its modal FocusScope so focus lands on the target anchor.
                event.preventDefault();
                requestAnimationFrame(() => onJump(target));
              }}
            >
              {overflow.map((entry) => {
                const canJump = reachable(entry);
                return (
                  <DropdownMenuItem
                    key={entry.id}
                    data-plan-sections-more-item={entry.id}
                    disabled={!canJump}
                    className={cn("h-9 min-h-0 px-2.5 text-body pointer-coarse:min-h-9", entry.filled ? "text-foreground" : "text-text-tertiary")}
                    onSelect={() => {
                      pendingJump.current = entry.id;
                    }}
                  >
                    <span className="inline-flex items-center gap-1">
                      {entry.label}
                      {entry.star ? (
                        <span aria-hidden className="text-[10px] text-flag-todo">
                          ★
                        </span>
                      ) : null}
                    </span>
                    {entry.count !== null ? <span className="ml-auto pl-3 text-label text-text-tertiary tabular-nums">{entry.count}</span> : null}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        <div ref={measureRef} aria-hidden inert className="staple-plan-subnav-measure flex items-center gap-x-0.5">
          {entries.map((entry) => (
            <span key={entry.id} className={PLAN_CHIP_CLASS}>
              <PlanChipLabel entry={entry} decorative />
            </span>
          ))}
          <span className={PLAN_CHIP_CLASS}>
            More
            <span className="text-text-tertiary tabular-nums">{Math.max(1, entries.length)}</span>
            <ChevronDown aria-hidden className="size-3.5" />
          </span>
        </div>
      </div>
    </nav>
  );
}

/**
 * A native date field that reads as formatted text (or quiet placeholder) on every browser,
 * including iOS Safari where an empty `<input type="date">` otherwise renders blank.
 */
function QuietDate({ value, placeholder, className, onClick, onKeyDown, ...props }: Omit<ComponentProps<"input">, "type" | "value"> & { value: string; placeholder: string }) {
  const openPicker = (input: HTMLInputElement) => {
    try {
      input.showPicker?.();
    } catch {
      // Browsers without showPicker or without a user gesture fall back to native focus/input.
    }
  };
  return (
    <span
      className={cn(
        "relative inline-flex h-8 max-w-full min-w-0 items-center rounded-md px-1.5 text-body hover:bg-surface-hover has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-ring",
        value ? "text-foreground" : "text-text-tertiary",
        className,
      )}
    >
      <span aria-hidden className="truncate whitespace-nowrap tabular-nums">
        {value ? dayLabel(value) : placeholder}
      </span>
      <input
        type="date"
        value={value}
        className="absolute inset-0 size-full min-h-0 cursor-pointer opacity-0 pointer-coarse:-inset-y-1.5 pointer-coarse:-inset-x-0.5 pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:text-[16px]"
        onClick={(event) => {
          onClick?.(event);
          if (!event.defaultPrevented) openPicker(event.currentTarget);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (!event.defaultPrevented && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            openPicker(event.currentTarget);
          }
        }}
        {...props}
      />
    </span>
  );
}

/**
 * A select that reads as its chosen option's words with a caret: the native control lies over
 * them, transparent, so the picker, the keyboard and the accessible name are the platform's.
 */
function QuietSelect({ options, value, className, ...props }: Omit<ComponentProps<"select">, "children" | "value"> & { value: string; options: Array<{ value: string; label: string }> }) {
  const chosen = options.find((option) => option.value === value)?.label ?? "";
  const fieldText = useFieldText("native");
  return (
    <span className={cn("relative inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-body text-foreground hover:bg-surface-hover has-[select:focus-visible]:ring-2 has-[select:focus-visible]:ring-ring", className)}>
      <span aria-hidden className="truncate">
        {chosen}
      </span>
      <ChevronDown aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
      <select value={value} className={cn("absolute inset-0 size-full min-h-0 cursor-pointer pointer-coarse:-inset-y-1.5 pointer-coarse:h-11 pointer-coarse:text-[16px] appearance-none opacity-0", fieldText)} {...props}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}

const horizonWords = (horizon: { name: string; date: string | null }) => `◇ ${horizon.name}${horizon.date ? ` · ${dayLabel(horizon.date)}` : ""}`;
const windowWords = (start: string | null, end: string | null) => `${start ? dayLabel(start, false) : "…"} – ${end ? dayLabel(end) : "…"}`;

/**
 * Horizon, Part of and Planned on one quiet line, each edited in place where the lifecycle offers
 * it; Baseline (when it differs) and Actual read-only after them. The header's facts line reads
 * the same values; this line is where they change.
 */
function Fields({ record, plan, write }: { record: IdeaDetailData; plan: PlanData | null; write: PlanWrite }) {
  const { idea } = record;
  const ref = idea.id;
  const save = (body: Record<string, unknown>) => void write("update", { ref, ...body });
  const below = new Set(plan ? descendantsOf(plan, idea).map((other) => other.id) : []);
  const parents = (plan?.ideas ?? []).filter((other) => other.id !== idea.id && !below.has(other.id) && other.state !== "dropped" && !other.promoted);
  const started = idea.stage === "started" || idea.stage === "shipped";
  const horizon = plan?.horizons.find((h) => h.id === idea.horizonId) ?? record.horizon;
  const scheduleLabel = useUnifiedWorkflow() ? "Roadmap" : "Horizon";
  const later = idea.state === "raw" ? "After it is explored" : null;
  const baseline = idea.baseline && (idea.baseline.start !== idea.planned.start || idea.baseline.target !== idea.planned.target) ? idea.baseline : null;
  return (
    <dl aria-label="Schedule" className="staple-plan-fields m-0 flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1 text-body" data-plan-fields>
      <Field label={scheduleLabel} id="horizon">
        {offers(idea, "schedule") && plan ? (
          <QuietSelect
            aria-label={scheduleLabel}
            value={idea.horizonId ?? ""}
            // An archived horizon takes no work (History's), unless it is the one this record is on.
            options={[{ value: "", label: "Not scheduled" }, ...plan.horizons.filter((option) => !option.archived || option.id === idea.horizonId).map((option) => ({ value: option.id, label: horizonWords(option) }))]}
            onChange={(event) => save({ horizon: event.target.value || null })}
            className="-ml-1.5"
            data-plan-detail-horizon
          />
        ) : (
          <span data-plan-field="horizon">{horizon ? horizonWords(horizon) : <Quiet>{later ?? "Not scheduled"}</Quiet>}</span>
        )}
      </Field>
      <Field label="Part of" id="parent">
        {offers(idea, "reparent") && plan ? (
          <QuietSelect
            aria-label="Part of"
            value={idea.parentId ?? ""}
            options={[{ value: "", label: "Top level" }, ...parents.map((other) => ({ value: other.id, label: other.title }))]}
            onChange={(event) => save({ parent: event.target.value || null })}
            className="-ml-1.5 max-w-[16rem]"
            data-plan-detail-parent
          />
        ) : (
          <span data-plan-field="parent" className="max-w-[16rem] truncate">{record.parent?.title ?? <Quiet>Top level</Quiet>}</span>
        )}
      </Field>
      <Field label="Planned" id="planned">
        {offers(idea, "plan_dates") ? (
          <span className="-ml-1.5 inline-flex min-w-0 flex-wrap items-center gap-x-0.5">
            <QuietDate aria-label="Planned start" placeholder="Start" value={idea.planned.start ?? ""} max={idea.planned.target ?? undefined} onChange={(event) => save({ plannedStart: event.target.value || null })} data-plan-detail-start />
            <span aria-hidden className="text-text-tertiary">
              –
            </span>
            <QuietDate aria-label="Planned target" placeholder="Target" value={idea.planned.target ?? ""} min={idea.planned.start ?? undefined} onChange={(event) => save({ plannedTarget: event.target.value || null })} data-plan-detail-target />
          </span>
        ) : (
          <span data-plan-field="planned">{idea.planned.start || idea.planned.target ? windowWords(idea.planned.start, idea.planned.target) : <Quiet>{later ?? "Not planned"}</Quiet>}</span>
        )}
      </Field>
      {baseline ? (
        <Field label="Baseline" id="baseline">
          <span data-plan-detail-baseline>{windowWords(baseline.start, baseline.target)}</span>
        </Field>
      ) : null}
      {started ? (
        <Field label="Actual" id="actual">
          <span>
            {idea.actual.start ? dayLabel(idea.actual.start, false) : "not begun"}
            {" – "}
            {idea.actual.end ? dayLabel(idea.actual.end) : idea.actual.forecastEnd ? `about ${dayLabel(idea.actual.forecastEnd)}` : "open"}
          </span>
        </Field>
      ) : null}
    </dl>
  );
}

/** One field of the schedule line: its name in the quiet register, then its value or editor. */
function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div data-plan-property={id} className="staple-plan-field flex min-h-8 min-w-0 items-center gap-2">
      <dt className="staple-plan-field-label shrink-0 text-label text-text-tertiary">{label}</dt>
      <dd className="m-0 flex min-w-0 flex-1 items-center text-foreground">{children}</dd>
    </div>
  );
}

/** "Nothing here", said quietly and in words rather than as a dash. */
function Quiet({ children }: { children: ReactNode }) {
  return <span className="text-text-tertiary">{children}</span>;
}

/**
 * The three latest decisions, newest first, each with its day where the text starts with one;
 * "Show all" for the rest, and the field that records the next.
 */
function Decisions({ record, write }: { record: IdeaDetailData; write: PlanWrite }) {
  const [all, setAll] = useState(false);
  const decides = offers(record.idea, "decide");
  if (!decides && record.decisions.length === 0) return null;
  const latest = [...record.decisions].reverse();
  const shown = all ? latest : latest.slice(0, 3);
  return (
    <Section label="Decisions" testId="decisions" hint={record.decisions.length > 0 ? String(record.decisions.length) : undefined}>
      {shown.length > 0 ? (
        <ol className="m-0 list-none p-0">
          {shown.map((decision, index) => {
            const { date, text } = datedDecision(decision);
            return (
              <li key={`${index}-${decision}`} className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-2.5 border-t border-border py-2 first:border-t-0 first:pt-0">
                <time dateTime={date ?? undefined} className="pt-px text-label whitespace-nowrap text-text-tertiary">
                  {date ? dayLabel(date, false) : ""}
                </time>
                <p className="m-0 text-reading text-foreground">{text}</p>
              </li>
            );
          })}
        </ol>
      ) : null}
      {record.decisions.length > 3 ? (
        <FoldButton open={all} onToggle={() => setAll((value) => !value)} testId="decisions">
          Show all {record.decisions.length}
        </FoldButton>
      ) : null}
      {decides ? <AddLine placeholder="Record a decision…" onAdd={(text) => write("decision", { ref: record.idea.id, text })} testId="decision" className="mt-2" /> : null}
    </Section>
  );
}

function SubIdeas({ record, workspace }: { record: IdeaDetailData; workspace: string }) {
  const session = useSession();
  if (record.children.length === 0) return null;
  return (
    <Section label="Sub-ideas" hint={String(record.children.length)} testId="children">
      <DetailRows>
        {record.children.map((child) => (
          <DetailRow
            key={child.id}
            data-plan-child={child.id}
            onClick={() => session.open(workspace, child.identifier ?? child.id)}
            lead={<StateGlyph state={child.state} percent={child.percent} />}
            title={child.title}
            done={child.state === "shipped"}
            trailing={
              child.late && child.state !== "shipped" ? <Flag tone="late" /> : child.notStarted ? <Flag tone="notStarted" /> : undefined
            }
            meta={`${STATE_WORDS[child.state] ?? child.state}${child.state === "started" && child.percent !== null ? ` · ${child.percent}%` : ""}`}
          />
        ))}
      </DetailRows>
    </Section>
  );
}

/**
 * The plan records it waits on, and those that wait on it. Until each it is blocked by has
 * shipped or been dropped, its Scaffold and Promote are held back and its plan step waits. Text in
 * its Dependencies section names records too; only these edges hold Scaffold back.
 */
function Blockers({ record, workspace, write }: { record: IdeaDetailData; workspace: string; write: PlanWrite }) {
  const session = useSession();
  const { idea } = record;
  const ref = idea.id;
  const blockedBy = record.blockedBy ?? [];
  const blocks = record.blocks ?? [];
  const editable = offers(idea, "edit");
  if (!editable && blockedBy.length === 0 && blocks.length === 0) return null;
  return (
    <Section label="Blocked by" testId="blockers" hint={blockedBy.length > 0 ? String(blockedBy.length) : undefined}>
      <p className="m-0 mb-2 text-label text-text-tertiary">Ideas it waits on: until each has shipped or been dropped, it is not scaffolded.</p>
      <BlockerRows refs={blockedBy} kind="blocked-by" onOpen={(entry) => session.open(workspace, entry.identifier ?? entry.id)} onRemove={editable ? (blocker) => void write("blocker", { ref, blocker, remove: true }) : null} />
      {editable ? (
        <AddLine
          placeholder="Wait on an idea by its number (I-12)"
          onAdd={(blocker) => write("blocker", { ref, blocker })}
          testId="add-blocker"
          icon={<Octagon className="size-3.5 shrink-0" aria-hidden />}
          button="Add"
          className="mt-2"
        />
      ) : null}
      {blocks.length > 0 ? (
        <>
          <SectionHeading as="h4" count={blocks.length} className="mt-4">
            Blocks
          </SectionHeading>
          <BlockerRows refs={blocks} kind="blocks" onOpen={(entry) => session.open(workspace, entry.identifier ?? entry.id)} onRemove={null} />
        </>
      ) : null}
    </Section>
  );
}

function BlockerRows({ refs, kind, onOpen, onRemove }: { refs: BlockerRefData[]; kind: "blocked-by" | "blocks"; onOpen: (entry: BlockerRefData) => void; onRemove: ((id: string) => void) | null }) {
  if (refs.length === 0) return null;
  return (
    <ul className="-mx-2 m-0 list-none p-0" data-plan-blockers={kind}>
      {refs.map((entry) => (
        <li key={entry.id} className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-body hover:bg-surface-hover" data-plan-blocker={entry.number ?? entry.id}>
          {entry.missing ? (
            <span className="min-w-0 flex-1 truncate text-label text-text-tertiary">
              <Flag tone="notStarted">missing</Flag> <span className="font-mono">{entry.id}</span>
            </span>
          ) : (
            <button type="button" className="focus-ring flex min-w-0 flex-1 items-center gap-2 rounded text-left hover:text-foreground pointer-coarse:min-h-11" onClick={() => onOpen(entry)}>
              {entry.state ? <StateGlyph state={entry.state} percent={null} /> : null}
              <span className="shrink-0 font-mono text-label text-text-tertiary">{entry.identifier ?? entry.number}</span>
              <span className="min-w-0 flex-1 truncate" title={entry.title}>
                {entry.title}
              </span>
              <span className="shrink-0 text-label text-text-tertiary">{entry.state ? (STATE_WORDS[entry.state] ?? entry.state) : ""}</span>
            </button>
          )}
          {onRemove ? (
            <Button variant="ghost" size="icon" className="size-7 shrink-0 pointer-coarse:size-9" aria-label={`No longer wait on ${entry.number ?? entry.id}`} onClick={() => onRemove(entry.id)} data-plan-unblock={entry.number ?? entry.id}>
              <Unlink aria-hidden className="size-3.5" />
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Its linked work as one list: identifier, title, status, a bar and the percent; unlink where offered; adopt where offered. */
function Work({ record, write }: { record: IdeaDetailData; write: PlanWrite }) {
  const { idea } = record;
  const ref = idea.id;
  const unlinks = offers(idea, "unlink");
  const adopts = offers(idea, "adopt");
  if (!adopts && record.linked.length === 0 && idea.linkCount === 0) return null;
  return (
    <Section label="Work in the tracker" testId="work" hint={record.linked.length > 0 ? String(record.linked.length) : undefined}>
      {record.linked.length === 0 && idea.linkCount > 0 ? <p className="m-0 text-label text-text-tertiary">{idea.promoted ? "This record is the epic; its tasks are its work." : "Linked through its sub-ideas."}</p> : null}
      <LinkRows links={record.linked} onUnlink={unlinks ? (issue) => void write("unlink", { ref, issue }) : null} kind="work" />
      {adopts ? <AddLine placeholder="Adopt an issue by its identifier" onAdd={(issue) => write("adopt", { ref, issue })} testId="adopt" icon={<Link2 className="size-3.5 shrink-0" aria-hidden />} button="Adopt" className="mt-2" /> : null}
    </Section>
  );
}

/**
 * Research and proofs of concept linked to it, as their own list: the same rows as its work, and
 * nothing it is measured by. Linking one starts nothing and counts toward no progress or horizon.
 */
function Research({ record, write }: { record: IdeaDetailData; write: PlanWrite }) {
  const { idea } = record;
  const ref = idea.id;
  const unified = useUnifiedWorkflow();
  const links = record.exploration ?? [];
  const unlinks = offers(idea, "unlink_research");
  const adds = offers(idea, "link_research");
  if (!adds && links.length === 0) return null;
  return (
    <Section label="Research and POCs" testId="research" hint={links.length > 0 ? String(links.length) : undefined}>
      <p className="m-0 mb-2 text-label text-text-tertiary">{unified ? "Exploration work does not start the idea or count toward its progress or milestone." : "Exploration work: it does not start the idea or count toward its progress or horizon."}</p>
      <LinkRows links={links} onUnlink={unlinks ? (issue) => void write("unlink", { ref, issue }) : null} kind="research" />
      {adds ? (
        <AddLine
          placeholder="Link research by its identifier"
          onAdd={(issue) => write("adopt", { ref, issue, purpose: "exploration" })}
          testId="link-research"
          icon={<Link2 className="size-3.5 shrink-0" aria-hidden />}
          button="Link"
          className="mt-2"
        />
      ) : null}
    </Section>
  );
}

/** Linked issues as rows: identifier, title, status, a bar and the percent, or a missing row; unlink when given. */
function LinkRows({ links, onUnlink, kind }: { links: IdeaDetailData["linked"]; onUnlink: ((issue: string) => void) | null; kind: "work" | "research" }) {
  if (links.length === 0) return null;
  return (
    <ul className="-mx-2 m-0 list-none p-0" data-plan-links={kind}>
      {links.map((link) => (
        <li key={link.id} className="staple-plan-link grid min-h-9 items-center gap-x-3 gap-y-1 rounded-lg px-2 py-1.5 text-body hover:bg-surface-hover" data-plan-link={link.identifier} data-plan-link-missing={link.missing || undefined}>
          {link.missing ? (
            <div className="staple-plan-link-wide min-w-0">
              <div className="flex items-center gap-1.5">
                <Flag tone="notStarted">missing</Flag>
                <span className="truncate font-mono text-label text-text-tertiary">{link.id}</span>
              </div>
              <div className="mt-0.5 text-caption text-text-tertiary">This issue is no longer on this device. The idea keeps its stage; unlink it if it is gone for good.</div>
            </div>
          ) : (
            <>
              <span className="font-mono text-label text-text-tertiary">{link.identifier}</span>
              <span className="min-w-0 truncate" title={link.title}>
                {link.title}
              </span>
              <span className="staple-plan-wide truncate text-label text-text-tertiary">{link.status.replace(/_/g, " ")}</span>
              {/* The server's percent: a cancelled issue has no leaves to split, and still reads done. */}
              <Progress percent={link.percent} className="staple-plan-link-bar mt-0" />
            </>
          )}
          {onUnlink ? (
            <Button variant="ghost" size="icon" className="staple-plan-link-unlink size-7 pointer-coarse:size-9" aria-label={`Unlink ${link.identifier}`} onClick={() => onUnlink(link.id)} data-plan-unlink={link.identifier}>
              <Unlink aria-hidden className="size-3.5" />
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * The rare actions, quiet, at the end of the tab: "Delivered outside the tracker…" opens the
 * form that marks it (the day, a note, Mark delivered) in place. Everything else rare is in ⋯.
 */
function RareActions({ record, write }: { record: IdeaDetailData; write: PlanWrite }) {
  const { idea } = record;
  const { open, setOpen, today, on, setOn, note, setNote, busy, mark } = useDelivery(idea.id, write);
  if (idea.delivered || !offers(idea, "mark_delivered")) return null;
  return (
    <div className="border-t border-border pt-3" data-plan-rare>
      {open ? (
        <div data-plan-delivered-form>
          <h3 className="m-0 text-body font-semibold text-foreground">Delivered outside the tracker</h3>
          <p className="m-0 mt-1 text-label text-text-secondary">Work that shipped before or outside the tracker: it reads shipped, with no ticket.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input type="date" autoFocus aria-label="Delivered on" className="h-9 rounded-md border bg-field px-2 pointer-coarse:text-[16px]" value={on} max={today} onChange={(event) => setOn(event.target.value)} data-plan-delivered-on />
            <Button size="sm" disabled={busy || on === ""} onClick={() => void mark()} data-plan-action="mark_delivered">
              Mark delivered
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
          <Textarea className="mt-2 min-h-16" placeholder="A note: where and how it was delivered (optional)" value={note} onChange={(event) => setNote(event.target.value)} data-plan-delivered-note />
        </div>
      ) : (
        <Button variant="ghost" size="sm" className="-ml-2.5 text-text-secondary" aria-expanded={false} onClick={() => setOpen(true)} data-plan-delivered-open>
          Delivered outside the tracker…
        </Button>
      )}
    </div>
  );
}
