import { useEffect, useMemo, useRef, useState } from "react";
import { DocumentDiff } from "@/detail/DocumentDiff";
import { diffBodies } from "@/detail/diff";
import { ComparePickers, RevisionRow } from "@/detail/tabs/DocumentsTab";
import { goPage, usePagesPlace } from "@/lib/pages-place";
import { useSession } from "@/lib/session";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { usePagesRead, type AuthHandler, type PageDetail } from "./data";
import { openPageDialog } from "./dialog";

const SHOWN = 5;

export function PageHistory({ page, ws, onAuthError }: { page: PageDetail; ws: string; onAuthError: AuthHandler }) {
  const place = usePagesPlace();
  const session = useSession();
  const rows = page.revisions.map(r => ({ ...r, createdAt: r.revisionAt }));
  const [everything, setEverything] = useState(false);
  const diffRef = useRef<HTMLDivElement>(null);
  const from = place.from ?? page.currentRevision - 1;
  const to = place.to ?? page.currentRevision;
  const pair = usePagesRead<{ from: string; to: string }>("diff", { ws, name: page.name, from, to }, onAuthError, rows.length < 2);
  const compare = (from: number, to: number) => {
    goPage({ mode: "history", from, to });
    diffRef.current?.scrollIntoView({ block: "start" });
  };
  useEffect(() => {
    if (place.from && pair.data) diffRef.current?.scrollIntoView({ block: "start" });
  }, [place.from, pair.data]);
  const read = (revision: number) => goPage({
    mode: "read", rev: revision === page.currentRevision ? undefined : revision, from: undefined, to: undefined,
  });
  return (
    <div className="@container/docs grid min-w-0 grid-cols-1 gap-3.5 pt-4" data-page-history="">
      <ul aria-label="Revisions" className="m-0 list-none overflow-hidden rounded-[10px] border border-border p-0">
        {(everything ? rows : rows.slice(0, SHOWN)).map(rev => (
          <RevisionRow key={rev.revision} rev={rev} current={rev.revision === page.currentRevision}
            compared={rows.length > 1 && (rev.revision === from || rev.revision === to)}
            onRead={() => read(rev.revision)} onDiff={() => compare(rev.revision - 1, rev.revision)}
            onRestore={() => openPageDialog({ kind: "revert", page, ws, revision: rev.revision })}
            canRestore={page.state !== "retracted"} reverts
            extra={rev.pinnedBy.length ? (
              <p className="m-0 mt-0.5 pl-6 text-label text-text-tertiary">Pinned by {rev.pinnedBy.map(({ identifier }, i) => (
                <span key={identifier}>{i ? ", " : ""}<button type="button" className="text-text-secondary underline decoration-border-strong underline-offset-2 hover:text-foreground focus-ring" onClick={() => session.open(ws, identifier)}>{identifier}</button></span>
              ))}</p>
            ) : undefined}
          />
        ))}
        {rows.length > SHOWN && !everything ? <li className="border-t border-border"><button type="button" onClick={() => setEverything(true)} className="h-9 w-full text-label text-text-secondary hover:bg-surface-hover hover:text-foreground focus-ring-inset">Show all {rows.length} revisions</button></li> : null}
      </ul>
      {rows.length < 2 ? <p className="m-0 text-label text-text-secondary">One revision so far. The next save starts a history to compare.</p> : (
        <div ref={diffRef} className="min-w-0 scroll-mt-4">
          {pair.error ? <ErrorState error={pair.error} /> : !pair.data ? <LoadingState rows={2} /> :
            <PageDiff key={`${from}:${to}`} pair={pair.data} from={from} to={to}
              title={<ComparePickers revisions={rows} from={from} to={to} onChange={r => compare(r.from, r.to)} onClose={() => read(page.currentRevision)} />} />}
        </div>
      )}
    </div>
  );
}

export function PageDiff({ pair, from, to, title }: { pair: { from: string; to: string }; from: number; to: number; title: React.ReactNode }) {
  const diff = useMemo(() => diffBodies(pair.from, pair.to), [pair]);
  return <DocumentDiff diff={diff} fromLabel={`Revision ${from}`} toLabel={`Revision ${to}`} title={title} />;
}
