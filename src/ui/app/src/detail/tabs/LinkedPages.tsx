import { GitCompareArrows, MoreHorizontal, NotebookText, Plus, SquareArrowOutUpRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Markdown } from "@/lib/markdown";
import { visitPages, type PagesPlace } from "@/lib/pages-place";
import { recordBehindDrawer, recordPageState } from "@/lib/record-page";
import { useSession } from "@/lib/session";
import type { LinkedPage } from "@/lib/types";
import { postPage, readingText } from "@/views/pages/data";
import { LinkPageForm, PageForm } from "@/views/pages/PageDialogs";
import { cn, DetailNotice, PersonChip, RelativeTime } from "../parts";
import { contentLocked, hasNoNumber, planRecordOf } from "../plan-record";
import { personKind } from "./document-names";
import { Dot } from "./Dot";
import type { TabProps } from "./registry";

function useOpenPage({ workspace: ws, detail }: TabProps, selected: string) {
  const session = useSession();
  const issue = detail.issue;
  const ref = hasNoNumber(issue) ? planRecordOf(detail)?.idea.number ?? issue.ideaNumber ?? issue.identifier : issue.identifier;
  return (name: string, at: Pick<PagesPlace, "rev" | "mode" | "from" | "to"> = {}) => {
    const record = recordPageState();
    const host = recordBehindDrawer(session.selection);
    const full = !!record && !host;
    visitPages(session, {
      open: { ws, name }, ...at,
      back: {
        ws, ref, issue: issue.identifier, title: issue.title, view: session.view, selected,
        full, host: host?.ref, hostWs: host?.workspace, tab: full ? undefined : record?.tab ?? "documents",
      },
    });
  };
}

function PickerLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 items-start gap-x-3 @max-[30rem]/docs:flex-col @max-[30rem]/docs:gap-y-1.5">
      <span className="w-[76px] shrink-0 text-label leading-[30px] text-text-secondary @max-[30rem]/docs:leading-4">{label}</span>
      <div className="flex min-w-0 flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

export function PagesPicker({ tab, selected, select, children }: {
  tab: TabProps; selected?: LinkedPage; select: (key: string) => void; children: ReactNode;
}) {
  const [linking, setLinking] = useState(false);
  const { detail } = tab;
  const links = detail.pages ?? [];
  const link = !contentLocked(detail) && <>
    <Button size="sm" variant="ghost" className="h-[30px] min-h-0 px-2 text-label text-text-secondary pointer-coarse:min-h-11" onClick={() => setLinking(true)}>
      <Plus aria-hidden className="size-3.5" />Link a page
    </Button>
    {linking && <LinkPageForm ws={tab.workspace} issue={detail.issue.id} linked={links.map(p => p.name)}
      onAuthError={tab.onAuthError} close={() => setLinking(false)} />}
  </>;
  if (!links.length) {
    if (!detail.documents.length) return link || null;
    if (detail.documents.length === 1) return link ? <div className="mb-[18px] flex flex-wrap gap-1.5">{link}</div> : null;
    return <div role="group" aria-label="Documents" className="mb-[18px] flex flex-wrap gap-1.5">{children}{link}</div>;
  }
  return (
    <div className="mb-[18px] grid min-w-0 gap-2.5" data-ticket-pages="">
      {children ? <PickerLine label="This ticket">{children}</PickerLine> : null}
      <PickerLine label="Pages">
        {links.map(page => {
          const retracted = page.state === "retracted";
          const active = page.pageId === selected?.pageId;
          return (
            <button key={page.pageId} type="button" aria-pressed={active} data-page-chip={page.name} onClick={() => select(`page:${page.pageId}`)}
              className={cn("focus-ring inline-flex h-[30px] min-h-0 min-w-0 max-w-full items-center gap-1.5 rounded-lg border px-2.5 text-body pointer-coarse:min-h-11",
                active ? "border-foreground font-medium text-foreground shadow-[inset_0_0_0_0.5px_var(--foreground)]"
                  : "border-border text-text-secondary hover:bg-surface-hover hover:text-foreground")}>
              <NotebookText aria-hidden className="size-3.5 shrink-0" />
              <span className={cn("truncate", retracted && "line-through")}>{page.title}</span>
              <span className="shrink-0 text-caption font-normal text-text-tertiary tabular-nums">
                {retracted ? "retracted" : page.linkKind === "live" ? "live" : `pinned r${page.revision}`}
                {!retracted && page.behind > 0 && <span className="text-[var(--plain-tight-fg)]"> · {page.behind} behind</span>}
              </span>
            </button>
          );
        })}
        {link}
      </PickerLine>
    </div>
  );
}

export function LinkedPageView({ page, tab }: { page: LinkedPage; tab: TabProps }) {
  const open = useOpenPage(tab, `page:${page.pageId}`);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = contentLocked(tab.detail);
  const pinned = page.linkKind === "pinned";
  const retracted = page.state === "retracted";
  async function change(mode: "live" | "pinned" | "unlink") {
    setError("");
    setBusy(true);
    try {
      const target = { ws: tab.workspace, name: page.name, ref: tab.detail.issue.id };
      if (mode === "unlink") await postPage("unlink", target);
      else await postPage("link", { ...target, mode, revision: mode === "pinned" ? page.headRevisionId : undefined });
      tab.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div data-ticket-page={page.name}>
      <header className="flex flex-wrap items-start gap-x-3 gap-y-2.5 border-b border-border pb-3">
        <div className="min-w-0 flex-1 @max-[30rem]/docs:basis-full">
          <h3 className="m-0 truncate text-title font-semibold text-foreground">{page.title}</h3>
          {!retracted && <p className="m-0 mt-0.5 flex flex-wrap items-center gap-1.5 text-label text-text-secondary">
            {page.author && <><PersonChip name={page.author} kind={personKind(page.author)} /><Dot /></>}
            <span>revision {page.revision}, <RelativeTime iso={page.revisionAt} inSentence /></span><Dot />
            <span>{pinned ? "pinned" : "always the latest"}</span>
          </p>}
        </div>
        <div className="flex items-center gap-1">
          {!retracted && <Button size="sm" variant="outline" onClick={() => open(page.name, pinned ? { rev: page.revision } : {})}>
            <SquareArrowOutUpRight aria-hidden className="size-3.5" />Open in Pages
          </Button>}
          {!locked && <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="More for this link" disabled={busy}><MoreHorizontal aria-hidden /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {!retracted && <DropdownMenuItem onSelect={() => void change(pinned ? "live" : "pinned")}>
                {pinned ? "Follow the latest" : `Pin to r${page.latestRevision}`}
              </DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => void change("unlink")}>Unlink</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
      </header>
      {error && <DetailNotice tone="blocked" role="alert" title={error} className="mt-4" />}
      <div className="pt-4">
        {retracted ? <DetailNotice tone="blocked" title={page.retractedReason ?? "This page was retracted."} /> : <>
          {pinned && page.behind > 0 && (
            <DetailNotice icon={<GitCompareArrows className="text-[var(--plain-tight-fg)]" />} data-page-behind=""
              className="mb-4 flex-wrap border-[var(--plain-tight-border)] bg-[var(--plain-tight-bg)] [&>div:last-child]:max-w-full @max-[42rem]/docs:[&>div:last-child]:basis-full"
              title={`Pinned to revision ${page.revision}. The latest is revision ${page.latestRevision}.`}
              detail={page.missedRevisions.map(r => <span key={r.revision} className="flex gap-2"><span className="tabular-nums">r{r.revision}</span>{r.changeSummary ?? "No summary"}</span>)}
              actions={<>
                <Button size="sm" variant="outline" onClick={() => open(page.name, { mode: "history", from: page.revision, to: page.latestRevision })}>See what changed</Button>
                {!locked && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void change("pinned")}>Move the pin to r{page.latestRevision}</Button>}
              </>} />
          )}
          {page.body !== undefined && <Markdown text={readingText({ title: page.title, body: page.body })} className="staple-detail-prose staple-document-prose max-w-readable" />}
        </>}
      </div>
    </div>
  );
}

export function PromoteDocument({ tab, docKey, title }: { tab: TabProps; docKey: string; title: string }) {
  const open = useOpenPage(tab, docKey);
  const [promoting, setPromoting] = useState(false);
  const { issue, promotions } = tab.detail;
  const became = promotions?.find(p => p.key === docKey);
  if (became) return (
    <Button size="sm" variant="ghost" className="min-w-0 max-w-full" onClick={() => open(became.name)}>
      <NotebookText aria-hidden /><span className="truncate">Became {became.title}</span>
    </Button>
  );
  if (contentLocked(tab.detail) || docKey === "worklog" || docKey === "brief") return null;
  return <>
    <Button size="sm" variant="outline" onClick={() => setPromoting(true)}><NotebookText aria-hidden />Promote to page</Button>
    {promoting && <PageForm close={() => setPromoting(false)}
      source={{ ws: tab.workspace, ref: issue.id, key: docKey, title, projectId: issue.projectId }} />}
  </>;
}
