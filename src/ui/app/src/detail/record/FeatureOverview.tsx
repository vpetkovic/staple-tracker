/**
 * A FEATURE'S OVERVIEW (DESIGN-SPEC §6.3 "Overview follows the state", §7.1; mockups 04, 04c):
 * the record page always opens here, and what it says follows where the feature is.
 *
 *   Before work (Raw, Exploring, Shaped) — what the next step needs: to explore, to shape, or
 *     ready to scaffold; its questions; and on the right what done means and the breakdown.
 *   Started — Needs you across the top, then In flight, Next up, Waiting on and Sub-features;
 *     on the right Goal and acceptance, and Process once a flow applies.
 *   Not started (a plain epic nothing under has begun) — says so first, then Started's blocks.
 *   Shipped — what shipped, by sub-feature; the acceptance; the latest decisions.
 *   Dropped — why, from its latest decisions; Restore is the header's.
 *
 * Every action is one the record's state offers (its plan actions, from the server); Scaffold is
 * never one click, it opens the Plan tab's preview. The page's own tab (tabs/registry.ts).
 */
import { CircleCheck, CircleDashed, CircleHelp, Workflow } from "lucide-react";
import type { ReactNode } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { StatusIcon, TaskList } from "@/components/task-list";
import { TrackGlyph } from "@/components/plain/FeatureTrack";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/lib/markdown";
import type { IdeaDetailData } from "@/lib/plan-types";
import { openRecordPage } from "@/lib/record-page";
import { useSession } from "@/lib/session";
import { statusCategory } from "@/lib/settings";
import type { FeatureProcess, IssueRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { dayLabel } from "@/views/plan/plan-model";
import { MarkedCriteria } from "../MilestoneGoal";
import { DetailCard, SectionHeading, useNow } from "../parts";
import { offers, planActionItems, type PlanItem } from "../plain-actions";
import { planRecordOf, usePlanWrite, type PlanWrite } from "../plan-record";
import { openDetailTab } from "../tabs/open-tab";
import { datedDecision } from "../tabs/plan-tab-model";
import type { TabProps } from "../tabs/registry";
import { featureFacts, stateGlyphModel } from "./record-model";
import { plannedTotal, type WorkSection } from "./feature-work-model";
import { goalAndAcceptance, latestDecisions, NEXT_UP_SHOWN, openQuestions, overviewLayout, processWords, startedLists, whatShipped, type WaitingOn } from "./feature-overview-model";
import { startScaffold, useFeatureWork } from "./use-feature-work";
import { BUTTON_TAP } from "./record-taps";

export function FeatureOverview({ detail, workspace, onAuthError, refresh }: TabProps) {
  const session = useSession();
  const work = useFeatureWork(detail, workspace, onAuthError);
  const { write, refusal } = usePlanWrite(workspace, refresh);
  const facts = featureFacts(detail, statusCategory);
  const layout = overviewLayout(facts.state);
  const record = planRecordOf(detail);
  const subs = work.sections.filter((section) => section.sub !== null);
  const openSub = (ref: string, title: string) => openRecordPage(session, detail.workspace, ref, { crumb: { noun: "Features", title } });

  return (
    <div className="flex flex-col gap-6 md:gap-7" data-feature-overview={layout} data-feature-state={facts.state}>
      {refusal ? <GuardRefusal refusal={refusal} /> : null}
      {layout === "started" ? (
        <StartedOverview detail={detail} record={record} live={work.live} subs={subs} write={write} onOpenSub={openSub} />
      ) : layout === "not-started" ? (
        <>
          <p className="m-0 text-body text-text-secondary" data-feature-not-started="">
            Not started. Nothing under it has begun yet.
          </p>
          <StartedOverview detail={detail} record={record} live={work.live} subs={subs} write={write} onOpenSub={openSub} />
        </>
      ) : layout === "shipped" ? (
        <TwoColumns
          left={<WhatShipped sections={work.sections} />}
          right={
            <>
              <GoalAndAcceptance detail={detail} heading="Acceptance" shipped />
              <LatestDecisions detail={detail} />
            </>
          }
        />
      ) : layout === "dropped" ? (
        <Block heading="Why it was dropped">
          {latestDecisions(detail).length > 0 ? <DecisionList decisions={latestDecisions(detail)} /> : <p className="m-0 text-body text-text-secondary">No reason was recorded. Restore it to pick it up again.</p>}
        </Block>
      ) : record ? (
        <BeforeWork detail={detail} record={record} write={write} sections={work.sections} />
      ) : (
        <p className="m-0 text-body text-text-secondary">No work yet. Add a task to it.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- layout

/** Two columns only where the lists keep their whole titles beside them (DESIGN-SPEC §6.3); narrower, one. */
function TwoColumns({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-6 md:gap-7 xl:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
      <div className="flex min-w-0 flex-col gap-6 md:gap-7" data-overview-column="left">
        {left}
      </div>
      <div className="flex min-w-0 flex-col gap-6 md:gap-7" data-overview-column="right">
        {right}
      </div>
    </div>
  );
}

/** Keep the heading id stable for the section it names. */
function Block({ heading, count, action, children, id }: { heading: string; count?: number | string | null; action?: ReactNode; children: ReactNode; id?: string }) {
  const headingId = `overview-${id ?? heading.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section aria-labelledby={headingId} data-overview-block={id ?? heading}>
      <SectionHeading id={headingId} count={count} action={action} className="flex-wrap">
        {heading}
      </SectionHeading>
      {children}
    </section>
  );
}

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <DetailCard padded={false} className={cn("overflow-hidden", className)}>{children}</DetailCard>;
}

function TextLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="focus-ring relative rounded-sm text-label text-text-secondary underline-offset-2 hover:text-foreground hover:underline pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-3.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']">
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- started

function StartedOverview({
  detail,
  record,
  live,
  subs,
  write,
  onOpenSub,
}: {
  detail: TabProps["detail"];
  record: IdeaDetailData | null;
  live: IssueRow[];
  subs: WorkSection[];
  write: PlanWrite;
  onOpenSub: (ref: string, title: string) => void;
}) {
  const session = useSession();
  const lists = startedLists(live, statusCategory, session.issues.data ?? []);
  const questions = openQuestions(detail);
  const needsYouCount = lists.needsYou.length + questions.length;
  const nextShown = lists.nextUp.slice(0, NEXT_UP_SHOWN);
  const nextAfter = new Map(nextShown.map((entry) => [entry.row.issue.id, entry.after]));
  // Started before the plan was shaped: what shaping still needs comes after Needs you.
  const unshaped = record !== null && record.idea.maturity !== "shaped";
  return (
    <>
      {needsYouCount > 0 ? (
        <Block heading="Needs you" count={needsYouCount} id="needs-you">
          <Card>
            {lists.needsYou.length > 0 ? (
              <TaskList label="Needs you" preset="panel" rows={lists.needsYou} captionOf={(row) => (statusCategory(row.issue.status) === "gated" ? "Waiting for your approval" : "Waiting for your review")} onOpen={session.open} />
            ) : null}
            {questions.map((question) => (
              <div key={question} className={cn("flex min-h-12 items-center gap-3 px-4 py-2", lists.needsYou.length > 0 && "border-t")} data-overview-question="">
                <CircleHelp aria-hidden className="size-4 shrink-0 text-[var(--status-task-in_progress)]" />
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-body">{question}</p>
                  <p className="m-0 text-label text-text-tertiary">Open question on the plan</p>
                </div>
                <Button size="sm" variant="outline" className={BUTTON_TAP} onClick={() => openDetailTab("plan")}>
                  Answer
                </Button>
              </div>
            ))}
          </Card>
        </Block>
      ) : null}
      {unshaped && record ? <ToShape detail={detail} record={record} write={write} /> : null}
      <TwoColumns
        left={
          <>
            <Block heading="In flight" count={lists.inFlight.length} id="in-flight">
              {lists.inFlight.length > 0 ? (
                <Card>
                  <TaskList label="In flight" preset="panel" rows={lists.inFlight} onOpen={session.open} />
                </Card>
              ) : (
                <Quiet>Nothing is being worked on right now.</Quiet>
              )}
            </Block>
            <Block
              heading="Next up"
              count={lists.nextUp.length}
              id="next-up"
              action={lists.nextUp.length > NEXT_UP_SHOWN ? <TextLink onClick={() => openDetailTab("work")}>{`${lists.nextUp.length - NEXT_UP_SHOWN} more in Work`}</TextLink> : null}
            >
              {nextShown.length > 0 ? (
                <Card>
                  <TaskList
                    label="Next up"
                    preset="panel"
                    rows={nextShown.map((entry) => entry.row)}
                    captionOf={(row) => {
                      const after = nextAfter.get(row.issue.id) ?? [];
                      return after.length > 0 ? `after ${after.join(", ")}` : undefined;
                    }}
                    onOpen={session.open}
                  />
                </Card>
              ) : (
                <Quiet>Nothing is waiting to be picked up.</Quiet>
              )}
            </Block>
            {lists.waitingOn.length > 0 ? (
              <Block heading="Waiting on" count={lists.waitingOn.length} id="waiting-on">
                <Card>
                  <ul className="m-0 list-none p-0" aria-label="Waiting on">
                    {lists.waitingOn.map((blocker, index) => (
                      <WaitingRow key={blocker.ref} blocker={blocker} first={index === 0} onOpen={() => session.open(detail.workspace, blocker.ref)} />
                    ))}
                  </ul>
                </Card>
              </Block>
            ) : null}
            {subs.length > 0 ? (
              <Block heading="Sub-features" count={subs.length} id="sub-features">
                <SubFeatureRows subs={subs} onOpen={onOpenSub} />
              </Block>
            ) : null}
          </>
        }
        right={
          <>
            <GoalAndAcceptance detail={detail} heading="Goal and acceptance" />
            <ProcessSlot process={detail.process ?? null} />
          </>
        }
      />
    </>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="m-0 text-body text-text-secondary">{children}</p>;
}

function WaitingRow({ blocker, first, onOpen }: { blocker: WaitingOn; first: boolean; onOpen: () => void }) {
  return (
    <li className={cn("flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5", !first && "border-t")} data-overview-waiting-on={blocker.ref}>
      {blocker.status ? <StatusIcon status={blocker.status} /> : <CircleDashed aria-hidden className="size-4 text-text-tertiary" />}
      <button type="button" onClick={onOpen} className="focus-ring min-w-0 flex-[1_1_12rem] rounded-sm text-left pointer-coarse:min-h-0">
        <span className="mr-2 font-mono text-label text-text-secondary">{blocker.ref}</span>
        <span className="text-body">{blocker.title ?? ""}</span>
      </button>
      {blocker.outside ? (
        <span className="inline-flex h-5 items-center rounded-[6.4px] border px-1.5 text-caption text-text-secondary" data-outside-feature="">
          Outside this feature
        </span>
      ) : null}
      <span className="text-label text-text-tertiary">holds {blocker.holds.join(", ")}</span>
    </li>
  );
}

function SubFeatureRows({ subs, onOpen }: { subs: WorkSection[]; onOpen: (ref: string, title: string) => void }) {
  return (
    <Card>
      <ul className="m-0 list-none p-0" aria-label="Sub-features">
        {subs.map((section, index) => {
          const sub = section.sub!;
          return (
            <li key={section.id} className={cn(index > 0 && "border-t")} data-overview-sub-feature={sub.ref}>
              <button
                type="button"
                onClick={() => onOpen(sub.ref, sub.title)}
                className="focus-ring flex min-h-10 w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-left hover:bg-surface-hover"
              >
                <TrackGlyph model={stateGlyphModel(sub.state, sub.noPlan, section.standing)} />
                <span className="min-w-0 flex-[1_1_14rem] text-body">{sub.title}</span>
                <span className="ml-auto text-label text-text-secondary tabular-nums">{section.standing}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/**
 * Process (DESIGN-SPEC §6.7, §10 C6): the flow this feature's tickets follow and where it is set,
 * then one small box per stage with the count of this feature's tickets in it. Drawn once a flow
 * applies to the feature (`detail.process`, reserved for Flows); nothing sends one yet, so a
 * feature without a flow draws nothing here and looks exactly as it does today.
 */
export function ProcessSlot({ process }: { process: FeatureProcess | null }) {
  if (!process || process.stages.length === 0) return null;
  const words = processWords(process);
  return (
    <Block heading="Process" id="process">
      <Card className="flex flex-col gap-2.5 px-3.5 py-3">
        <p className="m-0 flex min-w-0 items-center gap-1.5 text-body font-medium">
          <Workflow aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
          <span className="min-w-0 truncate">{words.title}</span>
        </p>
        <p className="m-0 text-label text-text-secondary">{words.source}</p>
        <ol aria-label="Stages" className="m-0 flex list-none gap-1.5 p-0" data-process-stages="">
          {process.stages.map((stage, index) => (
            <li key={`${index}:${stage.name}`} className="flex min-w-0 flex-1 flex-col items-center rounded-md border px-1.5 py-1" data-process-stage={stage.name}>
              <span className="w-full truncate text-center text-caption text-text-secondary">{stage.name}</span>
              <span className="text-body font-semibold tabular-nums">{stage.count}</span>
            </li>
          ))}
        </ol>
        <p className="m-0 text-caption text-text-tertiary tabular-nums">{words.foot}</p>
      </Card>
    </Block>
  );
}

// ---------------------------------------------------------------- before work

function BeforeWork({ detail, record, write, sections }: { detail: TabProps["detail"]; record: IdeaDetailData; write: PlanWrite; sections: WorkSection[] }) {
  const { idea } = record;
  const session = useSession();
  const items = planActionItems(detail.workspace, idea);
  const run = (item: PlanItem | undefined) => {
    if (item?.call?.route === "plan") void write(item.call.verb, item.call.body);
  };
  const left =
    idea.state === "raw" ? (
      <Block heading="To explore" id="to-explore">
        <Card className="p-4">
          {record.brief ? <Markdown text={record.brief} className="text-body" /> : <p className="m-0 text-body text-text-secondary">No brief yet. Say what the idea is and why it matters.</p>}
          {offers(idea, "explore") ? (
            <div className="mt-3">
              <PlanButton item={items.find((item) => item.id === "explore")} onRun={run} primary />
            </div>
          ) : null}
        </Card>
      </Block>
    ) : idea.state === "shaped" ? (
      <ReadyToScaffold
        detail={detail}
        record={record}
        items={items}
        onScaffold={() => startScaffold(session, detail, { ideaId: idea.id, ref: detail.issue.identifier })}
        onRun={run}
      />
    ) : (
      <ToShape detail={detail} record={record} write={write} />
    );
  return (
    <TwoColumns
      left={
        <>
          {left}
          <Questions record={record} />
          {idea.state === "raw" ? null : <LatestDecisions detail={detail} />}
        </>
      }
      right={
        <>
          {idea.state === "raw" ? <LatestDecisions detail={detail} heading="Latest" /> : <GoalAndAcceptance detail={detail} heading="Goal and acceptance" />}
          {idea.state === "raw" ? null : <BreakdownPreview record={record} sections={sections} />}
        </>
      }
    />
  );
}

function PlanButton({ item, onRun, primary = false, label }: { item: PlanItem | undefined; onRun: (item: PlanItem) => void; primary?: boolean; label?: string }) {
  if (!item) return null;
  return (
    <Button
      size="sm"
      variant={primary ? "default" : "outline"}
      disabled={Boolean(item.disabledReason) || !item.call}
      title={item.disabledReason}
      data-overview-action={item.id}
      className={BUTTON_TAP}
      onClick={() => onRun(item)}
    >
      {label ?? item.label}
    </Button>
  );
}

/** What shaping still needs, and an agent's proposal waiting on the person. */
function ToShape({ detail, record, write }: { detail: TabProps["detail"]; record: IdeaDetailData; write: PlanWrite }) {
  const { idea } = record;
  const items = planActionItems(detail.workspace, idea);
  const run = (item: PlanItem) => {
    if (item.call?.route === "plan") void write(item.call.verb, item.call.body);
  };
  const missing = record.missingForShaped;
  const proposal = idea.shapeProposal;
  const day = proposal ? dayLabel(proposal.at.slice(0, 10), false) : null;
  return (
    <Block heading="To shape" id="to-shape">
      <Card className="p-4">
        <p className="m-0 flex items-center gap-2 text-body font-medium" data-overview-gate={missing.length === 0 ? "passes" : "missing"}>
          {missing.length === 0 ? <CircleCheck aria-hidden className="size-4 text-[var(--status-task-done)]" /> : <CircleDashed aria-hidden className="size-4 text-text-tertiary" />}
          {missing.length === 0 ? "The plan passes the gate" : "Before it can be marked shaped"}
        </p>
        {missing.length > 0 ? (
          <ul className="m-0 mt-2 list-none space-y-1 p-0 pl-6 text-body text-text-secondary">
            {missing.map((need) => (
              <li key={need} data-overview-missing="">
                {need}
              </li>
            ))}
          </ul>
        ) : null}
        {proposal ? (
          <div className="mt-4 border-t pt-3" data-overview-proposal="">
            <p className="m-0 text-body">
              {proposal.by ?? "An agent"} proposed marking this shaped on {day}.
            </p>
            {proposal.note ? <p className="m-0 mt-1 text-label text-text-secondary">{proposal.note}</p> : null}
            <div className="mt-2 flex flex-wrap gap-2">
              <PlanButton item={items.find((item) => item.id === "shape")} onRun={run} primary label="Mark shaped" />
              <PlanButton item={items.find((item) => item.id === "dismiss_proposal")} onRun={run} label="Dismiss" />
            </div>
          </div>
        ) : missing.length === 0 && offers(idea, "shape") ? (
          <div className="mt-3">
            <PlanButton item={items.find((item) => item.id === "shape")} onRun={run} primary />
          </div>
        ) : null}
      </Card>
    </Block>
  );
}

function ReadyToScaffold({
  detail,
  record,
  items,
  onScaffold,
  onRun,
}: {
  detail: TabProps["detail"];
  record: IdeaDetailData;
  items: PlanItem[];
  onScaffold: () => void;
  onRun: (item: PlanItem) => void;
}) {
  const scaffold = items.find((item) => item.id === "scaffold");
  const promote = items.find((item) => item.id === "promote");
  const tasks = record.plan.breakdown.length;
  const held = scaffold?.disabledReason ?? null;
  return (
    <Block heading="Ready to scaffold" id="ready-to-scaffold">
      <Card className="p-4">
        <p className="m-0 text-body" data-overview-scaffold-sentence="">
          {held
            ? held
            : `The plan passes the gate. Scaffolding creates ${record.idea.promoted ? "" : "1 epic and "}${tasks} ${tasks === 1 ? "task" : "tasks"} in ${detail.workspace}.`}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {scaffold ? (
            <Button size="sm" className={BUTTON_TAP} disabled={Boolean(held)} title={held ?? undefined} onClick={onScaffold} data-overview-action="scaffold">
              Scaffold
            </Button>
          ) : null}
          {promote ? <PlanButton item={promote} onRun={onRun} label="Promote without tasks" /> : null}
        </div>
      </Card>
    </Block>
  );
}

function Questions({ record }: { record: IdeaDetailData }) {
  const open = record.questions.filter((question) => !question.resolved && !question.deferred);
  const answered = record.questions.filter((question) => question.resolved).length;
  return (
    <Block heading="Questions" count={`${open.length} open`} id="questions" action={<TextLink onClick={() => openDetailTab("plan")}>Open the plan</TextLink>}>
      {open.length === 0 ? (
        <Quiet>{answered > 0 ? `No open questions. ${answered} answered.` : "No questions asked."}</Quiet>
      ) : (
        <ul className="m-0 list-none space-y-1.5 p-0">
          {open.map((question) => (
            <li key={question.text} className="flex items-start gap-2 text-body">
              <CircleHelp aria-hidden className="mt-0.5 size-4 shrink-0 text-text-tertiary" />
              {question.text}
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

/** The breakdown before it is tickets: its rows in order, what each comes after and the total. */
function BreakdownPreview({ record, sections }: { record: IdeaDetailData; sections: WorkSection[] }) {
  const rows = record.plan.breakdown;
  const subPlanned = sections.filter((section) => section.sub !== null && section.planned.length > 0);
  if (rows.length === 0 && subPlanned.length === 0) return null;
  const total = plannedTotal(rows);
  return (
    <Block
      heading="Breakdown"
      count={[`${rows.length} ${rows.length === 1 ? "task" : "tasks"}`, ...(total ? [total] : [])].join(" · ")}
      id="breakdown"
      action={<TextLink onClick={() => openDetailTab("map")}>Open map</TextLink>}
    >
      <Card>
        <ul className="m-0 list-none p-0" aria-label="Breakdown">
          {rows.map((row, index) => (
            <li key={row.id ?? row.key} className={cn("flex min-h-9 items-center gap-3 px-4 text-body", index > 0 && "border-t")} data-overview-breakdown-row={row.key}>
              <span className="w-8 shrink-0 font-mono text-caption text-text-tertiary">{row.key}</span>
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
              {row.dependsOn.length > 0 ? <span className="hidden shrink-0 text-label text-text-tertiary sm:inline">after {row.dependsOn.join(", ")}</span> : null}
              <span className="w-10 shrink-0 text-right text-label text-text-secondary tabular-nums">{row.estimate ?? ""}</span>
            </li>
          ))}
        </ul>
      </Card>
    </Block>
  );
}

// ---------------------------------------------------------------- shared

function GoalAndAcceptance({ detail, heading, shipped = false }: { detail: TabProps["detail"]; heading: string; shipped?: boolean }) {
  const { goal, criteria } = goalAndAcceptance(detail);
  const now = useNow();
  const marks = detail.criteriaMarks;
  if (marks) {
    return (
      <Block heading={heading} count={`${marks.counts.met} of ${marks.counts.total} met`} id="goal">
        {goal ? <Markdown text={goal} className="mb-3 text-body text-text-secondary" /> : null}
        <MarkedCriteria marks={marks} workspace={detail.workspace} openRef={detail.issue.identifier} now={now} />
      </Block>
    );
  }
  if (!goal && criteria.length === 0) return null;
  return (
    <Block heading={heading} count={criteria.length > 0 ? `${criteria.length} ${criteria.length === 1 ? "criterion" : "criteria"}` : null} id="goal">
      {goal ? <Markdown text={goal} className="text-body text-text-secondary" /> : null}
      {criteria.length > 0 ? (
        <ul className={cn("m-0 list-none space-y-1.5 p-0", goal && "mt-3")} aria-label="Acceptance criteria">
          {criteria.map((criterion, index) => (
            <li key={`${index}-${criterion}`} className="flex items-start gap-2 text-body" data-overview-criterion={shipped ? "shipped" : ""}>
              {/* Shipped: the feature landed with these as its bar; before, each is still to be met. */}
              {shipped ? <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--status-task-done)]" /> : <CircleDashed aria-hidden className="mt-0.5 size-4 shrink-0 text-text-tertiary" />}
              {criterion}
            </li>
          ))}
        </ul>
      ) : null}
    </Block>
  );
}

function DecisionList({ decisions }: { decisions: string[] }) {
  return (
    <Card>
      <ul className="m-0 list-none p-0">
        {decisions.map((decision, index) => {
          const { date, text } = datedDecision(decision);
          return (
            <li key={`${index}-${decision}`} className={cn("flex items-start gap-3 px-4 py-2 text-body", index > 0 && "border-t")} data-overview-decision="">
              {date ? <span className="w-12 shrink-0 text-label text-text-tertiary">{dayLabel(date, false)}</span> : null}
              <span className="min-w-0 flex-1">{text}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function LatestDecisions({ detail, heading = "Latest decisions" }: { detail: TabProps["detail"]; heading?: string }) {
  const decisions = latestDecisions(detail);
  const all = planRecordOf(detail)?.decisions.length ?? 0;
  if (decisions.length === 0) return null;
  return (
    <Block heading={heading} count={all} id="decisions">
      <DecisionList decisions={decisions} />
    </Block>
  );
}

function WhatShipped({ sections }: { sections: WorkSection[] }) {
  const session = useSession();
  const groups = whatShipped(sections);
  return (
    <Block heading="What shipped" count={groups.reduce((sum, group) => sum + group.done.length, 0)} id="what-shipped">
      {groups.length === 0 ? (
        <Quiet>Shipped without tasks in the tracker.</Quiet>
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map((group) => (
            <div key={group.id}>
              {group.title ? <p className="m-0 mb-1.5 text-label font-medium">{group.title}</p> : null}
              <Card>
                <TaskList label={group.title ? `Shipped in ${group.title}` : "Shipped"} preset="panel" rows={group.done} onOpen={session.open} />
              </Card>
            </div>
          ))}
        </div>
      )}
    </Block>
  );
}

