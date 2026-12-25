/**
 * Overview: a digest of the ticket, not an archive (STA-810 §5). Read top to bottom: what it
 * is (the description), when it is finished (Done when, or a milestone's Goal), where the work
 * stands (the worklog's latest revision), what it waits on (or an epic's sub-tasks, or a
 * milestone's work), its code, and the latest comment. Each section shows what matters now and
 * links to the tab that holds all of it; each list has one home, in Connections or Time.
 *
 * What a ticket needs from you right now is not here: a pickup hold, an unblock note, a ticket
 * blocked by its children, a live session or run, a gate. Those are notices in the slot above
 * the tabs (IssueActions' `NoticeSlot`), said once.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE ONE CHANGING THING, AND WHY IT IS HERE — W3 (STA-115).
 *
 * The distinction this tab draws is STREAM versus STATE. Activity answers "what happened, in
 * what order". "Where the work stands" answers "where does the work stand right now": ONE
 * document, its LATEST revision only, no history. That is the same kind of fact as the status
 * and the assignee. What Overview may show is a pinned current value of a named document; it
 * still may not show history, a feed or a diff. Latest is one comment, the newest, pointing at
 * Activity for the rest, never a feed.
 */
import { ArrowRight, Check, ChevronDown, CircleAlert, CircleCheck, Copy, CornerDownRight, FileText, GitBranch, MessageSquare, Plus, TriangleAlert } from "lucide-react";
import { useCallback, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { StatusIcon } from "@/components/task-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { detailPullRequests } from "@/integrations/ExternalPropertySummary";
import { LinkGlyph } from "@/integrations/parts";
import { checksWords, entryTone, tallyOf, tallyWords, type PullRequestEntry } from "@/integrations/pull-requests";
import { getDocument, retractActionApi } from "@/lib/api";
import { labEnabled } from "@/lib/labs";
import { describeRefusal } from "@/lib/refusal";
import { personActor } from "../parts/person";
import type { AuthError } from "@/lib/api";
import { Markdown } from "@/lib/markdown";
import { useSession } from "@/lib/session";
import { openLinkExternal } from "@/lib/shell-events";
import { isResolvedStatus, statusCategory, statusLabel } from "@/lib/settings";
import type { CriteriaMarks, CrossBlocker, Issue, IssueComment, IssueDetail, IssueDocumentMeta, IssueRef, StatusCategory } from "@/lib/types";
import { alsoChangedBy, filesTouched } from "../overlap-files";
import { useResource } from "@/lib/useStaple";
import { displayExcerptLine, excerptWorklog, WORKLOG_KEY } from "@/lib/worklog";
import { ProgressStrip, type ProgressSegment } from "@/views/ProgressStrip";
import { PROGRESS_COLOR } from "@/views/progress-palette";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { FlowSection } from "../FlowSection";
import { InstructionsSection } from "../InstructionsSection";
import { MarkedCriteria, MilestoneGoalSection } from "../MilestoneGoal";
import { MilestoneMembers } from "../MilestoneParts";
import { DetailEmptyState, DetailQuote, DetailRow, DetailRows, PersonChip, RelativeTime, SectionHeading, useNow } from "../parts";
import { cn } from "../parts/cn";
import { SparkedIdeas } from "../Provenance";
import { SourceRevisions } from "../SourceCard";
import { Rev } from "@/components/coordination/standing";
import { dayLabel } from "@/views/plan/plan-model";
import { findingNote, unreachableWords } from "../relation-stats";
import { openActivityComment, openDetailTab, type TabProps } from "./registry";

/** The gap between sections: 28px on a desk, 24px on a phone (§6). */
const SECTION = "mt-6 md:mt-7";

/** "Connections →", "Full worklog →": the action at the end of a heading, opening another tab. */
function TabLink({ children, onClick, title }: { children: ReactNode; onClick: () => void; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="focus-ring inline-flex items-center gap-1 rounded text-label text-text-secondary hover:text-foreground pointer-coarse:min-h-10"
    >
      {children}
      <ArrowRight aria-hidden className="size-3" />
    </button>
  );
}

const openConnections = () => openDetailTab("relations");

// ───────────────────────────────────────────────────────────── description

function Description({ text }: { text: string | null | undefined }) {
  if (!text) {
    return (
      <DetailEmptyState className="text-reading" data-no-description="">
        No description yet.
      </DetailEmptyState>
    );
  }
  return <Markdown text={text} className="staple-detail-prose max-w-[70ch]" />;
}

// ─────────────────────────────────────────────────────────────── done when

/** Criteria somebody marked: each with its verdict, evidence and who judged it, as on a milestone's goal. */
function MarkedDoneWhen({ marks, workspace, openRef }: { marks: CriteriaMarks; workspace: string; openRef: string }) {
  const now = useNow();
  return (
    <section aria-label="Acceptance criteria" className={SECTION} data-criteria-marks="">
      <SectionHeading count={`${marks.counts.met} of ${marks.counts.total} met`}>Done when</SectionHeading>
      <MarkedCriteria marks={marks} workspace={workspace} openRef={openRef} now={now} />
    </section>
  );
}

/** The criteria while none is marked. Read-only: rings, and checks once the ticket is done. */
function DoneWhen({ criteria, finished }: { criteria: readonly string[]; finished: boolean }) {
  return (
    <section aria-label="Acceptance criteria" className={SECTION}>
      <SectionHeading count={criteria.length || null}>Done when</SectionHeading>
      {criteria.length ? (
        <ul className="m-0 flex min-w-0 max-w-[70ch] list-none flex-col p-0" data-criteria="" aria-label={finished ? "Done when (met)" : "Done when"}>
          {criteria.map((criterion, i) => (
            <li key={i} className="flex min-w-0 items-start gap-2.5 py-1 text-reading text-foreground" data-criterion={finished ? "met" : "open"}>
              <span aria-hidden className="flex h-[22px] w-4 shrink-0 items-center justify-center">
                {finished ? (
                  <CircleCheck className="size-4 text-[var(--status-task-icon-done)]" />
                ) : (
                  <span className="block size-3.5 rounded-full border-[1.5px] border-border-strong" />
                )}
              </span>
              <span className="min-w-0 flex-1 text-pretty wrap-anywhere">{criterion}</span>
            </li>
          ))}
        </ul>
      ) : (
        <DetailEmptyState>No criteria, so an agent cannot tell when this is finished.</DetailEmptyState>
      )}
    </section>
  );
}

// ─────────────────────────────────────────────────────── where the work stands

/**
 * The latest worklog, excerpted as a quote, with the way to the rest. Only mounted when the
 * detail lists a worklog, so a ticket without one fires no request; revision and time ride in
 * on `/api/issue`, only the body costs a request.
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
  // `currentRevision` in the deps: a new checkpoint is the change this panel exists to show.
  const body = useResource(
    useCallback(() => getDocument({ ws: workspace, ref: issueRef, key: WORKLOG_KEY }), [workspace, issueRef]),
    [workspace, issueRef, meta.currentRevision],
    onAuthError,
  );
  const excerpt = useMemo(() => (body.data ? excerptWorklog(body.data.body) : null), [body.data]);
  // Only when another ticket is changing one of them: a ticket with no overlap reads as before.
  const touched = useMemo(() => (body.data && overlaps.size ? filesTouched(body.data.body) : []), [body.data, overlaps]);

  return (
    <section aria-label="Worklog" className={SECTION}>
      <SectionHeading action={<TabLink onClick={() => openDetailTab("documents", WORKLOG_KEY, issueRef)} title="Open the full worklog in Documents">Full worklog</TabLink>}>
        Where the work stands
      </SectionHeading>
      <DetailQuote
        className="max-w-[70ch]"
        by={
          <span className="contents" data-worklog-byline="">
            <FileText aria-hidden className="size-3.5" />
            <span>Worklog</span>
            {body.data?.author ? (
              <>
                <span aria-hidden className="text-text-tertiary">·</span>
                <PersonChip name={body.data.author} kind="agent" size="sm" />
              </>
            ) : null}
            <span aria-hidden className="text-text-tertiary">·</span>
            <RelativeTime iso={meta.updatedAt} inSentence />
            <span className="ml-auto text-text-tertiary" title={`Revision ${meta.currentRevision}`}>
              Version {meta.currentRevision}
            </span>
          </span>
        }
      >
        {body.error ? <ErrorState error={body.error} /> : null}
        {!body.data && body.loading ? <LoadingState rows={2} /> : null}
        {excerpt ? (
          <>
            {/* Tiers 1 and 2 found a section and can name it; tier 3 must not pretend to. */}
            {excerpt.label ? <p className="m-0 font-medium text-foreground">{excerpt.label}</p> : null}
            {/* Plain lines, not Markdown: an excerpt is a fragment, and a fragment ending mid-list renders as garbage. */}
            <div className="flex min-w-0 flex-col gap-0.5 whitespace-pre-wrap">
              {excerpt.lines.map((line, i) => {
                const { text, heading } = displayExcerptLine(line);
                return (
                  <div key={i} className={cn(heading && "font-medium text-foreground")}>
                    {text}
                  </div>
                );
              })}
            </div>
            {excerpt.truncated ? (
              <p className="m-0 mt-1 text-label text-text-tertiary">
                Showing {excerpt.lines.length} of {excerpt.totalLines} lines
              </p>
            ) : null}
          </>
        ) : null}
        {body.data && !excerpt ? <p className="m-0 text-text-tertiary">This worklog is empty.</p> : null}
        {touched.length ? (
          <div className="mt-2 flex flex-col gap-0.5" data-files-touched="">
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
      </DetailQuote>
    </section>
  );
}

// ─────────────────────────────────────────────────────────────── relations

/** A related ticket as one row: its status, its title, its state in words, its number. */
function RelationRow({ relation, onOpen, note }: { relation: IssueRef; onOpen: (identifier: string) => void; /** Quiet words in place of the status, e.g. a finding's disposition. */ note?: string }) {
  return (
    <DetailRow
      data-relation={relation.identifier}
      data-status={relation.status}
      lead={<StatusIcon status={relation.status} className="size-4" />}
      title={relation.title}
      meta={note ?? statusLabel(relation.status)}
      reference={relation.identifier}
      label={`${relation.identifier} · ${relation.title} · ${statusLabel(relation.status)}`}
      onClick={() => onOpen(relation.identifier)}
    />
  );
}

/**
 * A blocker in another workspace file. Reachable ones read like any other row, with their
 * workspace; one this computer cannot see says which of the two reasons it is, and what to do.
 */
function CrossRow({ blocker, workspaces }: { blocker: CrossBlocker & { title?: string | null }; workspaces: string[] }) {
  const words = unreachableWords(blocker, workspaces);
  if (words) {
    return (
      <li data-cross-blocker={blocker.identifier} data-missing={words.kind} className="flex min-w-0 items-start gap-2.5 px-2 py-2 text-body">
        <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--status-task-blocked)]" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-foreground wrap-anywhere">{words.headline}</span>
          <span className="text-label text-text-secondary">{words.advice}</span>
        </span>
      </li>
    );
  }
  return (
    <DetailRow
      data-cross-blocker={blocker.identifier}
      lead={blocker.status ? <StatusIcon status={blocker.status} className="size-4" /> : null}
      title={blocker.title || blocker.identifier}
      meta={`${blocker.status ? `${statusLabel(blocker.status)} · ` : ""}in ${blocker.workspace}`}
      reference={blocker.title ? blocker.identifier : null}
    />
  );
}

const tasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;

/** "↳ Holding up 2 tasks · Connections →": one line, because the list lives in Connections. */
function PointerLine({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 mt-1 flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 text-label text-text-secondary" data-relations-pointer="">
      <CornerDownRight aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
      <span className="min-w-0">{children}</span>
      <TabLink onClick={openConnections}>Connections</TabLink>
    </p>
  );
}

/** What it waits on, as rows, then one line for what it holds up. Nothing when neither. */
function WaitingOn({ detail, onOpen, workspaces }: { detail: IssueDetail; onOpen: (identifier: string) => void; workspaces: string[] }) {
  const waiting = detail.blockedBy.length + detail.crossBlockers.length;
  const holding = detail.blocks.length;
  if (!waiting && !holding) return null;
  const pointer = holding ? (
    <PointerLine>
      Holding up <strong className="font-medium text-foreground">{tasks(holding)}</strong>
    </PointerLine>
  ) : null;
  if (!waiting) return <section aria-label="Blocks" className={SECTION}>{pointer}</section>;
  return (
    <section aria-label="Blocked by" className={SECTION}>
      <SectionHeading count={waiting}>Waiting on</SectionHeading>
      <DetailRows>
        {detail.blockedBy.map((relation) => (
          <RelationRow key={relation.identifier} relation={relation} onOpen={onOpen} />
        ))}
        {detail.crossBlockers.map((blocker) => (
          <CrossRow key={`${blocker.workspace}:${blocker.identifier}`} blocker={blocker} workspaces={workspaces} />
        ))}
      </DetailRows>
      {pointer}
    </section>
  );
}

/** Where a finding was found, and what was found while working on this: compact, Connections has the rest. */
function Found({ detail, onOpen }: { detail: IssueDetail; onOpen: (identifier: string) => void }) {
  return (
    <>
      {detail.foundIn ? (
        <section aria-label="Found in" className={SECTION}>
          <SectionHeading>Found in</SectionHeading>
          <DetailRows>
            <RelationRow relation={detail.foundIn} note={findingNote(detail.foundIn.disposition)} onOpen={onOpen} />
          </DetailRows>
        </section>
      ) : null}
      {detail.findings?.length ? (
        <section aria-label="Findings" className={SECTION}>
          <SectionHeading count={detail.findings.length} action={<TabLink onClick={openConnections}>Connections</TabLink>}>
            Found while working on this
          </SectionHeading>
          <DetailRows>
            {detail.findings.map((finding) => (
              <RelationRow key={finding.identifier} relation={finding} note={findingNote(finding.disposition)} onOpen={onOpen} />
            ))}
          </DetailRows>
        </section>
      ) : null}
    </>
  );
}

// ─────────────────────────────────────────────────────────────── sub-tasks

type Bucket = "done" | "review" | "active" | "blocked" | "ready" | "open";

const BUCKET_OF: Record<StatusCategory, Bucket> = {
  done: "done",
  cancelled: "done",
  review: "review",
  active: "active",
  blocked: "blocked",
  gated: "blocked",
  ready: "ready",
  unstarted: "open",
};

const BUCKETS: readonly { key: Bucket; word: string; color: string }[] = [
  { key: "done", word: "done", color: PROGRESS_COLOR.done },
  { key: "review", word: "in review", color: PROGRESS_COLOR.review },
  { key: "active", word: "in progress", color: PROGRESS_COLOR.active },
  { key: "blocked", word: "blocked", color: PROGRESS_COLOR.waiting },
  { key: "ready", word: "to do", color: PROGRESS_COLOR.ready },
  { key: "open", word: "not started", color: PROGRESS_COLOR.notStarted },
];

/** The children as the progress bar's segments, with their words. */
export function subTaskSegments(children: readonly Pick<Issue, "status">[]): ProgressSegment[] {
  const counts = new Map<Bucket, number>();
  for (const child of children) {
    const bucket = BUCKET_OF[statusCategory(child.status)] ?? "open";
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  // Only the buckets that hold something: the legend reads "1 done · 2 not started", not six zeros.
  return BUCKETS.map(({ key, word, color }) => ({ key, word, color, count: counts.get(key) ?? 0 })).filter((segment) => segment.count > 0);
}

/**
 * An epic's sub-tasks in place of Waiting on: how many are done, the bar, the unfinished ones
 * as rows, and the finished ones folded behind their count (decision 8). Folding or unfolding
 * keeps the scroll where the reader has it.
 */
function SubTasks({ detail, onOpen, holdScroll }: { detail: IssueDetail; onOpen: (identifier: string) => void; holdScroll?: () => void }) {
  const [showFinished, setShowFinished] = useState(false);
  const { children } = detail;
  const finished = children.filter((child) => isResolvedStatus(child.status));
  const open = children.filter((child) => !isResolvedStatus(child.status));
  const segments = subTaskSegments(children);
  const waiting = detail.blockedBy.length + detail.crossBlockers.length;
  const holding = detail.blocks.length;
  const toggle = () => {
    holdScroll?.();
    setShowFinished((shown) => !shown);
  };
  const row = (child: Issue) => (
    <DetailRow
      key={child.id}
      data-relation={child.identifier}
      lead={<StatusIcon status={child.status} className="size-4" />}
      title={child.title}
      done={isResolvedStatus(child.status)}
      meta={statusLabel(child.status)}
      reference={child.identifier}
      onClick={() => onOpen(child.identifier)}
    />
  );
  return (
    <section aria-label="Sub-tasks" className={SECTION} data-sub-tasks="">
      <SectionHeading count={`${finished.length} of ${children.length} done`} action={<TabLink onClick={openConnections}>Connections</TabLink>}>
        Sub-tasks
      </SectionHeading>
      <div className="mb-1.5">
        <ProgressStrip segments={segments} label={`${finished.length} of ${children.length} sub-tasks finished.`} />
      </div>
      {open.length ? <DetailRows>{open.map(row)}</DetailRows> : null}
      {finished.length ? (
        <>
          <button
            type="button"
            onClick={toggle}
            aria-expanded={showFinished}
            data-finished-fold=""
            className="focus-ring mt-1 inline-flex min-h-8 items-center gap-1.5 rounded px-0 text-label text-text-secondary hover:text-foreground pointer-coarse:min-h-10"
          >
            <ChevronDown aria-hidden className={cn("size-3.5 motion-safe:transition-transform", showFinished && "rotate-180")} />
            {showFinished ? `Hide ${finished.length} finished` : `${finished.length} finished sub-task${finished.length === 1 ? "" : "s"} hidden`}
          </button>
          {showFinished ? <DetailRows>{finished.map(row)}</DetailRows> : null}
        </>
      ) : null}
      {waiting || holding ? (
        <PointerLine>
          {[waiting ? `Waiting on ${tasks(waiting)}` : null, holding ? `holding up ${tasks(holding)}` : null].filter(Boolean).join(", ")}
        </PointerLine>
      ) : null}
    </section>
  );
}

// ──────────────────────────────────────────────────────────────────── code

const STATE_WORDS: Record<PullRequestEntry["state"], string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed", unknown: "Unknown" };

/** How the checks stand, in the plain-language hue for that verdict. */
function ChecksText({ entry }: { entry: PullRequestEntry }) {
  const words = checksWords(entry);
  if (!words) return null;
  const color = entry.checks === "failing" ? "var(--plain-risk-fg)" : entry.checks === "pending" ? "var(--plain-tight-fg)" : "var(--plain-ok-fg)";
  return <span style={{ color }}>{words[0]!.toUpperCase() + words.slice(1)}</span>;
}

function PullRequestRow({ entry }: { entry: PullRequestEntry }) {
  const [repository, number] = entry.key.includes("#") ? [entry.key.slice(0, entry.key.lastIndexOf("#")), entry.key.slice(entry.key.lastIndexOf("#"))] : ["", entry.key];
  return (
    <DetailRow
      data-pull-request={entry.key}
      href={entry.url}
      external
      lead={<LinkGlyph kind="pull_request" tone={entryTone(entry)} className="size-4" />}
      title={entry.title ?? entry.key}
      sub={
        <>
          <span className="font-mono">{number}</span>
          {repository ? ` · ${repository}` : ""}
        </>
      }
      meta={<ChecksText entry={entry} />}
      trailing={<span className="rounded-full bg-surface-sunken px-2 py-0.5 text-caption text-text-secondary">{STATE_WORDS[entry.state]}</span>}
    />
  );
}

function BranchRow({ branch }: { branch: NonNullable<IssueDetail["branch"]> }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(branch.name).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }, () => {});
  };
  return (
    <DetailRow
      data-branch={branch.name}
      lead={<GitBranch aria-hidden className="size-4" />}
      title={<span className="font-mono text-label">{branch.name}</span>}
      meta={branch.base ? `base ${branch.base.slice(0, 8)}` : null}
      trailing={
        <Button variant="ghost" size="icon" aria-label={copied ? "Copied" : `Copy branch ${branch.name}`} title="Copy branch name" onClick={copy} className="focus-ring size-7 text-text-secondary pointer-coarse:size-10">
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </Button>
      }
    />
  );
}

/**
 * The code: the pull request with its checks and state, and the branch with copy. A parent
 * whose pull requests live on its sub-tasks reads as one line pointing at Connections.
 */
function Code({ detail, parent }: { detail: IssueDetail; parent: boolean }) {
  const entries = detailPullRequests(detail);
  const branch = detail.branch ?? null;
  const subtree = parent && entries.some((entry) => !entry.own);
  const link = () => openLinkExternal({ workspace: detail.workspace, ref: detail.issue.id, kind: "pull_request" });
  const linkButton = (
    <Button variant="ghost" size="xs" onClick={link} className="focus-ring gap-1 text-text-secondary pointer-coarse:h-10 pointer-coarse:px-3">
      <Plus aria-hidden className="size-3.5" />
      Link
    </Button>
  );
  return (
    <section aria-label="Code" className={SECTION} data-overview-code="">
      <SectionHeading action={subtree ? null : linkButton}>Code</SectionHeading>
      {subtree ? (
        <DetailRows>
          <DetailRow
            lead={<LinkGlyph kind="pull_request" tone={entryTone(entries[0]!)} className="size-4" />}
            title={`${entries.length} pull request${entries.length === 1 ? "" : "s"} under this ${detail.issue.kind === "epic" ? "epic" : "ticket"}`}
            sub={tallyWords(tallyOf(entries))}
            trailing={<TabLink onClick={() => openDetailTab("external-links")}>Connections</TabLink>}
          />
          {branch ? <BranchRow branch={branch} /> : null}
        </DetailRows>
      ) : entries.length || branch ? (
        <DetailRows>
          {entries.map((entry) => (
            <PullRequestRow key={entry.id} entry={entry} />
          ))}
          {branch ? <BranchRow branch={branch} /> : null}
        </DetailRows>
      ) : (
        <DetailEmptyState>No branch or pull request yet. One appears here when work starts.</DetailEmptyState>
      )}
    </section>
  );
}

// ────────────────────────────────────────────────────────────────── latest

function newest(comments: readonly IssueComment[]): IssueComment | null {
  let latest: IssueComment | null = null;
  for (const comment of comments) {
    if (comment.deletedAt) continue;
    if (!latest || comment.createdAt > latest.createdAt) latest = comment;
  }
  return latest;
}

/** The newest comment, as Activity draws it, and the way to the rest and to the comment box. */
function Latest({ detail }: { detail: IssueDetail }) {
  const comment = newest(detail.comments);
  const total = detail.commentPage?.total ?? detail.comments.filter((c) => !c.deletedAt).length;
  const commentButton = (
    <Button variant="ghost" size="xs" onClick={openActivityComment} className="focus-ring gap-1 text-text-secondary pointer-coarse:h-10 pointer-coarse:px-3">
      <MessageSquare aria-hidden className="size-3.5" />
      Comment
    </Button>
  );
  return (
    <section aria-label="Latest comment" className={SECTION} data-overview-latest="">
      <SectionHeading
        count={total ? `${total} comment${total === 1 ? "" : "s"}` : null}
        action={comment ? (
          <>
            {commentButton}
            <TabLink onClick={() => openDetailTab("activity")}>All activity</TabLink>
          </>
        ) : null}
      >
        Latest
      </SectionHeading>
      {comment ? (
        <div className="flex min-w-0 max-w-[70ch] flex-col gap-1 rounded-xl bg-surface-sunken px-3.5 py-2.5" data-latest-comment={comment.id}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-label text-text-secondary">
            <PersonChip name={comment.author} kind={comment.authorType === "agent" ? "agent" : "human"} size="sm" className="font-medium text-foreground" />
            {comment.authorType === "agent" ? <span className="rounded-full border border-border px-1.5 text-caption">agent</span> : null}
            <RelativeTime iso={comment.createdAt} inSentence />
          </div>
          <p className="m-0 line-clamp-4 text-body whitespace-pre-wrap text-foreground wrap-anywhere">{comment.body}</p>
        </div>
      ) : (
        <DetailEmptyState action={commentButton}>Nobody has commented.</DetailEmptyState>
      )}
    </section>
  );
}

// ──────────────────────────────────────────────────────────────────── tab

export function OverviewTab({ detail, workspace, onAuthError, holdScroll, refresh }: TabProps) {
  const session = useSession();
  const { issue } = detail;
  const plan = detail.milestonePlan;
  const parent = !plan && (issue.kind === "epic" || detail.children.length > 0);
  const overlaps = useMemo(() => alsoChangedBy(detail.overlapFiles, detail.coordination?.notices), [detail.overlapFiles, detail.coordination?.notices]);
  const openRef = (identifier: string) => session.open(workspace, identifier);
  const finished = statusCategory(issue.status) === "done";
  /** Absent means no worklog: the panel is not mounted, so nothing is fetched. */
  const worklog = detail.documents.find((document) => document.key === WORKLOG_KEY);
  const workspaces = session.workspaces.map((w) => w.slug);
  const instructions = detail.instructions ?? [];

  return (
    <div className="flex min-w-0 flex-col" data-details-tab="">
      <Description text={issue.description} />

      {/* A milestone's criteria are its goal, and the goal check says where each one stands. */}
      {plan ? (
        <MilestoneGoalSection plan={plan} gate={detail.gate} workspace={workspace} className={SECTION} />
      ) : detail.criteriaMarks ? (
        <MarkedDoneWhen marks={detail.criteriaMarks} workspace={workspace} openRef={issue.identifier} />
      ) : (
        <DoneWhen criteria={issue.acceptanceCriteria ?? []} finished={finished} />
      )}

      {detail.flow ? <FlowSection key={issue.id} detail={detail} refresh={refresh} className={SECTION} /> : null}

      {/* Its answers against its sources, and on a source its revisions (I-STA-9 §4.6). */}
      <VerificationList detail={detail} refresh={refresh} />
      <SourceRevisions detail={detail} />

      {worklog ? <WorklogPanel meta={worklog} workspace={workspace} issueRef={issue.identifier} overlaps={overlaps} onAuthError={onAuthError} /> : null}

      {plan ? (
        <MilestoneMembers plan={plan} workspace={workspace} />
      ) : parent && detail.children.length ? (
        <SubTasks detail={detail} onOpen={openRef} holdScroll={holdScroll} />
      ) : (
        <WaitingOn detail={detail} onOpen={openRef} workspaces={workspaces} />
      )}

      <Found detail={detail} onOpen={openRef} />
      {/* The ideas this ticket's work turned up, each opening in Plan. */}
      <SparkedIdeas workspace={workspace} ideas={detail.sparked ?? []} />

      {/* The rules an agent works this ticket under, and where each comes from. */}
      <InstructionsSection instructions={instructions} issueKind={issue.kind} issueRef={issue.identifier} workspace={workspace} className={SECTION} />

      {plan ? null : <Code detail={detail} parent={parent} />}
      <Latest detail={detail} />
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
