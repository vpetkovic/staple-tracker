import { useEffect, useState } from "react";
import { ArrowLeft, Check, CircleOff, ExternalLink, Link2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { TargetPicker } from "@/integrations/link-dialog/TargetPicker";
import { LINK_PROSE, LinkStatePill, ProviderMark } from "@/integrations/parts";
import { integrationRead, integrationWrite } from "@/lib/api";
import { markInboxSeen } from "@/lib/inbox-seen-store";
import { Markdown } from "@/lib/markdown";
import { newRequestKey } from "@/lib/request-key";
import { useSession } from "@/lib/session";
import type { AttentionRow, Issue } from "@/lib/types";
import type { ExternalItem } from "../../../../../core/integrations/contracts";
import { InlineError } from "@/settings/form/primitives";

interface Preview {
  digest: string | null;
  item: ExternalItem | null;
  tasks: Pick<Issue, "id" | "identifier" | "title" | "status">[];
  candidates: string[];
  truncated: boolean;
}
type OpenReport = { row: AttentionRow; picker: boolean };
type Notice = { text: string; label?: string; act?: () => void };

export function useIncomingPreview() {
  const session = useSession();
  const [open, setOpen] = useState<OpenReport>();
  const [notice, setNotice] = useState<Notice>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  const show = (row: AttentionRow, picker = false) => {
    if (!picker) markInboxSeen([row.key]);
    setOpen({ row, picker });
  };
  function complete(row: AttentionRow, task?: string, revision?: string) {
    setOpen(undefined);
    session.refresh();
    const ws = row.workspace;
    setNotice(task ? { text: "Linked to " + task, label: "View task", act: () => {
      session.open(ws, task);
      setNotice(undefined);
    } } : { text: "Ignored for everyone in " + ws, label: "Undo", act: () => {
      void integrationWrite({ action: "incomingUndo", revision, id: row.incoming!.id }, ws).then(() => {
        setNotice({ text: "Ignore undone" });
        session.refresh();
      }).catch((e: Error) => setNotice({ text: e.message }));
    } });
  }
  return { show, content: <>
    {open && <ReportDrawer key={open.row.key} report={open} close={() => setOpen(undefined)} complete={complete} />}
    {notice && <div role="status" className="fixed right-3 bottom-20 left-3 z-50 flex items-center justify-between gap-3 rounded-lg border bg-popover px-4 py-3 text-body shadow-lg md:bottom-5 md:left-auto">
      <Check className="size-4 shrink-0" /><span className="wrap-anywhere">{notice.text}</span>
      {notice.act && <Button size="sm" variant="outline" onClick={notice.act}>{notice.label}</Button>}
    </div>}
  </> };
}

function ReportDrawer({ report, close, complete }: {
  report: OpenReport; close: () => void; complete: (row: AttentionRow, task?: string, revision?: string) => void;
}) {
  const { row } = report;
  const incoming = row.incoming!;
  const [picker, setPicker] = useState(report.picker);
  const [data, setData] = useState<Preview>();
  const [selection, setSelection] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestKey] = useState(newRequestKey);
  const target = data?.tasks.find(t => t.identifier === selection) ?? null;
  const summaryOnly = picker && report.picker;
  useEffect(() => {
    let live = true;
    if (!picker) markInboxSeen([row.key]);
    integrationRead<Preview>({ action: "incomingPreview", id: incoming.id, summaryOnly }, row.workspace)
      .then(result => { if (live) setData(result); })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [row, incoming.id, summaryOnly, picker]);

  async function act(action: "incomingLink" | "incomingCreate" | "incomingIgnore") {
    setBusy(true);
    setError("");
    try {
      const result = await integrationWrite<{ task?: string; revision?: string }>({ action, digest: data?.digest, id: incoming.id, ref: selection, taskId: target?.id, confirmed: true, requestKey }, row.workspace);
      complete(row, result.task, result.revision);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const possible = data && (data.candidates.length > 0 || data.truncated);
  return <Dialog open onOpenChange={value => { if (!value && !busy) close(); }}>
    <DialogContent aria-describedby={undefined} showCloseButton={false} data-incoming-preview=""
      className="top-0 right-0 left-auto flex h-dvh max-w-full translate-x-0 flex-col gap-0 rounded-none border-y-0 p-0 sm:max-w-full md:top-0 md:max-w-[520px] md:translate-y-0">
      <div className="flex min-h-13 items-center gap-2 border-b px-3">
        <Button variant="ghost" size="icon" className="pointer-coarse:size-11" aria-label={picker ? "Back to preview" : "Back to Inbox"} disabled={busy}
          onClick={() => { if (picker) { setPicker(false); setError(""); } else close(); }}><ArrowLeft /></Button>
        <DialogTitle className="text-sm font-semibold">{picker ? "Link existing task" : "Issue preview"}</DialogTitle>
        <Button variant="ghost" size="icon" className="ml-auto pointer-coarse:size-11" asChild>
          <a href={incoming.url} aria-label="Open externally" title="Open externally" target="_blank" rel="noopener noreferrer"><ExternalLink /></a>
        </Button>
      </div>
      <div className="staple-momentum min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-5">
        <div className="flex items-center gap-2 text-label text-text-secondary">
          <ProviderMark providerId={incoming.ref.providerId} className="size-4 shrink-0" />
          <span className="truncate">{incoming.key}</span>
          {data?.item ? <LinkStatePill item={data.item} /> : incoming.state}
        </div>
        <h2 className="text-lg leading-snug font-semibold wrap-anywhere">{data?.item?.title ?? incoming.title}</h2>
        <p className="text-label text-text-tertiary">{row.workspace} · Opened {new Date(incoming.openedAt).toLocaleString()}</p>
        {possible && <div className="rounded-lg border bg-surface-sunken p-3 text-body">
          <p className="font-medium">Possible existing work</p>
          {data.candidates.map(ref => <button className="focus-ring mt-2 block text-left underline" key={ref}
            onClick={() => { setSelection(ref); setPicker(true); }}>{ref} · {data.tasks.find(t => t.identifier === ref)?.title}</button>)}
          {data.truncated && <p>More matches may exist. Check existing tasks first.</p>}
        </div>}
        {picker ? <div className="space-y-2 border-t pt-4">
          <p className="text-body font-medium">Choose a task in {row.workspace}</p>
          <TargetPicker target={target} options={(data?.tasks ?? []).map(t => ({ value: t.identifier, label: t.identifier, hint: t.title, status: t.status }))}
            workspaceChoices={null} onWorkspace={() => {}} onChoose={setSelection} />
          {target && <p className="text-body wrap-anywhere">{target.title}</p>}
        </div> : !data ? <p className="text-body text-text-tertiary">{error ? "Preview unavailable" : "Reading issue…"}</p> :
          data.item ? <div className={LINK_PROSE}><Markdown text={data.item.body?.trim() || "No description"} /></div> :
          <p className="rounded-lg bg-surface-sunken p-3 text-body">Summary only. Connect the provider on this computer to read the description or create a task.</p>}
      </div>
      <div className="space-y-3 border-t p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {error && <InlineError>{error}</InlineError>}
        {picker ? <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={close}>Cancel</Button>
          <Button disabled={!target || busy} onClick={() => void act("incomingLink")}><Link2 />Link{target && " to " + target.identifier}</Button>
        </div> : <>
          {data?.item && <p className="text-label text-text-tertiary">Creating a task copies the title and description to {row.workspace}’s shared backlog.</p>}
          <div className="flex flex-wrap gap-2">
            <Button className="flex-1 pointer-coarse:h-11" disabled={busy || !data?.item || possible} onClick={() => void act("incomingCreate")}><Plus />Create task</Button>
            <Button className="flex-1 pointer-coarse:h-11" variant="outline" disabled={busy || !data} onClick={() => setPicker(true)}><Link2 />Link existing</Button>
          </div>
          <Button className="w-full text-text-secondary pointer-coarse:h-11" variant="ghost" disabled={busy} onClick={() => void act("incomingIgnore")}><CircleOff />Ignore for everyone</Button>
        </>}
      </div>
    </DialogContent>
  </Dialog>;
}
