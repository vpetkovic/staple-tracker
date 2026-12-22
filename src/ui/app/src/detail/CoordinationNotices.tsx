/**
 * THE DRAWER'S NOTICE CARDS (I-STA-9 DESIGN-SPEC §4.6 B): under the readiness strip, at most
 * three, in the order the server picked. A sentence first, then the figures.
 *
 *   Behind its source (done)          warn   Verify at r2, File follow-up, Not affected
 *   Behind its source (in progress)   warn   Verify at r2, Not affected
 *   Its contract is no longer agreed  warn   Open the source's ticket
 *   May be behind                     neutral, nothing to decide until the release is tagged
 *   Not tracked here                  neutral
 *   Waiting on a workspace that is not here   neutral
 *   Verified at r2 on another computer        neutral
 *   Speculative                       neutral, the producer's ticket a link
 *   Overlaps <ref> on N files         warn   Defer this ticket, Proceed anyway, View run
 *
 * An answer is a short form in the card. Nothing reopens the ticket: a done ticket stays done,
 * and verifying it clears Behind to Verified in place.
 */
import { CircleCheck, Clock, Dot, FastForward, FileX, TriangleAlert, type LucideIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { portableRef, SourceAnswerForm, type AnswerKind, type AnswerTarget } from "@/components/coordination/SourceAnswerForm";
import { SeeWhatChanged } from "@/components/review/SeeWhatChanged";
import { VerdictDot } from "@/components/coordination/standing";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { answerSource, decideOverlap } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import { statusCategory } from "@/lib/settings";
import { viewRunTarget } from "@/lib/run-link";
import type { CoordinationNotice, IssueDetail, OverlapDecisionInput, OverlapFileProvenance, OverlapNotice } from "@/lib/types";
import { cn } from "@/lib/utils";
import { personActor } from "./parts/person";

const ICON: Partial<Record<CoordinationNotice["kind"], LucideIcon>> = {
  behind: TriangleAlert,
  behind_in_progress: TriangleAlert,
  agreement_revoked: FileX,
  workspace_absent: Clock,
  verified_elsewhere: CircleCheck,
  not_tracked_here: Dot,
  speculative: FastForward,
};

export function CoordinationNotices({ detail, refresh, className }: { detail: IssueDetail; refresh: () => void; className?: string }) {
  const notices = detail.coordination?.notices ?? [];
  if (!notices.length) return null;
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)} data-coordination-notices="">
      {notices.slice(0, 3).map((notice) =>
        notice.kind === "overlap" ? (
          <OverlapCard key={`overlap:${notice.pairKey}`} detail={detail} notice={notice} refresh={refresh} />
        ) : (
          <NoticeCard key={`${notice.kind}:${notice.source.key}`} detail={detail} notice={notice} refresh={refresh} />
        ),
      )}
    </div>
  );
}

type Open = AnswerKind | "follow_up" | null;

function NoticeCard({ detail, notice, refresh }: { detail: IssueDetail; notice: CoordinationNotice; refresh: () => void }) {
  const session = useSession();
  const [open, setOpen] = useState<Open>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const warn = notice.tone === "warn";
  const Icon = ICON[notice.kind];
  const target: AnswerTarget = {
    ws: detail.workspace,
    source: { ref: notice.source.ref, workspace: notice.source.workspace, name: notice.source.name },
    revision: notice.revision?.to ?? null,
    consumer: { ref: detail.issue.identifier, workspace: detail.workspace, isDone: statusCategory(detail.issue.status) === "done" },
  };
  const done = (message: string) => {
    setOpen(null);
    setSaved(message);
    refresh();
  };
  return (
    <section
      aria-label={notice.heading}
      className={cn(
        "min-w-0 rounded-lg border px-3.5 py-3 text-label",
        warn ? "border-[var(--warn-ground-border)] bg-[var(--warn-ground)]" : "bg-surface-sunken",
      )}
      data-notice={notice.kind}
      data-tone={notice.tone}
    >
      <div className="flex items-center gap-2">
        {notice.kind === "may_be_behind" ? <VerdictDot tone="hollow" className="mx-[3px]" /> : Icon ? <Icon aria-hidden className={cn("size-4 shrink-0", warn ? "text-[var(--plain-tight-fg)]" : "text-text-tertiary")} /> : null}
        <h3 className="m-0 min-w-0 flex-1 text-label font-semibold">{notice.heading}</h3>
        {notice.link?.verb === "see_changes" ? (
          <SeeWhatChanged
            target={{
              source: { ref: notice.source.ref, workspace: notice.source.workspace },
              // A draft is reviewed as the draft; a move at the revision it moved to.
              to: notice.kind === "may_be_behind" ? null : notice.revision?.to ?? null,
              for: [{ ref: detail.issue.identifier, workspace: detail.workspace }],
            }}
          >
            {notice.link.label}
          </SeeWhatChanged>
        ) : null}
      </div>
      <p className="m-0 mt-1 text-text-secondary wrap-anywhere">
        {notice.kind === "speculative" ? <RefLinked text={notice.body} ref_={notice.source.ref} workspace={notice.source.workspace} /> : notice.body}
      </p>
      {notice.note ? <p className="m-0 mt-0.5 text-caption text-text-tertiary">{notice.note}</p> : null}
      {saved ? (
        <p role="status" className="m-0 mt-2 text-caption text-text-secondary" data-answer-saved="">{saved}</p>
      ) : notice.actions.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {notice.actions.map((item) => {
            if (item.verb === "open") {
              return (
                <Button key={item.verb} variant="outline" size="sm" className="h-7 min-h-0 px-2 text-label"
                  disabled={!notice.source.workspace}
                  onClick={() => notice.source.workspace && session.open(notice.source.workspace, notice.source.ref)}>
                  {item.label}
                </Button>
              );
            }
            const verb = item.verb;
            return (
              <Button key={verb} variant="outline" size="sm" className="h-7 min-h-0 px-2 text-label" aria-pressed={open === verb}
                data-notice-action={verb}
                onClick={() => setOpen(open === verb ? null : verb)}>
                {item.label}
              </Button>
            );
          })}
        </div>
      ) : null}
      {open === "verify" || open === "not_affected" ? (
        <SourceAnswerForm key={open} className="mt-2.5" target={target} kind={open} onCancel={() => setOpen(null)} onDone={done} />
      ) : null}
      {open === "follow_up" ? <FollowUpForm detail={detail} notice={notice} onCancel={() => setOpen(null)} onDone={done} /> : null}
    </section>
  );
}

/**
 * File follow-up: a new ticket in this ticket's workspace, found in it, with the same relation to
 * the source. Recorded as the answer to the revision, so trying again never makes a second one and
 * this ticket reads `Behind · follow-up <REF>` until that ticket is done. It is not reopened.
 */
function FollowUpForm({ detail, notice, onCancel, onDone }: { detail: IssueDetail; notice: CoordinationNotice; onCancel: () => void; onDone: (saved: string) => void }) {
  const to = notice.revision?.to ?? null;
  const ref = detail.issue.identifier;
  const [title, setTitle] = useState(`Follow up ${notice.source.name}${to ? ` ${to}` : ""} in ${ref}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const done = statusCategory(detail.issue.status) === "done";
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !title.trim()) return;
    setBusy(true);
    setError("");
    try {
      const actor = personActor();
      const result = await answerSource({
        ws: detail.workspace,
        source: portableRef(notice.source.ref, notice.source.workspace),
        ...(to ? { expected: to } : {}),
        consumer: ref,
        workspace: detail.workspace,
        kind: "follow_up",
        title: title.trim(),
        ...(actor ? { actor } : {}),
      });
      const filed = "issue" in result ? result.issue?.identifier : undefined;
      onDone(`${filed ? `${filed} created.` : "Follow-up created."}${done ? ` ${ref} stays done. It is not reopened.` : ""}`);
    } catch (failure) {
      setError(describeRefusal(failure).message);
      setBusy(false);
    }
  }
  return (
    <form className="mt-2.5 flex flex-col gap-2" onSubmit={save} data-answer-form="follow_up" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}>
      <Input autoFocus aria-label="Title of the follow-up" value={title} onChange={(event) => setTitle(event.target.value)} className="h-8 min-h-0 text-base md:text-body" />
      <p className="m-0 text-caption text-text-tertiary">
        Found in {ref}. {done ? `${ref} stays done. It is not reopened.` : `${ref} keeps its status.`}
      </p>
      {error ? <p role="alert" className="m-0 text-caption text-destructive">{error}</p> : null}
      <div className="flex items-center gap-1.5">
        <Button type="submit" size="sm" className="h-7 min-h-0" disabled={busy || !title.trim()}>Create follow-up</Button>
        <Button type="button" variant="ghost" size="sm" className="h-7 min-h-0" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
    </form>
  );
}

/** A sentence with one ticket in it made a link to that ticket: the Speculative card's producer. */
function RefLinked({ text, ref_, workspace }: { text: string; ref_: string; workspace: string | null }) {
  const session = useSession();
  const at = text.indexOf(ref_);
  if (at < 0 || !workspace) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <button type="button" className="focus-ring rounded-sm font-medium text-foreground underline-offset-2 hover:underline"
        data-notice-producer={ref_} onClick={() => session.open(workspace, ref_)}>
        {ref_}
      </button>
      {text.slice(at + ref_.length)}
    </>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Where one side's claim on a file comes from: `worklog`, `branch vp/x`, `declared paths`. */
export function provenanceWords(side: Pick<OverlapFileProvenance, "source" | "branchName">): string {
  if (side.source === "branch") return side.branchName ? `branch ${side.branchName}` : "branch";
  return side.source === "worklog" ? "worklog" : "declared paths";
}

const clock = (iso: string | null) => {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/**
 * `Found at 10:42 from EXE-531's worklog and EXE-532's branch vp/x. The policy is warn, so both
 * keep working.` The first shared file's provenance; the policy says what happens next.
 */
export function overlapProvenance(ref: string, notice: Pick<OverlapNotice, "otherIdentifier" | "provenance" | "policy">): string {
  const first = notice.provenance[0];
  const when = first ? clock([first.issue.at, first.other.at].filter((at): at is string => !!at).sort().at(-1) ?? null) : null;
  const found = first
    ? `Found${when ? ` at ${when}` : ""} from ${ref}'s ${provenanceWords(first.issue)} and ${notice.otherIdentifier}'s ${provenanceWords(first.other)}. `
    : "";
  return found + (notice.policy === "hold"
    ? "The policy is hold, so new overlapping work waits until the other ticket is done."
    : "The policy is warn, so both keep working.");
}

/** What Defer this ticket and Proceed anyway record: this ticket, in its workspace, against the other one and their files. */
export function overlapDecisionInput(
  detail: Pick<IssueDetail, "workspace" | "issue">, notice: OverlapNotice, decision: "defer" | "proceed", actor?: string,
): OverlapDecisionInput {
  return {
    ws: detail.workspace, issueId: detail.issue.id, otherRepositoryId: notice.otherRepositoryId, otherIssueId: notice.otherIssueId,
    otherIdentifier: notice.otherIdentifier, files: notice.files, decision, ...(actor ? { actor } : {}),
  };
}

/** The caption under Defer: what deferring does, in the words the agent hears it. */
export const DEFER_CAPTION = "Deferring asks the agent to release the ticket at its next handoff, and holds it until the other is done.";

/**
 * Another live ticket changing the same files (DESIGN-SPEC §4.6, board 9-03): warn tone, the
 * files in mono, where each claim comes from, and the person's two answers. Defer asks this
 * ticket's agent to let go at its next handoff; Proceed anyway lets both keep working. Either
 * is recorded on this computer and the card leaves once the detail re-reads.
 */
function OverlapCard({ detail, notice, refresh }: { detail: IssueDetail; notice: OverlapNotice; refresh: () => void }) {
  const session = useSession();
  const [busy, setBusy] = useState<"defer" | "proceed" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState("");
  const run = viewRunTarget({ runId: notice.runId, groupKey: notice.groupKey });
  const heading = `Overlaps ${notice.otherIdentifier} on ${plural(notice.files.length, "file")}`;
  async function decide(decision: "defer" | "proceed") {
    if (busy) return;
    setBusy(decision);
    setError("");
    try {
      await decideOverlap(overlapDecisionInput(detail, notice, decision, personActor()));
      setSaved(decision === "defer"
        ? `Deferred for ${notice.otherIdentifier}. Its agent is asked to release it at the next handoff.`
        : "Both keep working.");
      refresh();
    } catch (failure) {
      setError(describeRefusal(failure).message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <section aria-label={heading} className="min-w-0 rounded-lg border border-[var(--warn-ground-border)] bg-[var(--warn-ground)] px-3.5 py-3 text-label"
      data-notice="overlap" data-tone="warn" data-overlap-pair={notice.pairKey}>
      <div className="flex items-center gap-2">
        <TriangleAlert aria-hidden className="size-4 shrink-0 text-[var(--plain-tight-fg)]" />
        <h3 className="m-0 min-w-0 flex-1 text-label font-semibold">{heading}</h3>
        {run ? (
          <button type="button" className="focus-ring shrink-0 rounded-sm text-label font-medium text-text-secondary hover:text-foreground hover:underline"
            data-notice-view-run={run} onClick={() => session.openRun(run)}>
            View run
          </button>
        ) : null}
      </div>
      <p className="m-0 mt-1 text-text-secondary wrap-anywhere">{notice.body}</p>
      <ul className="m-0 mt-1.5 flex list-none flex-col gap-0.5 p-0" data-overlap-files="">
        {notice.files.map((file) => <li key={file} className="font-mono text-caption text-foreground wrap-anywhere">{file}</li>)}
      </ul>
      <p className="m-0 mt-1.5 text-caption text-text-tertiary" data-overlap-provenance="">{overlapProvenance(detail.issue.identifier, notice)}</p>
      {notice.note ? <p className="m-0 mt-0.5 text-caption text-text-tertiary">{notice.note}</p> : null}
      {saved ? (
        <p role="status" className="m-0 mt-2 text-caption text-text-secondary" data-answer-saved="">{saved}</p>
      ) : (
        <>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <Button variant="outline" size="sm" className="h-7 min-h-0 px-2 text-label" data-overlap-decide="defer"
              aria-disabled={busy !== null || undefined} onClick={() => void decide("defer")}>
              Defer this ticket
            </Button>
            <Button variant="outline" size="sm" className="h-7 min-h-0 px-2 text-label" data-overlap-decide="proceed"
              aria-disabled={busy !== null || undefined} onClick={() => void decide("proceed")}>
              Proceed anyway
            </Button>
          </div>
          <p className="m-0 mt-1.5 text-caption text-text-tertiary">{DEFER_CAPTION}</p>
        </>
      )}
      {error ? <p role="alert" className="m-0 mt-1.5 text-caption text-destructive">{error}</p> : null}
    </section>
  );
}
