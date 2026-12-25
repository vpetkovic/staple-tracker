/**
 * Publishing a draft or a proposal: what changed, said for whoever reads Versions and for agents whose
 * ticket moves, and the active tickets that move with it. A ticket keeps its stage where the new version has
 * it. Where it does not, a person says which one, and nothing is guessed. The version and every ticket go in
 * one write, so either all of it happens or none does.
 */
import { ArrowRight, FlaskConical } from "lucide-react";
import { useEffect, useId, useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import type { FlowDetail } from "../../../../../core/flow-actions";
import type { MovableTicket } from "../../../../../core/flow-moves";
import type { LastTest } from "../../../../../core/flow-test";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, getFlowMoves, getFlowVersions, isRevisionConflict, publishFlow, type FlowMoves } from "@/lib/api";
import { useBackToClose } from "@/lib/back-to-close";
import { cn } from "@/lib/utils";
import { AppliesTo, isPlace, takesPlace, type Scope } from "./edit/AppliesTo";
import { FIELD, HELP, Problem } from "./edit/BlockForm";
import { countWords, StaleTest } from "./edit/TestResults";
import { changedSince } from "./edit/use-draft-test";
import { ChangeList, changesBetween, StoredDiff } from "./ChangeList";

export interface Published {
  readonly number: number;
  readonly moved: number;
}

/** The text to publish, and the revision of the flow it was looked at in. */
export interface ToPublish {
  readonly name: string;
  readonly stored: string;
  readonly revision: string;
  /** Null for the draft. */
  readonly proposal: string | null;
  readonly note: string;
}

export type MoveChoice = "all" | "choose" | "none";
const CHOICES: readonly { readonly id: MoveChoice; readonly label: string }[] = [{ id: "all", label: "Move all" }, { id: "choose", label: "Choose" }, { id: "none", label: "Move none" }];

/** The tickets to move, and those of them with nowhere to go yet. */
export function movesOf(tickets: readonly MovableTicket[], choice: MoveChoice, left: ReadonlySet<string>, targets: Readonly<Record<string, string>>) {
  const moving = choice === "none" ? [] : tickets.filter(({ ref }) => choice === "all" || !left.has(ref));
  return {
    moves: moving.map(({ ref, stateVersion, to }) => ({ ref, stateVersion, ...(to === null && targets[ref] ? { stage: targets[ref] } : {}) })),
    lost: moving.filter(({ ref, to }) => to === null && !targets[ref]),
  };
}

export function PublishDialog({ workspace, detail, next, lastTest, scope, onScope, kinds, offerMove, onClose, onPublished, onChanged }: {
  workspace: string;
  detail: FlowDetail;
  next: ToPublish;
  /** Of the draft, on this computer. */
  lastTest: LastTest | null;
  /** Where it applies from now on, for a flow with no version yet. */
  scope: Scope;
  onScope: (scope: Scope) => void;
  kinds: readonly string[];
  /** Whether the tickets are moved unless a person says otherwise (`flows.offerBulkMove`). */
  offerMove: boolean;
  onClose: () => void;
  onPublished: (published: Published) => void;
  onChanged: () => void;
}) {
  const first = detail.published === null;
  const [note, setNote] = useState(next.note);
  const [choice, setChoice] = useState<MoveChoice>(offerMove ? "all" : "none");
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [targets, setTargets] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; replace?: boolean } | null>(null);
  const [read, setRead] = useState<{ moves: FlowMoves; number: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [asked, ask] = useState(0);
  const said = useId();
  useBackToClose(true, onClose);

  const at = first && isPlace(scope) ? scope.trim() : undefined;
  useEffect(() => {
    const control = new AbortController();
    // A ref is typed a letter at a time.
    const timer = setTimeout(async () => {
      try {
        const [moves, { versions }] = await Promise.all([
          getFlowMoves(workspace, detail.id, { ...(next.proposal ? { proposal: next.proposal } : {}), ...(at ? { scope: at } : {}) }, control.signal), getFlowVersions(workspace, detail.id, control.signal),
        ]);
        // The same text again is the version it already was.
        setRead({ moves, number: versions.find(({ versionId }) => versionId === moves.versionId)?.number ?? versions.length + 1 });
        setFailure(null);
      } catch (error) {
        if (!control.signal.aborted) setFailure(error instanceof Error ? error.message : String(error));
      }
    }, asked === 0 && read === null ? 0 : 250);
    return () => {
      control.abort();
      clearTimeout(timer);
    };
  }, [workspace, detail.id, next.proposal, at, asked]);

  const changes = useMemo(() => changesBetween(detail.stored, next.stored), [detail.stored, next.stored]);
  // A proposal is not the draft, unless it says the same.
  const tested = next.proposal === null || lastTest?.stored === next.stored ? lastTest : null;
  const tickets = read?.moves.tickets ?? [];
  const { moves, lost } = movesOf(tickets, choice, left, targets);
  const version = `v${read?.number ?? (detail.published?.number ?? 0) + 1}`;
  const ready = note.trim() !== "" && read !== null && failure === null && lost.length === 0 && (!first || isPlace(scope));
  const sentence = note.trim() === "" ? "Write what changed to publish."
    : first && !isPlace(scope) ? "Say which ticket, epic or milestone it applies to."
      : lost.length ? `Choose where ${lost.map(({ ref }) => ref).join(", ")} ${lost.length === 1 ? "goes" : "go"}.`
        : moves.length ? `Agents get ${version} the next time they read their ticket. Round and history are kept.` : `Agents get ${version} with the next ticket they start.`;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      const done = await publishFlow({
        ws: workspace, flow: detail.id, note: note.trim(), baseRevision: next.revision, moves,
        ...(next.proposal ? { proposal: next.proposal } : {}), ...(at ? { scope: at } : {}), ...(refusal?.replace ? { replace: true } : {}),
      });
      onPublished({ number: done.version.number, moved: done.moved?.length ?? 0 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setBusy(false);
      if (takesPlace(error)) setRefusal({ message, replace: true });
      else if (isRevisionConflict(error) && (error as ApiError).detail?.ref === undefined) {
        // Which of the two it was is the server's to say: another version since, or another draft.
        const older = (error as ApiError).detail?.baseVersionId !== undefined;
        setRefusal({ message: older ? `Another version was published since this ${next.proposal ? "was proposed" : "draft was begun"}. Nothing was published. Close this, and ${next.proposal ? "open the proposal as a draft" : "update the draft"} first.` : "This flow changed since you opened this. Nothing was published. Close this and look at it again." });
      }
      else {
        // A ticket went on since it was listed. What was chosen for the others stands.
        setRefusal({ message });
        ask((count) => count + 1);
      }
      onChanged();
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    void submit();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-publish-dialog="" onKeyDown={onKeyDown}
        className="flex h-[580px] md:[&>[data-slot=dialog-close]]:top-3 max-md:[&>[data-slot=dialog-close]]:top-[calc(env(safe-area-inset-top)+6px)] max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 max-md:top-0 max-md:left-0 max-md:h-dvh max-md:max-h-none max-md:max-w-none max-md:translate-x-0 max-md:rounded-none max-md:border-0 sm:max-w-[calc(100vw-2rem)] lg:max-w-[920px]"
      >
        <DialogTitle className="flex h-14 shrink-0 items-center border-b pr-14 pl-5 max-md:box-content max-md:pt-[env(safe-area-inset-top)]"><span className="truncate">Publish {next.name} {version}</span></DialogTitle>
        <DialogDescription className="sr-only">Say what changed and which tickets move to the new version.</DialogDescription>
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="grid min-h-0 flex-1 max-md:overflow-y-auto md:grid-cols-2 md:divide-x">
            <div className="flex min-w-0 flex-col gap-5 p-5 md:overflow-y-auto">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${said}-note`} className="text-body font-medium">What changed</label>
                <Textarea id={`${said}-note`} autoFocus required rows={3} value={note} onChange={(event) => setNote(event.target.value)} aria-describedby={`${said}-help`} className={FIELD} />
                <p id={`${said}-help`} className={HELP}>Shown in Versions and to agents whose ticket moves.</p>
              </div>
              {first ? <AppliesTo value={scope} onChange={(next) => { onScope(next); setRefusal(null); }} kinds={kinds} problem={isPlace(scope) ? failure : null} help="Tickets claimed there from now on follow it." /> : null}
              <section className="flex min-w-0 flex-col gap-2">
                <h3 className="m-0 text-body font-medium">{first ? "What it says" : `Changes since v${detail.published!.number}`}</h3>
                <ChangeList changes={changes} label="Changes" />
                <StoredDiff from={detail.stored} to={next.stored} fromLabel={first ? "nothing" : `v${detail.published!.number}`} toLabel={version} />
              </section>
              <section className="flex flex-col gap-1.5">
                <h3 className="m-0 text-body font-medium">Last test</h3>
                <p className="m-0 flex items-center gap-1.5 text-label text-text-tertiary" data-last-test=""><FlaskConical aria-hidden className="size-3.5 shrink-0" />{tested ? countWords(tested.test) : "Not tested"}</p>
                {tested ? <StaleTest changes={changedSince(tested, next.stored)} /> : null}
              </section>
            </div>
            <div className="flex min-h-0 min-w-0 flex-col gap-3 p-5 max-md:border-t">
              <div className="flex flex-col gap-0.5">
                <h3 className="m-0 text-body font-medium">{first ? "Tickets already started" : "Tickets on older versions"}</h3>
                <p className={HELP}>{read ? `${tickets.length} active. ` : ""}Finished tickets keep their version.</p>
              </div>
              {failure && !first ? <Problem>{failure}</Problem> : null}
              {read && tickets.length ? (
                <>
                  <div role="group" aria-label="Which tickets move" className={cn(SEGMENT_TRACK, "self-start")}>
                    {CHOICES.map(({ id, label }) => <button key={id} type="button" aria-pressed={choice === id} data-move-choice={id} onClick={() => setChoice(id)} className={cn(SEGMENT, choice === id ? SEGMENT_PRESSED : SEGMENT_IDLE)}>{label}</button>)}
                  </div>
                  <MoveTable {...{ choice, left, targets, version }} moves={read.moves} onLeft={setLeft} onTarget={(ref, stage) => setTargets({ ...targets, [ref]: stage })} />
                </>
              ) : read ? <p className="m-0 rounded-lg border px-3 py-4 text-center text-label text-text-tertiary">{first && scope === "none" ? "It applies to nothing yet, so no ticket could move to it." : "No active ticket has to move."}</p> : null}
            </div>
          </div>
          <div className="flex min-h-14 shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 py-2.5 max-md:pb-[max(0.625rem,env(safe-area-inset-bottom))]">
            <p id={said} role={refusal ? "alert" : undefined} className={cn("m-0 min-w-0 flex-1 basis-60 text-label max-md:basis-full wrap-anywhere", refusal ? "text-[var(--plain-risk-fg)]" : "text-muted-foreground")}>{refusal?.message ?? sentence}</p>
            <Button type="button" variant="ghost" size="sm" className="max-md:h-11 max-md:border" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" className="max-md:h-11 max-md:flex-1" disabled={!ready || busy} aria-describedby={said} data-publish-now="">Publish {version}{refusal?.replace ? " and take its place" : moves.length ? ` and move ${moves.length}` : ""}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MoveTable({ moves: { tickets, stages }, choice, left, targets, version, onLeft, onTarget }: {
  moves: FlowMoves; choice: MoveChoice; left: ReadonlySet<string>; targets: Readonly<Record<string, string>>; version: string;
  onLeft: (left: ReadonlySet<string>) => void; onTarget: (ref: string, stage: string) => void;
}) {
  const id = useId();
  const toggle = (ref: string) => {
    const next = new Set(left);
    if (!next.delete(ref)) next.add(ref);
    onLeft(next);
  };
  return (
    <div className="min-h-0 overflow-y-auto rounded-lg border">
      <table className="w-full table-fixed border-collapse text-body" data-move-table="">
        <thead className="sticky top-0 z-[1] bg-surface-overlay text-left text-label text-text-tertiary [&_th]:h-8 [&_th]:border-b [&_th]:font-normal">
          <tr><th scope="col" className="pl-3">Ticket</th><th scope="col" className="w-14 max-md:hidden">On</th><th scope="col" className="w-[22%] max-md:hidden">At</th><th scope="col" className="w-[36%] pr-3 max-md:w-[45%]">Moves to</th></tr>
        </thead>
        <tbody>
          {tickets.map(({ ref, title, from, to }) => {
            const goes = choice === "all" || (choice === "choose" && !left.has(ref));
            const missing = goes && to === null && !targets[ref];
            const [on, stage] = from ? [from.number === null ? "older" : `v${from.number}`, from.stageName ?? from.stage] : ["no flow", "no stage"];
            const gone = from ? `${from.stageName ?? from.stage} is not in ${version}` : "Its work began on no flow";
            return (
              <tr key={ref} data-move-row={ref} aria-invalid={missing || undefined} aria-describedby={to === null ? `${id}-${ref}` : undefined} className="border-b align-top last:border-b-0 [&>td]:py-2">
                <td className="pr-2 pl-3">
                  <label className="flex items-start gap-2">
                    {choice === "choose" ? <input type="checkbox" checked={goes} onChange={() => toggle(ref)} aria-label={`Move ${ref}`} className="mt-0.5 size-4 shrink-0 accent-foreground" /> : null}
                    <span className="min-w-0"><span className="block font-mono text-[11px] leading-[18px]">{ref}</span><span className="block truncate text-label text-text-tertiary" title={title}>{title}</span><span className="block truncate text-label text-text-secondary md:hidden">{[on, stage].join(" · ")}</span></span>
                  </label>
                </td>
                <td className="text-text-secondary max-md:hidden">{on}</td>
                <td className="truncate pr-2 text-text-secondary max-md:hidden">{stage}</td>
                <td className="pr-3">
                  {!goes ? <span className="text-text-tertiary">Stays</span>
                    : to !== null ? <span className="flex min-w-0 items-center gap-1.5"><ArrowRight aria-hidden className="size-3.5 shrink-0 text-text-tertiary" /><span className="truncate">{stages.find((stage) => stage.id === to)?.name ?? to}</span></span>
                      : (
                        <Select value={targets[ref] ?? ""} onValueChange={(stage) => onTarget(ref, stage)}>
                          <SelectTrigger aria-label={`Where ${ref} goes`} aria-invalid={missing || undefined} aria-describedby={`${id}-${ref}`} data-move-target={ref} className={cn(FIELD, "h-8! min-h-0 w-full px-2")}><SelectValue placeholder="Choose a stage" /></SelectTrigger>
                          <SelectContent>{stages.map((stage) => <SelectItem key={stage.id} value={stage.id}>{stage.name}</SelectItem>)}</SelectContent>
                        </Select>
                      )}
                  {goes && to === null ? <span id={`${id}-${ref}`} className="mt-1 block text-label text-text-tertiary">{gone}</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
