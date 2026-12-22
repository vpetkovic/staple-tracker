/**
 * The Details tab: what the issue is and what it is waiting on. The description and the
 * acceptance criteria read as clean content (the criteria as a checklist), then where the
 * work stands, then what it waits on, what it holds up and the tasks inside it. Empty
 * sections are not drawn; ancestry is the breadcrumb above the title.
 *
 * Deliberately the *static* half of the detail. Anything that changes over time —
 * comments, events, revisions — belongs in the Activity tab (U3), not here.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE ONE EXCEPTION TO THAT RULE, AND WHY IT IS ONE — W3 (STA-115).
 *
 * The worklog panel below shows a document that changes, so the rule as written
 * forbids it. VP approved the exception (STA-108 §6, Q3) and it is amended here rather
 * than quietly broken, because a charter nobody edits is a charter nobody believes.
 *
 * The distinction the rule was really drawing is STREAM versus STATE, not static
 * versus changing. Activity answers "what happened, in what order" — every comment,
 * every status move, every revision, growing forever. This panel answers "where does
 * the work stand right now": ONE document, its LATEST revision only, no history, no
 * chronology, replaced rather than appended. That is the same kind of fact as the
 * status badge and the assignee, both of which change constantly and have always
 * lived on this tab without anybody calling it a stream.
 *
 * And it is the fact this tab exists to carry. The whole point of Overview is "what is
 * this ticket"; for a ticket somebody is halfway through, the honest answer to that is
 * the handoff its agent wrote, not the description written before any of it started.
 * The reader in §1b of the spec — an agent resuming an interrupted task — lands here
 * first, and made four deliberate clicks to reach a document written specifically so
 * that nobody would have to ask.
 *
 * THE RULE IS NARROWED, NOT REPEALED. What Overview may now show is a pinned current
 * value of a named document. It still may not show history, a feed, a diff, or a
 * count of things that have happened. If a future ticket wants a *second* changing
 * thing here, it does not get to cite this comment — it has to make its own argument.
 */
import { ArrowUpRight, CircleAlert, CircleCheck, FileText, Hourglass, TriangleAlert } from "lucide-react";
import { useCallback, useMemo, useState, type FormEvent } from "react";
import { StatusIcon, TaskList } from "@/components/task-list";
import { AgentSessionStatus } from "@/components/AgentSessionStatus";
import { Button } from "@/components/ui/button";
import { childPullRequests, entriesByChild, subtreeEntries } from "@/integrations/pull-requests";
import { getDocument, retractActionApi } from "@/lib/api";
import { Input } from "@/components/ui/input";
import { labEnabled } from "@/lib/labs";
import { describeRefusal } from "@/lib/refusal";
import { personActor } from "../parts/person";
import type { AuthError } from "@/lib/api";
import { blockingDescriptor, needsBorrowedDescriptor } from "@/lib/derived-blocked";
import { Markdown } from "@/lib/markdown";
import { useSession } from "@/lib/session";
import { statusCategory, statusLabel } from "@/lib/settings";
import type { CrossBlocker, IssueDocumentMeta, IssueRef } from "@/lib/types";
import { findingNote } from "../relation-stats";
import { alsoChangedBy, filesTouched } from "../overlap-files";
import { useResource } from "@/lib/useStaple";
import { cn } from "../parts/cn";
import { displayExcerptLine, excerptWorklog, WORKLOG_KEY } from "@/lib/worklog";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { DetailCard, PersonChip, RelativeTime, SectionHeading, actorLabel } from "../parts";
import { unreachableWords } from "../relation-stats";
import { openDetailTab, type TabProps } from "./registry";
import { MilestoneMembers } from "../MilestoneParts";
import { MilestoneGoalSection } from "../MilestoneGoal";
import { InstructionsSection } from "../InstructionsSection";
import { SparkedIdeas } from "../Provenance";
import { SourceRevisions } from "../SourceCard";
import { Rev } from "@/components/coordination/standing";
import { dayLabel } from "@/views/plan/plan-model";

/**
 * A related task as one quiet row: its status icon, its title, and its reference at the end.
 * The whole row opens it.
 */
function RelationRow({ relation, onOpen, note }: { relation: IssueRef; onOpen: (identifier: string) => void; /** Quiet words before the id, e.g. a finding's disposition. */ note?: string }) {
  return (
    <li>
      <button
        type="button"
        data-status={relation.status}
        data-relation={relation.identifier}
        title={`${relation.identifier} · ${statusLabel(relation.status)}`}
        onClick={() => onOpen(relation.identifier)}
        className="focus-ring group flex min-h-10 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left hover:bg-surface-hover"
      >
        <StatusIcon status={relation.status} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-body text-foreground">{relation.title}</span>
        {note ? <span className="shrink-0 text-label text-text-secondary">{note}</span> : null}
        <span className="shrink-0 text-label text-text-tertiary">{relation.identifier}</span>
        <ArrowUpRight aria-hidden className="size-3.5 shrink-0 text-text-tertiary opacity-0 transition-opacity duration-150 group-hover:opacity-100" />
      </button>
    </li>
  );
}

/**
 * A blocker in another workspace file. Reachable ones read like any other row, with their
 * workspace. One this computer can't see says which of the two reasons it is, and what the
 * person can do, in the wording the Connections tab uses too.
 */
function CrossRow({ blocker, workspaces }: { blocker: CrossBlocker & { title?: string | null }; workspaces: string[] }) {
  const words = unreachableWords(blocker, workspaces);
  if (words) {
    return (
      <li data-cross-blocker={blocker.identifier} data-missing={words.kind} className="flex min-w-0 items-start gap-2.5 rounded-lg border border-dashed px-2 py-2 text-body">
        <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--status-task-blocked)]" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-foreground wrap-anywhere">{words.headline}</span>
          <span className="text-label text-text-secondary">{words.advice}</span>
        </span>
      </li>
    );
  }
  return (
    <li data-cross-blocker={blocker.identifier} className="flex min-h-10 min-w-0 items-center gap-2.5 rounded-lg border border-dashed px-2 text-body" title={blocker.workspace}>
      {blocker.status ? <StatusIcon status={blocker.status} className="size-4 shrink-0" /> : null}
      <span className="min-w-0 flex-1 truncate text-foreground">{blocker.title || blocker.identifier}</span>
      <span className="shrink-0 text-label text-text-tertiary">{`${blocker.title ? `${blocker.identifier} · ` : ""}in ${blocker.workspace}${blocker.status ? ` · ${statusLabel(blocker.status)}` : ""}`}</span>
    </li>
  );
}

/**
 * A note about why the task is waiting: an icon, a sentence, and whatever the reader can do
 * about it. `tone="blocked"` borrows the blocked hue; a review gate stays neutral, because a
 * gate is the process working, not a fault.
 */
function Note({ tone, icon: Icon, children, ...rest }: { tone: "blocked" | "neutral"; icon: typeof Hourglass; children: React.ReactNode } & Record<`data-${string}`, string>) {
  return (
    <div
      {...rest}
      className={cn(
        "mt-5 flex items-start gap-3 rounded-xl border px-4 py-3 text-body",
        tone === "blocked"
          ? "border-[var(--status-task-blocked)]/35 bg-[var(--status-task-blocked)]/[0.06]"
          : "bg-surface-sunken",
      )}
    >
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", tone === "blocked" ? "text-[var(--status-task-blocked)]" : "text-text-secondary")} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/**
 * Where the work stands: the latest worklog, excerpted, with an honest way to the rest.
 *
 * THE GATE IS STRUCTURAL. This component is only rendered when `detail.documents` already
 * contains a worklog, so an issue without one does not mount the hook and cannot fire the
 * request. Revision and last-written time ride in on `/api/issue`'s `documents[]` for free;
 * only the body costs a request, and the author arrives with it.
 */
function WorklogPanel({
  meta,
  workspace,
  issueRef,
  overlaps,
  onAuthError,
}: {
  meta: IssueDocumentMeta;
  workspace: string;
  issueRef: string;
  /** Files another live ticket is also changing, with those tickets; empty when none. */
  overlaps: ReadonlyMap<string, string[]>;
  onAuthError: (error: AuthError) => void;
}) {
  // `currentRevision` in the dep list, not just the ref: a new checkpoint is exactly the
  // change this panel exists to show, and it does not move the issue's updated_at.
  const body = useResource(
    useCallback(() => getDocument({ ws: workspace, ref: issueRef, key: WORKLOG_KEY }), [workspace, issueRef]),
    [workspace, issueRef, meta.currentRevision],
    onAuthError,
  );

  const excerpt = useMemo(() => (body.data ? excerptWorklog(body.data.body) : null), [body.data]);
  // Only when another ticket is changing one of them: a ticket with no overlap reads as before.
  const touched = useMemo(() => (body.data && overlaps.size ? filesTouched(body.data.body) : []), [body.data, overlaps]);
  const showAll = () => openDetailTab("documents", WORKLOG_KEY, issueRef);

  return (
    <section aria-label="Worklog" className="mt-8">
      <SectionHeading
        action={
          <Button size="xs" variant="ghost" className="focus-ring text-text-secondary pointer-coarse:h-10 pointer-coarse:px-3" onClick={showAll} title="Open the full worklog in the Documents tab">
            Show all
          </Button>
        }
      >
        Where the work stands
      </SectionHeading>
      <DetailCard className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-text-secondary" data-worklog-byline="">
          <FileText aria-hidden className="size-3.5" />
          <span>Worklog</span>
          {body.data?.author ? (
            <>
              <span aria-hidden>·</span>
              <PersonChip name={body.data.author} kind="agent" size="sm" />
            </>
          ) : null}
          <span aria-hidden>·</span>
          <RelativeTime iso={meta.updatedAt} inSentence />
          <span className="ml-auto text-text-tertiary" title={`Revision ${meta.currentRevision}`}>
            Version {meta.currentRevision}
          </span>
        </div>

        {body.error ? <ErrorState error={body.error} /> : null}
        {!body.data && body.loading ? <LoadingState rows={2} /> : null}

        {excerpt ? (
          <div className="flex flex-col gap-1">
            {/* Tiers 1 and 2 found a section and can name it; tier 3 found the top of the
                document and must not pretend otherwise. */}
            {excerpt.label ? <p className="m-0 text-body font-medium text-foreground">{excerpt.label}</p> : null}
            {/* Plain lines rather than Markdown on purpose: an excerpt is a FRAGMENT, and a
                fragment ending mid-list renders as garbage. Documents keeps the formatting. */}
            <div className="flex min-w-0 flex-col gap-0.5 text-body wrap-anywhere whitespace-pre-wrap text-text-secondary">
              {excerpt.lines.map((line, i) => {
                const { text, heading } = displayExcerptLine(line);
                return (
                  <div key={i} className={cn(heading && "font-medium text-foreground")}>
                    {text}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {body.data && !excerpt ? <p className="m-0 text-body text-text-tertiary">This worklog is empty.</p> : null}

        {touched.length ? (
          <div className="flex flex-col gap-0.5" data-files-touched="">
            <p className="m-0 text-label font-medium text-text-secondary">Files touched</p>
            {touched.map((path) => {
              const others = overlaps.get(path);
              return (
                <div key={path} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-label" data-file-touched={path}>
                  <span className="min-w-0 font-mono wrap-anywhere text-foreground">{path}</span>
                  {others ? (
                    <span className="inline-flex items-center gap-1 text-caption text-[var(--plain-tight-fg)]" data-also-changed-by={others.join(" ")}>
                      <TriangleAlert aria-hidden className="size-3" />
                      {`also changed by ${others.length ? others.join(" and ") : "another ticket"}`}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {/* How much of the document this is, BEFORE offering the rest. */}
        {body.data && excerpt?.truncated ? (
          <p className="m-0 text-label text-text-tertiary">
            Showing {excerpt.lines.length} of {excerpt.totalLines} lines
          </p>
        ) : null}
      </DetailCard>
    </section>
  );
}

export function OverviewTab({ detail, workspace, onAuthError, refresh }: TabProps) {
  const session = useSession();
  const { issue } = detail;
  // Each child's pull requests, a sub-parent's whole subtree included, for its row under "Tasks inside".
  const byChild = useMemo(() => entriesByChild(subtreeEntries(detail)), [detail]);
  const overlaps = useMemo(() => alsoChangedBy(detail.overlapFiles, detail.coordination?.notices), [detail.overlapFiles, detail.coordination?.notices]);
  const openRef = (identifier: string) => session.open(workspace, identifier);
  const finished = statusCategory(issue.status) === "done";

  /**
   * A parent whose `blocked` was DERIVED from its children carries no descriptor of its own,
   * so it borrows its blocking children's, from `detail.children` already on the wire.
   */
  const borrowedBlockers = needsBorrowedDescriptor(issue) ? detail.children.filter((child) => child.status === "blocked") : [];

  /** Absent means no worklog: the panel is not rendered, so nothing is fetched. */
  const worklog = detail.documents.find((document) => document.key === WORKLOG_KEY);
  const waitingOn = detail.blockedBy.length + detail.crossBlockers.length;
  const workspaces = session.workspaces.map((w) => w.slug);

  return (
    <div className="flex flex-col" data-details-tab="">
      {issue.description ? (
        <Markdown text={issue.description} className="staple-detail-prose" />
      ) : (
        <p className="m-0 text-reading text-text-tertiary" data-no-description="">
          No description yet.
        </p>
      )}

      {detail.agentSession ? <div className="mt-5"><AgentSessionStatus session={detail.agentSession} /></div> : null}

      {/* A milestone's criteria are its goal, and the goal check says where each one stands. */}
      {detail.milestonePlan ? <MilestoneGoalSection plan={detail.milestonePlan} gate={detail.gate} workspace={workspace} /> : null}

      {!detail.milestonePlan && issue.acceptanceCriteria?.length ? (
        <section aria-label="Acceptance criteria" className="mt-8">
          <SectionHeading action={<span className="text-text-tertiary">{issue.acceptanceCriteria.length}</span>}>Done when</SectionHeading>
          <ul className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0" data-criteria="" aria-label={finished ? "Done when (met)" : "Done when"}>
            {issue.acceptanceCriteria.map((criterion, i) => (
              <li key={i} className="flex min-w-0 items-start gap-3 py-1.5 text-reading text-foreground" data-criterion={finished ? "met" : "open"}>
                {/* Read-only: the tracker keeps no tick per criterion, so nothing here looks
                    tickable. A quiet dot while open, a check once the task is done. */}
                {finished ? (
                  <CircleCheck aria-hidden className="mt-[3px] size-4 shrink-0 text-[var(--status-task-done)]" />
                ) : (
                  <span aria-hidden className="flex h-[22px] w-4 shrink-0 items-center justify-center">
                    <span className="size-1.5 rounded-full bg-text-tertiary" />
                  </span>
                )}
                <span className="min-w-0 flex-1 text-pretty wrap-anywhere">{criterion}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Its answers against its sources, and on a source its revisions (I-STA-9 §4.6). */}
      <VerificationList detail={detail} refresh={refresh} />
      <SourceRevisions detail={detail} />

      {/* The rules an agent works this ticket under, and where each comes from. */}
      <InstructionsSection instructions={detail.instructions ?? []} issueKind={issue.kind} issueRef={issue.identifier} workspace={workspace} />

      {issue.pickupHold ? (
        <Note tone="blocked" icon={Hourglass}>
          <span className="wrap-anywhere">
            Pickup on hold for <strong className="font-medium">{issue.pickupHold.owner}</strong> · {issue.pickupHold.action}
          </span>
        </Note>
      ) : null}

      {issue.status === "blocked" && (issue.unblockOwner || issue.unblockAction) ? (
        <Note tone="blocked" icon={Hourglass} data-unblock="">
          <span className="wrap-anywhere">
            Waiting for <strong className="font-medium">{actorLabel(issue.unblockOwner)}</strong> to {issue.unblockAction ?? "unblock it"}.
          </span>
        </Note>
      ) : null}

      {/* A gate or a queue is said once, in the status line under the title, with the
          approval card right below it; the tab does not repeat it. */}

      {/* A parent blocked BY ITS CHILDREN: each line names the child it came from and opens it. */}
      {borrowedBlockers.length > 0 ? (
        <Note tone="blocked" icon={Hourglass} data-derived-blocked="true">
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {borrowedBlockers.map((child) => (
              <li key={child.id} className="flex flex-wrap items-baseline gap-x-2">
                <span>{blockingDescriptor(child)}</span>
                <button type="button" onClick={() => openRef(child.identifier)} className="focus-ring rounded text-label text-text-secondary underline-offset-2 hover:underline">
                  {child.identifier}
                </button>
              </li>
            ))}
          </ul>
        </Note>
      ) : null}

      {/* After what the work IS, where it GOT TO, and only then what it is waiting on. */}
      {worklog ? <WorklogPanel meta={worklog} workspace={workspace} issueRef={issue.identifier} overlaps={overlaps} onAuthError={onAuthError} /> : null}

      {waitingOn > 0 ? (
        <section aria-label="Blocked by" className="mt-8">
          <SectionHeading action={<span className="text-text-tertiary">{waitingOn}</span>}>Waiting on</SectionHeading>
          <ul className="-mx-2 m-0 flex list-none flex-col gap-0.5 p-0">
            {detail.blockedBy.map((relation) => (
              <RelationRow key={relation.identifier} relation={relation} onOpen={openRef} />
            ))}
            {detail.crossBlockers.map((blocker) => (
              <CrossRow key={`${blocker.workspace}:${blocker.identifier}`} blocker={blocker} workspaces={workspaces} />
            ))}
          </ul>
        </section>
      ) : null}

      {detail.blocks.length > 0 ? (
        <section aria-label="Blocks" className="mt-8">
          <SectionHeading action={<span className="text-text-tertiary">{detail.blocks.length}</span>}>Holding up</SectionHeading>
          <ul className="-mx-2 m-0 flex list-none flex-col gap-0.5 p-0">
            {detail.blocks.map((relation) => (
              <RelationRow key={relation.identifier} relation={relation} onOpen={openRef} />
            ))}
          </ul>
        </section>
      ) : null}

      {/* A finding names the ticket it was found in; the origin lists what was found in it. */}
      {detail.foundIn ? (
        <section aria-label="Found in" className="mt-8">
          <SectionHeading>Found in</SectionHeading>
          <ul className="-mx-2 m-0 flex list-none flex-col gap-0.5 p-0">
            <RelationRow relation={detail.foundIn} note={findingNote(detail.foundIn.disposition)} onOpen={openRef} />
          </ul>
        </section>
      ) : null}

      {detail.findings?.length ? (
        <section aria-label="Findings" className="mt-8">
          <SectionHeading action={<span className="text-text-tertiary">{detail.findings.length}</span>}>Findings</SectionHeading>
          <ul className="-mx-2 m-0 flex list-none flex-col gap-0.5 p-0">
            {detail.findings.map((finding) => (
              <RelationRow key={finding.identifier} relation={finding} note={findingNote(finding.disposition)} onOpen={openRef} />
            ))}
          </ul>
        </section>
      ) : null}

      {/* The ideas this ticket's work turned up, each opening in Plan. */}
      <SparkedIdeas workspace={workspace} ideas={detail.sparked ?? []} />

      {detail.milestonePlan ? <MilestoneMembers plan={detail.milestonePlan} workspace={workspace} /> : null}

      {detail.children.length > 0 ? (
        <section aria-label="Children" className="mt-8">
          <SectionHeading action={<span className="text-text-tertiary">{detail.children.length}</span>}>Tasks inside</SectionHeading>
          {/* The SAME row the list renders, in the `panel` preset: one visual language for
              the same object, and every improvement to the row lands here for free. */}
          <DetailCard padded={false} className="overflow-hidden">
            <TaskList
              label="Children"
              preset="panel"
              rows={detail.children.map((child) => ({ workspace, issue: child, claim: null, ...childPullRequests(byChild.get(child.id), child.id) }))}
              currentRef={issue.identifier}
              onOpen={session.open}
            />
          </DetailCard>
        </section>
      ) : null}
    </div>
  );
}

/**
 * Verification (DESIGN-SPEC §4.6): one line per answer the ticket has against a source, newest
 * first: the revision, the day, who, and the evidence or the reason. A withdrawn answer is
 * struck through. A person may withdraw an answer that stands, including a follow-up, with a
 * reason; an agent cannot. The ticket is then asked about that revision again.
 */
export function VerificationList({ detail, refresh }: { detail: TabProps["detail"]; refresh: () => void }) {
  const session = useSession();
  const records = detail.verifications ?? [];
  if (!records.length) return null;
  const canWithdraw = labEnabled(session.labs, "coordination", detail.workspace);
  return (
    <section aria-label="Verification" className="mt-8" data-verification-list="">
      <SectionHeading action={<span className="text-text-tertiary">{records.length}</span>}>Verification</SectionHeading>
      <ul className="m-0 list-none divide-y overflow-hidden rounded-lg border p-0">
        {records.map((record) => (
          <li key={record.id} className="min-w-0 px-3 py-1.5 text-label" data-verification={record.kind} data-verification-id={record.id}>
            <div className={cn("flex min-h-6 min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5", record.withdrawn && "line-through opacity-60")}>
              {record.revision ? <Rev pill={{ state: "current", text: record.revision }} /> : null}
              <span className="font-medium">{verdictLabel[record.kind] ?? record.kind}</span>
              <span className="text-text-secondary">{dayLabel(record.at.slice(0, 10), false)}</span>
              <span className="text-text-secondary">{record.actor}</span>
              <span className="min-w-0 flex-1 truncate text-text-secondary">{record.evidence.length ? record.evidence.join(", ") : record.reason}</span>
              <span className="text-caption text-text-tertiary">{record.source}</span>
              {canWithdraw && !record.withdrawn && verdictLabel[record.kind] ? (
                <WithdrawVerdict detail={detail} record={record} onDone={() => { refresh(); session.refresh(); }} />
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const verdictLabel: Partial<Record<VerificationRecordRow["kind"], string>> = { verify: "Verified", not_affected: "Not affected", follow_up: "Follow-up" };
type VerificationRecordRow = NonNullable<TabProps["detail"]["verifications"]>[number];

export function withdrawVerdict(detail: TabProps["detail"], record: Pick<VerificationRecordRow, "id" | "sourceRef">, reason: string) {
  return retractActionApi({
    ws: detail.workspace,
    actor: personActor(),
    kind: "source_verdict",
    input: {
      source: record.sourceRef,
      consumer: detail.issue.identifier,
      workspace: detail.workspace,
      supersedes: record.id,
      reason: reason.trim(),
    },
  });
}

/** Withdraw, then a reason in place, then Withdraw again to record it (a person's act only). */
function WithdrawVerdict({ detail, record, onDone }: { detail: TabProps["detail"]; record: VerificationRecordRow; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!open) {
    return (
      <Button variant="ghost" size="sm" className="h-6 min-h-0 px-1.5 text-caption" onClick={() => setOpen(true)} data-withdraw={record.id}>
        Withdraw
      </Button>
    );
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !reason.trim()) return;
    setBusy(true);
    setError("");
    try {
      await withdrawVerdict(detail, record, reason);
      setOpen(false);
      onDone();
    } catch (failure) {
      setError(describeRefusal(failure).message);
      setBusy(false);
    }
  }
  return (
    <form className="flex w-full basis-full flex-wrap items-center gap-1.5 pt-1 no-underline" onSubmit={save} data-withdraw-form={record.id}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); } }}>
      <span className="w-full text-caption text-text-secondary">
        Withdraw {record.kind === "verify" ? `Verified at ${record.revision ?? "this revision"}` : verdictLabel[record.kind]}? The ticket is asked about {record.revision ?? "this revision"} again.
      </span>
      <Input autoFocus aria-label="Reason" placeholder="Why it no longer holds" value={reason} onChange={(event) => setReason(event.target.value)}
        className="h-7 min-h-0 min-w-48 flex-1 text-base md:text-label" />
      <Button type="submit" size="sm" className="h-7 min-h-0" disabled={busy || !reason.trim()} data-withdraw-confirm="">Withdraw</Button>
      <Button type="button" variant="ghost" size="sm" className="h-7 min-h-0" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
      {error ? <p role="alert" className="m-0 w-full text-caption text-destructive">{error}</p> : null}
    </form>
  );
}
