import { Archive, Check, ChevronDown, ChevronRight, FileX2, NotebookText, Plus, Search, SearchX, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { pageNameError, suggestedPageName } from "../../../../../core/page-name";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import { WorkspaceTile } from "@/components/workspaces/InspectPreview";
import { RelativeTime } from "@/detail/parts";
import { openTabOnArrival } from "@/detail/tabs/open-tab";
import { apiRequest, queryString } from "@/lib/api";
import { floatingSurfaceIsOpen, isTyping } from "@/lib/keyboard";
import { goPage, usePagesPlace, type PageRef } from "@/lib/pages-place";
import { recordPageState } from "@/lib/record-page";
import { canCreateTask, currentWorkspace, isAllWorkspaces, useSession } from "@/lib/session";
import { useIsDesk } from "@/lib/use-media";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { postPage, usePageIndex, type AuthHandler, type Matches, type PageIndex, type PageSummary } from "./data";
import { newPage, openPageDialog } from "./dialog";
import { LocalOnly } from "./LocalOnly";
import { PageReader } from "./PageReader";
import "./pages.css";

type Section = PageIndex & { ws: string };
type Result = Matches & { ws: string };

export function PagesView({ onAuthError }: { onAuthError: AuthHandler }) {
  const session = useSession();
  const desk = useIsDesk();
  const canCreate = canCreateTask(session);
  const place = usePagesPlace();
  const index = usePageIndex(onAuthError);
  const here = currentWorkspace(session);
  const open = place.open && !place.open.ws && here ? { ...place.open, ws: here.slug } : place.open;
  // Each workspace comes newest first. Compare only its first row.
  const first = index.data?.flatMap(({ ws, pages }) => pages[0] ? [{ ws, ...pages[0] }] : [])
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  useEffect(() => {
    if (desk && !open && first && !place.query) goPage({ open: { ws: first.ws, name: first.name } }, false);
  }, [desk, open, first?.ws, first?.name, place.query]);

  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target) || floatingSurfaceIsOpen() || recordPageState()) return;
      if (canCreate && event.key === "n") {
        event.preventDefault();
        newPage();
      }
      if (event.key === "/") {
        event.preventDefault();
        if (!desk && open) goPage({ open: undefined }, false);
        requestAnimationFrame(() => root.current?.querySelector<HTMLInputElement>("[data-pages-search]")?.focus());
      }
      if (open && (event.key === "1" || event.key === "2")) {
        event.preventDefault();
        goPage({ mode: event.key === "1" ? "read" : "history", rev: undefined, from: undefined, to: undefined });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canCreate, desk, open]);

  const sections = index.data;
  const firstVisit = !open && !place.query && !index.error && sections && sections.length > 0 &&
    sections.every(s => !s.pages.length && !s.archived.length && !s.retracted.length);
  return (
    <div ref={root} className="flex h-full min-h-0" data-pages="" data-touch-reach="">
      {firstVisit ? <FirstVisit key={session.ws} sections={sections} /> : (
        <div hidden={!desk && !!open} className="h-full w-full min-w-0 md:w-[300px] md:shrink-0 md:border-r xl:w-[320px]">
          {index.error ? <ErrorState error={index.error} /> : !sections ? <LoadingState /> :
            <Index key={session.ws} sections={sections} open={open} onAuthError={onAuthError} />}
        </div>
      )}
      {open ? <div className="min-w-0 flex-1">
        <PageReader key={`${open.ws}:${open.name}`} target={open} onAuthError={onAuthError} />
      </div> : null}
    </div>
  );
}

function FirstVisit({ sections }: { sections: Section[] }) {
  const picker = useRef<HTMLInputElement>(null);
  // Keep the displayed one-click target fixed until this workspace visit ends.
  const [section] = useState(() => sections.find(s => s.suggestion));
  const doc = section?.suggestion;
  return (
    <div className="flex min-w-0 flex-1 flex-col" data-pages-empty="">
      <div className="empty-host min-h-0 flex-1 overflow-y-auto">
        <EmptyState icon={NotebookText} title="No pages yet" action={<>
          <EmptyStateAction variant="default" onClick={newPage}>New page</EmptyStateAction>
          <EmptyStateAction onClick={() => picker.current?.click()}>Import a Markdown file</EmptyStateAction>
          <input hidden type="file" ref={picker} accept=".md,.markdown,text/markdown" onChange={event => {
            const initialFile = event.target.files?.[0];
            if (initialFile) openPageDialog({ kind: "new", initialFile });
            event.target.value = "";
          }} />
        </>} footer={section && doc ? <Suggestion ws={section.ws} doc={doc} /> : null}>
          A page holds what stays true while tickets come and go, like a pricing model, a runbook or how sign-in works.
          You and your agents keep it current, and tickets link to it instead of repeating it.
        </EmptyState>
      </div>
      {sections.some(s => s.synced) ? <LocalOnly /> : null}
    </div>
  );
}

function Suggestion({ ws, doc }: { ws: string; doc: NonNullable<PageIndex["suggestion"]> }) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = doc.title || doc.key;
  const name = suggestedPageName(title);
  const valid = !pageNameError(name, session.workspaces.find(w => w.slug === ws)?.prefix ?? "");
  async function promote() {
    const source = { ws, title, ref: doc.identifier, key: doc.key, projectId: doc.projectId };
    if (!valid) return openPageDialog({ kind: "new", source });
    setBusy(true);
    try {
      await postPage("promote", { ...source, name });
      goPage({ open: { ws, name } });
      void session.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  return (
    <div className="mt-6 text-left">
      <p className="mb-2 text-label text-text-secondary">Or start from something a ticket already found out</p>
      <div className="flex items-center gap-2.5 rounded-lg border px-3 py-2 max-sm:flex-col max-sm:items-start">
        <span className="min-w-0 max-w-full flex-1 text-text-secondary">
          <span className="block truncate text-body text-foreground">{title} on {doc.identifier}</span>
          <span className="block truncate">{doc.issueTitle}</span>
          {valid && <code className="block truncate">{ws}:{name}</code>}
        </span>
        <EmptyStateAction disabled={busy} onClick={() => void promote()}>Promote to page</EmptyStateAction>
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );
}

function Index({ sections, open, onAuthError }: { sections: Section[]; open?: PageRef; onAuthError: AuthHandler }) {
  const session = useSession();
  const all = isAllWorkspaces(session);
  const canCreate = canCreateTask(session);
  const query = usePagesPlace().query ?? "";
  const setPagesQuery = (query: string) => goPage({ query });
  const [project, setProject] = useState<string | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const projects = [...new Set(sections.flatMap(s => s.projects.map(p => p.name)))].sort();
  const tags = [...new Set(sections.flatMap(s => s.tags))].sort();
  const searching = !!query.trim();
  const scope = sections.flatMap(s => {
    const projectId = s.projects.find(p => p.name === project)?.id;
    return project && !projectId ? [] : [{ ...s, projectId }];
  });
  const paths = scope.map(({ ws, projectId }) => ({
    ws, path: "/api/pages/search" + queryString({ ws, q: query.trim(), project: projectId, tag: tag ?? undefined, includeTicketDocs: 1 }),
  }));
  const key = JSON.stringify(paths);
  const hits = useResource(signal => Promise.all(paths.map(async ({ ws, path }) =>
    ({ ws, ...await apiRequest<Matches>(path, { signal }) }))), [key, session.version], onAuthError, key, !searching);
  const filtered = (field: "pages" | "archived" | "retracted") => scope.map(s => ({
    ws: s.ws, pages: s[field].filter(p => (!project || p.projectId === s.projectId) && (!tag || p.tags.includes(tag))),
  }));
  // Move whole sections. Within a tier SQLite ranks lower scores first.
  const groups = searching
    ? (hits.data ?? []).filter(s => s.pages.length)
      .sort((a, b) => b.bestTier - a.bestTier || (a.bestScore ?? 0) - (b.bestScore ?? 0))
    : filtered("pages").filter(s => s.pages.length);
  const count = groups.reduce((n, group) => n + group.pages.length, 0);
  const first = groups[0]?.pages[0];
  const docs = searching ? hits.data ?? [] : [];
  const fold = (label: string, field: "archived" | "retracted") => {
    if (searching) return null;
    const items = filtered(field).flatMap(s => s.pages.map(page => ({ ws: s.ws, page })));
    return items.length > 0 ? (
      <Fold label={label} count={items.length} startOpen={items.some(({ ws, page }) => open?.ws === ws && open.name === page.name)}>
        {items.map(({ ws, page }) => <Row key={page.id} ws={ws} page={page} open={open} />)}
      </Fold>
    ) : null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const list = [...(root.current?.querySelectorAll<HTMLElement>("[data-pages-search],[data-page-row]") ?? [])];
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = list[at + (event.key === "ArrowDown" ? 1 : -1)];
    if (at < 0 || !next) return;
    event.preventDefault();
    next.focus();
  };
  const clear = () => { setPagesQuery(""); setProject(null); setTag(null); };

  return (
    <div ref={root} onKeyDown={onKeyDown} className="flex h-full min-w-0 flex-col" data-pages-index="">
      <div className="shrink-0 border-b px-3 py-2">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-text-tertiary" />
          <input
            data-pages-search=""
            value={query}
            onChange={(event) => setPagesQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) { event.stopPropagation(); setPagesQuery(""); }
              if (event.key === "Enter" && first && groups[0]) goPage({ open: { ws: groups[0].ws, name: first.name } });
            }}
            placeholder={all ? "Search pages in every workspace" : "Search pages"}
            aria-label="Search pages"
            className="h-11 md:h-control-md w-full rounded-lg border border-transparent bg-surface-sunken pr-8 pl-8 text-base text-foreground placeholder:text-text-tertiary hover:border-border focus-visible:border-ring focus-ring-inset md:text-body"
          />
          {query ? (
            <button type="button" aria-label="Clear search" onClick={() => setPagesQuery("")} className="absolute top-1/2 right-1 flex size-6 min-h-0 -translate-y-1/2 items-center justify-center rounded-md text-text-tertiary hover:text-foreground focus-ring-inset"><X aria-hidden className="size-3.5" /></button>
          ) : null}
        </div>
        {canCreate || projects.length > 0 || tags.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {projects.length > 0 ? <Pill label="Project" value={project} options={projects} onChange={setProject} /> : null}
            {tags.length > 0 ? <Pill label="Tag" value={tag} options={tags} onChange={setTag} /> : null}
            <div className="ml-auto flex items-center gap-2">
              <span role="status" className="text-label text-text-tertiary tabular-nums">{searching ? `${count} ${count === 1 ? "match" : "matches"}` : count}</span>
              {canCreate ? (
                <button type="button" data-new-page="" onClick={newPage} aria-keyshortcuts="N" title="Write or import a page (N)"
                  className="inline-flex h-7 min-h-0 items-center gap-1 rounded-md px-1.5 text-label font-medium text-text-secondary focus-ring hover:bg-surface-hover hover:text-foreground">
                  <Plus aria-hidden className="size-3.5" />New page
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-pages-list="">
        {searching && hits.error ? <ErrorState error={hits.error} /> : searching && hits.loading ? <LoadingState /> :
          count === 0 ? (
            <EmptyState kind="filtered" size="pane" icon={SearchX} title={searching ? `No page matches “${query}”` : "No pages"}
              action={searching || project || tag ? <EmptyStateAction onClick={clear}>{project || tag ? "Clear search and filters" : "Clear search"}</EmptyStateAction> : undefined}>
              {docs.some(s => s.ticketDocuments.length) ? "It may be in a ticket document, below." : "Pages keep workspace documents together."}
            </EmptyState>
          ) : null}
        {groups.map((group) => (
          <section key={group.ws} aria-label={all ? group.ws : "Pages"}>
            {all ? (
              <header className="sticky top-0 z-10 flex h-9 items-center gap-2 border-b bg-surface-sunken px-3">
                <WorkspaceTile name={session.workspaces.find((w) => w.slug === group.ws)?.prefix ?? group.ws} size="sm" />
                <h2 className="m-0 min-w-0 truncate text-body font-semibold">{group.ws}</h2>
                <span className="ml-auto text-label text-text-tertiary tabular-nums">{group.pages.length}</span>
              </header>
            ) : null}
            <ul className="m-0 list-none p-0">{group.pages.map((row) => <Row key={row.id} page={row} ws={group.ws} open={open} />)}</ul>
          </section>
        ))}
        <TicketMatches key={query} groups={docs} startOpen={!count} />
        {fold("Archived", "archived")}
        {fold("Retracted", "retracted")}
      </div>
      {sections.some(s => s.synced) ? <LocalOnly /> : null}
    </div>
  );
}

export function TicketMatches({ groups, startOpen }: { groups: Result[]; startOpen: boolean }) {
  const session = useSession();
  const docs = groups.flatMap(g => g.ticketDocuments.map(doc => ({ ...doc, ws: g.ws })));
  if (!docs.length) return null;
  return (
    <Fold label="In ticket documents" count={docs.length} startOpen={startOpen}>
      {docs.map(d => (
        <li key={`${d.ws}:${d.identifier}:${d.key}`}>
          <button type="button" data-page-row="" className={ROW}
            onClick={() => { openTabOnArrival(d.identifier, "documents", d.key); session.open(d.ws, d.identifier); }}>
            <span className="truncate text-body text-foreground">{d.title || d.key} <span className="text-text-secondary">on {d.identifier}</span></span>
            <span className="truncate text-label text-text-secondary">{d.issueTitle}</span>
          </button>
        </li>
      ))}
    </Fold>
  );
}

const ROW = "flex w-full min-w-0 flex-col border-b px-3 py-2 text-left focus-ring-inset hover:bg-surface-hover aria-[current]:bg-surface-selected";

export function Row({ ws, page, open }: { ws: string; page: PageSummary; open?: PageRef }) {
  const current = open?.ws === ws && open.name === page.name;
  const quiet = page.state !== "active";
  const Icon = page.state === "archived" ? Archive : FileX2;
  return (
    <li>
      <button type="button" data-page-row={page.name} aria-current={current ? "page" : undefined} onClick={() => goPage({ open: { ws, name: page.name } })} className={ROW}>
        <span className="flex min-w-0 items-baseline gap-2">
          {quiet ? <Icon aria-hidden className="size-3.5 self-center text-text-tertiary" /> : null}
          <span className={cn("min-w-0 flex-1 truncate text-body", quiet ? "text-text-secondary" : "font-medium text-foreground", page.state === "retracted" && "line-through")}>{page.title}</span>
          <span className="shrink-0 text-label text-text-tertiary tabular-nums"><RelativeTime iso={page.updatedAt} /></span>
        </span>
        {page.snippet?.length ? (
          <span className="mt-0.5 line-clamp-2 text-label text-text-secondary">{page.snippet.map((span, i) => span.match
            ? <mark key={i} className="rounded-[2px] bg-[color-mix(in_oklab,var(--status-task-todo)_24%,transparent)] text-foreground">{span.text}</mark>
            : span.text)}</span>
        ) : <span className="mt-0.5 truncate text-label text-text-secondary">{page.retractedReason || page.changeSummary?.trim() || (page.currentRevision > 1 ? `Revision ${page.currentRevision}` : "First revision")}</span>}
      </button>
    </li>
  );
}

function Fold({ label, count, startOpen, children }: { label: string; count: number; startOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  useEffect(() => { if (startOpen) setOpen(true); }, [startOpen]);
  return (
    <section aria-label={label}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-9 min-h-0 w-full items-center gap-1.5 border-b px-3 text-label text-text-secondary focus-ring-inset hover:bg-surface-hover hover:text-foreground" data-pages-fold={label}>
        <ChevronRight aria-hidden className={cn("-ml-0.5 size-3.5 text-text-tertiary transition-transform motion-reduce:transition-none", open && "rotate-90")} />
        {label}
        <span className="text-text-tertiary tabular-nums">{count}</span>
      </button>
      {open ? <ul className="m-0 list-none p-0">{children}</ul> : null}
    </section>
  );
}

/** One filter, as the app's quick-filter chip: its name, or the value it keeps. */
function Pill({ label, value, options, onChange }: { label: string; value: string | null; options: readonly string[]; onChange: (value: string | null) => void }) {
  return (
    <span className={cn("inline-flex h-7 min-w-0 items-center rounded-full border text-label", value ? "border-foreground text-foreground" : "text-text-secondary hover:border-border-strong hover:text-foreground")}>
      <DropdownMenu>
        <DropdownMenuTrigger className={cn("inline-flex h-full min-h-0 max-w-36 items-center gap-1 rounded-full pl-2.5 focus-ring", value ? "pr-1" : "pr-2")} aria-label={value ? `${label}: ${value}` : `Filter by ${label.toLowerCase()}`} data-pages-filter={label}>
          <span className="truncate">{value ?? label}</span>
          {value ? null : <ChevronDown aria-hidden className="size-3 shrink-0 text-text-tertiary" />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-40">
          {options.map((option) => (
            <DropdownMenuItem key={option} className="text-body pointer-coarse:min-h-11 max-md:min-h-11" onSelect={() => onChange(option === value ? null : option)}>
              <span className="min-w-0 flex-1 truncate">{option}</span>
              {option === value ? <Check aria-hidden className="size-3.5" /> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {value ? <button type="button" aria-label={`Clear ${label.toLowerCase()}`} onClick={() => onChange(null)} className="mr-1 flex size-5 min-h-0 items-center justify-center rounded-full text-text-tertiary hover:text-foreground focus-ring"><X aria-hidden className="size-3" /></button> : null}
    </span>
  );
}
