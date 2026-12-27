/**
 * Publishing a draft or a proposal: what changed, said for whoever reads Versions and for agents whose
 * ticket moves, and the active tickets that move with it (`publish-moves.ts`). The version and every ticket go
 * in one write, so either all of it happens or none does. What is still to be said is said in the body, beside
 * what it is about; the footer is the two buttons.
 */
import { FlaskConical } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { FlowDetail } from "../../../../../core/flow-actions";
import { TAP } from "@/components/flows/ticket-words";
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
import { changedSince, type DraftTest } from "./edit/use-draft-test";
import { ChangeList, changesBetween, StoredDiff } from "./ChangeList";
import { NOTHING_PICKED, pickOf, planMoves, unplacedOf, type MoveChoice, type Pick, type Picked } from "./publish-moves";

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

const CHOICES: readonly { readonly id: MoveChoice; readonly label: string }[] = [{ id: "all", label: "Move all" }, { id: "choose", label: "Choose" }, { id: "none", label: "Move none" }];

export function PublishDialog({ workspace, detail, next, test, scope, onScope, kinds, offerMove, onClose, onPublished, onChanged }: {
  workspace: string;
  detail: FlowDetail;
  next: ToPublish;
  /** What was tested on this computer. */
  test: DraftTest;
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
  const [picked, setPicked] = useState<Picked>(NOTHING_PICKED);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; replace?: boolean } | null>(null);
  const [read, setRead] = useState<{ moves: FlowMoves; number: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [asked, ask] = useState(0);
  const said = useId();
  const body = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  useBackToClose(true, onClose);
  // Said where it can be read, however far the page was scrolled.
  useEffect(() => {
    // Not handed back to React, which would take what a browser returns for a cleanup.
    alert.current?.scrollIntoView({ block: "nearest" });
  }, [refusal]);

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
  // A proposal is not the draft: only a test of the same text is of it.
  const tested = test.of(next.stored) ?? (next.proposal === null ? test.last : null);
  const tickets = read?.moves.tickets ?? [];
  const { moves, noVersion, noStage } = planMoves(tickets, choice, picked);
  const version = `v${read?.number ?? (detail.published?.number ?? 0) + 1}`;
  const placed = !first || isPlace(scope);
  const ready = note.trim() !== "" && read !== null && failure === null && noVersion + noStage === 0 && placed;
  // Beside the tickets, which are the last thing read before the button: what is missing further up.
  const missing = note.trim() === "" ? { words: "Write what changed to publish.", field: "textarea" }
    : placed ? null : { words: "Say which ticket, epic or milestone it applies to.", field: "[data-applies-to] input" };
  const unflowed = tickets.some(({ from }) => from === null);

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
          {/* It scrolls, each side of it on a wide screen, and no list in it does on its own. The sides are `relative`, so what a field keeps off screen scrolls along and cannot shift the dialog. */}
          <div ref={body} data-publish-body="" className="min-h-0 flex-1 overflow-y-auto md:grid md:grid-cols-2 md:divide-x md:overflow-hidden">
            <div className="relative flex min-w-0 flex-col gap-5 p-5 md:overflow-y-auto">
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
                <p className="m-0 flex items-start gap-1.5 text-label text-text-tertiary" data-last-test=""><FlaskConical aria-hidden className="mt-px size-3.5 shrink-0" />{tested ? countWords(tested.test) : "Not tested"}</p>
                {tested ? <StaleTest changes={changedSince(tested, next.stored)} /> : null}
              </section>
            </div>
            <section aria-label="Tickets that move" className="relative flex min-w-0 flex-col gap-3 p-5 max-md:border-t md:overflow-y-auto">
              {refusal ? <p ref={alert} role="alert" className="m-0 rounded-lg border border-[var(--plain-risk-border)] bg-[var(--plain-risk-bg)] px-3 py-2 text-label wrap-anywhere text-[var(--plain-risk-fg)]">{refusal.message}</p> : null}
              <div className="flex flex-col gap-0.5">
                <h3 className="m-0 text-body font-medium">{first || unflowed ? "Tickets already started" : "Tickets on older versions"}</h3>
                <p className={HELP}>{read ? `${tickets.length} active. ` : ""}Finished tickets keep their version.</p>
              </div>
              {failure && !first ? <Problem>{failure}</Problem> : null}
              {read && tickets.length ? (
                <>
                  <div role="group" aria-label="Which tickets move" className={cn(SEGMENT_TRACK, "self-start")}>
                    {CHOICES.map(({ id, label }) => <button key={id} type="button" aria-pressed={choice === id} data-move-choice={id} onClick={() => setChoice(id)} className={cn(SEGMENT, choice === id ? SEGMENT_PRESSED : SEGMENT_IDLE)}>{label}</button>)}
                  </div>
                  {choice === "none" ? <p className="m-0 text-body" data-move-summary="">{unflowed ? "They stay as they are." : "They stay on their current version."}</p>
                    : choice === "all" ? <MoveAll moves={read.moves} {...{ picked, version }} onPicked={setPicked} />
                      : <MoveChosen moves={read.moves} {...{ picked, version, noVersion, noStage }} going={moves.length} onPicked={setPicked} />}
                </>
              ) : read ? <p className="m-0 rounded-lg border px-3 py-4 text-center text-label text-text-tertiary">{first && scope === "none" ? "It applies to nothing yet, so no ticket could move to it." : "No active ticket has to move."}</p> : null}
              {missing ? <button type="button" id={said} data-publish-missing="" onClick={() => body.current?.querySelector<HTMLElement>(missing.field)?.focus()} className={cn(TAP, "focus-ring self-start rounded-sm text-left text-label font-medium underline decoration-border-strong underline-offset-4")}>{missing.words}</button>
                : read ? <p id={said} className={HELP}>{moves.length ? `Agents get ${version} the next time they read their ticket. Round and history are kept.` : `Agents get ${version} with the next ticket they start.`}</p> : null}
            </section>
          </div>
          <div data-publish-footer="" className="flex shrink-0 items-center justify-end gap-2 border-t px-5 py-2.5 max-md:px-4 max-md:pb-[max(0.625rem,env(safe-area-inset-bottom))]">
            <Button type="button" variant="ghost" size="sm" className={cn(TAP, "max-md:h-9 max-md:border")} onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" className={cn(TAP, "max-md:h-9 max-md:flex-1")} disabled={!ready || busy} aria-describedby={said} data-publish-now="">Publish {version}{refusal?.replace ? " and take its place" : moves.length ? ` and move ${moves.length}` : ""}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface Moving {
  readonly moves: FlowMoves;
  readonly picked: Picked;
  readonly version: string;
  readonly onPicked: (picked: Picked) => void;
}
const PICKER = cn(FIELD, "h-8! min-h-0 w-full px-2");

function StagePicker({ stages, value, label, placeholder = "Choose a stage", onChange, ...rest }: { stages: FlowMoves["stages"]; value: string; label: string; placeholder?: string; onChange: (stage: string) => void; "aria-describedby"?: string; "data-move-target"?: string }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} {...rest} className={PICKER}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>{stages.map((stage) => <SelectItem key={stage.id} value={stage.id}>{stage.name}</SelectItem>)}</SelectContent>
    </Select>
  );
}

/** Every one of them, in a line. Those with no stage to keep are asked about once for each reason they have none. */
function MoveAll({ moves: { tickets, stages }, picked, version, onPicked }: Moving) {
  const id = useId();
  return (
    <>
      <p className="m-0 text-body" data-move-summary="">{tickets.length === 1 ? "1 active ticket moves" : `${tickets.length} active tickets move`} to {version}.</p>
      {unplacedOf(tickets).map(({ key, stage, refs }) => {
        const [many, chosen] = [refs.length > 1, new Set(refs.map((ref) => picked.stages[ref] ?? ""))];
        const who = many ? `${refs.length}` : refs[0]!;
        return (
          <div key={key} data-move-group={stage ?? ""} className={cn("flex flex-col gap-2 rounded-lg border bg-surface-sunken px-3 py-2.5", chosen.has("") && "border-[var(--plain-tight-border)]")}>
            <p id={`${id}-${key}`} className="m-0 text-label text-text-secondary">{stage === null ? `${who} began before this flow applied, so ${many ? "they have" : "it has"} no stage yet.` : `${who} ${many ? "are" : "is"} at ${stage}, which ${version} does not have.`}</p>
            <div className="flex items-center gap-2">
              <span aria-hidden className="shrink-0 text-body">Put {many ? "them" : "it"} at</span>
              <StagePicker
                stages={stages} label={`Put ${many ? `the ${refs.length}` : refs[0]} at`} aria-describedby={`${id}-${key}`} data-move-target={key}
                value={chosen.size === 1 ? [...chosen][0]! : ""} {...(chosen.size > 1 && !chosen.has("") ? { placeholder: "Several stages" } : {})}
                onChange={(next) => onPicked({ ...picked, stages: { ...picked.stages, ...Object.fromEntries(refs.map((ref) => [ref, next])) } })}
              />
            </div>
          </div>
        );
      })}
    </>
  );
}

/** Ticket by ticket, those that need an answer first. */
function MoveChosen({ moves: { tickets, stages }, picked, version, noVersion, noStage, going, onPicked }: Moving & { noVersion: number; noStage: number; going: number }) {
  const id = useId();
  const needs = (count: number, what: string) => (count ? [`${count} still ${count === 1 ? "needs" : "need"} a ${what}`] : []);
  const guide = [...needs(noVersion, "version"), ...needs(noStage, "stage")].join(", ") || `${going} ${going === 1 ? "moves" : "move"} to ${version}, ${tickets.length - going} ${tickets.length - going === 1 ? "stays" : "stay"}`;
  return (
    <>
      <p role="status" className={cn("m-0 text-body", noVersion + noStage && "font-medium text-[var(--plain-tight-fg)]")} data-move-guide="">{guide}.</p>
      <ul role="list" aria-label="Tickets" data-move-list="" className="m-0 flex list-none flex-col divide-y rounded-lg border p-0">
        {[...tickets].sort((a, b) => Number(b.to === null) - Number(a.to === null)).map((ticket) => {
          const { ref, title, from, to } = ticket;
          const pick = pickOf(ticket, picked);
          const now = from ? [from.number === null ? "an older version" : `v${from.number}`, from.stageName ?? from.stage].join(" · ") : "On no flow yet";
          const name = to === null ? null : stages.find((stage) => stage.id === to)?.name ?? to;
          const asks = pick === "move" && to === null;
          return (
            <li key={ref} data-move-row={ref} data-waits={pick === null || (asks && !picked.stages[ref]) ? "" : undefined} className="grid grid-cols-[minmax(0,1fr)_10.5rem] items-start gap-x-3 px-3 py-2">
              <div className="min-w-0">
                <span className="block font-mono text-[11px] leading-[18px]">{ref}</span>
                <span className="block truncate text-body" title={title}>{title}</span>
                <span className="block truncate text-label text-text-tertiary">{now}</span>
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <Select value={pick ?? ""} onValueChange={(next) => onPicked({ ...picked, versions: { ...picked.versions, [ref]: next as Pick } })}>
                  <SelectTrigger aria-label={`The version of ${ref}`} data-move-version={ref} className={PICKER}><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="move">Move to {version}</SelectItem>
                    <SelectItem value="stay">{from === null ? "Leave as it is" : from.number === null ? "Stay" : `Stay on v${from.number}`}</SelectItem>
                  </SelectContent>
                </Select>
                {asks ? <StagePicker stages={stages} label={`Where ${ref} goes`} aria-describedby={`${id}-${ref}`} data-move-target={ref} value={picked.stages[ref] ?? ""} onChange={(next) => onPicked({ ...picked, stages: { ...picked.stages, [ref]: next } })} /> : null}
                {pick === "move" && (asks || name !== from?.stageName) ? <span id={`${id}-${ref}`} className="text-label text-text-tertiary">{!asks ? `At ${name}` : from ? `${from.stageName ?? from.stage} is not in ${version}` : "It has no stage yet"}</span> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
