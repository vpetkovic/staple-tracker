/**
 * `Retract this comment?`: what it does, the comment's own words, and the reason the history
 * keeps, with a warning where a gate decision may have written it. A refusal (a gate decision's comment, the experiment turned off since) shows here,
 * beside what was refused.
 */
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DetailNotice, actorLabel } from "../parts";
import type { TimelineEntry } from "../timeline";
import type { CommentRetraction } from "./use-activity-tab";

export function RetractCommentDialog({ entry, retraction }: { entry: TimelineEntry; retraction: CommentRetraction }) {
  const [reason, setReason] = useState("");
  const id = useId();
  const { busy, error, cancel, retract, gateMayStand } = retraction;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) cancel(); }}>
      <DialogContent data-retract-comment="" className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Retract this comment?</DialogTitle>
          <DialogDescription>Agents stop reading it. The history keeps it with your reason, and you can restore it.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (reason.trim() && !busy && entry.commentId) void retract(entry.commentId, reason.trim());
          }}
        >
          <blockquote className="m-0 rounded-md bg-surface-sunken px-3 py-2 text-body text-text-secondary">
            <span className="font-medium text-foreground">{actorLabel(entry.actor)}</span>
            <span className="line-clamp-3 whitespace-pre-line [overflow-wrap:anywhere]">{entry.body}</span>
          </blockquote>
          {gateMayStand ? (
            <DetailNotice data-gate-may-stand="" tone="review" title="A review decision may stand on it." detail="This task has been through a review, and the comment does not say whether a decision wrote it. Retracting hides the words; the decision stays." />
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-reason`}>Reason</Label>
            <Textarea
              id={`${id}-reason`}
              autoFocus
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className="text-base md:text-body"
              placeholder="What is wrong with it"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
            />
          </div>
          {error ? (
            <p id={`${id}-error`} role="alert" className="m-0 text-body text-[var(--status-task-blocked)]">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={cancel} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={!reason.trim() || busy} data-retract-confirm="">Retract</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
