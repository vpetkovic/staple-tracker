import { ArrowLeftRight, ArrowRight, Check, ChevronDown, ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { relationQuestions, type RelationChoice } from "../../../../../core/coordination/relation-questions.js";
import { WorkspaceFilterSelect } from "@/components/filters/WorkspaceFilterSelect";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SourceDialog } from "@/detail/SourceCard";
import { personActor } from "@/detail/parts/person";
import { checkRelation, getConnections, getIssue, getIssues, saveRelation, type Connections } from "@/lib/api";
import { useBackToClose } from "@/lib/back-to-close";
import { isTyping } from "@/lib/keyboard";
import { labEnabled } from "@/lib/labs";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import type { RelateRequest } from "@/lib/shell-events";
import type { IssueRow } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { checkpointState, LineSample } from "./LineSample";
import { WatchesEditor } from "./WatchesEditor";

type Target = Connections["checkpoints"][number];
const chip = "inline-flex min-w-0 items-center gap-2 rounded-md border bg-surface-raised px-2 py-1 text-label font-medium";
const row = "focus-ring-inset flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-label hover:bg-surface-hover max-md:min-h-12";
const keyOf = (ticket: IssueRow) => ticket.workspace + "/" + ticket.issue.id;

function TicketPicker({ tickets, label, pick }: { tickets: IssueRow[]; label: string; pick: (ticket: IssueRow) => void }) {
  const [query, setQuery] = useState("");
  const [ws, setWs] = useState("");
  const matches = tickets.filter(({ issue, workspace }) => (!ws || ws === workspace) &&
    (issue.identifier + " " + issue.title).toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="space-y-2">
    <div className="flex gap-2">
      <div className="relative min-w-0 flex-1">
        <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-text-tertiary" aria-hidden />
        <Input aria-label={label} className="pl-8" placeholder="Search tickets" value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <WorkspaceFilterSelect value={ws} onChange={setWs} workspaces={[...new Set(tickets.map(item => item.workspace))]} />
    </div>
    <div className="max-h-40 overflow-y-auto rounded-lg border p-1 max-md:max-h-none">
      {matches.slice(0, 100).map(item => <button type="button" className={row} key={keyOf(item)} onClick={() => pick(item)}>
        <span className="shrink-0 font-mono text-caption text-text-secondary">{item.issue.identifier}</span>
        <span className="min-w-0 flex-1 truncate">{item.issue.title}</span>
        <span className="max-w-[25%] truncate text-caption text-text-tertiary">{item.workspace}</span>
      </button>)}
      {!matches.length && <div className="p-3 text-label text-text-secondary">No tickets match. <button type="button" className="underline" onClick={() => { setWs(""); setQuery(""); }}>Search all workspaces</button></div>}
      {matches.length > 100 && <p className="p-2 text-caption">Showing 100 matches. Type more to narrow the list.</p>}
    </div>
  </div>;
}

export function RelateDialog({ initial, close }: { initial: RelateRequest; close: () => void }) {
  useBackToClose(true, close);
  const session = useSession();
  const issues = useResource(signal => getIssues({}, signal), [session.version], () => undefined);
  const tickets = (issues.data ?? []).filter(({ issue }) => issue.identifier && issue.kind !== "idea" && issue.kind !== "milestone");
  const [first, setFirst] = useState(initial);
  const [other, setOther] = useState<string | undefined>(initial.change?.producer);
  const [type, setType] = useState<RelationChoice>(initial.change?.type ?? "blocks");
  const [target, setTarget] = useState<Target | null>(null);
  const [agree, setAgree] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const resolve = ({ workspace, ref }: RelateRequest) => tickets.find(t =>
    t.workspace === workspace && (t.issue.id === ref || t.issue.identifier === ref));
  const current = resolve(first);
  const selected = tickets.find(t => keyOf(t) === other);
  const id = current && keyOf(current);
  const links = useResource(signal => current ? getConnections(current.workspace, current.issue.id, signal) : Promise.resolve(null),
    [id, session.version], () => undefined, id);
  const choices = links.data?.checkpoints.filter(cp => cp.selectable && !cp.linked) ?? [];
  const checkpoint = choices.find(cp => cp.criterionId === target?.criterionId && cp.workspace === target.workspace);
  const verifying = type === "verified-with";
  const option = relationQuestions.find(item => item.type === type)!;
  const contract = type === "contract" ? selected : undefined;
  // Contract and May affect can narrow what they watch to paths of the source (§4.8 step 5).
  const scoped = type === "contract" || type === "may-affect" ? selected : undefined;
  const [watches, setWatches] = useState<string[]>([]);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const source = useResource(signal => scoped ? getIssue({ ws: scoped.workspace, ref: scoped.issue.id }, signal) : Promise.resolve(null),
    [scoped && keyOf(scoped), session.version], () => undefined, scoped && keyOf(scoped));
  const tracked = source.data?.producer?.source?.definition;
  const narrowable = !!scoped && (tracked?.kind === "paths" || tracked?.kind === "tags");
  const suggestions = tracked?.kind === "paths" ? tracked.paths : [];
  const producer = source.data?.producer;
  // A Labs-off producer without a declared source omits the producer field.
  const agreement = producer?.state ?? "pending";
  const enabled = (ws: string) => labEnabled(session.labs, "coordination", ws);
  const pair = current && selected && !verifying ? { ws: current.workspace, consumer: current.issue.id,
    producer: selected.issue.identifier, expectedProducerId: selected.issue.id, type } : null;
  const pairKey = pair ? JSON.stringify(pair) : "";
  const check = useResource(() => pair ? checkRelation(pair) : Promise.resolve(null),
    [pairKey, session.version], () => undefined, pairKey);
  const existing = check.data?.existing;
  const stale = !!initial.change && !!check.data && initial.change.type !== existing;
  const canSave = current && enabled(current.workspace) && !busy && (verifying ? !!checkpoint :
    !!pair && !!check.data && !check.error && !stale && type !== existing);
  const canSwap = !initial.change && selected && current && !verifying && enabled(selected.workspace);
  const choose = (choice: RelationChoice) => {
    if (choice === "verified-with" && (!choices.length || initial.change)) return;
    setType(choice);
    setError("");
    setAgree(false);
  };
  function swap() {
    if (!canSwap || !selected || !current) return;
    setFirst({ workspace: selected.workspace, ref: selected.issue.id });
    setOther(keyOf(current));
    setTarget(null);
    setError("");
  }
  async function save() {
    if (!canSave || !current) return;
    setBusy(true);
    setError("");
    try {
      const link = verifying && checkpoint
        ? { ws: checkpoint.workspace, consumer: checkpoint.milestoneId, checkpoint: checkpoint.criterionId,
          producer: current.issue.identifier, expectedProducerId: current.issue.id }
        : { ...pair!, replace: existing ?? undefined, ...(narrowable && watches.length ? { scope: watches } : {}) };
      await saveRelation("set", { ...link, type, actor: personActor() });
      session.refresh();
      close();
    } catch (failure) { setError(describeRefusal(failure).message); setBusy(false); }
  }
  const failure = issues.error ?? links.error ?? source.error;
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent data-relate="" className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[560px] max-md:top-0 max-md:h-dvh max-md:max-h-dvh max-md:max-w-full max-md:rounded-none"
      onKeyDown={event => {
        if ((event.target as HTMLElement).closest("[data-slot='select-trigger'], [data-slot='select-content']")) return;
        if (agree || busy || event.ctrlKey || event.altKey || event.metaKey) return;
        if (isTyping(event.target) && !(event.target instanceof HTMLInputElement && event.target.type === "radio")) return;
        const choice = relationQuestions[Number(event.key) - 1];
        if (choice && current) { event.preventDefault(); choose(choice.type); }
        if (event.key.toLowerCase() === "x") { event.preventDefault(); swap(); }
        if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) { event.preventDefault(); void save(); }
      }}>
      <DialogTitle className="px-5 pb-3 pt-5">Relate</DialogTitle>
      <DialogDescription className="sr-only">Choose how this ticket depends on another ticket or checkpoint.</DialogDescription>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-4 text-label">
        <div className="space-y-2">
          <div className="font-medium">This ticket</div>
          {current ? <div className="flex items-center gap-2">
            <div className={chip}><span className="font-mono text-caption">{current.issue.identifier}</span><span className="truncate">{current.issue.title}</span></div>
            {!initial.change && !resolve(initial) && <Button variant="link" size="xs" onClick={() => { setFirst({}); setOther(undefined); setTarget(null); setType("blocks"); }}>Change</Button>}
          </div> : issues.loading ? <p>Loading tickets…</p> : initial.change ? <p role="alert" className="text-destructive">The ticket is no longer available.</p> :
            <TicketPicker label="This ticket" tickets={tickets.filter(t => enabled(t.workspace))}
              pick={t => setFirst({ workspace: t.workspace, ref: t.issue.id })} />}
        </div>
        {current && <>
          <fieldset disabled={busy} className="min-w-0 space-y-1">
            <legend className="pb-1 font-medium">How does it depend on the other?</legend>
            {relationQuestions.map(item => {
              const disabled = item.type === "verified-with" && (!choices.length || !!initial.change);
              return <label key={item.type} className={cn(row, "cursor-pointer", item.type === type && "bg-surface-hover", disabled && "cursor-default text-text-tertiary")}>
                <input type="radio" name="behaviour" className="size-4 shrink-0 accent-primary" checked={item.type === type}
                  disabled={disabled} onChange={() => choose(item.type)} />
                <span className="min-w-0 flex-1">{item.question}</span>
                <span className="flex w-32 items-center gap-2 text-caption text-text-secondary max-md:w-20 max-md:flex-col max-md:gap-0">
                  <LineSample type={item.type} />{item.label}
                </span>
              </label>;
            })}
            {!initial.change && links.data && !choices.length && <p className="pl-2 text-caption text-text-secondary">
              {links.data.checkpoints.some(cp => cp.selectable) ? "Already linked to every available checkpoint." : "Verified with needs a milestone with checkpoints"}
            </p>}
          </fieldset>
          <div className="space-y-2">
            <div className="font-medium">{verifying ? "At checkpoint" : "The other"}</div>
            {verifying ? <div className="max-h-44 overflow-y-auto rounded-lg border p-1 max-md:max-h-none">
              {choices.map(cp => <button type="button" className={cn(row, cp === checkpoint && "bg-surface-hover")} key={cp.workspace + cp.criterionId}
                aria-pressed={cp === checkpoint} onClick={() => { setTarget(cp); setError(""); }}>
                <span className="rounded-full border px-2 py-0.5 text-caption">{cp.position}</span>
                <span className="min-w-0 flex-1 text-pretty">{cp.text}<span className="block truncate text-caption text-text-tertiary">{cp.milestone} · {cp.title}</span></span>
                <span className="text-caption">{checkpointState[cp.state]}</span>{cp === checkpoint && <Check className="size-4" />}
              </button>)}
            </div> : selected ? <div className="flex items-center gap-2">
              <div className={chip}><span className="font-mono text-caption">{selected.issue.identifier}</span><span className="truncate">{selected.issue.title}</span></div>
              {!initial.change && <Button variant="link" size="xs" onClick={() => { setOther(undefined); setError(""); }}>Change</Button>}
            </div> : initial.change ? <p role="alert" className="text-destructive">The other ticket is no longer available.</p> : <TicketPicker label="The other" tickets={tickets.filter(t => keyOf(t) !== id)} pick={t => { setOther(keyOf(t)); setError(""); }} />}
            {contract && source.data && <div className="text-label text-text-secondary">
              {agreement === "agreed" ? "Agreed. This contract allows work to start." :
                (agreement === "pending" ? "Not agreed yet" : agreement === "revoked" ? "Agreement revoked" : "Agreement unavailable") +
                  ". " + current.issue.identifier + " needs agreement to start."}
              {producer && enabled(contract.workspace) && (agreement === "pending" || agreement === "revoked") &&
                <Button size="xs" variant="link" onClick={() => setAgree(true)}>Agree contract</Button>}
              {agree && producer && <SourceDialog view={producer} detail={source.data} mode="agree" close={() => setAgree(false)} />}
            </div>}
          </div>
        </>}
        {current && narrowable && <div className="space-y-2" data-relate-narrow="">
          <button type="button" className="focus-ring flex items-center gap-1.5 rounded-sm font-medium" aria-expanded={narrowOpen}
            onClick={() => setNarrowOpen(!narrowOpen)} data-relate-narrow-toggle="">
            {narrowOpen ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
            Narrow what it watches
            <span className="font-normal text-text-tertiary">{watches.length ? watches.join(", ") : "the whole source"}</span>
          </button>
          {narrowOpen && <WatchesEditor paths={watches} onChange={setWatches} suggestions={suggestions} ticket={current.issue.identifier} disabled={busy} />}
        </div>}
        {(error || failure) && <p className="text-label text-destructive" role="alert">{error || failure?.message}</p>}
      </div>
      <div className="border-t bg-surface-hover px-5 py-2 text-caption text-text-secondary" aria-live="polite">
        {current && (verifying ? checkpoint : selected) && <div className="mb-1 flex items-center gap-2 text-foreground">
          <span className={chip}>{verifying ? current.issue.identifier : selected!.issue.identifier}</span>
          <LineSample type={type} /><ArrowRight className="-ml-3 size-3" aria-hidden />
          <span className={chip}>{verifying ? checkpoint!.milestone + " · " + checkpoint!.position : current.issue.identifier}</span>
          {!verifying && <Button size="xs" variant="ghost" className="ml-auto" disabled={!canSwap || busy} onClick={swap}><ArrowLeftRight aria-hidden />Swap</Button>}
        </div>}
        <strong>{option.label}.</strong> {option.effect}
        {pair && (check.error || stale) ? <p role="alert" className="mt-1 text-destructive">
          {stale ? "The relation changed. Reopen Connections and try again." : describeRefusal(check.error).message}
        </p> : pair && existing ? <p className="mt-1">Already linked by {relationQuestions.find(q => q.type === existing)?.label}.</p> : null}
      </div>
      <div className="flex justify-end gap-2 border-t p-4">
        <Button variant="outline" disabled={busy} onClick={close}>Cancel</Button>
        <Button className="max-md:flex-1" disabled={!canSave} onClick={save}>{pair && existing && type !== existing ? "Change to " + option.label : "Relate"}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
