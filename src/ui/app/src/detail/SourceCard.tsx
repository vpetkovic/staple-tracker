import { Circle, CircleCheck, FileCode2, GitPullRequest, NotebookPen, Tags } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { repositoryName } from "../../../../core/repository-name.js";
import { detectSource, getSourceRepositories, saveSource } from "@/lib/api";
import { labEnabled } from "@/lib/labs";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import type { IssueDetail, ProducerView, SourceDefinition } from "@/lib/types";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { cn } from "@/lib/utils";
import { RelativeTime } from "./parts/RelativeTime";
import { personActor } from "./parts/person";

const kinds = {
  paths: { label: "Repo paths", icon: FileCode2, hint: "Only changes merged to the default branch under these paths count." },
  tags: { label: "Release tags", icon: Tags, hint: "Each new tag is a revision. Changes past the newest tag are a draft." },
  outcome: { label: "Ticket outcome", icon: GitPullRequest, hint: "Finishing this ticket and merging linked pull requests afterwards each add a revision." },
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
    <div className={cn("mt-4 min-w-0 space-y-2 text-label break-words", className)}>
      {contractHolds.map(hold => (
        <section key={hold.workspace + "/" + hold.producer} className="rounded-lg border bg-surface-hover p-3">
          <strong>{hold.state === "cancelled" ? "Its source’s ticket was cancelled" :
            hold.state === "revoked" ? "Its contract is no longer agreed" : "Contract pending"}</strong>
          <div className="text-text-secondary">{hold.reason}{detail.issue.checkoutAgent && " · " + detail.issue.checkoutAgent + " keeps the claim"}</div>
          {hold.workspace && <OpenTicket workspace={hold.workspace} identifier={hold.identifier} />}
        </section>
      ))}
      {show ? <Producer key={detail.issue.id} detail={detail} view={producer} /> : null}
    </div>
  );
}

function OpenTicket({ workspace, identifier }: { workspace: string; identifier: string }) {
  const session = useSession();
  return <Button size="xs" variant="link" className="px-0" onClick={() => session.open(workspace, identifier)}>Open {identifier}</Button>;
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
    <section data-source-card="" aria-label="Source" className="min-w-0 rounded-lg border bg-card">
      <div className="space-y-3 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Icon className="size-4 shrink-0 text-text-secondary" aria-hidden />
          <strong className="min-w-0 font-medium">{def?.name ?? "Source"}</strong>
          <span className="rounded-full bg-surface-hover px-2 py-0.5 text-caption">
            {{ agreed: "Agreed", pending: "Not agreed yet", cancelled: "Cancelled", revoked: "Revoked", conflict: "Sync conflict", unknown: "Unknown source", unknown_status: "Unknown ticket status" }[state]}
          </span>
          {!locked && <div className="ml-auto flex flex-wrap gap-1">
            {def && <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: "set", view })}>Update source</Button>}
            {state === "agreed"
              ? <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: "revoke", view })}>Revoke</Button>
              : <Button size="sm" onClick={() => setDialog({ mode: "agree", view })}>Agree contract</Button>}
          </div>}
        </div>
        {view.contested && <p>Resolve the source sync conflict before editing this agreement.</p>}
        {def && <div className="grid gap-2 text-caption text-text-secondary">
          {source?.agreement && <div>Agreed by {source.agreement.by} · <RelativeTime iso={source.agreement.at} inSentence /></div>}
          {source?.revocation && <div>Revoked by {source.revocation.by} · <RelativeTime iso={source.revocation.at} inSentence /> · {source.revocation.reason}</div>}
          <div>Tracks {kinds[def.kind].label}
            {"repository" in def && <span className="font-mono"> · {def.repository} · {def.kind === "paths" ? def.paths.join(", ") : [def.pattern, def.nextRelease].filter(Boolean).join(" · ")}</span>}
          </div>
        </div>}
        {state !== "agreed" && waits > 0 && <div>{waits === 1 ? "1 ticket waits" : waits + " tickets wait"} on this agreement.</div>}
      </div>
      <div className="border-t p-3">
        <strong className="font-medium">Used by {usedBy.length}</strong>
        {usedBy.map(item => (
          <button key={item.workspace + item.issueId} className="focus-ring flex min-h-9 w-full items-center gap-2 text-left hover:underline"
            onClick={() => session.open(item.workspace, item.identifier)}>
            {item.category === "done" ? <CircleCheck className="size-4 shrink-0" /> : <Circle className="size-4 shrink-0" />}
            <span className="font-mono text-caption">{item.identifier}</span>
            <span className="min-w-0 flex-1 truncate">{item.title}</span>
            <span className="max-w-24 truncate text-caption text-text-secondary">{item.workspace}</span>
            <span className="max-w-24 truncate text-caption">{item.claimedBy ?? item.status}</span>
          </button>
        ))}
      </div>
      {!locked && dialog && <SourceDialog {...dialog} detail={detail} close={() => setDialog(null)} />}
    </section>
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
  const [paths, setPaths] = useState(def && "paths" in def ? def.paths?.join("\n") ?? "" : "");
  const [branch, setBranch] = useState(def && "branch" in def ? def.branch ?? "" : "");
  const [prereleases, setPrereleases] = useState(def?.kind === "tags" && !!def.prereleases);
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

  // Normalize before composing a GET URL so credentials never enter a query string.
  const repo = repositoryName(repository);
  const query = new URLSearchParams({ ws: detail.workspace, ref: detail.issue.id, type: kind });
  if (remote && repo) {
    query.set("repo", repo);
    if (branch.trim()) query.set("branch", branch);
    for (const path of entries) query.append("path", path);
    if (kind === "tags") {
      query.set("tagPattern", pattern);
      query.set("prereleases", String(prereleases));
    }
  }
  const preview = enabled && !revoke && valid && (!remote || repo) ? query.toString() : "";
  const [detected, setDetected] = useState("");
  useEffect(() => {
    setDetected("");
    if (!preview) return;
    let active = true;
    const timer = setTimeout(() => {
      void detectSource(preview).then(result => {
        if (!active) return;
        if (result.state === "slow") return setDetected("Still reading the repository");
        setDetected([result.label, result.message, result.commit?.slice(0, 7), result.ref,
          result.draftCount && result.draftCount + " draft commits",
          result.lastFetchAt && "as of last fetch " + result.lastFetchAt, ...(result.warnings ?? [])].filter(Boolean).join(" · "));
      }, () => { if (active) setDetected("Revision unavailable"); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [preview]);

  if (!enabled) return null;

  async function save() {
    if (busy || !valid) return;
    setBusy(true);
    setError("");
    const git = { repository, ...(branch.trim() ? { branch } : {}), ...(entries.length ? { paths: entries } : {}) };
    const definition: SourceDefinition = kind === "paths" ? { kind, name, ...git, paths: entries }
      : kind === "tags" ? { kind, name, ...git, pattern, ...(prereleases ? { prereleases } : {}), ...(release.trim() ? { nextRelease: release } : {}) }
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
            {remote && <div className="grid gap-1.5">
              <Label htmlFor={list + "-branch"}>Branch</Label>
              <Input id={list + "-branch"} value={branch} placeholder="Default branch" onChange={event => setBranch(event.target.value)} />
            </div>}
            {remote && <div>
              <div className="grid gap-1.5">
                <Label htmlFor={list + "-paths"}>{kind === "tags" ? "Paths (optional)" : "Paths"}</Label>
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
            {kind === "tags" && <label className="flex items-center gap-2 text-label">
              <input type="checkbox" checked={prereleases} onChange={event => setPrereleases(event.target.checked)} />
              Include prereleases
            </label>}
            {kind === "paths" && def?.kind === "paths" && entries.join("\n") !== def.paths.join("\n") &&
              <p role="status">Changing paths counts revisions again. Revision numbers may change.</p>}
            {mode === "agree" && waiting.length > 0 && <div>{waiting.length === 1 ? "1 ticket waits" : waiting.length + " tickets wait"} on this agreement · {refs(waiting)}</div>}
            <div className="rounded-lg bg-surface-hover p-3 text-caption text-text-secondary">
              {preview && <p aria-live="polite">Detected now · {detected || "Reading…"}</p>}
              {mode === "agree" ? "Recorded as agreed by " + (personActor() ?? "ui") + " with the current time." : "Saving keeps the current agreement status."}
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
