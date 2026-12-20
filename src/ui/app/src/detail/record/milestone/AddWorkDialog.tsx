import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { PHONE_SHEET_CLASS } from "@/components/CreateIssueDialog";
import { WorkspaceFilterSelect } from "@/components/filters/WorkspaceFilterSelect";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StatusIcon } from "@/components/task-list";
import { addMilestoneReferences, getIssues, getMilestoneCandidate } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import type { MilestoneView } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { BUTTON_TAP } from "../record-taps";
import { personActor } from "../../parts/person";

type Props = { view: MilestoneView; workspace: string };
type Pick = { ref: string; issueId: string; stream?: string };

export function AddWorkDialog(props: Props) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>
      <Button variant="outline" size="sm" className={cn("h-7 gap-1.5 px-2 text-label", BUTTON_TAP)}><Plus aria-hidden />Add work</Button>
    </DialogTrigger>
    {open && <Picker {...props} close={() => setOpen(false)} />}
  </Dialog>;
}

function Picker({ view, workspace, close }: Props & { close: () => void }) {
  const session = useSession();
  const issues = useResource(signal => getIssues({}, signal), [], () => undefined);
  const [query, setQuery] = useState("");
  const standalone = session.mode !== "hub";
  const ref = query.trim().toUpperCase();
  const lookup = standalone && /^[A-Z]+-\d+(?:\+\d+)?$/.test(ref) && !ref.startsWith(session.workspaces[0]?.prefix + "-");
  const candidate = useResource(signal => getMilestoneCandidate(workspace, ref, signal),
    [workspace, ref], () => undefined, workspace + "/" + ref, !lookup);
  const [ws, setWs] = useState("");
  const [selected, setSelected] = useState(new Map<string, Pick>());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const existing = new Set([
    ...view.members.map(m => workspace + "/" + m.issueId),
    ...view.references?.map(r => r.workspace + "/" + r.issueId) ?? [],
  ]);
  const rows = lookup && candidate.data ? [candidate.data, ...issues.data ?? []] : issues.data ?? [];
  const searchError = (lookup ? candidate : issues).error;
  const matches = rows.filter(row => row.issue.identifier && !["idea", "milestone"].includes(row.issue.kind)
    && (!ws || row.workspace === ws)
    && (row.issue.identifier + " " + row.issue.title).toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a, b) => b.issue.updatedAt.localeCompare(a.issue.updatedAt));
  const choose = (key: string, pick?: Pick) => {
    const next = new Map(selected);
    if (pick) next.set(key, pick);
    else next.delete(key);
    setSelected(next);
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await addMilestoneReferences({ ws: workspace, milestone: view.milestone.id, baseRevision: view.revision,
        actor: personActor(), picks: [...selected.values()] });
      session.refresh();
      close();
    } catch (failure) {
      setError(describeRefusal(failure).message);
      setBusy(false);
    }
  };
  return <DialogContent className={cn("max-h-[90dvh] overflow-y-auto sm:max-w-[560px] max-md:max-h-dvh max-md:content-start max-md:px-4", PHONE_SHEET_CLASS)}>
    <DialogHeader>
      <DialogTitle className="pr-6">Add work to {view.milestone.title}</DialogTitle>
      <DialogDescription>Add references without moving tickets or changing their status, claim or home milestone.</DialogDescription>
    </DialogHeader>
    <div className="flex gap-2">
      <div className="relative min-w-0 flex-1">
        <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-text-tertiary" aria-hidden />
        <Input className="pl-8" aria-label="Search tasks and epics" placeholder={standalone ? "Search here or enter another workspace’s ticket number" : "Search tickets"} value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      {!standalone && <WorkspaceFilterSelect value={ws} onChange={setWs} workspaces={session.workspaces.map(w => w.slug)} />}
    </div>
    <fieldset disabled={busy} className="max-h-[42dvh] max-md:max-h-none min-w-0 overflow-y-auto rounded-lg border p-1 text-label">
      {matches.slice(0, 100).map(({ workspace: slug, issue }) => {
        const key = slug + "/" + issue.id;
        const pick = selected.get(key);
        return <div key={key}>
          <label className="flex min-h-9 items-center gap-2 rounded-md px-2 hover:bg-surface-hover">
            {existing.has(key)
              ? <span aria-hidden className="size-4 shrink-0" />
              : <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={!!pick} onChange={e => choose(key, e.target.checked ? { ref: issue.identifier, issueId: issue.id } : undefined)} />}
            <StatusIcon status={issue.status} className="shrink-0" />
            <span className="font-mono text-caption text-text-secondary">{issue.identifier}</span>
            <span className="min-w-0 flex-1 truncate">{issue.title}</span>
            <span className="text-caption text-text-tertiary">{existing.has(key) ? "In this milestone" : slug}</span>
          </label>
          {pick && issue.kind === "epic" && <div className="flex flex-wrap items-center gap-2 py-1 pl-8">
            <label className="flex items-center gap-2"><input type="checkbox" className="size-4 shrink-0 accent-primary" checked={pick.stream !== undefined}
              onChange={e => choose(key, { ...pick, stream: e.target.checked ? issue.title : undefined })} />Add as its own stream</label>
            {pick.stream !== undefined && <Input className="h-8 min-w-36 flex-1" aria-label="Stream name" value={pick.stream}
              onChange={e => choose(key, { ...pick, stream: e.target.value })} />}
          </div>}
        </div>;
      })}
      {!matches.length && <p className={cn("p-2", searchError && "text-destructive")}>{searchError?.message ?? (issues.data && !(lookup && candidate.loading) ? "No matching tickets" : "Loading…")}</p>}
      {matches.length > 100 && <p className="p-2 text-caption">Showing 100 tickets. Search to narrow the list.</p>}
    </fieldset>
    {error && <p role="alert" className="text-label text-destructive">{error}</p>}
    <DialogFooter>
      <Button variant="outline" onClick={close}>Cancel</Button>
      <Button disabled={busy || !selected.size || selected.size > 100 || [...selected.values()].some(p => p.stream?.trim() === "")}
        onClick={save}>Add {selected.size}</Button>
    </DialogFooter>
  </DialogContent>;
}
