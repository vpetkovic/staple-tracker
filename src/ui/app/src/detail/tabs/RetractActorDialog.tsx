/**
 * Taking back everything one actor wrote in a time window (src/core/actor-retraction.ts): an actor's
 * name on Activity opens a menu with Retract their work…, while the workspace's `retraction`
 * experiment is on. Activity is where a person meets what an agent did under its own name, whatever
 * kind of thing it was, and the line they read says when.
 *
 * The dialog reads what it would take before it asks: each thing under its inverse, what stays, what
 * they changed that nothing reverses and how far this device could look; or every reason it cannot
 * be taken back, each of which can be left standing. The confirmation carries that reading's
 * fingerprint, so anything written meanwhile is read again instead of taken back unseen.
 */
import { Loader2, Undo2 } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { previewRetractActor, retractActor } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import type { ActorRetraction, ActorRetractionPreview } from "@/lib/types";
import { actorLabel, cn, isWebAppActor, personActor } from "../parts";
import { REACH } from "./ActivityTab";

/** Whose work, and the moment of the line they were met on. */
export interface AskedActor {
  actor: string;
  at: string;
}

/** Opens the dialog; null while the experiment is off, and a name is then only a name. */
export const RetractActorContext = createContext<((asked: AskedActor) => void) | null>(null);

/** An actor's name, which opens the menu where their work can be taken back. */
export function ActorName({ actor, at, className, ...data }: { actor: string; at: string; className?: string } & { [key: `data-${string}`]: string }) {
  const ask = useContext(RetractActorContext);
  if (ask === null || isWebAppActor(actor)) return <span className={className} {...data}>{actorLabel(actor)}</span>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" data-actor-menu={actor} className={cn("focus-ring rounded-[4px] text-left hover:underline", REACH, className)} {...data}>
          {actorLabel(actor)}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem data-action="retract-actor" onSelect={() => ask({ actor, at })}>
          <Undo2 aria-hidden />
          Retract their work…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** `2026-12-20T14:05`, a moment as a datetime field holds it, in the viewer's zone. */
export function fieldTime(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** The instant a field names, or null while it names none. A window that ends at 14:05 ends with that minute. */
export function instantOf(field: string, end = false): string | null {
  const ms = Date.parse(field);
  return field === "" || Number.isNaN(ms) ? null : new Date(ms + (end ? 59_999 : 0)).toISOString();
}

const startOfDay = (iso: string): Date => {
  const at = new Date(iso);
  return new Date(at.getFullYear(), at.getMonth(), at.getDate());
};

/** The first field is a date: focused as the dialog opens, it would raise a phone's picker over what there is to read. */
const onItself = (event: Event): void => {
  event.preventDefault();
  (event.currentTarget as HTMLElement).focus();
};

/** Rows listed before the rest is asked for. */
const LISTED = 5;

interface Line {
  key: string;
  identifier?: string | null;
  text: ReactNode;
  note?: string | null;
}

function Group({ title, of, lines }: { title: string; of: string; lines: Line[] }) {
  const [all, setAll] = useState(false);
  if (lines.length === 0) return null;
  return (
    <section className="grid min-w-0 gap-1.5" aria-label={title}>
      <h3 className="m-0 text-label font-medium text-foreground">{title}</h3>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-label text-text-secondary" data-retract-list={of}>
        {(all ? lines : lines.slice(0, LISTED)).map((line) => (
          <li key={line.key} className="wrap-anywhere">
            {line.identifier ? <span className="font-mono text-text-tertiary">{line.identifier} </span> : null}
            {line.text}
            {line.note ? <span className="text-text-tertiary">{line.note}</span> : null}
          </li>
        ))}
      </ul>
      {!all && lines.length > LISTED ? (
        <button type="button" className={cn("focus-ring justify-self-start rounded-[4px] text-label text-text-secondary underline-offset-2 hover:text-foreground hover:underline", REACH)} onClick={() => setAll(true)}>
          Show all {lines.length}
        </button>
      ) : null}
    </section>
  );
}

/** Everything one reading found, under what becomes of it. The same groups say what was done. */
function Groups({ found, done = false }: { found: ActorRetraction; done?: boolean }) {
  const { records, scaffolds, comments, documents, covered, onTasks, hidden, left, changes } = found;
  const both = (of: { comments: number; documents: number }) =>
    [of.comments > 0 ? plural(of.comments, "comment") : null, of.documents > 0 ? plural(of.documents, "document") : null].filter((part) => part !== null).join(" and ");
  const [alongside, afresh] = [both(covered), both(onTasks)];
  return (
    <>
      <Group
        title={`${done ? "Voided" : "Voids"} ${plural(records.reduce((sum, item) => sum + item.records.length, 0), "record")}`}
        of="records"
        lines={records.map((item) => ({
          key: item.issueId,
          identifier: item.identifier,
          text: item.title,
          note: `${item.records.length > 1 ? ` and ${item.records.length - 1} under it` : ""}${item.others.length > 0 ? `, ${item.others.map((other) => `${other.identifier} by ${other.createdBy ?? "somebody"}`).join(", ")} included` : ""}`,
        }))}
      />
      <Group
        title={`${done ? "Undid" : "Undoes"} ${plural(scaffolds.length, "scaffold")}`}
        of="scaffolds"
        lines={scaffolds.map((item) => ({
          key: item.issueId,
          identifier: item.identifier,
          text: item.title,
          note: ` · ${plural(item.records.length, "task")} voided${item.root.becomesIdea ? `, the idea ${item.root.number ?? ""} again` : ""}`,
        }))}
      />
      <Group
        title={`${done ? "Retracted" : "Retracts"} ${plural(comments.length, "comment")}`}
        of="comments"
        lines={comments.map((item) => ({ key: item.commentId, identifier: item.identifier, text: `“${item.excerpt}”`, note: item.warning === null ? null : ` (${item.warning})` }))}
      />
      <Group
        title={`${done ? "Took back" : "Takes back"} ${plural(documents.length, "document")}`}
        of="documents"
        lines={documents.map((item) => ({
          key: `${item.issueId}/${item.key}`,
          identifier: item.identifier,
          text: item.key,
          note: item.to === null ? " · retracted" : ` · back to revision ${item.to}${item.toAuthor === null ? "" : ` by ${actorLabel(item.toAuthor)}`}`,
        }))}
      />
      <Group
        title="Also"
        of="removes"
        lines={[
          ...(alongside === "" ? [] : [`${alongside} of theirs on what is voided ${done ? "went" : "go"} with it, and come back with it`]),
          ...(afresh === "" ? [] : [`${afresh} of theirs on the scaffold's tasks ${done ? "went" : "go"} with them and do not come back`]),
          ...found.removes,
          ...scaffolds.flatMap((item) => [...item.removes, ...item.keeps]),
        ].map((text) => ({ key: text, text }))}
      />
      <Group
        title="Also hidden with it"
        of="hidden"
        lines={hidden.map((item, at) => ({
          key: `${item.issueId}/${at}`,
          identifier: item.identifier,
          text: `${actorLabel(item.by)}'s ${item.kind} ${item.kind === "comment" ? `“${item.what}”` : item.what}`,
        }))}
      />
      <Group title="Stays" of="left" lines={left.map((item, at) => ({ key: `${item.issueId}/${at}`, identifier: item.identifier, text: item.what, note: `: ${item.why}` }))} />
      <Group
        title={`${plural(changes.total, "other change")} to put right by hand`}
        of="changes"
        lines={changes.items.map((item) => ({
          key: `${item.kind}/${item.identifier ?? ""}`,
          identifier: item.identifier,
          text: item.kind.replace(/_/g, " "),
          note: item.count > 1 ? ` ×${item.count}` : null,
        }))}
      />
      <p className="m-0 text-label text-text-tertiary" data-retract-disclosure="">{changes.disclosure}</p>
    </>
  );
}

const countOf = ({ records, scaffolds, comments, documents }: ActorRetraction): number => records.length + scaffolds.length + comments.length + documents.length;

export function RetractActorDialog({ asked, workspace, onClose, onDone }: { asked: AskedActor; workspace: string; onClose: () => void; onDone: () => void }) {
  const [since, setSince] = useState(() => fieldTime(startOfDay(asked.at)));
  const [until, setUntil] = useState("");
  const [except, setExcept] = useState<string[]>([]);
  const [preview, setPreview] = useState<ActorRetractionPreview | null>(null);
  const [reading, setReading] = useState(true);
  const [done, setDone] = useState<(ActorRetraction & { warnings: string[] }) | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();
  const latest = useRef(0);
  const from = instantOf(since);
  const to = instantOf(until, true);

  const target = useCallback(() => {
    const person = personActor();
    return { ws: workspace, targetActor: asked.actor, since: from ?? "", ...(to === null ? {} : { until: to }), except, ...(person ? { actor: person } : {}) };
  }, [workspace, asked.actor, from, to, except]);

  const read = useCallback(async () => {
    const mine = (latest.current += 1);
    setReading(true);
    try {
      const found = await previewRetractActor(target());
      if (mine === latest.current) setPreview(found);
    } catch (error) {
      if (mine !== latest.current) return;
      setPreview(null);
      setProblem(describeRefusal(error).message);
    } finally {
      if (mine === latest.current) setReading(false);
    }
  }, [target]);

  useEffect(() => {
    setProblem(null);
    if (from === null) {
      latest.current += 1;
      setPreview(null);
      setReading(false);
      setProblem("Say from when.");
      return;
    }
    // A field that is being typed in names several times on the way to the one that is meant.
    setReading(true);
    const timer = setTimeout(() => void read(), 250);
    return () => clearTimeout(timer);
  }, [read, from]);

  const confirm = async () => {
    if (preview === null || reading || busy || !reason.trim()) return;
    setProblem(null);
    setBusy(true);
    try {
      setDone(await retractActor({ ...target(), reason: reason.trim(), expect: preview.fingerprint }));
      onDone();
    } catch (error) {
      const refusal = describeRefusal(error);
      // Something changed since it was read: show it as it is now, and ask again.
      if (refusal.code === "revision_conflict") {
        setProblem("This changed while you were reading it. Here it is as it stands now.");
        await read();
      } else setProblem(refusal.message);
    } finally {
      setBusy(false);
    }
  };

  const name = actorLabel(asked.actor);
  const refused = preview !== null && preview.blockers.length > 0;
  const nothing = preview !== null && countOf(preview) === 0;
  /** What leaving standing would clear; the rest says what it needs. */
  const free = (preview?.blockers ?? []).filter((entry) => entry.leave).map((entry) => entry.identifier);

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent data-retract-actor={done ? "done" : refused ? "refused" : "confirm"} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[560px]" onOpenAutoFocus={onItself}>
        {done ? (
          <>
            <DialogHeader>
              <DialogTitle>Took back what {name} wrote</DialogTitle>
              <DialogDescription>Each thing can be restored on its own: a ticket from its page, a comment on Activity, a document on Documents. A scaffold is made again instead.</DialogDescription>
            </DialogHeader>
            <div className="grid min-w-0 gap-4">
              {done.warnings.map((line) => <p key={line} className="m-0 text-label text-destructive wrap-anywhere">{line}</p>)}
              <Groups found={done} done />
              <DialogFooter>
                <Button type="button" onClick={onClose}>Done</Button>
              </DialogFooter>
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Retract what {name} wrote?</DialogTitle>
              <DialogDescription>All of it or none: records are voided, scaffolds undone, comments retracted and documents put back. Each can be restored on its own; a scaffold is made again instead.</DialogDescription>
            </DialogHeader>
            <form
              className="grid min-w-0 gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor={`${id}-since`}>From</Label>
                  <Input id={`${id}-since`} type="datetime-local" required value={since} onChange={(event) => setSince(event.target.value)} className="text-base md:text-body" data-retract-since="" />
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor={`${id}-until`}>To <span className="font-normal text-text-tertiary">(now, if empty)</span></Label>
                  <Input id={`${id}-until`} type="datetime-local" value={until} onChange={(event) => setUntil(event.target.value)} className="text-base md:text-body" data-retract-until="" />
                </div>
              </div>
              {except.length > 0 ? (
                <p className="m-0 text-label text-text-secondary wrap-anywhere" data-retract-except="">
                  Leaving {except.join(", ")} standing.{" "}
                  <button type="button" className={cn("focus-ring rounded-[4px] text-foreground underline underline-offset-2", REACH)} onClick={() => setExcept([])}>Include again</button>
                </p>
              ) : null}
              {reading ? (
                <p className="m-0 flex items-center gap-2 text-label text-text-secondary" role="status">
                  <Loader2 aria-hidden className="size-4 motion-safe:animate-spin" />
                  Reading what this would take…
                </p>
              ) : null}
              {/* A new window is read under the last answer, so the dialog does not jump; it cannot be confirmed meanwhile. */}
              {preview !== null ? (
                <div className={`grid min-w-0 gap-4 ${reading ? "opacity-50" : ""}`} aria-busy={reading}>
                  {refused ? (
                    <section className="grid gap-2 rounded-md border border-border bg-surface-sunken px-3 py-2.5" aria-label="In the way" data-retract-blockers="">
                      <h3 className="m-0 text-label font-medium text-foreground">This cannot be taken back yet</h3>
                      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-label text-text-secondary">
                        {preview.blockers.map((entry) => (
                          <li key={entry.identifier} className="wrap-anywhere">
                            <span className="font-mono text-text-tertiary">{entry.identifier} </span>
                            {entry.title}: {entry.problems.join(", ")}
                            {entry.needs ? <span className="block text-foreground">First: {entry.needs}</span> : null}
                          </li>
                        ))}
                      </ul>
                      {free.length > 0 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className={cn("h-auto min-h-8 justify-self-start whitespace-normal text-left wrap-anywhere", REACH)}
                          disabled={reading}
                          onClick={() => setExcept((held) => [...new Set([...held, ...free])])}
                          data-retract-leave=""
                        >
                          Leave {free.length < preview.blockers.length ? free.join(", ") : free.length === 1 ? "it" : "these"} standing
                        </Button>
                      ) : null}
                    </section>
                  ) : null}
                  {nothing ? <p className="m-0 text-body text-text-secondary" data-retract-nothing="">{name} wrote nothing in this window that can be taken back.</p> : null}
                  <Groups found={preview} />
                </div>
              ) : null}
              {nothing || refused ? null : (
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-reason`}>Reason</Label>
                  <Textarea
                    id={`${id}-reason`}
                    required
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    className="text-base md:text-body"
                    placeholder="What was wrong with it"
                    data-retract-reason=""
                  />
                </div>
              )}
              {problem ? <p className="m-0 text-label text-destructive wrap-anywhere" role="alert" data-retract-problem="">{problem}</p> : null}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{nothing || refused ? "Close" : "Cancel"}</Button>
                {nothing || refused ? null : (
                  <Button type="submit" variant="destructive" disabled={preview === null || reading || busy || !reason.trim()} data-retract-confirm="">
                    Retract all of it
                  </Button>
                )}
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
