import { FileUp } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { pageNameError, suggestedPageName } from "../../../../../core/page-name";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { useBackToClose } from "@/lib/back-to-close";
import { goPage, visitPages } from "@/lib/pages-place";
import { currentWorkspace, useSession } from "@/lib/session";
import { postPage, usePagesRead, type AuthHandler, type PageDetail, type PageIndex } from "./data";
import { LocalOnly } from "./LocalOnly";
import type { PageDialog, PageSource } from "./dialog";
import "./pages.css";

type Existing = Exclude<PageDialog, { kind: "new" }>;
type Close = { close: () => void };

export function PageDialogContent({ dialog, close }: Close & { dialog: PageDialog }) {
  switch (dialog.kind) {
    case "new": return <PageForm close={close} initialFile={dialog.initialFile} source={dialog.source}
      onPromoted={open => goPage({ open })} />;
    case "details": return <PageForm close={close} existing={dialog} />;
    case "link": return <LinkForm close={close} {...dialog} />;
    default: return <ReasonForm close={close} request={dialog} />;
  }
}

export function PageModal({ title, says, close, children }: Close & { title: string; says: string; children: ReactNode }) {
  useBackToClose(true, close);
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[520px]" data-touch-reach="" data-page-dialog="">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{says}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function Form({ title, says, close, children, action, disabled, submit }: Close & {
  title: string; says: string; children: ReactNode; action: string; disabled: boolean; submit: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const session = useSession();
  async function save() {
    if (busy || stale || disabled) return;
    setBusy(true);
    try {
      await submit();
      close();
      void session.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === "revision_conflict") {
        setStale(true);
        void session.refresh();
      }
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  return (
    <PageModal title={title} says={says} close={() => { if (!busy) close(); }}>
      <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <fieldset className="grid min-w-0 gap-4" disabled={busy} onChange={() => { if (!stale) setError(""); }}>
          {children}
          {error ? <p role="alert" className="text-label text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>Cancel</Button>
            <Button type="submit" variant={action === "Retract" ? "destructive" : "default"} disabled={disabled || stale}>{action}</Button>
          </div>
        </fieldset>
      </form>
    </PageModal>
  );
}

const SELECT = "h-9 min-h-0 w-full rounded-md border border-input bg-field px-2.5 text-base focus-ring md:text-body";

export function PageForm({ close, existing, source, initialFile, onPromoted }: Close & {
  initialFile?: File;
  onPromoted?: (target: { ws: string; name: string }) => void;
  existing?: Existing;
  source?: PageSource;
}) {
  const session = useSession();
  const page = existing?.page;
  const initial = source?.ws ?? existing?.ws ?? currentWorkspace(session)?.slug ?? (session.workspaces.length === 1 ? session.workspaces[0]?.slug : "");
  const [ws, setWs] = useState(initial ?? "");
  const [title, setTitle] = useState(source?.title ?? page?.title ?? "");
  const [name, setName] = useState<string>();
  const [project, setProject] = useState(source?.projectId ?? page?.projectId ?? "");
  const initialTags = page?.tags.join(", ") ?? "";
  const [tags, setTags] = useState(initialTags);
  const [file, setFile] = useState<{ name: string; body: string }>();
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const projects = session.projects.data?.filter(p => p.workspace === ws) ?? [];
  const index = usePagesRead<PageIndex>("", { ws }, () => {}, !!page || !ws).data;
  const slug = page?.name ?? name ?? suggestedPageName(title);
  const taken = !page && index && [...index.pages, ...index.archived, ...index.retracted].find(p => p.name === slug);
  const error = taken ? `${ws} already has a page called ${slug} (${taken.state}).`
    : page || (!title && name === undefined) ? null : pageNameError(slug, session.workspaces.find(w => w.slug === ws)?.prefix ?? "");

  function removeFile() {
    setFile(undefined);
    setFileError("");
  }
  async function pick(chosen?: File) {
    if (!chosen || reading) return;
    if (picker.current) picker.current.value = "";
    removeFile();
    setReading(true);
    try {
      if (!/\.(md|markdown)$/i.test(chosen.name)) throw new Error("Choose a Markdown file (.md or .markdown).");
      const body = await chosen.text();
      setFile({ name: chosen.name, body });
      setTitle(/^#[ \t]+(.+)$/m.exec(body)?.[1]?.trim() || chosen.name.replace(/\.[^.]+$/, ""));
      setName(undefined);
    } catch (e) {
      setFileError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  }
  // A file selected on first visit goes through the same validation as a drop in this dialog.
  useEffect(() => {
    if (initialFile) void pick(initialFile);
  }, [initialFile]);
  // Compare against the dialog's snapshot, not the latest poll. Other writers
  // may have updated fields the person never touched.
  const tagList = tags.split(",").map(tag => tag.trim()).filter(Boolean);
  const tagsChanged = tags !== initialTags && tagList.join(", ") !== initialTags;
  const details = {
    ...(!page || title.trim() !== page.title ? { title: title.trim() } : {}),
    ...(!page || (project || null) !== page.projectId ? { projectId: project || null } : {}),
    ...(!page || tagsChanged ? { tags: tagList } : {}),
  };
  async function submit() {
    const target = { name: slug, ws };
    if (source) {
      await postPage("promote", { ...target, ...details, ref: source.ref, key: source.key });
      onPromoted?.(target);
      return;
    }
    if (page) {
      await postPage("details", { ...target, ...details });
      return;
    }
    await postPage("", { ...target, ...details, body: file?.body ?? `# ${title.trim()}\n\n` });
    visitPages(session, { open: target, mode: file ? "read" : "edit" });
  }

  return (
    <Form title={source ? "Promote to page" : page ? "Page details" : "New page"} close={close} submit={submit}
      says={source ? "Copy this document into a linked page. The original and its history stay here." : page ? "The name stays the same so references keep working." : "For what stays true after the ticket is done. Findings and plans of one ticket belong on that ticket."}
      action={source ? "Promote" : page ? "Save" : file ? "Create page" : "Create and write"} disabled={!ws || !title.trim() || !!error || reading || !Object.keys(details).length}>
      {index?.synced ? <LocalOnly /> : null}
      {!initial ? (
        <div className="grid gap-1.5">
          <Label htmlFor="page-workspace">Workspace</Label>
          <select id="page-workspace" className={SELECT} value={ws} onChange={e => { setWs(e.target.value); setProject(""); }}>
            <option value="" disabled>Choose where it belongs</option>
            {session.workspaces.map(w => <option key={w.slug}>{w.slug}</option>)}
          </select>
        </div>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor="page-title">Title</Label>
        <Input id="page-title" autoFocus value={title} onChange={e => { setFileError(""); setTitle(e.target.value); }} placeholder="Pricing model" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="page-name">Name</Label>
        <Input id="page-name" readOnly={!!page} value={slug} onChange={e => { setFileError(""); setName(e.target.value); }} placeholder="pricing-model"
          aria-invalid={!!error} aria-describedby="page-name-hint" className="font-mono md:text-[12.5px]" />
        <p id="page-name-hint" role={error ? "alert" : undefined} className={error ? "text-label text-destructive" : "text-label text-text-secondary"}>
          {error ?? "How you and agents ask for it. It cannot change later."}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="page-project">Project</Label>
          <select id="page-project" className={SELECT} value={project} onChange={e => { setFileError(""); setProject(e.target.value); }}>
            <option value="">No project</option>
            {projects.map(({ project: p }) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="page-tags">Tags</Label>
          <Input id="page-tags" value={tags} onChange={e => { setFileError(""); setTags(e.target.value); }} placeholder="decision, pricing" />
        </div>
      </div>
      {!page && !source ? (
        <div>
          <input ref={picker} type="file" accept=".md,.markdown,text/markdown" hidden onChange={e => void pick(e.target.files?.[0])} />
          <button type="button" onClick={() => picker.current?.click()} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void pick(e.dataTransfer.files[0]); }}
            className="flex w-full items-center gap-2.5 rounded-lg border border-dashed border-input px-3 py-2.5 text-left text-body text-text-secondary hover:bg-surface-hover focus-ring">
            <FileUp aria-hidden className="size-4 shrink-0" />
            {file ? <span className="truncate">{file.name} · {file.body.split("\n").length} lines</span> : "Start from a Markdown file (optional)"}
          </button>
          {file ? <Button type="button" variant="ghost" size="sm" onClick={removeFile}>Remove file</Button> : null}
          {fileError ? <p role="alert" className="text-label text-destructive">{fileError}</p> : null}
        </div>
      ) : null}
    </Form>
  );
}

export function LinkPageForm({ ws, issue, linked, onAuthError, close }: Close & {
  ws: string; issue: string; linked: string[]; onAuthError: AuthHandler;
}) {
  const [name, setName] = useState("");
  const [mode, setMode] = useState("live");
  const [revision, setRevision] = useState("");
  const index = usePagesRead<PageIndex>("", { ws }, onAuthError);
  const available = index.data?.pages.filter(p => !linked.includes(p.name));
  const pinned = mode === "pinned";
  const history = usePagesRead<PageDetail>("get", { ws, name }, onAuthError, !name || !pinned);
  const revisions = history.data?.revisions.filter(r => !r.retracted);
  const pin = revision || revisions?.[0]?.revisionId;
  const error = index.error ?? (pinned ? history.error : undefined);
  return (
    <Form title="Link a page" says="Live links follow the latest revision. A pin keeps the revision you choose."
      action="Link" close={close} disabled={!available?.some(p => p.name === name) || (pinned && !revisions?.some(r => r.revisionId === pin))}
      submit={async () => {
        await postPage("link", { ws, ref: issue, name, mode, revision: pinned ? pin : undefined });
      }}>
      <label className="grid gap-1.5 text-label">Page
        <select className={SELECT} value={name} onChange={e => { setName(e.target.value); setRevision(""); }}>
          <option value="" disabled>{available?.length === 0 ? "No more pages to link" : "Choose a page"}</option>
          {available?.map(page => <option key={page.name} value={page.name}>{page.title} · {page.name}</option>)}
        </select>
      </label>
      <label className="grid gap-1.5 text-label">Link kind
        <select className={SELECT} value={mode} onChange={e => setMode(e.target.value)}>
          <option value="live">Live</option>
          <option value="pinned">Pinned</option>
        </select>
      </label>
      {pinned && name ? <label className="grid gap-1.5 text-label">Revision
        <select className={SELECT} value={pin ?? ""} onChange={e => setRevision(e.target.value)}>
          {revisions?.map(r => <option key={r.revisionId} value={r.revisionId}>r{r.revision}</option>)}
        </select>
      </label> : null}
      {error && <p role="alert" className="text-label text-destructive">{error.message}</p>}
    </Form>
  );
}

function LinkForm({ ws, page, close }: Close & { ws: string; page: PageDetail }) {
  const { issues } = useSession();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState("");
  const [pin, setPin] = useState(false);
  const linked = new Set(page.links.map(link => link.identifier));
  const words = query.toLowerCase().split(/\s+/);
  const options = issues.data?.filter(({ workspace, issue }) => workspace === ws && !linked.has(issue.identifier)
    && words.every(word => `${issue.title} ${issue.identifier}`.toLowerCase().includes(word)));
  async function submit() {
    await postPage("link", { ws, name: page.name, ref: chosen, mode: pin ? "pinned" : "live", revision: pin ? page.headRevisionId : undefined });
  }
  return (
    <Form title={`Link ${page.title} to work`} says="Its agents are told the page exists, its revision and its size. They read it when they need it."
      close={close} action="Link" disabled={!options?.some(row => row.issue.identifier === chosen)} submit={submit}>
      <Input autoFocus value={query} onChange={e => { setQuery(e.target.value); setChosen(""); }} placeholder="Find a task, feature or milestone" aria-label="Find work" />
      <div className="h-[212px] overflow-y-auto rounded-lg border p-1">
        {!options?.length ? <p className="px-2 py-3 text-body text-text-secondary">{issues.error?.message ?? (query ? "Nothing matches." : "No work to link.")}</p> : null}
        {options?.map(({ issue }) => (
          <button key={issue.id} type="button" onClick={() => setChosen(issue.identifier)} aria-pressed={chosen === issue.identifier}
            className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-body focus-ring-inset hover:bg-surface-hover aria-pressed:bg-surface-selected">
            <span className="flex-1 truncate">{issue.title}</span><span className="text-label text-text-tertiary">{issue.identifier}</span>
          </button>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {[false, true].map(value => (
          <label key={String(value)} className="flex items-start gap-2 rounded-lg border px-3 py-2 text-body has-checked:border-foreground">
            <input type="radio" name="mode" checked={pin === value} onChange={() => setPin(value)} className="mt-1" />
            <span>{value ? `Pinned to revision ${page.currentRevision}` : "Live"}
              <span className="block text-label text-text-secondary">{value ? "Keeps this revision as the page moves on." : "Always sees the latest revision."}</span>
            </span>
          </label>
        ))}
      </div>
    </Form>
  );
}

function ReasonForm({ close, request }: Close & { request: Existing }) {
  const [reason, setReason] = useState("");
  const { page, ws, kind } = request;
  const revision = kind === "revert" ? request.revision : undefined;
  const copy = kind === "retract"
    ? { title: `Retract ${page.title}?`, says: "Agents and search stop reading it. Linked records show why. The history keeps it and only a person can restore it. If it is out of date but was right, archive it instead.", button: "Retract", placeholder: "Why it is wrong" }
    : kind === "restore"
      ? { title: `Restore ${page.title}?`, says: "The last standing text comes back as a new revision.", button: "Restore", placeholder: "Why it was right after all" }
      : { title: `Go back to revision ${revision}?`, says: `Its text becomes revision ${page.currentRevision + 1} of ${page.title}. The revisions since then stay in the history.`, button: "Revert", placeholder: "What is wrong with the current text" };
  async function submit() {
    const result = await postPage<{ revision: number }>(kind, { ws, name: page.name, reason: reason.trim(),
      revision: page.revisions.find(r => r.revision === revision)?.revisionId, baseRevision: page.headRevisionId });
    goPage(kind === "revert" ? { mode: "history", from: result.revision - 1, to: result.revision } : { mode: "read", rev: undefined });
  }
  return (
    <Form title={copy.title} says={copy.says} action={copy.button} close={close} submit={submit} disabled={kind !== "restore" && !reason.trim()}>
      <div className="grid gap-1.5">
        <Label htmlFor="page-reason">{kind === "restore" ? "Reason (optional)" : "Reason"}</Label>
        <Textarea id="page-reason" autoFocus value={reason} onChange={e => setReason(e.target.value)} placeholder={copy.placeholder} />
      </div>
    </Form>
  );
}
