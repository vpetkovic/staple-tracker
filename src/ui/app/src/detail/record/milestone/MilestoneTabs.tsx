/**
 * A MILESTONE'S PAGE TABS (unified workflow; DESIGN-SPEC §6.5, §6.6, §7.3, §7.4): Overview, Work and
 * Readiness, the page's own (`detail/tabs/registry.ts` `PAGE_OWN_TABS`), loaded with the page's
 * first look at one.
 *
 *   Overview, simple       left "Work, in order", right "Checkpoints" and the pace sentence.
 *   Overview, coordinated  left "Streams" (a card per stream), right "Checkpoints", "Sources" below.
 *   Work                   the milestone's work list as on Milestones (reorder, add, remove);
 *                          with streams, the work grouped by stream, in the milestone's order.
 *   Readiness              a behind-source card per source revision, Worth knowing, the five-question
 *                          matrix and the contracts, each unfolding to who uses it;
 *                          on the strip only when the milestone has streams, a tracked source or
 *                          a verified-with edge.
 *
 *   Features               the roadmap tree, including directly scheduled epics.
 */
import { HorizonPlanTree } from "../../PlanActions";
import { ShowOnRoadmap } from "../../MilestoneParts";
import { horizonPlanOf } from "../../plan-record";
import { CheckpointMarker, Tile } from "./MilestoneMarkers";
import { behindOf, UsedBy } from "./UsedBy";
import { labEnabled } from "@/lib/labs";
import { ChangedCheckpoint, CheckpointPopover } from "./CheckpointPopover";
import { AlertTriangle, ChevronDown, ChevronRight, FastForward, Plus } from "lucide-react";
import { useCallback, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { AnswerButtons, SourceAnswerForm, type AnswerTarget } from "@/components/coordination/SourceAnswerForm";
import { SeeWhatChanged } from "@/components/review/SeeWhatChanged";
import { Rev, SourceKindIcon, toneOfWords, VerdictDot, VerdictWord } from "@/components/coordination/standing";
import { StatusIcon } from "@/components/task-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFieldText } from "@/lib/unified-workflow";
import { action, getMilestone } from "@/lib/api";
import { MilestoneFeatures } from "@/views/milestones/MilestoneFeatures";
import { viewRunTarget } from "@/lib/run-link";
import { useResource } from "@/lib/useStaple";
import { formatEffort } from "@/lib/forecast-text";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import { openRelate } from "@/lib/shell-events";
import { statusCategory, statusLabel } from "@/lib/settings";
import type { MilestoneOverlap, MilestoneView, StandingTone } from "@/lib/types";
import { cn } from "@/lib/utils";
import { dayLabel } from "@/views/plan/plan-model";
import { AddWorkForm } from "@/views/milestones/milestone-parts";
import { useMilestoneWork } from "@/views/milestones/useMilestoneWork";
import { WorkTree } from "@/views/milestones/WorkTree";
import { personActor, SectionHeading } from "../../parts";
import { openDetailTab } from "../../tabs/open-tab";
import type { TabProps } from "../../tabs/registry";
import {
  checkpointLines,
  DIMENSIONS,
  DIMENSION_NAMES,
  lookupIn,
  memberFacts,
  milestoneDisclosure,
  milestoneReadiness,
  streamCards, sourceLabel, speculativeTitle,
  type StreamCueKind,
  type StreamCueProducer,
  type BehindPin,
  type CheckpointLine,
  type Disclosure,
  type MemberFacts,
  type ReadinessRow,
  type Verdict,
} from "../milestone-model";

const day = (iso: string) => dayLabel(iso.slice(0, 10), false);

/** The milestone's facts as every tab reads them: its view, what it shows, and its members as the task list knows them. */
function useMilestoneFacts(detail: TabProps["detail"]): { view: MilestoneView; disclosure: Disclosure; members: MemberFacts[] } | null {
  const session = useSession();
  const rows = session.issues.data;
  const view = detail.milestonePlan ?? null;
  return useMemo(() => {
    if (!view) return null;
    const disclosure = milestoneDisclosure(view, detail.workspace);
    return { view, disclosure, members: memberFacts(view, detail.workspace, lookupIn(rows), statusCategory) };
  }, [view, rows, detail.workspace]);
}

/** A 28 or 32px button's 44px reach under a finger, drawn at desk size (settings/page/blocks.tsx `TAP`). */
const TAP = "relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-2 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";

const ROW_BUTTON = "focus-ring-inset flex w-full min-w-0 items-center gap-2.5 px-3 text-left hover:bg-surface-hover";

/** Issue detail carries the idea tree. Only the open Features tab needs the plan's plain epics too. */
export function MilestoneFeaturesTab({ detail, workspace, onAuthError }: TabProps) {
  const roadmap = horizonPlanOf(detail);
  if (!roadmap) return null;
  const { horizon } = roadmap;
  return (
    <section className="space-y-3">
      <SectionHeading action={<ShowOnRoadmap detail={detail} />}>Features</SectionHeading>
      <MilestoneFeatures workspace={workspace} id={horizon.id} name={horizon.name} onAuthError={onAuthError}>
        {roadmap.ideas.length > 0 ? <HorizonPlanTree workspace={workspace} {...roadmap} risk className="overflow-hidden rounded-lg border" /> : null}
      </MilestoneFeatures>
    </section>
  );
}

// ---------------------------------------------------------------- Overview

export function MilestoneOverviewTab({ detail }: TabProps) {
  const facts = useMilestoneFacts(detail);
  if (!facts) return <p className="m-0 text-label text-text-tertiary">This milestone could not be read.</p>;
  const { view, disclosure, members } = facts;
  const checkpoints = checkpointLines(view, disclosure, members, day);
  return (
    <div className="@container/overview">
      <div className="grid grid-cols-1 gap-6 md:gap-7 @4xl/overview:grid-cols-[minmax(0,1fr)_340px] @4xl/overview:items-start"
        data-milestone-overview={disclosure.shows.streams ? "coordinated" : "simple"}>
        <div className="flex min-w-0 flex-col gap-6 md:gap-7">
          {disclosure.shows.streams ? <Streams detail={detail} disclosure={disclosure} members={members} next={view.next?.identifier ?? null} /> : <WorkInOrder detail={detail} view={view} members={members} />}
        </div>
        <div className="flex min-w-0 flex-col gap-6 md:gap-7">
          <Checkpoints lines={checkpoints} view={view} workspace={detail.workspace} />
          <section data-milestone-pace="">
            <SectionHeading>Pace</SectionHeading>
            <p className="m-0 text-body text-text-secondary">{view.goal.pace.message}</p>
          </section>
        </div>
        {disclosure.shows.sources ? <div className="col-span-full min-w-0"><Sources disclosure={disclosure} /></div> : null}
      </div>
    </div>
  );
}

/** "Work, in order": the numbered members with status, title, who and estimate; the pickup cue marks the one an agent takes next. */
function WorkInOrder({ detail, view, members }: { detail: TabProps["detail"]; view: MilestoneView; members: MemberFacts[] }) {
  const session = useSession();
  const counted = members.filter((member) => !member.reference && member.category !== "cancelled");
  const done = counted.filter((member) => member.category === "done").length;
  const next = view.next?.identifier ?? null;
  const nextIsMember = next !== null && members.some((member) => member.identifier === next);
  return (
    <section data-milestone-work-in-order="">
      <SectionHeading count={counted.length > 0 ? `${done} of ${counted.length} done` : undefined}>Work, in order</SectionHeading>
      {members.length === 0 ? (
        <p className="m-0 rounded-lg border px-3 py-3 text-label text-text-secondary" data-milestone-no-work="">
          No work yet. Add tasks or features from any workspace on Work.
        </p>
      ) : (
        <ol className="m-0 list-none overflow-hidden rounded-lg border p-0">
          {members.map((member, index) => (
            <li key={`${member.workspace}:${member.identifier}`} className="border-b last:border-b-0" data-milestone-overview-member={member.identifier}>
              <button type="button" className={cn(ROW_BUTTON, "min-h-9 py-1.5 pointer-coarse:min-h-11")} disabled={!!member.unavailable || (session.mode === "workspace" && member.workspace !== detail.workspace)} onClick={() => session.open(member.workspace, member.issueId ?? member.identifier)}>
                <span className="w-5 shrink-0 text-right text-caption text-text-tertiary tabular-nums">{index + 1}</span>
                {!member.unavailable && <StatusIcon status={member.status} category={member.category} className="shrink-0" />}
                <span className="shrink-0 font-mono text-caption text-text-tertiary">{member.identifier}</span>
                <span className={cn("min-w-0 flex-1 truncate text-body", member.category === "done" && "text-text-secondary")}>{member.title}</span>
                {member.reference && <span className="text-caption text-text-tertiary">{member.unavailable ?? "Reference"}</span>}
                {member.identifier === next ? (
                  <span className="shrink-0 text-caption text-text-secondary" data-pickup-cue="next">
                    ▸ next
                  </span>
                ) : null}
                {member.assignee ? <span className="hidden max-w-28 shrink-0 truncate text-caption text-text-tertiary sm:inline">{member.assignee}</span> : null}
                {member.estimatedSeconds !== null ? <span className="w-12 shrink-0 text-right text-caption text-text-tertiary tabular-nums">{formatEffort(member.estimatedSeconds)}</span> : null}
              </button>
            </li>
          ))}
        </ol>
      )}
      {next && !nextIsMember ? (
        <p className="m-0 mt-2 text-label text-text-secondary" data-milestone-next-up={next}>
          Next up: <span className="font-mono">{next}</span>
        </p>
      ) : null}
    </section>
  );
}

/** "Streams": one card per stream, side by side where the panel has room. */
function Streams({ detail, disclosure, members, next }: { detail: TabProps["detail"]; disclosure: Disclosure; members: MemberFacts[]; next: string | null }) {
  const session = useSession();
  const cards = streamCards(disclosure, members, next);
  return (
    <section data-milestone-streams="">
      <SectionHeading count={cards.length}>Streams</SectionHeading>
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(256px,100%),1fr))]">
        {cards.map((card) => (
          <article key={card.stream.id} className="flex min-w-0 flex-col rounded-lg border" data-milestone-stream={card.stream.id}>
            <header className="flex flex-col gap-1 border-b px-3 py-2">
              <div className="flex items-center gap-2">
                <Tile name={card.stream.workspace} />
                <span className="min-w-0 flex-1 truncate text-body font-semibold">{card.stream.name}</span>
                <span className="shrink-0 text-caption text-text-tertiary tabular-nums">
                  {card.done} of {card.total}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-caption text-text-tertiary">{card.stream.from}</span>
                <span aria-hidden className="h-1 w-14 overflow-hidden rounded-full bg-[var(--segment-track)]">
                  <span className="block h-full rounded-full bg-[var(--status-task-in_progress)]" style={{ width: `${card.total > 0 ? Math.round((card.done * 100) / card.total) : 0}%` }} />
                </span>
              </div>
            </header>
            <ul className="m-0 flex-1 list-none p-0">
              {card.members.map((member) => {
                const source = disclosure.sources.find(s => s.producer.workspace === member.workspace && s.producer.ref === member.identifier);
                const tracked = source?.usedBy !== undefined;
                return (
                  <li key={member.identifier} className="relative border-b last:border-b-0">
                    <button type="button" className={cn(ROW_BUTTON, "flex-col items-stretch gap-0.5 py-2")} disabled={!!member.unavailable || (session.mode === "workspace" && member.workspace !== detail.workspace)} onClick={() => session.open(member.workspace, member.issueId ?? member.identifier)}>
                      <span className="flex min-w-0 items-center gap-1.5">
                        {!member.unavailable && <StatusIcon status={member.status} category={member.category} className="shrink-0" />}
                        <span className="shrink-0 font-mono text-caption text-text-tertiary">{member.identifier}</span>
                        {member.cue ? <StreamCue text={member.cue} tone={member.tone} kind={member.cueKind} producer={member.producer} /> : null}
                      </span>
                      <span className={cn("line-clamp-2 text-label wrap-anywhere", tracked && "pe-24")}>{member.title}</span>
                    </button>
                    {tracked ? <span className="absolute right-3 bottom-2 flex"><UsedBy source={source} /></span> : null}
                  </li>
                );
              })}
            </ul>
            <footer className="border-t px-3 py-1.5 text-caption text-text-tertiary">{card.next ? `Next: ${card.next}` : "Nothing next"}</footer>
          </article>
        ))}
      </div>
    </section>
  );
}

/**
 * A row's one cue (§4.1.2): `behind · r1` amber, `source · r2 · 1 behind` with the count amber,
 * `may be behind · v1.20` after a hollow amber ring, everything else in tertiary.
 */
function StreamCue({ text, tone, kind = null, producer = null }: { text: string; tone: StandingTone; kind?: StreamCueKind | null; producer?: StreamCueProducer | null }) {
  const counted = tone === "warn" ? /^(source · .+?) · (\d+ behind)$/.exec(text) : null;
  const title = kind === "speculative" ? speculativeTitle(producer)
    : kind === "waits_on_agreement" ? "Waits until the contract it uses is agreed: it is not handed out before." : undefined;
  return (
    <span
      className={cn("ms-auto flex min-w-0 items-center gap-1 truncate text-caption", tone === "warn" && !counted ? "text-[var(--plain-tight-fg)]" : "text-text-tertiary")}
      data-stream-cue={tone}
      data-stream-cue-kind={kind ?? undefined}
      title={title}
    >
      {tone === "hollow" ? <VerdictDot tone="hollow" /> : null}
      {kind === "speculative" ? <FastForward aria-hidden className="size-3 shrink-0" /> : null}
      {counted ? (
        <>
          <span className="truncate">{counted[1]} ·</span>
          <span className="shrink-0 text-[var(--plain-tight-fg)]">{counted[2]}</span>
        </>
      ) : (
        <span className="truncate">{text}</span>
      )}
    </span>
  );
}

/**
 * "Sources": the full width under the streams and the checkpoints (§4.1.4), a row per source in
 * five columns: its kind and name, the ticket it comes from, its revision and day (or the draft
 * past it), who uses it at which revision, and one action when there is one. A row opens the
 * source's ticket; a name under "used by" opens that ticket.
 */
function Sources({ disclosure }: { disclosure: Disclosure }) {
  const session = useSession();
  const servedHere = (workspace: string | null | undefined) => !!workspace && !(session.mode === "workspace" && workspace !== session.workspaces[0]?.slug);
  return (
    <section data-milestone-sources="">
      <SectionHeading count={disclosure.sources.length}>Sources</SectionHeading>
      <ul className="m-0 list-none overflow-hidden rounded-lg border p-0 @2xl/overview:grid @2xl/overview:grid-cols-[minmax(12rem,1.2fr)_minmax(6rem,auto)_minmax(9rem,auto)_minmax(0,1.6fr)_auto]">
        {disclosure.sources.map((source) => {
          const behind = behindOf(source);
          return (
            <li key={source.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-label last:border-b-0 @2xl/overview:col-span-full @2xl/overview:grid @2xl/overview:min-h-9 @2xl/overview:grid-cols-subgrid @2xl/overview:py-1.5" data-milestone-source={source.id}>
              <button type="button" className="focus-ring flex min-w-40 flex-1 items-center gap-2 rounded-sm text-left font-medium enabled:hover:underline"
                disabled={!servedHere(source.producer.workspace)}
                onClick={() => session.open(source.producer.workspace, source.producer.issueId ?? source.producer.ref)}>
                <SourceKindIcon kind={source.kind} />
                <span className="min-w-0 truncate">{source.name}</span>
              </button>
              <span className="text-text-tertiary">
                from <span className="font-mono text-text-secondary">{source.producer.ref}</span>
              </span>
              <SourceRevision source={source} />
              <span className="min-w-0"><ConsumerList source={source} /></span>
              <span className="flex min-w-0 justify-end">
                {behind > 0 ? (
                  <Button variant="ghost" size="sm" className={cn("h-7 min-h-0 px-2 text-label", TAP)} onClick={() => openDetailTab("readiness")} data-source-review={source.id}>
                    Review {source.revision}
                  </Button>
                ) : source.usedBy !== undefined ? <UsedBy source={source} /> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A source's revision and its day: `r2  Dec 8`; a tag source with a draft past it adds `draft ahead`. */
function SourceRevision({ source }: { source: Disclosure["sources"][number] }) {
  const draft = source.draft ?? null;
  return (
    <span className="flex items-center gap-2 text-caption text-text-secondary" data-source-revision="">
      {source.revision ? <Rev pill={{ state: "current", text: source.revision }} /> : <span>{sourceLabel(source)}</span>}
      {source.revisedAt ? <span className="text-text-tertiary">{day(source.revisedAt)}</span> : null}
      {draft && draft.count > 0 ? <span className="text-text-tertiary">· {draft.label === "No release yet" ? "no release yet" : "draft ahead"}</span> : null}
    </span>
  );
}

/**
 * Who uses a source, at which revision: `EXE-418 at r1 · EXE-522 at r2 · 1 outside`. A ticket behind
 * it reads amber; one that may be behind follows a hollow ring; one built early says speculative.
 */
function ConsumerList({ source }: { source: Disclosure["sources"][number] }) {
  const session = useSession();
  const inside = source.consumers.filter((consumer) => !consumer.outside);
  const outside = source.consumers.length - inside.length;
  if (source.consumers.length === 0) return <span className="text-caption text-text-tertiary">Nothing uses it yet</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-caption" data-source-users="">
      {inside.map((consumer, index) => {
        const state = consumer.state ?? (consumer.verifiedAt !== null && consumer.verifiedAt !== source.revision ? "behind" : "current");
        const at = consumer.pin ?? consumer.verifiedAt;
        return (
          <span key={`${consumer.workspace}:${consumer.ref}`} className="flex items-center gap-1" data-source-user={consumer.ref} data-state={state}>
            {index > 0 ? <span aria-hidden className="text-text-tertiary">·</span> : null}
            {state === "may_be_behind" ? <VerdictDot tone="hollow" /> : null}
            <button type="button" className={cn("focus-ring rounded-sm enabled:hover:underline", state === "behind" ? "text-[var(--plain-tight-fg)]" : "text-text-secondary")}
              disabled={session.mode === "workspace" && consumer.workspace !== session.workspaces[0]?.slug}
              onClick={() => session.open(consumer.workspace, consumer.issueId ?? consumer.ref)}>
              <span className="font-mono">{consumer.ref}</span> {at ? `at ${at}` : "not verified"}
              {state === "may_be_behind" ? " · may be behind" : ""}
            </button>
            {consumer.speculative ? <span className="flex items-center gap-0.5 text-text-tertiary"><FastForward aria-hidden className="size-3" />speculative</span> : null}
          </span>
        );
      })}
      {outside > 0 ? <span className="text-text-tertiary">{inside.length ? "· " : ""}{outside} outside</span> : null}
    </span>
  );
}

/** "Checkpoints": each with its marker, its text and one evidence line. A checkpoint to verify again offers Re-verify. */
function Checkpoints({ lines, view, workspace }: { lines: CheckpointLine[]; view: MilestoneView; workspace: string }) {
  const met = view.goal.counts.met;
  return (
    <section data-milestone-checkpoints="">
      <SectionHeading count={lines.length > 0 ? `${met} of ${lines.length} met` : undefined}>Checkpoints</SectionHeading>
      {lines.length === 0 ? (
        <p className="m-0 rounded-lg border px-3 py-3 text-label text-text-tertiary" data-milestone-no-checkpoints="">
          No checkpoints. Add what must be true as the milestone's acceptance criteria.
        </p>
      ) : (
        <ol className="m-0 list-none overflow-hidden rounded-lg border p-0">
          {lines.map(line => {
            const content = <>
              <CheckpointMarker line={line} />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-body">{line.text}</span>
                <span className={cn("mt-0.5 block text-caption", line.status === "reverify" ? "text-[var(--plain-tight-fg)]" : "text-text-tertiary")}>
                  {line.evidence}
                  {line.status === "reverify" ? <span className="ms-2 text-text-secondary underline underline-offset-2" data-checkpoint-reverify="">Re-verify</span> : null}
                </span>
              </span>
            </>;
            return (
              <li key={line.position} className="border-b last:border-b-0" data-milestone-checkpoint={line.position} data-checkpoint-status={line.status}>
                {view.goal.criteria[line.position - 1]?.criterionId ? (
                  <CheckpointPopover view={view} workspace={workspace} line={line}>
                    <button type="button" className="focus-ring-inset flex w-full gap-2.5 px-3 py-2.5 text-left hover:bg-surface-hover">{content}</button>
                  </CheckpointPopover>
                ) : <div className="flex gap-2.5 px-3 py-2.5">{content}</div>}
              </li>
            );
          })}
        </ol>
      )}
      {view.checkpointLinks?.filter(link => link.problem).map(link => (
        <ChangedCheckpoint key={link.criterionId + link.repositoryId + link.issueId} view={view} workspace={workspace} link={link} />
      ))}
    </section>
  );
}

// ---------------------------------------------------------------- Work

export function MilestoneWorkTab({ detail, workspace, onAuthError }: TabProps) {
  const session = useSession();
  const facts = useMilestoneFacts(detail);
  const finished = detail.milestonePlan ? ["done", "cancelled"].includes(detail.milestonePlan.milestone.state) : false;
  const work = useMilestoneWork(workspace, detail.issue.identifier, onAuthError, { showAll: finished || !!facts?.disclosure.shows.streams, milestoneId: detail.issue.id });
  if (!work.view) return <p className="m-0 text-label text-text-tertiary">{work.error ? work.error.message : "Loading…"}</p>;
  const roadmap = horizonPlanOf(detail);
  const direct = roadmap ? work.view.members.filter(member => member.origin === "manual").length : 0;
  const fromFeatures = work.view.members.filter(member => member.origin === "plan").length;
  const streams = facts?.disclosure.shows.streams ? facts.disclosure.streams : null;
  const references = (stream?: string) => work.view?.references?.filter(r => !stream || r.streamKey === stream).map(r => (
    <div key={r.repositoryId + r.issueId} data-milestone-reference={r.identifier} className="flex items-center gap-2 border-t px-3 py-2 text-label first:border-t-0">
      <button type="button" className="focus-ring flex min-w-0 flex-1 items-center gap-2 text-left enabled:hover:underline"
        disabled={!!r.unavailable || (session.mode === "workspace" && r.workspace !== detail.workspace)}
        onClick={() => session.open(r.workspace!, r.issueId)}>
        <span className="font-mono text-caption text-text-tertiary">{r.identifier}</span>
        <span className="truncate">{r.unavailable ?? r.title}</span>
        <span className="text-caption text-text-tertiary">{r.workspace ? r.workspace + " · " : ""}Reference</span>
      </button>
      {!finished && labEnabled(session.labs, "coordination", workspace) &&
        <Button variant="ghost" size="sm" disabled={work.busy} aria-label={`Remove reference ${r.identifier}`}
          onClick={() => work.onRemove(r.issueId, true)}>Remove</Button>}
    </div>
  ));
  // The member each row belongs to: its own, the one it stands for, or the member above a child.
  const owners: string[] = [];
  let owner = "";
  for (const entry of work.members) {
    if (entry.standsFor) owner = entry.standsFor.member.identifier;
    else if (entry.role === "member") owner = entry.member?.identifier ?? entry.row.issue.identifier;
    owners.push(owner);
  }
  return (
    // The work list's own width rules (`@container/ms`), as on Milestones.
    <div className="@container/ms flex flex-col gap-4" data-milestone-work-tab={streams ? "streams" : "order"}>
      {direct > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-text-secondary" data-work-provenance="">
          <span>{direct} added directly · {fromFeatures} from features</span>
          <button type="button" className="focus-ring min-h-7 rounded-sm underline underline-offset-2 hover:text-foreground"
            onClick={() => openDetailTab("features")}>View features</button>
        </div>
      )}
      {finished ? null : (
        <AddWorkForm layout="inline" busy={work.busy} ready={work.view !== null} exampleRef={work.exampleRef} failure={work.failure} onAdd={work.onAdd} />
      )}
      {streams ? (
        streams.map((stream) => {
          const members = work.members.filter((_, index) => stream.workspace === detail.workspace && stream.members.includes(owners[index]!));
          return (
            <section key={stream.id} className="overflow-hidden rounded-lg border" data-milestone-work-stream={stream.id}>
              <header className="flex items-center gap-2 border-b bg-surface-sunken px-3 py-2">
                <Tile name={stream.workspace} />
                <span className="text-body font-semibold">{stream.name}</span>
                <span className="text-caption text-text-tertiary">{stream.from}</span>
              </header>
              {/* A stream's part of the work list: moves act on the milestone's order, so a row keeps its place within its stream. */}
              {members.length > 0 && <WorkTree work={{ ...work, members, hiddenDone: 0, showDirect: !!roadmap }} items={members.length} />}
              {references(stream.id)}
            </section>
          );
        })
      ) : (
        <div className="overflow-hidden rounded-lg border">
          {(!work.view.references?.length || work.view.members.length > 0) && <WorkTree work={{ ...work, showDirect: !!roadmap }} />}
          {references()}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Readiness

function VerdictCell({ verdict, small = false }: { verdict: Verdict; small?: boolean }) {
  return (
    <td className="px-3 py-2 align-top" data-verdict={verdict.word} data-tone={verdict.tone}>
      <span className={cn("flex items-center gap-1.5", small ? "text-caption" : "text-label font-medium", verdict.tone === "warn" && "text-[var(--plain-tight-fg)]")}>
        <VerdictDot tone={verdict.tone} />
        {verdict.word}
      </span>
      {verdict.figure ? <span className={cn("mt-0.5 block text-caption text-text-tertiary", small && "truncate")}>{verdict.figure}</span> : null}
    </td>
  );
}

export function MilestoneReadinessTab({ detail, refresh, onAuthError }: TabProps) {
  const facts = useMilestoneFacts(detail);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const overlaps = useMilestoneOverlaps(detail, onAuthError);
  if (!facts) return null;
  const { view, disclosure, members } = facts;
  const readiness = milestoneReadiness(view, detail.workspace, disclosure, members);
  const worth = worthKnowing(disclosure);
  const overlapItems = overlapWorth(overlaps);
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <div className="flex flex-col gap-6 md:gap-7" data-milestone-readiness="">
      {disclosure.shows.behind && disclosure.behind.length > 0 ? <BehindSourceCards pins={disclosure.behind} workspace={detail.workspace} refresh={refresh} /> : null}
      {worth.length + overlapItems.length > 0 ? <WorthKnowing items={worth} overlaps={overlapItems} /> : null}
      <section>
        <SectionHeading>Readiness by stream</SectionHeading>
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[880px] border-collapse text-left" data-readiness-matrix="">
            <thead>
              <tr className="border-b bg-surface-sunken text-caption text-text-tertiary">
                <th className="px-3 py-2 font-medium">Stream</th>
                {DIMENSIONS.map((dimension) => (
                  <th key={dimension} className="px-3 py-2 font-medium">
                    {DIMENSION_NAMES[dimension]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {readiness.streams.map((row) => (
                <StreamRows key={row.id} row={row} open={open.has(row.id)} onToggle={() => toggle(row.id)} />
              ))}
              <tr className="bg-surface-sunken" data-readiness-row="all">
                <th scope="row" className="px-3 py-2 text-label font-semibold">
                  All <span className="font-normal text-text-tertiary">{readiness.total.sub}</span>
                </th>
                {DIMENSIONS.map((dimension) => (
                  <VerdictCell key={dimension} verdict={readiness.total.cells[dimension]} />
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      {disclosure.shows.sources ? <Contracts disclosure={disclosure} workspace={detail.workspace} refresh={refresh} /> : null}
    </div>
  );
}

function StreamRows({ row, open, onToggle }: { row: ReadinessRow; open: boolean; onToggle: () => void }) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
      <tr className="border-b" data-readiness-row={row.id}>
        <th scope="row" className="px-3 py-2 align-top font-normal">
          <button type="button" aria-expanded={open} onClick={onToggle} className="focus-ring relative flex items-center gap-1.5 rounded-sm text-left text-label font-semibold pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-[14px] pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']">
            <Chevron aria-hidden className="size-3.5 text-text-tertiary" />
            <Tile name={row.workspace} />
            {row.label}
            <span className="font-normal text-text-tertiary">
              {row.tickets.length} {row.tickets.length === 1 ? "ticket" : "tickets"}
            </span>
          </button>
        </th>
        {DIMENSIONS.map((dimension) => (
          <VerdictCell key={dimension} verdict={row.cells[dimension]} />
        ))}
      </tr>
      {open
        ? row.tickets.map((ticket) => (
            <tr key={ticket.id} className="border-b" data-readiness-ticket={ticket.id}>
              <th scope="row" className="max-w-64 py-1.5 pr-3 pl-10 align-top text-caption font-normal">
                <span className="font-mono text-text-tertiary">{ticket.label}</span> <span className="text-text-secondary">{ticket.sub}</span>
              </th>
              {DIMENSIONS.map((dimension) => (
                <VerdictCell key={dimension} verdict={ticket.cells[dimension]} small />
              ))}
            </tr>
          ))
        : null}
    </>
  );
}

// ---------------------------------------------------------------- Worth knowing (§4.5.2)

export interface WorthItem {
  key: string;
  source: Disclosure["sources"][number];
  ref: string;
  workspace: string;
  pill: string | null;
  sentence: string;
}

/** The facts that ask for no decision: a draft past the revision a ticket is at (`May be behind`). */
export function worthKnowing(disclosure: Disclosure): WorthItem[] {
  return disclosure.sources.flatMap((source) =>
    source.consumers
      .filter((consumer) => !consumer.outside && consumer.state === "may_be_behind")
      .map((consumer) => {
        const draft = source.draft?.label ?? null;
        const next = source.tracks?.kind === "tags" && source.tracks.nextRelease ? source.tracks.nextRelease
          : draft?.endsWith(" draft") ? draft.slice(0, -" draft".length) : null;
        const past = source.revision ?? consumer.pin ?? null;
        const sentence = past
          ? `${source.name} has unreleased changes past ${past}. ${consumer.ref} may be behind when ${next ?? "the next release"} is tagged.`
          : `${source.name} has no release yet. ${consumer.ref} may be behind when one is tagged.`;
        return { key: `${source.id}:${consumer.workspace}:${consumer.ref}`, source, ref: consumer.ref, workspace: consumer.workspace, pill: consumer.pill?.text ?? null, sentence };
      }),
  );
}

/** One live overlap among the milestone's members, worded for Worth knowing, with where `View run` goes. */
export interface OverlapWorthItem {
  key: string;
  refs: [string, string];
  files: string[];
  /** The `run` value `View run` opens: a run working either side, its group when it has one. */
  run: string | null;
}

/** `EXE-531 and EXE-532 both change src/a.ts.`: each live overlap among the members (`/api/milestone` `overlaps`). */
export function overlapWorth(overlaps: readonly MilestoneOverlap[]): OverlapWorthItem[] {
  return overlaps.flatMap((overlap) => {
    const [a, b] = overlap.tickets;
    if (!a || !b) return [];
    const live = overlap.tickets.find((side) => side.groupKey) ?? overlap.tickets.find((side) => side.runId);
    return [{ key: overlap.pairKey, refs: [a.identifier, b.identifier] as [string, string], files: overlap.files,
      run: live ? viewRunTarget({ runId: live.runId, groupKey: live.groupKey }) : null }];
  });
}

/**
 * The milestone's live overlaps: `/api/milestone` carries them (the drawer's `milestonePlan` does
 * not), so the Readiness tab reads it once per refresh. Empty until it answers, and on any failure.
 */
function useMilestoneOverlaps(detail: TabProps["detail"], onAuthError: TabProps["onAuthError"]): MilestoneOverlap[] {
  const session = useSession();
  const ref = detail.issue.kind === "milestone" ? detail.issue.identifier : null;
  const load = useCallback(() => (ref ? getMilestone({ ws: detail.workspace, ref }) : Promise.resolve(null)), [detail.workspace, ref]);
  const read = useResource(load, [detail.workspace, ref, session.version], onAuthError);
  return detail.milestonePlan?.overlaps ?? read.data?.overlaps ?? [];
}

const filesWords = (files: readonly string[]) =>
  files.length <= 1 ? files : files.flatMap((file, index) => (index === 0 ? [file] : [index === files.length - 1 ? " and " : ", ", file]));

function WorthKnowing({ items, overlaps = [] }: { items: WorthItem[]; overlaps?: OverlapWorthItem[] }) {
  const session = useSession();
  return (
    <section data-milestone-worth-knowing="">
      <SectionHeading count={items.length + overlaps.length}>Worth knowing</SectionHeading>
      <ul className="m-0 list-none overflow-hidden rounded-lg border p-0">
        {overlaps.map((item) => (
          <li key={item.key} className="flex min-h-9 items-center gap-2.5 border-b px-3 py-1.5 text-label last:border-b-0" data-worth-knowing-overlap={item.key}>
            <AlertTriangle aria-hidden className="size-3.5 shrink-0 text-[var(--plain-tight-fg)]" />
            <span className="min-w-0 flex-1 text-text-secondary wrap-anywhere">
              {`${item.refs[0]} and ${item.refs[1]} both change `}
              {filesWords(item.files).map((part, index) => (index % 2 === 0 ? <span key={index} className="font-mono text-foreground">{part}</span> : part))}
              .
            </span>
            {item.run ? (
              <button type="button" className="focus-ring shrink-0 rounded-sm text-label font-medium text-text-secondary hover:text-foreground hover:underline"
                data-worth-view-run={item.run} onClick={() => session.openRun(item.run)}>
                View run
              </button>
            ) : null}
          </li>
        ))}
        {items.map((item) => (
          <li key={item.key} className="flex min-h-9 items-center gap-2.5 border-b px-3 py-1.5 text-label last:border-b-0" data-worth-knowing={item.ref}>
            <VerdictDot tone="hollow" />
            <span className="min-w-0 flex-1 text-text-secondary">{item.sentence}</span>
            {item.pill ? <Rev pill={{ state: "may_be_behind", text: item.pill }} /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- Contracts (§4.5.4)

/** What a source tracks, in words: `Tracks schemas/**, fixtures/equipment/** in fds`. */
export function tracksLine(source: Disclosure["sources"][number]): string | null {
  const tracks = source.tracks;
  if (!tracks) return null;
  const where = "repository" in tracks ? ` in ${tracks.repository.split("/").pop()}` : "";
  if (tracks.kind === "paths") {
    const shown = tracks.paths.slice(0, 2).join(", ");
    return `Tracks ${shown}${tracks.paths.length > 2 ? ` and ${tracks.paths.length - 2} more` : ""}${where}`;
  }
  if (tracks.kind === "tags") return `Tracks release tags ${tracks.pattern}${tracks.nextRelease ? `, next ${tracks.nextRelease}` : ""}${where}`;
  if (tracks.kind === "outcome") return "Tracks this ticket's outcome: its merged pull requests";
  return "Raised by hand, with a note";
}

function Contracts({ disclosure, workspace, refresh }: { disclosure: Disclosure; workspace: string; refresh: () => void }) {
  const session = useSession();
  const [open, setOpen] = useState<string | null>(null);
  const agree = labEnabled(session.labs, "coordination", workspace);
  return (
    <section data-milestone-contracts="">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <SectionHeading count={disclosure.sources.length}>Contracts</SectionHeading>
        {agree ? (
          <Button variant="ghost" size="sm" className={cn("h-7 min-h-0 gap-1 px-2 text-label", TAP)} onClick={() => openRelate()} data-agree-contract="">
            <Plus aria-hidden className="size-3.5" />
            Agree a contract
          </Button>
        ) : null}
      </div>
      {disclosure.sources.length === 0 ? (
        <p className="m-0 rounded-lg border px-3 py-3 text-label text-text-tertiary">No tracked sources. Agree a contract on a ticket and it shows here.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[720px] border-collapse text-left text-label">
            <thead>
              <tr className="border-b bg-surface-sunken text-caption text-text-tertiary">
                <th className="px-3 py-2 font-medium">Source</th>
                <th className="px-3 py-2 font-medium">From</th>
                <th className="px-3 py-2 font-medium">{disclosure.sources.some((s) => s.revision) ? "Revision" : "Agreement"}</th>
                <th className="px-3 py-2 font-medium">Used by</th>
              </tr>
            </thead>
            <tbody>
              {disclosure.sources.map((source) => {
                const unfolded = open === source.id;
                const behind = behindOf(source);
                const Chevron = unfolded ? ChevronDown : ChevronRight;
                return (
                  <ContractRows key={source.id} source={source} open={unfolded} workspace={workspace} refresh={refresh}>
                    <tr className={cn("border-b", unfolded && "bg-surface-hover")} data-contract={source.id}>
                      <td className="px-3 py-2 font-medium">
                        <button type="button" aria-expanded={unfolded} className="focus-ring flex items-center gap-1.5 rounded-sm text-left" onClick={() => setOpen(unfolded ? null : source.id)} data-contract-toggle={source.id}>
                          <Chevron aria-hidden className="size-3.5 text-text-tertiary" />
                          <SourceKindIcon kind={source.kind} />
                          {source.name}
                        </button>
                      </td>
                      <td className="px-3 py-2">
                        <span className="font-mono text-caption text-text-tertiary">{source.producer.ref}</span> {source.producer.title}
                      </td>
                      <td className="px-3 py-2">
                        <SourceRevision source={source} />
                      </td>
                      <td className="px-3 py-2 text-caption tabular-nums">
                        {source.consumers.length}
                        {behind ? <span className="text-[var(--plain-tight-fg)]"> · {behind} behind</span> : null}
                        {source.mayBeBehindCount ? <span className="ms-1 inline-flex items-center gap-1 text-text-secondary">· <VerdictDot tone="hollow" />{source.mayBeBehindCount} may be behind</span> : null}
                        {source.consumers.some((c) => c.speculative) ? <span className="text-text-tertiary"> · speculative</span> : null}
                      </td>
                    </tr>
                  </ContractRows>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A contract row and, unfolded, a 36px row per ticket that uses it, then what it tracks with Update source and Revoke. */
function ContractRows({ source, open, workspace, refresh, children }: { source: Disclosure["sources"][number]; open: boolean; workspace: string; refresh: () => void; children: ReactNode }) {
  const session = useSession();
  const tracks = tracksLine(source);
  const served = !(session.mode === "workspace" && source.producer.workspace !== session.workspaces[0]?.slug);
  return (
    <>
      {children}
      {open ? (
        <>
          {source.consumers.map((consumer) => {
            const behind = consumer.state === "behind";
            return (
              <tr key={`${consumer.workspace}:${consumer.ref}`} className="border-b bg-surface-hover/40" data-contract-user={consumer.ref} data-state={consumer.state ?? "current"}>
                <td colSpan={2} className="py-1.5 pr-3 pl-9">
                  <span className="flex min-w-0 items-center gap-2">
                    <StatusIcon status={consumer.status} category={statusCategory(consumer.status)} className="shrink-0" />
                    <span className="shrink-0 font-mono text-caption text-text-tertiary">{consumer.ref}</span>
                    <span className="min-w-0 truncate">{consumer.title}</span>
                    {consumer.outside ? <span className="shrink-0 text-caption text-text-tertiary">outside this milestone</span> : null}
                  </span>
                </td>
                <td className="px-3 py-1.5">{consumer.pill ? <Rev pill={consumer.pill} /> : consumer.verifiedAt ? <Rev pill={{ state: "current", text: consumer.verifiedAt }} /> : null}</td>
                <td className="px-3 py-1.5">
                  {consumer.compatibility ? (
                    <VerdictWord verdict={{ verdict: consumer.compatibility.split(" · ")[0]!, detail: null, tone: toneOfWords(consumer.compatibility), text: consumer.compatibility }} className="text-caption" />
                  ) : null}
                  {behind ? (
                    <SeeWhatChanged
                      className="ms-2 text-caption"
                      target={{
                        source: { ref: source.producer.ref, workspace: source.producer.workspace || null },
                        to: source.revision ?? null,
                        for: [{ ref: consumer.ref, workspace: consumer.workspace || null }],
                      }}
                    >
                      Review
                    </SeeWhatChanged>
                  ) : null}
                  {behind ? (
                    <AnswerButtons
                      className="mt-1"
                      target={{
                        ws: workspace,
                        source: { ref: source.producer.ref, workspace: source.producer.workspace || null, name: source.name },
                        revision: source.revision ?? null,
                        consumer: { ref: consumer.ref, workspace: consumer.workspace || null, isDone: statusCategory(consumer.status) === "done" },
                      }}
                      onSaved={() => refresh()}
                    />
                  ) : null}
                </td>
              </tr>
            );
          })}
          <tr className="border-b bg-surface-hover/40" data-contract-tracks={source.id}>
            <td colSpan={3} className="py-1.5 pr-3 pl-9 text-caption text-text-tertiary">
              {tracks ?? "What it tracks is not readable here"}
              {source.incomplete ? " · and tickets in workspaces not on this computer" : ""}
            </td>
            <td className="px-3 py-1.5 text-right">
              <span className="inline-flex gap-1">
                <Button variant="ghost" size="sm" className={cn("h-7 min-h-0 px-2 text-label", TAP)} disabled={!served} onClick={() => session.open(source.producer.workspace, source.producer.issueId ?? source.producer.ref)}>
                  Update source
                </Button>
                <Button variant="ghost" size="sm" className={cn("h-7 min-h-0 px-2 text-label", TAP)} disabled={!served} onClick={() => session.open(source.producer.workspace, source.producer.issueId ?? source.producer.ref)}>
                  Revoke
                </Button>
              </span>
            </td>
          </tr>
        </>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- the behind card (§4.5.1, I-STA-18 §7.4)

type PinAction = "verify" | "follow-up" | "not-affected";

/**
 * One card per source revision the work is behind: the source, both revisions, and every ticket
 * behind it, each with Verify at r2 (evidence required), File follow-up (a new ticket in the
 * ticket's workspace, found in it) and Not affected (a reason required). Verify and Not affected
 * record an answer against the revision (`POST /api/sources/answer`); nothing is reopened.
 */
function BehindSourceCards({ pins, workspace, refresh }: { pins: BehindPin[]; workspace: string; refresh: () => void }) {
  const groups = [...new Map(pins.map((pin) => [pin.group ?? `${pin.source.id}@${pin.source.revision}`, pin.source])).entries()];
  return (
    <div className="flex flex-col gap-3" data-behind-source-card="">
      {groups.map(([key, source]) => {
        const behind = pins.filter((pin) => (pin.group ?? `${pin.source.id}@${pin.source.revision}`) === key);
        const revision = source.revision;
        return (
          <section key={key} role="region" aria-label={`${source.name} moved to ${revision}`} className="flex flex-col gap-2 rounded-lg border border-[var(--warn-ground-border)] bg-[var(--warn-ground)] px-4 py-3" data-behind-source={source.id}>
            <p className="m-0 flex items-center gap-2 text-body font-semibold">
              <AlertTriangle aria-hidden className="size-4 text-[var(--plain-tight-fg)]" />
              <span className="min-w-0 flex-1">{source.name} moved to {revision}</span>
              <SeeWhatChanged
                target={{
                  source: { ref: source.producer.ref, workspace: source.producer.workspace || null },
                  to: revision ?? null,
                  for: behind.map((pin) => ({ ref: pin.ref, workspace: pin.workspace || null })),
                }}
              />
            </p>
            <p className="m-0 text-label text-text-secondary">
              {behind.map((pin) => `${pin.ref} is ${statusLabel(pin.status).toLowerCase()} and was verified at ${pin.at}`).join(". ")}. {revision}
              {source.revisedAt ? ` was made on ${day(source.revisedAt)}` : " is the source now"}. Nothing was reopened.
            </p>
            {behind.map((pin) => (
              <BehindRow key={`${pin.workspace}:${pin.ref}`} pin={pin} workspace={workspace} refresh={refresh} />
            ))}
          </section>
        );
      })}
    </div>
  );
}

function BehindRow({ pin, workspace, refresh }: { pin: BehindPin; workspace: string; refresh: () => void }) {
  const fieldText = useFieldText("text-body");
  const [asking, setAsking] = useState<PinAction | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const revision = pin.source.revision ?? null;
  const target: AnswerTarget = {
    ws: workspace,
    source: { ref: pin.source.producer.ref, workspace: pin.source.producer.workspace || null, name: pin.source.name },
    revision,
    consumer: { ref: pin.ref, workspace: pin.workspace || null, isDone: pin.isDone ?? statusCategory(pin.status) === "done" },
  };
  const start = (next: PinAction) => {
    setAsking(asking === next ? null : next);
    setError(null);
    setText(next === "follow-up" ? `Follow up ${pin.source.name} ${revision} in ${pin.ref}` : "");
  };
  const fileFollowUp = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await action(
        { ws: pin.workspace || workspace, actor: personActor() },
        { type: "create", title: text.trim(), foundIn: pin.ref, description: `${pin.source.name} moved from ${pin.at} to ${revision} (its source is ${pin.source.producer.ref}). Found in ${pin.ref}.` },
      );
      const stays = pin.isDone ?? statusCategory(pin.status) === "done";
      setDone(`Follow-up filed, found in ${pin.ref}.${stays ? ` ${pin.ref} stays done. It is not reopened.` : ""}`);
      setAsking(null);
      refresh();
    } catch (failure) {
      setError(describeRefusal(failure).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-md border bg-card px-3 py-2" data-behind-pin={pin.ref}>
      <div className="flex flex-wrap items-center gap-2">
        <StatusIcon status={pin.status} category={statusCategory(pin.status)} className="shrink-0" />
        <span className="font-mono text-caption text-text-tertiary">{pin.ref}</span>
        <span className="min-w-0 flex-1 truncate text-label">{pin.title}</span>
        <Rev pill={{ state: "behind", text: `${pin.at} → ${revision}` }} />
        {pin.narrowed && !pin.narrowed.spared ? (
          <span className="text-caption text-text-tertiary" data-pin-narrowed="">{pin.narrowed.matched} of {pin.narrowed.total} changed files match</span>
        ) : null}
        {done ? <span role="status" className="text-caption text-text-secondary" data-answer-saved="">{done}</span> : (["verify", "follow-up", "not-affected"] as const).map((kind) => (
          <Button key={kind} variant="outline" size="sm" className={cn("h-7 min-h-0 px-2 text-label", TAP)} aria-pressed={asking === kind} onClick={() => start(kind)} data-pin-action={kind}>
            {kind === "verify" ? `Verify at ${revision}` : kind === "follow-up" ? "File follow-up" : "Not affected"}
          </Button>
        ))}
      </div>
      {asking === "verify" || asking === "not-affected" ? (
        <SourceAnswerForm
          key={asking}
          className="mt-2"
          target={target}
          kind={asking === "verify" ? "verify" : "not_affected"}
          onCancel={() => setAsking(null)}
          onDone={(saved) => {
            setAsking(null);
            setDone(saved);
            refresh();
          }}
        />
      ) : null}
      {asking === "follow-up" ? (
        <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={fileFollowUp} data-pin-form={asking}>
          <Input
            aria-label="Title of the follow-up"
            placeholder="Title of the follow-up"
            value={text}
            onChange={(event) => setText(event.target.value)}
            className={cn("h-8 min-h-0 min-w-64 flex-1", fieldText)}
            autoFocus
          />
          <Button type="submit" size="sm" className={cn("h-8 min-h-0", TAP)} disabled={busy || !text.trim()}>
            Create follow-up
          </Button>
          <Button type="button" variant="ghost" size="sm" className={cn("h-8 min-h-0", TAP)} onClick={() => setAsking(null)}>
            Cancel
          </Button>
          {error ? <p role="alert" className="m-0 w-full text-caption text-destructive">{error}</p> : null}
        </form>
      ) : null}
    </div>
  );
}
