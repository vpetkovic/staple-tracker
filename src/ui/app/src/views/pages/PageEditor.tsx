import { TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { actorLabel, DetailNotice } from "@/detail/parts";
import { Segmented } from "@/detail/tabs/DocumentsTab";
import { ApiError } from "@/lib/api";
import { useBackToClose } from "@/lib/back-to-close";
import { floatingSurfaceIsOpen } from "@/lib/keyboard";
import { holdLeaving } from "@/lib/leave-guard";
import { Markdown } from "@/lib/markdown";
import { goPage } from "@/lib/pages-place";
import { useSession } from "@/lib/session";
import { postPage, readingText, type PageDetail } from "./data";
import { combineLines } from "./merge";
import { PageDiff } from "./PageHistory";
import { PageModal } from "./PageDialogs";

type Head = Pick<PageDetail, "headRevisionId" | "currentRevision" | "body" | "author" | "changeSummary">;

function impact(links: PageDetail["links"], next: number) {
  const live = links.filter(link => link.mode === "live").length;
  const pinned = links.length - live;
  return [
    live && `${live} live link${live === 1 ? "" : "s"} will read revision ${next}`,
    pinned && `${pinned} pinned ${pinned === 1 ? "link stays where it is" : "links stay where they are"}`,
  ].filter(Boolean).join("; ");
}

const editorText = (body: string) => body.replace(/\r\n?/g, "\n");
const read = () => goPage({ mode: "read", rev: undefined });

export function PageEditor({ page, ws }: { page: PageDetail; ws: string }) {
  const session = useSession();
  const [base, setBase] = useState<Head>(page);
  const [text, setText] = useState(() => editorText(page.body));
  const [summary, setSummary] = useState("");
  const [preview, setPreview] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [settled, setSettled] = useState<"combined" | "mine" | "matched">();
  const [asking, setAsking] = useState<() => void>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const done = useRef(false);
  // A refused write can tell us about a newer head before the next poll does.
  const [winner, setWinner] = useState<Head>();
  const head = winner && winner.currentRevision > page.currentRevision ? winner : page;
  const retracted = page.state === "retracted";
  const newer = !busy && !retracted && head.headRevisionId !== base.headRevisionId;
  const edited = text !== editorText(base.body);
  const matches = text === editorText(head.body);
  const conflict = newer && edited && !matches;
  // Only diverging drafts need a choice. Adopt the head before rendering a stale
  // base or announcing a conflict, without touching the person's change summary.
  if (newer && !conflict) {
    setBase(head);
    setText(editorText(head.body));
    setSettled(edited ? "matched" : undefined);
    setShowDiff(false);
  }
  const author = actorLabel(head.author);
  const next = head.currentRevision + 1;
  const dirty = edited || summary !== "";
  const disabled = busy || conflict || retracted || !text.trim() || matches;
  const both = useMemo(() => conflict ? combineLines(base.body, text, head.body) : null,
    [conflict, base.body, text, head.body]);
  const pair = useMemo(() => ({ from: base.body, to: head.body }), [base.body, head.body]);
  const reach = impact(page.links, next);

  // Back closes the editor like the shell's other overlays. Re-arm it after Keep editing.
  useBackToClose(!asking, read);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    const release = holdLeaving(go => {
      if (done.current) go();
      else if (!busy) setAsking(() => go);
    });
    window.addEventListener("beforeunload", unload);
    return () => { release(); window.removeEventListener("beforeunload", unload); };
  }, [dirty, busy]);

  function leave(go?: () => void) {
    done.current = true;
    read();
    go?.();
  }
  function settle() {
    if (both !== null) setText(both);
    setSettled(both !== null ? "combined" : "mine");
    setBase(head);
    setShowDiff(false);
  }
  async function save() {
    if (disabled) return;
    setBusy(true);
    setError("");
    try {
      await postPage("", { ws, name: page.name, baseRevision: base.headRevisionId, body: text, changeSummary: summary.trim() || null });
      leave();
      void session.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === "revision_conflict" && e.detail) {
        setWinner(e.detail as Head);
        void session.refresh();
      } else setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const shortcut = event.key === "Enter" || (!event.shiftKey && event.key.toLowerCase() === "s");
      if (!(event.metaKey || event.ctrlKey) || !shortcut || floatingSurfaceIsOpen()) return;
      event.preventDefault();
      void save();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-page-editor="">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-page pt-3">
        <Segmented label="Editor" value={preview ? "preview" : "write"} onChange={v => setPreview(v === "preview")} options={[{ value: "write", label: "Write" }, { value: "preview", label: "Preview" }]} />
        <span className="text-label text-text-secondary">Editing revision {base.currentRevision}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-page pt-3 pb-1">
        {retracted ? (
          <DetailNotice tone="blocked" role="alert" className="mb-3 shrink-0" title="This page was retracted while you were editing."
            detail="You can copy your text. A person must restore the page before you can save." />
        ) : conflict ? (
          <DetailNotice tone="blocked" role="alert" icon={<TriangleAlert />} className="mb-3 shrink-0" data-page-conflict=""
            title={`${author} saved revision ${head.currentRevision} while you were editing.`}
            detail={<>{head.changeSummary ? `“${head.changeSummary}” ` : ""}{both !== null ? "You changed different lines, so both can stay." : `These edits cannot be combined automatically. Keeping your text leaves out ${author}’s changes.`}</>}
            actions={<>
              <Button size="sm" variant="outline" onClick={() => setShowDiff(!showDiff)} aria-expanded={showDiff}>{showDiff ? "Hide their changes" : "Show their changes"}</Button>
              <Button size="sm" variant="outline" onClick={settle}>{both !== null ? "Combine both" : "Keep mine"}</Button>
              <Button size="sm" variant="ghost" onClick={() => leave()}>Discard mine</Button>
            </>} />
        ) : settled === "matched" ? (
          <DetailNotice tone="ok" className="mb-3 shrink-0" title={`Revision ${head.currentRevision} matches your text. You’re up to date.`} />
        ) : settled ? (
          <DetailNotice tone={settled === "combined" ? "ok" : "review"} className="mb-3 shrink-0"
            title={settled === "combined" ? `Their changes are in your text now. Read it through, then save revision ${next}.` : `Your text leaves out what ${author} changed in revision ${head.currentRevision}.`}
            detail={settled === "mine" ? "Copy over what you want to keep. Their revision stays in the history." : undefined} />
        ) : null}
        {conflict && showDiff ? <div className="mb-3 shrink-0">
          <PageDiff pair={pair} from={base.currentRevision} to={head.currentRevision} title={`What ${author} changed`} />
        </div> : null}
        {error ? <p role="alert" className="text-body text-destructive">{error}</p> : null}
        {preview ? <Markdown text={readingText({ body: text, title: page.title })} className="staple-detail-prose staple-document-prose staple-page-prose max-w-readable pb-6" /> : (
          <textarea value={text} readOnly={busy || retracted} onChange={event => {
            setText(event.target.value);
            if (settled === "matched") setSettled(undefined);
          }} aria-label={`${page.title}, Markdown`} spellCheck autoFocus
            className="min-h-64 w-full flex-1 resize-none rounded-lg border border-input bg-field px-4 py-3 font-mono text-base leading-6 text-foreground hover:border-border-strong focus-ring md:text-[12.5px] md:leading-5" data-page-text="" />
        )}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-2 px-page py-3">
        <input value={summary} readOnly={busy || retracted} onChange={event => setSummary(event.target.value)} placeholder="What changed (agents read this first)" aria-label="What changed"
          className="h-8 min-h-0 min-w-0 flex-1 rounded-md border border-input bg-field px-2.5 text-base placeholder:text-text-tertiary hover:border-border-strong focus-ring @max-[34rem]/page:basis-full md:text-body" />
        <Button size="sm" variant="ghost" disabled={busy} className="@max-[34rem]/page:ml-auto" onClick={read}>Cancel</Button>
        <Button size="sm" disabled={disabled} onClick={() => void save()} data-page-save="">Save revision {next}</Button>
        {reach ? <p className="m-0 basis-full text-label text-text-tertiary">{reach}.</p> : null}
      </footer>
      {asking ? (
        <PageModal title="Discard what you wrote?" says={`Your changes to ${page.title} have not been saved.`} close={() => setAsking(undefined)}>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setAsking(undefined)}>Keep editing</Button>
            <Button variant="destructive" onClick={() => leave(asking)}>Discard</Button>
          </div>
        </PageModal>
      ) : null}
    </div>
  );
}
