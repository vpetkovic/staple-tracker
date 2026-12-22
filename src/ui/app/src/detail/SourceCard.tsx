import { Circle, CircleCheck, FileCode2, GitPullRequest, Handshake, NotebookPen, Tags } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { getSourceRepositories, saveSource } from "@/lib/api";
import { labEnabled } from "@/lib/labs";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import type { IssueDetail, ProducerView, SourceDefinition } from "@/lib/types";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { cn } from "@/lib/utils";
import { DetailCard, DetailNotice, DetailRow, DetailRows, SectionHeading } from "./parts/layout";
import { RelativeTime } from "./parts/RelativeTime";
import { personActor } from "./parts/person";

const kinds = {
  paths: { label: "Repo paths", icon: FileCode2, hint: "Only changes merged to the default branch under these paths count." },
  tags: { label: "Release tags", icon: Tags, hint: "Each new tag is a revision. Changes past the newest tag are a draft." },
  outcome: { label: "Ticket outcome", icon: GitPullRequest, hint: "The revision is this ticket’s merged pull request." },
  manual: { label: "Manual", icon: NotebookPen, hint: "You raise the revision by hand with a note." },
};
type Mode = "agree" | "set" | "revoke";
type Props = { detail: IssueDetail; view: ProducerView };
const pending = (item: ProducerView["usedBy"][number]) =>
  !item.claimedBy && ["ready", "unstarted", "blocked", "gated"].includes(item.category);
const refs = (rows: ProducerView["usedBy"]) => rows.map(item => item.identifier).join(", ");

function hasCard(view: ProducerView) {
  return !!view.source || view.usedBy.length > 0 || view.unsupported || view.contested;
}

/** Connections lets a producer agree before this computer knows of any consumers. */
export function AgreeContract({ detail }: { detail: IssueDetail }) {
  const session = useSession();
  const unified = useUnifiedWorkflow();
  const [opened, setOpened] = useState<ProducerView | null>(null);
  const view = detail.producer;
  if (!unified || !labEnabled(session.labs, "coordination", detail.workspace) ||
      !view || view.state !== "pending" || hasCard(view)) return null;
  return <>
    <Button variant="outline" size="sm" onClick={() => setOpened(view)}>Agree contract</Button>
    {opened && <SourceDialog detail={detail} view={opened} mode="agree" close={() => setOpened(null)} />}
  </>;
}

export function SourceCard({ detail, className }: { detail: IssueDetail; className?: string }) {
  const unified = useUnifiedWorkflow();
  const { producer, contractHolds = [] } = detail;
  if (!unified) return null;
  const show = producer && hasCard(producer);
  if (!show && !contractHolds.length) return null;
  return (
    <div className={cn("mt-4 flex min-w-0 flex-col gap-2 break-words", className)}>
      {/* A contract this ticket waits on: a notice in the slot, blocked once it cannot come. */}
      {contractHolds.map(hold => (
        <DetailNotice
          key={hold.workspace + "/" + hold.producer}
          tone={hold.state === "pending" ? "neutral" : "blocked"}
          icon={<Handshake />}
          data-contract-hold={hold.state}
          title={hold.state === "cancelled" ? "Its source’s ticket was cancelled." :
            hold.state === "revoked" ? "Its contract is no longer agreed." : "Contract pending."}
          detail={<>{hold.reason}{detail.issue.checkoutAgent && " · " + detail.issue.checkoutAgent + " keeps the claim"}</>}
          actions={hold.workspace ? <OpenTicket workspace={hold.workspace} identifier={hold.identifier} /> : null}
        />
      ))}
      {show ? <Producer key={detail.issue.id} detail={detail} view={producer} /> : null}
    </div>
  );
}

function OpenTicket({ workspace, identifier }: { workspace: string; identifier: string }) {
  const session = useSession();
  return <Button size="sm" variant="ghost" onClick={() => session.open(workspace, identifier)}>Open {identifier}</Button>;
}

function Producer({ detail, view }: Props) {
  const session = useSession();
  const [dialog, setDialog] = useState<{ mode: Mode; view: ProducerView } | null>(null);
  const { source, usedBy, state } = view;
  const def = source?.definition;
  const Icon = def ? kinds[def.kind].icon : FileCode2;
  const locked = !labEnabled(session.labs, "coordination", detail.workspace) ||
    view.unsupported || view.contested || state === "cancelled" || state === "unknown_status";
  const waits = usedBy.filter(pending).length;
  return (
    <DetailCard padded={false} data-source-card="" aria-label="Source" role="region" className="text-body">
      <div className="flex flex-col gap-2 px-3.5 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Icon className="size-4 shrink-0 text-text-secondary" aria-hidden />
          <strong className="min-w-0 font-semibold text-foreground">{def?.name ?? "Source"}</strong>
          <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-caption text-text-secondary">
            {{ agreed: "Agreed", pending: "Not agreed yet", cancelled: "Cancelled", revoked: "Revoked", conflict: "Sync conflict", unknown: "Unknown source", unknown_status: "Unknown ticket status" }[state]}
          </span>
          {!locked && <div className="ml-auto flex flex-wrap gap-1">
            {def && <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: "set", view })}>Update source</Button>}
            {state === "agreed"
              ? <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: "revoke", view })}>Revoke</Button>
              : <Button size="sm" onClick={() => setDialog({ mode: "agree", view })}>Agree contract</Button>}
          </div>}
        </div>
        {view.contested && <p className="m-0 text-label text-text-secondary">Resolve the source sync conflict before editing this agreement.</p>}
        {def && <div className="grid gap-0.5 text-label text-text-secondary">
          {source?.agreement && <div>Agreed by {source.agreement.by} · <RelativeTime iso={source.agreement.at} inSentence /></div>}
          {source?.revocation && <div>Revoked by {source.revocation.by} · <RelativeTime iso={source.revocation.at} inSentence /> · {source.revocation.reason}</div>}
          <div>Tracks {kinds[def.kind].label}
            {"repository" in def && <span className="font-mono"> · {def.repository} · {def.kind === "paths" ? def.paths.join(", ") : [def.pattern, def.nextRelease].filter(Boolean).join(" · ")}</span>}
          </div>
        </div>}
        {state !== "agreed" && waits > 0 && <p className="m-0 text-label text-foreground">{waits === 1 ? "1 ticket waits" : waits + " tickets wait"} on this agreement.</p>}
      </div>
      <div className="border-t px-3.5 pt-2.5 pb-2">
        <SectionHeading as="h4" count={usedBy.length} className="mb-1">Used by</SectionHeading>
        <DetailRows>
          {usedBy.map(item => (
            <DetailRow
              key={item.workspace + item.issueId}
              lead={item.category === "done" ? <CircleCheck className="size-4 text-[var(--status-task-icon-done)]" /> : <Circle className="size-4" />}
              title={item.title}
              meta={<span className="inline-block max-w-32 truncate align-bottom">{item.claimedBy ?? item.status} · {item.workspace}</span>}
              reference={item.identifier}
              onClick={() => session.open(item.workspace, item.identifier)}
            />
          ))}
        </DetailRows>
      </div>
      {!locked && dialog && <SourceDialog {...dialog} detail={detail} close={() => setDialog(null)} />}
    </DetailCard>
  );
}

export function SourceDialog({ detail, view, mode, close }: Props & { mode: Mode; close: () => void }) {
  const session = useSession();
  const enabled = useUnifiedWorkflow() && labEnabled(session.labs, "coordination", detail.workspace);
  const list = useId();
  const def = view.source?.definition;
  const [name, setName] = useState(def?.name ?? detail.issue.title);
  const [kind, setKind] = useState<SourceDefinition["kind"]>(def?.kind ?? "paths");
  const [repository, setRepository] = useState(def && "repository" in def ? def.repository : "");
  const [repositories, setRepositories] = useState<string[]>([]);
  const [paths, setPaths] = useState(def?.kind === "paths" ? def.paths.join("\n") : "");
  const [pattern, setPattern] = useState(def?.kind === "tags" ? def.pattern : "v*");
  const [release, setRelease] = useState(def?.kind === "tags" ? def.nextRelease ?? "" : "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revoke = mode === "revoke";
  const waiting = view.usedBy.filter(pending);
  const claimed = view.usedBy.filter(item => item.claimedBy);
  const released = view.usedBy.filter(item => !item.claimedBy && !pending(item) && !["done", "cancelled"].includes(item.category));
  const remote = kind === "paths" || kind === "tags";
  const entries = paths.split("\n").map(line => line.trim()).filter(Boolean);
  const valid = revoke ? !!reason.trim() : !!name.trim() &&
    (!remote || (!!repository.trim() && (kind === "paths" ? entries.length > 0 : !!pattern.trim())));
  useEffect(() => {
    if (!enabled) close();
  }, [enabled, close]);
  useEffect(() => {
    if (enabled && !revoke && remote) void getSourceRepositories(detail.workspace).then(setRepositories, () => setRepositories([]));
  }, [enabled, detail.workspace, remote, revoke]);

  if (!enabled) return null;

  async function save() {
    if (busy || !valid) return;
    setBusy(true);
    setError("");
    const definition: SourceDefinition = kind === "paths" ? { kind, name, repository, paths: entries }
      : kind === "tags" ? { kind, name, repository, pattern, ...(release.trim() ? { nextRelease: release } : {}) }
      : { kind, name };
    try {
      await saveSource({ ws: detail.workspace, ref: detail.issue.id, actor: personActor(),
        edit: { action: mode, expected: view.version, ...(revoke ? { reason } : { definition }) } });
      session.refresh();
      close();
    } catch (failure) {
      setError(describeRefusal(failure).message);
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent data-source-dialog="" className={cn("max-h-[85dvh] overflow-y-auto break-words", revoke ? "sm:max-w-[440px]" : "sm:max-w-[560px]")}>
        <DialogHeader>
          <DialogTitle>{revoke ? "Revoke the agreement on " + name + "?" : mode === "set" ? "Update source" : "Agree contract"}</DialogTitle>
          <DialogDescription>{view.identifier} · {detail.issue.title}</DialogDescription>
        </DialogHeader>
        <form className="grid min-w-0 gap-4 text-label" onSubmit={event => { event.preventDefault(); void save(); }}>
          {revoke ? <>
            {claimed.length > 0 && <p>{claimed.length === 1 ? "1 ticket keeps its claim" : claimed.length + " tickets keep their claims"} · {refs(claimed)}</p>}
            {waiting.length > 0 && <p>{waiting.length === 1 ? "1 ticket waits again" : waiting.length + " tickets wait again"} · {refs(waiting)}</p>}
            {released.length > 0 && <p>Work can finish, but needs agreement to start again · {refs(released)}</p>}
            <div className="grid gap-1.5">
              <Label htmlFor={list + "-reason"}>Reason</Label>
              <Textarea id={list + "-reason"} required value={reason} onChange={event => setReason(event.target.value)} />
            </div>
          </> : <>
            <div className="grid gap-1.5">
              <Label htmlFor={list + "-name"}>Source name</Label>
              <Input id={list + "-name"} value={name} onChange={event => setName(event.target.value)} />
            </div>
            <fieldset className="min-w-0 space-y-2">
              <legend className="text-label font-medium">Where revisions come from</legend>
              <div className={cn(SEGMENT_TRACK, "grid h-auto grid-cols-2 sm:grid-cols-4")}>
                {(Object.keys(kinds) as SourceDefinition["kind"][]).map(key => {
                  const Icon = kinds[key].icon;
                  return <button type="button" key={key} aria-pressed={key === kind} onClick={() => setKind(key)}
                    className={cn(SEGMENT, kind === key ? SEGMENT_PRESSED : SEGMENT_IDLE, "flex-1 px-1 max-sm:h-auto max-sm:min-h-11 max-sm:before:inset-y-0 sm:h-7")}>
                    <Icon aria-hidden className="size-3.5 shrink-0" />{kinds[key].label}
                  </button>;
                })}
              </div>
              <p className="text-caption text-text-secondary">{kinds[kind].hint}</p>
            </fieldset>
            {remote && <div className="grid gap-1.5">
              <Label htmlFor={list + "-repository"}>Repository</Label>
              <Input id={list + "-repository"} list={list} value={repository} placeholder="github.com/team/project" onChange={event => setRepository(event.target.value)} />
              <datalist id={list}>{repositories.map(repo => <option key={repo} value={repo} />)}</datalist>
            </div>}
            {kind === "paths" && <div>
              <div className="grid gap-1.5">
                <Label htmlFor={list + "-paths"}>Paths</Label>
                <Textarea id={list + "-paths"} value={paths} className="font-mono" placeholder="One path or pattern per line" onChange={event => setPaths(event.target.value)} />
              </div>
              <div className="mt-1 flex flex-wrap gap-1">{entries.map((path, i) => <code className="max-w-full rounded bg-surface-hover px-1.5 text-caption" key={i}>{path}</code>)}</div>
            </div>}
            {kind === "tags" && <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor={list + "-pattern"}>Tag pattern</Label>
                <Input id={list + "-pattern"} className="font-mono" value={pattern} onChange={event => setPattern(event.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={list + "-release"}>Next release</Label>
                <Input id={list + "-release"} className="font-mono" placeholder="Optional" value={release} onChange={event => setRelease(event.target.value)} />
              </div>
            </div>}
            {mode === "agree" && waiting.length > 0 && <div>{waiting.length === 1 ? "1 ticket waits" : waiting.length + " tickets wait"} on this agreement · {refs(waiting)}</div>}
            <div className="rounded-lg bg-surface-hover p-3 text-caption text-text-secondary">
              {mode === "agree" ? "Recorded as agreed by " + (personActor() ?? "ui") + " with the current time." : "Saving keeps the current agreement status."} No revision is recorded yet.
            </div>
          </>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
            <Button type="submit" variant={revoke ? "destructive" : "default"} disabled={!valid || busy}>
              {revoke ? "Revoke" : mode === "agree" ? "Agree" : "Save source"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
