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
 *
 * An answer is a short form in the card. Nothing reopens the ticket: a done ticket stays done,
 * and verifying it clears Behind to Verified in place.
 */
import { CircleCheck, Clock, Dot, FileX, TriangleAlert, type LucideIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { SourceAnswerForm, type AnswerKind, type AnswerTarget } from "@/components/coordination/SourceAnswerForm";
import { VerdictDot } from "@/components/coordination/standing";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { action } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import { statusCategory } from "@/lib/settings";
import type { CoordinationNotice, IssueDetail } from "@/lib/types";
import { cn } from "@/lib/utils";
import { personActor } from "./parts/person";

const ICON: Partial<Record<CoordinationNotice["kind"], LucideIcon>> = {
  behind: TriangleAlert,
  behind_in_progress: TriangleAlert,
  agreement_revoked: FileX,
  workspace_absent: Clock,
  verified_elsewhere: CircleCheck,
  not_tracked_here: Dot,
};

export function CoordinationNotices({ detail, refresh, className }: { detail: IssueDetail; refresh: () => void; className?: string }) {
  const notices = detail.coordination?.notices ?? [];
  if (!notices.length) return null;
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)} data-coordination-notices="">
      {notices.slice(0, 3).map((notice) => (
        <NoticeCard key={`${notice.kind}:${notice.source.key}`} detail={detail} notice={notice} refresh={refresh} />
      ))}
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
      </div>
      <p className="m-0 mt-1 text-text-secondary wrap-anywhere">{notice.body}</p>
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

/** File follow-up: a new ticket in this ticket's workspace, found in it, naming the source and both revisions. */
function FollowUpForm({ detail, notice, onCancel, onDone }: { detail: IssueDetail; notice: CoordinationNotice; onCancel: () => void; onDone: (saved: string) => void }) {
  const from = notice.revision?.from ?? "?";
  const to = notice.revision?.to ?? "?";
  const [title, setTitle] = useState(`Follow up ${notice.source.name} ${to} in ${detail.issue.identifier}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !title.trim()) return;
    setBusy(true);
    setError("");
    try {
      const created = await action<{ identifier?: string }>(
        { ws: detail.workspace, actor: personActor() },
        { type: "create", title: title.trim(), foundIn: detail.issue.identifier, description: `${notice.source.name} moved from ${from} to ${to} (its source is ${notice.source.ref}). Found in ${detail.issue.identifier}.` },
      );
      onDone(created?.identifier ? `${created.identifier} created.` : "Follow-up created.");
    } catch (failure) {
      setError(describeRefusal(failure).message);
      setBusy(false);
    }
  }
  return (
    <form className="mt-2.5 flex flex-col gap-2" onSubmit={save} data-answer-form="follow_up" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}>
      <Input autoFocus aria-label="Title of the follow-up" value={title} onChange={(event) => setTitle(event.target.value)} className="h-8 min-h-0 text-base md:text-body" />
      {error ? <p role="alert" className="m-0 text-caption text-destructive">{error}</p> : null}
      <div className="flex items-center gap-1.5">
        <Button type="submit" size="sm" className="h-7 min-h-0" disabled={busy || !title.trim()}>Create follow-up</Button>
        <Button type="button" variant="ghost" size="sm" className="h-7 min-h-0" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
    </form>
  );
}
