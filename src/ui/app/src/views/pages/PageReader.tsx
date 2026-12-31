import { Archive, ArrowLeft, FileX2, History, Lightbulb, PencilLine, Plus, Unlink, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import { ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { DetailNotice, PersonChip, RelativeTime } from "@/detail/parts";
import { CopyButton, Segmented } from "@/detail/tabs/DocumentsTab";
import { personKind } from "@/detail/tabs/document-names";
import { Dot } from "@/detail/tabs/Dot";
import { Markdown } from "@/lib/markdown";
import { goPage, returnToRecord, usePagesPlace, type PageOrigin, type PageRef } from "@/lib/pages-place";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { useSession } from "@/lib/session";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { postPage, readingText, usePagesRead, type AuthHandler, type PageDetail } from "./data";
import { openPageDialog } from "./dialog";
import { LocalOnly } from "./LocalOnly";
import { PageEditor } from "./PageEditor";
import { PageMenu } from "./PageMenu";
import { PageHistory } from "./PageHistory";
import "@/detail/tabs/tabs.css";
import "@/detail/tabs/documents-plan.css";
import "@/detail/detail.css";

const BEHIND = "text-[var(--plain-tight-fg)]";

export function PageReader({ target, onAuthError }: { target: PageRef; onAuthError: AuthHandler }) {
  const { rev, mode } = usePagesPlace();
  const { workspaces } = useSession();
  const unavailable = !!target.ws && !workspaces.some(w => w.slug === target.ws);
  const read = usePagesRead<PageDetail>("get", { ...target, rev, reader: 1 }, onAuthError, unavailable);
  const editing = mode === "edit" && read.data;
  const missing = unavailable || (read.error instanceof ApiError && read.error.code === "not_found" && !rev);
  if (missing && !editing) {
    return (
      <div className="empty-host h-full overflow-y-auto">
        <EmptyState kind="missing" title="Page not found" action={<EmptyStateAction onClick={() => goPage({ open: undefined })}>Back to Pages</EmptyStateAction>}>
          It may belong to a workspace that is not on this computer.
        </EmptyState>
      </div>
    );
  }
  if (read.error && !editing) return <ErrorState error={read.error} />;
  if (!read.data) return <LoadingState />;
  return <Reader page={read.data} ws={target.ws} onAuthError={onAuthError} />;
}

export function Reader({ page, ws, onAuthError }: { page: PageDetail; ws: string; onAuthError: AuthHandler }) {
  const place = usePagesPlace();
  const mode = place.mode ?? "read";
  const { links } = page;
  const session = useSession();
  const [notice, setNotice] = useState<{ text: string; undo?: boolean }>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  async function change(action: "archive" | "unarchive" | "unlink", ref?: string) {
    try {
      await postPage(action, { ws, name: page.name, ref });
      setNotice(action === "archive" ? { text: `Archived ${page.title}.`, undo: true } : undefined);
      void session.refresh();
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e) });
    }
  }
  const late = links.filter(link => link.behind > 0).length;
  const linkedRef = useRef<HTMLElement>(null);
  const setMode = (mode: "read" | "history") => goPage({ mode, rev: undefined, from: undefined, to: undefined });
  const phone = usePhoneHeaderSlot("#pages-phone-title");
  const retraction = page.state === "retracted" ? page.revisions[0] : undefined;
  const status = page.state === "archived" ? "Archived" : page.state === "retracted" ? "Retracted" : null;
  return (
    <article className="@container/page flex h-full min-h-0 flex-col" data-page={page.name}>
      {phone ? createPortal(<h1 className="line-clamp-2 text-[17px] leading-tight font-semibold wrap-anywhere">{page.title}</h1>, phone) : null}
      <header className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-2 border-b px-page py-3" data-page-head="">
        {place.back ? <ReturnButton origin={place.back} page={page} /> : null}
        <div className="min-w-0 flex-1 @max-[34rem]/page:basis-full">
          {!phone ? (
            <h2 className="m-0 flex min-w-0 items-center gap-2 text-heading font-semibold text-foreground">
              <span className="truncate">{page.title}</span>
              {status ? <span className="rounded-full bg-surface-sunken px-2 text-caption text-text-secondary">{status}</span> : null}
            </h2>
          ) : null}
          <p className="m-0 mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-label text-text-secondary max-md:mt-0">
            {page.author ? <PersonChip name={page.author} kind={personKind(page.author)} /> : "Unknown author"}
            <Dot />
            <span>Updated <RelativeTime iso={page.revisionAt} inSentence /></span>
            <Dot />
            <span>revision {page.revision}</span>
            {links.length > 0 && mode === "read" ? (
              <span className="inline-flex items-center gap-1.5 @min-[52rem]/page:hidden">
                <Dot />
                <button type="button" className="relative min-h-0 rounded-sm text-text-secondary underline decoration-border-strong underline-offset-2 hover:text-foreground focus-ring" onClick={() => linkedRef.current?.scrollIntoView({ block: "start", behavior: "smooth" })}>
                  {links.length} linked{late ? <>, <span className={`${BEHIND} pl-0.5`}>{late} behind</span></> : null}
                </button>
              </span>
            ) : null}
          </p>
        </div>
        {mode !== "edit" ? <div className="flex shrink-0 items-center gap-1.5 @max-[34rem]/page:basis-full">
          <Segmented label="Page view" value={mode} onChange={setMode} options={[{ value: "read", label: "Read" }, { value: "history", label: <>History<span className="font-normal text-text-tertiary tabular-nums">{page.revisions.length}</span></> }]} />
          {!retraction && page.revision === page.currentRevision ? (
            <Button size="sm" variant="outline" className="@max-[34rem]/page:ml-auto" onClick={() => goPage({ mode: "edit", rev: undefined })} data-page-edit="">
              <PencilLine aria-hidden />Edit
            </Button>
          ) : null}
          {page.body ? <CopyButton text={page.body} /> : null}
          <PageMenu page={page} ws={ws} archive={() => void change(page.state === "archived" ? "unarchive" : "archive")}
            notify={text => setNotice({ text })} />
        </div> : null}
      </header>
      {mode === "edit" ? <PageEditor page={page} ws={ws} /> : <div key={mode} className="min-h-0 flex-1 overflow-y-auto px-page pb-10" data-page-scroll="">
        {retraction ? (
          <DetailNotice tone="blocked" className="mt-4" icon={<FileX2 />}
            actions={<Button size="sm" variant="outline" onClick={() => openPageDialog({ kind: "restore", page, ws })}><RotateCcw aria-hidden />Restore…</Button>}
            title={<>Retracted by {retraction.author || "Unknown author"} <RelativeTime iso={retraction.revisionAt} inSentence /></>}
            detail={page.retractedReason}>
            {page.inspection && mode === "read" ? <>Showing revision {page.inspection.revision} for inspection.</> : null}
          </DetailNotice>
        ) : page.state === "archived" ? (
          <DetailNotice className="mt-4" title="Archived" icon={<Archive />} detail="It is out of the list and search. Links to it still open it."
            actions={<Button size="sm" variant="outline" onClick={() => void change("unarchive")}>Move back to the list</Button>} />
        ) : null}
        {mode === "history" ? <PageHistory page={page} ws={ws} onAuthError={onAuthError} /> : (
          <div className="pt-5 @min-[52rem]/page:grid @min-[52rem]/page:grid-cols-[minmax(0,1fr)_236px] @min-[52rem]/page:gap-9">
            <div className="min-w-0">
              {page.revision !== page.currentRevision ? <OldRevision page={page} /> : null}
              <Markdown text={readingText(page)} className="staple-detail-prose staple-document-prose staple-page-prose max-w-readable" />
            </div>
            <aside ref={linkedRef} aria-label="About this page" className="min-w-0 scroll-mt-4 @max-[52rem]/page:mt-10 @max-[52rem]/page:max-w-readable @max-[52rem]/page:border-t @max-[52rem]/page:pt-5">
              <LinkedWork page={page} ws={ws} unlink={ref => void change("unlink", ref)} />
              <Details page={page} />
            </aside>
          </div>
        )}
      </div>}
      {notice ? (
        <div role="status" className="fixed right-4 bottom-6 z-50 flex max-w-[90vw] items-center gap-3 rounded-lg border bg-surface-overlay px-4 py-2 text-body shadow-lg">
          {notice.text}
          {notice.undo ? <Button size="sm" variant="outline" onClick={() => void change("unarchive")}>Undo</Button> : null}
        </div>
      ) : null}
    </article>
  );
}

function ReturnButton({ origin, page }: { origin: PageOrigin; page: PageDetail }) {
  const session = useSession();
  const title = page.links.find(link => link.identifier === origin.ref)?.issueTitle
    ?? session.issues.data?.find(row => row.workspace === origin.ws && row.issue.identifier === origin.ref)?.issue.title
    ?? origin.title;
  return (
    <div className="-mt-1 -mb-1 flex min-w-0 basis-full">
      <Button size="sm" variant="ghost" onClick={() => returnToRecord(session, origin, page.id)}
        className="-ml-2.5 h-7 min-h-0 max-w-full min-w-0 shrink justify-start text-label text-text-secondary hover:text-foreground" data-page-return={origin.ref}>
        <ArrowLeft aria-hidden className="size-3.5" />
        <span className="shrink-0">Back to {origin.ref}</span>
        <span className="min-w-0 truncate font-normal text-text-tertiary">{title}</span>
      </Button>
    </div>
  );
}

function OldRevision({ page }: { page: PageDetail }) {
  const held = page.revisions.find(r => r.revision === page.revision)?.pinnedBy ?? [];
  return (
    <DetailNotice tone="review" icon={<History />} className="mb-4"
      title={`You are reading revision ${page.revision}. The latest is ${page.currentRevision}.`}
      detail={held.length ? `Pinned by ${held.map(issue => issue.identifier).join(", ")}` : undefined}
      actions={<>
        <Button size="sm" variant="ghost" onClick={() => goPage({ rev: undefined })}>Back to latest</Button>
        <Button size="sm" variant="outline" onClick={() => goPage({ mode: "history", from: page.revision, to: page.currentRevision, rev: undefined })}>See what changed</Button>
      </>} />
  );
}

function LinkedWork({ page, ws, unlink }: { page: PageDetail; ws: string; unlink: (ref: string) => void }) {
  const session = useSession();
  const links = [...page.links].sort((a, b) => b.behind - a.behind);
  return (
    <section aria-label="Linked work" data-linked-work="">
      <div className="mb-1 flex items-center justify-between">
        <h3 className="text-body font-semibold">Linked work <span className="text-label font-normal text-text-tertiary">{links.length}</span></h3>
        {page.state !== "retracted" ? (
          <Button size="sm" variant="ghost" onClick={() => openPageDialog({ kind: "link", page, ws })}><Plus aria-hidden />Link</Button>
        ) : null}
      </div>
      {!links.length ? <p className="text-label text-text-secondary">Nothing links here yet.</p> : (
        <ul className="-mx-2 m-0 list-none p-0">
          {links.map(link => (
            <li key={link.identifier} className="group flex items-center rounded-lg hover:bg-surface-hover" data-linked={link.identifier}>
              <button type="button" onClick={() => session.open(ws, link.identifier)} className="flex min-w-0 flex-1 items-start gap-2 rounded-lg py-1.5 px-2 text-left focus-ring-inset">
                <span className="mt-0.5 shrink-0">{link.kind === "idea" ? <Lightbulb aria-hidden className="size-4" /> : <StatusIcon status={link.status} />}</span>
                <span className="min-w-0 wrap-anywhere">
                  <span className="line-clamp-2 text-body text-foreground">{link.issueTitle}</span>
                  <span className="block text-label text-text-secondary tabular-nums">
                    {link.identifier} · {link.mode === "live" ? "Live" : `Pinned to r${link.revision}`}
                    {link.behind > 0 ? <span className={BEHIND}> · {link.behind} behind</span> : null}
                  </span>
                </span>
              </button>
              <button type="button" className="grid size-8 shrink-0 place-items-center rounded-md text-text-secondary focus-ring hover:text-foreground md:opacity-0 group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100"
                aria-label={`Unlink ${link.identifier}`} onClick={() => unlink(link.identifier)}><Unlink aria-hidden className="size-3.5" /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Details({ page }: { page: PageDetail }) {
  const fact = (label: string, value: React.ReactNode) => <div className="flex min-h-7 items-baseline gap-3 py-1 text-label"><dt className="w-16 shrink-0 text-text-secondary">{label}</dt><dd className="m-0 min-w-0 flex-1 text-foreground wrap-anywhere">{value}</dd></div>;
  const none = <span className="text-text-tertiary">None</span>;
  return (
    <section aria-label="Details" className="mt-6">
      <h3 className="mb-1 text-body font-semibold">Details</h3>
      <dl className="m-0">
        {fact("Name", <code className="font-mono text-[11.5px]">{page.name}</code>)}
        {fact("Project", page.project ?? none)}
        {fact("Tags", page.tags.length ? page.tags.join(", ") : none)}
        {fact("Agents", <span title="Estimate based on 4 characters per token">About {page.tokens.toLocaleString("en-US")} tokens to read, only when they ask</span>)}
      </dl>
      {page.synced ? <LocalOnly /> : null}
    </section>
  );
}
