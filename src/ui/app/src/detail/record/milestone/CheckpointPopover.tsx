import { CheckCircle2, Circle, LoaderCircle } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { editCheckpoint, markCheckpoint } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { labEnabled } from "@/lib/labs";
import { useSession } from "@/lib/session";
import type { CheckpointLink, MilestoneView } from "@/lib/types";
import { dayLabel } from "@/views/plan/plan-model";
import { personActor } from "../../parts/person";
import { CheckpointMarker } from "./MilestoneMarkers";
import { SeeWhatChanged } from "@/components/review/SeeWhatChanged";
import type { CheckpointLine } from "../milestone-model";

type Props = { view: MilestoneView; workspace: string };
const modes = ["CI run", "Ticket", "Note"] as const;

export function CheckpointPopover({ view, workspace, line, children }: Props & { line: CheckpointLine; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const criterion = view.goal.criteria[line.position - 1]!;
  if (!criterion.criterionId) return children;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent data-checkpoint-popover="" aria-label={`Checkpoint ${line.position}`} collisionPadding={12}
        className="max-h-[var(--radix-popover-content-available-height)] w-[360px] max-w-[calc(100vw-24px)] overflow-y-auto">
        <CheckpointForm key={criterion.criterionId} view={view} workspace={workspace} line={line} close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

export function CheckpointForm({ view, workspace, line, close }: Props & { line: CheckpointLine; close: () => void }) {
  const session = useSession();
  const criterion = view.goal.criteria[line.position - 1]!;
  const links = view.checkpointLinks?.filter(link => link.checkpoint === line.position) ?? [];
  const reverify = line.status === "reverify";
  // To re-verify (I-STA-9 §4.2): the revision it was verified at moved; the act is Verify at the new one.
  const to = line.to ?? null;
  const [mode, setMode] = useState<typeof modes[number]>(reverify ? "CI run" : "Ticket");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [reopening, setReopening] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const met = line.status === "met";
  // A ticket from any workspace can be the evidence: `EXE-533`, or `exe:EXE-533` from another.
  const cited = mode === "Ticket" ? ticketEvidence(value) : null;
  const ticket = cited && links.find(link => link.identifier === cited.ref && (!cited.workspace || !link.workspace || link.workspace === cited.workspace));
  const valid = reopening ? !!note.trim() : mode === "Ticket" ? cited !== null : !!value.trim();
  const sourceMoved = reverify && line.source ? line.source : null;

  async function save() {
    if (saving || !valid) return;
    setError("");
    setSaving(true);
    try {
      const evidence = mode === "Ticket" && cited ? (cited.workspace ? `${cited.workspace}:${cited.ref}` : cited.ref) : `${mode} · ${value.trim()}`;
      await markCheckpoint({ ws: workspace, ref: view.milestone.id, position: line.position, criterionId: criterion.criterionId!,
        actor: personActor(), verdict: reopening ? "unknown" : "met", evidence: reopening ? [] : [evidence], note: !reopening && mode === "Note" ? "" : note.trim() });
      session.refresh();
      close();
    } catch (failure) {
      setError(describeRefusal(failure).message);
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 text-label">
      <div>
        <div className="flex items-start gap-2">
          <CheckpointMarker line={line} />
          <h3 className="m-0 line-clamp-3 flex-1 text-body font-medium">{line.text}</h3>
          <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-caption", reverify ? "border border-[var(--plain-tight-border)] bg-[var(--warn-ground)] text-[var(--plain-tight-fg)]" : "bg-surface-hover")} data-checkpoint-tag="">
            {met ? "Met" : reverify ? "To re-verify" : "Not met"}
          </span>
        </div>
        {reverify ? null : <p className="m-0 mt-1 pl-7 text-caption text-text-secondary">{line.evidence}</p>}
      </div>
      <div className="space-y-2 border-t pt-3">
        <h4 className="m-0 font-medium">Verified with</h4>
        {links.length === 0 && <p className="m-0 text-text-tertiary">No work is verified with this checkpoint yet.</p>}
        {links.map(link => (
          <div key={link.repositoryId + link.issueId} className="flex items-center gap-1.5">
            {link.done ? <CheckCircle2 aria-hidden className="size-4 text-[var(--status-task-done)]" /> : <Circle aria-hidden className="size-4 text-text-tertiary" />}
            <button type="button" disabled={!link.workspace || !!link.unavailable || (session.mode === "workspace" && link.workspace !== workspace)} className="focus-ring min-w-0 flex-1 truncate text-left enabled:hover:underline"
              onClick={() => { if (link.workspace) session.open(link.workspace, link.identifier); }}>
              <span className="mr-1 font-mono text-caption">{link.identifier}</span> {link.title}
            </button>
            <span className="text-caption text-text-secondary">{link.unavailable ?? link.status}</span>
          </div>
        ))}
      </div>
      {criterion.marked && (
        <div className="space-y-1 border-t pt-3 text-caption text-text-secondary">
          <div>{[reverify && line.from ? `Verified at ${line.from}` : null, criterion.markedAt && dayLabel(criterion.markedAt.slice(0, 10)), criterion.markedBy].filter(Boolean).join(" · ")}</div>
          {criterion.evidence.map((item, i) => (
            <div key={i} className="break-words">
              Evidence · {item.kind === "ticket" ? (item.status === null ? item.problem : item.ref) : item.value}
            </div>
          ))}
          {criterion.note && <div className="break-words">{criterion.note}</div>}
          {reverify && to ? (
            <div className="flex flex-wrap items-center gap-x-2 text-[var(--plain-tight-fg)]" data-checkpoint-source-at="">
              Source is at {to}
              {sourceMoved ? <SeeWhatChanged className="text-caption" target={{ source: sourceMoved, to, ...(line.tickets ? { for: line.tickets } : {}) }} /> : null}
            </div>
          ) : null}
          {reverify && !to && line.evidence ? <div className="text-[var(--plain-tight-fg)]" data-checkpoint-why="">{line.evidence}</div> : null}
        </div>
      )}
      {reverify && to && !criterion.marked ? (
        <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-[var(--plain-tight-fg)]" data-checkpoint-source-at="">
          Source is at {to}
          {sourceMoved ? <SeeWhatChanged className="text-caption" target={{ source: sourceMoved, to, ...(line.tickets ? { for: line.tickets } : {}) }} /> : null}
        </p>
      ) : null}
      {met && !reopening ? (
        <Button variant="outline" size="sm" onClick={() => setReopening(true)}>Reopen checkpoint</Button>
      ) : (
        <form className="flex flex-col gap-2 border-t pt-3" onSubmit={event => { event.preventDefault(); void save(); }}>
          {!reopening && <>
            <h4 className="m-0 font-medium" data-checkpoint-act="">{reverify && to ? `Verify at ${to}` : "Mark met"}</h4>
            <label className="text-caption text-text-secondary">Evidence</label>
            <div role="group" aria-label="Evidence kind" className={cn(SEGMENT_TRACK, "flex w-full")}>
              {modes.map(kind => <button key={kind} type="button" aria-pressed={mode === kind}
                className={cn(SEGMENT, mode === kind ? SEGMENT_PRESSED : SEGMENT_IDLE, "flex-1")}
                onClick={() => { if (kind !== mode) { setMode(kind); setValue(""); setError(""); } }}>{kind}</button>)}
            </div>
            <Input aria-label={mode === "Ticket" ? "Ticket number" : mode} value={value} onChange={e => setValue(e.target.value)}
              placeholder={mode === "Ticket" ? "Ticket in any workspace, such as exe:EXE-533" : mode === "CI run" ? "Run link or number" : "What did you verify?"} />
            {ticket && !ticket.done && !ticket.unavailable && <p className="m-0 text-caption text-text-secondary" data-checkpoint-ticket-hint="open">{ticket.identifier} is not done yet. Cited as evidence, it counts once it is done.</p>}
            {ticket && ticket.done && <p className="m-0 text-caption text-text-secondary" data-checkpoint-ticket-hint="done">{ticket.identifier} is done. It counts now.</p>}
            {cited && !ticket && cited.workspace && <p className="m-0 text-caption text-text-secondary" data-checkpoint-ticket-hint="elsewhere">{cited.ref} is in {cited.workspace}. It counts once it is done.</p>}
          </>}
          {(reopening || mode !== "Note") && <Input aria-label={reopening ? "Reason" : "Optional note"} value={note} onChange={e => setNote(e.target.value)}
            placeholder={reopening ? "Why are you reopening it?" : "Optional note"} />}
          {error && <p role="alert" className="m-0 text-caption text-destructive">{error}</p>}
          <div className="mt-1 flex justify-end gap-1">
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={close}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!valid || saving}>{saving && <LoaderCircle aria-hidden className="size-4 animate-spin" />}{reopening ? "Reopen checkpoint" : reverify && to ? `Mark verified at ${to}` : "Mark met"}</Button>
          </div>
        </form>
      )}
    </div>
  );
}

export function ChangedCheckpoint({ view, workspace, link }: Props & { link: CheckpointLink }) {
  const session = useSession();
  const [choice, setChoice] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function change() {
    setError("");
    setSaving(true);
    try {
      await editCheckpoint({ ws: workspace, ref: view.milestone.id, actor: personActor(), baseRevision: view.revision,
        ticket: link.issueId, repositoryId: link.repositoryId, ...(choice === "remove" ? { action: "rm", checkpoint: link.criterionId }
          : { action: "relink", checkpoint: choice, from: link.criterionId }) });
      session.refresh();
    } catch (failure) {
      setError(describeRefusal(failure).message);
    } finally { setSaving(false); }
  }
  return (
    <div className="mt-2 space-y-2 rounded-lg border p-3 text-label">
      <div className="font-medium">Checkpoint changed, relink</div>
      <div className="break-words text-text-secondary">{link.identifier} · {link.criterionText}</div>
      {labEnabled(session.labs, "coordination", workspace) && <div className="flex gap-2">
        <Select value={choice || undefined} onValueChange={setChoice}>
          <SelectTrigger size="sm" aria-label={`New checkpoint for ${link.identifier}`} className="min-w-0 flex-1">
            <SelectValue placeholder="Choose a checkpoint" />
          </SelectTrigger>
          <SelectContent position="popper" align="start" className="max-w-[min(360px,calc(100vw-24px))]">
            {view.goal.criteria.filter(c => c.criterionId).map(c => (
              <SelectItem key={c.criterionId} value={c.criterionId!}>{c.position}. {c.text}</SelectItem>
            ))}
            <SelectSeparator />
            <SelectItem value="remove">Remove link</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" disabled={!choice || saving} onClick={() => void change()}>{choice === "remove" ? "Remove" : "Relink"}</Button>
      </div>}
      {error && <p role="alert" className="m-0 text-destructive">{error}</p>}
    </div>
  );
}

/** A ticket cited as evidence: `EXE-533`, `EXE-533+2`, or `exe:EXE-533` from another workspace. Null when it is not one. */
export function ticketEvidence(raw: string): { workspace: string | null; ref: string } | null {
  const match = /^(?:([a-z0-9][\w.-]*):)?([a-z][a-z0-9]*-\d+(?:\+\d+)?)$/i.exec(raw.trim());
  return match ? { workspace: match[1] ?? null, ref: match[2]!.toUpperCase() } : null;
}
