import { FileCode2, GitPullRequest, Handshake, NotebookPen, Tags } from "lucide-react";
import { Rev, toneOfWords, VerdictDot } from "@/components/coordination/standing";
import { SeeWhatChanged } from "@/components/review/SeeWhatChanged";
import { FollowUpHint } from "@/components/coordination/follow-up";
import { StatusIcon } from "@/components/task-list";
import { statusCategory } from "@/lib/settings";
import { dayLabel } from "@/views/plan/plan-model";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { repositoryName } from "../../../../core/repository-name.js";
import { bumpSource, detectSource, getSourceRepositories, saveSource } from "@/lib/api";
import { labEnabled } from "@/lib/labs";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import type { IssueDetail, ProducerStandingView, ProducerView, SourceDefinition } from "@/lib/types";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { cn } from "@/lib/utils";
import { DetailCard, DetailNotice, SectionHeading } from "./parts/layout";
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
  const revokedNotice = detail.coordination?.notices?.some(notice => notice.kind === "agreement_revoked") ?? false;
  if (!show && !contractHolds.length) return null;
  return (
    <div className={cn("mt-4 flex min-w-0 flex-col gap-2 break-words", className)}>
      {/* A contract this ticket waits on: a notice in the slot, blocked once it cannot come.
          A revoked or cancelled agreement on a claimed ticket is a notice card already (CoordinationNotices). */}
      {contractHolds.filter(hold => !revokedNotice || (hold.state !== "revoked" && hold.state !== "cancelled")).map(hold => (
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

function Producer({ detail, view }: { detail: IssueDetail; view: ProducerStandingView }) {
  const session = useSession();
  const [dialog, setDialog] = useState<{ mode: Mode; view: ProducerView } | null>(null);
  const [raising, setRaising] = useState(false);
  const { source, usedBy, state } = view;
  const def = source?.definition;
  const Icon = def ? kinds[def.kind].icon : FileCode2;
  const locked = !labEnabled(session.labs, "coordination", detail.workspace) ||
    view.unsupported || view.contested || state === "cancelled" || state === "unknown_status";
  const waits = usedBy.filter(pending).length;
  const behind = view.behindCount ?? usedBy.filter(item => item.state === "behind").length;
  const current = view.currentCount ?? usedBy.filter(item => item.state === "current").length;
  const maybe = view.mayBeBehindCount ?? 0;
  const summary = [behind && `${behind} behind`, maybe && `${maybe} may be behind`, current && `${current} current`].filter(Boolean) as string[];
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
            {def?.kind === "manual" && state === "agreed" && <Button variant="ghost" size="sm" aria-pressed={raising} onClick={() => setRaising(!raising)} data-raise-revision="">Raise revision</Button>}
            {def && <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: "set", view })}>Update source</Button>}
            {state === "agreed"
              ? <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: "revoke", view })}>Revoke</Button>
              : <Button size="sm" onClick={() => setDialog({ mode: "agree", view })}>Agree contract</Button>}
          </div>}
        </div>
        {view.contested && <p className="m-0 text-label text-text-secondary">Resolve the source sync conflict before editing this agreement.</p>}
        {raising && def?.kind === "manual" && <RaiseRevision detail={detail} next={nextManual(view.revision)} close={() => setRaising(false)} />}
        {def && <dl className="m-0 grid gap-x-6 gap-y-2 text-caption sm:grid-cols-[auto_auto_minmax(0,1fr)]" data-source-facts="">
          {source?.agreement && <div className="min-w-0">
            <dt className="text-text-tertiary">Agreed</dt>{" "}
            <dd className="m-0 text-text-secondary">by {source.agreement.by} · <RelativeTime iso={source.agreement.at} inSentence /></dd>
          </div>}
          {source?.revocation && <div className="min-w-0">
            <dt className="text-text-tertiary">Revoked</dt>{" "}
            <dd className="m-0 text-text-secondary">by {source.revocation.by} · <RelativeTime iso={source.revocation.at} inSentence /> · {source.revocation.reason}</dd>
          </div>}
          {view.revision !== undefined && <div className="min-w-0" data-source-now="">
            <dt className="text-text-tertiary">Now</dt>{" "}
            <dd className="m-0 flex flex-wrap items-center gap-1.5 text-text-secondary">
              {view.revision ? <Rev pill={{ state: "current", text: view.revision }} /> : <span>{view.verdict?.detail ?? "no revision yet"}</span>}
              {view.commit ? <span className="font-mono">{view.commit.slice(0, 7)}</span> : null}
              {view.revisedAt ? <span>{revisedWord(def.kind)} {day(view.revisedAt)}</span> : null}
              {view.draft && view.draft.count > 0 ? <span className="flex items-center gap-1"><VerdictDot tone="hollow" />{view.draft.label}</span> : null}
              {view.lastFetchAt ? <span className="text-text-tertiary" title={view.lastFetchAt}>as of the last fetch, {day(view.lastFetchAt)}</span> : null}
            </dd>
          </div>}
          <div className="min-w-0">
            <dt className="text-text-tertiary">Tracks</dt>{" "}
            <dd className="m-0 text-text-secondary">{kinds[def.kind].label}
              {"repository" in def && <span className="block font-mono break-all">{def.repository}{def.kind === "paths" ? def.paths.map(path => <span key={path} className="block">{path}</span>) : <span className="block">{[def.pattern, def.nextRelease].filter(Boolean).join(" · ")}</span>}</span>}
            </dd>
          </div>
        </dl>}
        {state !== "agreed" && waits > 0 && <p className="m-0 text-label text-foreground">Not agreed yet. {waits === 1 ? "1 ticket waits" : waits + " tickets wait"} on this agreement.</p>}
      </div>
      <div className="border-t px-3.5 pt-2.5 pb-2" data-source-used-by="">
        <div className="flex items-baseline gap-2">
          <SectionHeading as="h4" count={usedBy.length} className="mb-1">Used by</SectionHeading>
          {summary.length ? <span className="text-caption text-text-secondary">
            {summary.map((part, index) => <span key={part} className={index === 0 && behind ? "text-[var(--plain-tight-fg)]" : undefined}>{index > 0 ? " · " : ""}{part}</span>)}
          </span> : null}
          {behind > 0 && view.revision && (def?.kind === "paths" || def?.kind === "tags") ? (
            <SeeWhatChanged
              className="ms-auto text-caption"
              target={{
                source: { ref: detail.issue.identifier, workspace: detail.workspace },
                to: view.revision,
                for: usedBy.filter(item => item.state === "behind").map(item => ({ ref: item.identifier, workspace: item.workspace })),
              }}
            >
              Review {view.revision}
            </SeeWhatChanged>
          ) : null}
        </div>
        {usedBy.map(item => (
          <button key={item.workspace + item.issueId} className="focus-ring flex min-h-9 w-full flex-wrap items-center gap-x-2 gap-y-0.5 py-1 text-left hover:underline" data-source-user={item.identifier} data-state={item.state ?? "current"}
            onClick={() => session.open(item.workspace, item.identifier)}>
            <StatusIcon status={item.status} category={statusCategory(item.status)} className="shrink-0" />
            <span className="font-mono text-caption">{item.identifier}</span>
            <span className="min-w-24 flex-1 basis-24 truncate">{item.title}</span>
            <span className="max-w-24 truncate text-caption text-text-secondary">{item.workspace}</span>
            {item.pill ? <Rev pill={item.pill} /> : null}
            {item.compatibility
              ? <span className="flex shrink-0 items-center gap-1 text-caption text-text-secondary"><VerdictDot tone={toneOfWords(item.compatibility)} />{item.compatibility.split(" · ")[0]}</span>
              : <span className="max-w-24 truncate text-caption">{item.claimedBy ?? item.status}</span>}
            <StandingHint item={item} revision={view.revision ?? null} />
          </button>
        ))}
      </div>
      {!locked && dialog && <SourceDialog {...dialog} detail={detail} close={() => setDialog(null)} />}
    </DetailCard>
  );
}

const day = (iso: string) => dayLabel(iso.slice(0, 10), false);

/** How a revision arrived, by kind: `merged Dec 8`, `tagged Dec 8`, `raised Dec 8`. */
function revisedWord(kind: SourceDefinition["kind"]): string {
  return kind === "tags" ? "tagged" : kind === "manual" ? "raised" : "merged";
}

/** The revision a manual raise makes: r1 after none, r3 after r2. */
export function nextManual(revision: string | null | undefined): string {
  const n = revision ? Number(/^r(\d+)$/.exec(revision)?.[1] ?? 0) : 0;
  return `r${n + 1}`;
}

/**
 * Raise revision, on a manual source: a short note and it becomes the next revision. Every ticket
 * that uses it at an older one is then behind it, and asked to check again.
 */
function RaiseRevision({ detail, next, close }: { detail: IssueDetail; next: string; close: () => void }) {
  const session = useSession();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !note.trim()) return;
    setBusy(true);
    setError("");
    try {
      await bumpSource({ ws: detail.workspace, ref: detail.issue.id, message: note.trim(), actor: personActor() });
      session.refresh();
      close();
    } catch (failure) {
      setError(describeRefusal(failure).message);
      setBusy(false);
    }
  }
  return (
    <form className="flex flex-col gap-2 rounded-md border bg-surface-sunken p-2.5" onSubmit={save} data-raise-revision-form=""
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); close(); } }}>
      <Label htmlFor={detail.issue.id + "-raise"} className="text-label">Raise to {next}</Label>
      <Input id={detail.issue.id + "-raise"} autoFocus value={note} onChange={event => setNote(event.target.value)} placeholder="What changed" className="h-8 min-h-0 text-base md:text-body" />
      {error && <p role="alert" className="m-0 text-caption text-destructive">{error}</p>}
      <div className="flex gap-1.5">
        <Button type="submit" size="sm" disabled={busy || !note.trim()}>Raise to {next}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={close} disabled={busy}>Cancel</Button>
      </div>
    </form>
  );
}

/**
 * The Details tab of a source (§4.6 C): its revisions, newest first. The pill, the commit, the
 * day, how it arrived, and its note.
 */
export function SourceRevisions({ detail }: { detail: IssueDetail }) {
  const history = detail.producer?.history ?? [];
  // Only a source in a repository has files to compare.
  const kind = detail.producer?.source?.definition.kind;
  const comparable = kind === "paths" || kind === "tags";
  if (!history.length) return null;
  return (
    <section aria-label="Revisions" className="mt-8" data-source-revisions="">
      <h3 className="m-0 mb-2 flex items-baseline gap-1.5 text-label font-semibold">Revisions <span className="font-normal text-text-tertiary tabular-nums">{history.length}</span></h3>
      <ul className="m-0 list-none divide-y overflow-hidden rounded-lg border p-0">
        {history.map((entry, index) => (
          <li key={entry.label + index} className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5 text-label" data-source-revision={entry.label}>
            <Rev pill={{ state: "current", text: entry.label }} />
            {entry.commit ? <span className="font-mono text-caption text-text-tertiary">{entry.commit.slice(0, 7)}</span> : null}
            {entry.at ? <span className="text-text-secondary">{day(entry.at)}</span> : null}
            <span className="text-text-secondary">{entry.prNumber ? `merged in #${entry.prNumber}` : entry.message ?? (index === history.length - 1 ? "first revision" : "")}</span>
            {entry.actor ? <span className="ms-auto text-caption text-text-tertiary">{entry.actor}</span> : null}
            {comparable && index < history.length - 1 ? (
              <SeeWhatChanged
                className={cn("text-caption", !entry.actor && "ms-auto")}
                target={{ source: { ref: detail.issue.identifier, workspace: detail.workspace }, to: entry.label }}
              />
            ) : null}
          </li>
        ))}
      </ul>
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

/** What a Used by row adds after its verdict: its follow-up, or how the move narrowed to it. */
function StandingHint({ item, revision }: { item: ProducerStandingView["usedBy"][number]; revision: string | null }) {
  if (item.followUpRef || item.verifiedVia) {
    return <FollowUpHint followUpRef={item.followUpRef} verifiedVia={item.verifiedVia} revision={revision} workspace={item.workspace} className="basis-full pl-5" />;
  }
  if (item.narrowed && item.state === "behind" && !item.narrowed.spared) {
    return <span className="basis-full pl-5 text-caption text-text-tertiary" data-source-user-narrowed="">{item.narrowed.matched} of {item.narrowed.total} changed files match</span>;
  }
  return null;
}
