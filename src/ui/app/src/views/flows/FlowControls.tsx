/**
 * What the Flows page has beside its name: the flow it shows, a tag for a draft or a proposal that waits,
 * and the flow's menu. Portalled into the top bar on a desk and into the header on a phone.
 */
import { Braces, Check, ChevronDown, CopyPlus, Ellipsis, FileClock, Lock, PencilLine, Plus, Settings2, Workflow } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import type { FlowDetail, FlowSummary } from "../../../../../core/flow-actions";
import { indentedJson } from "../../../../../core/flows/json-source";
import type { Flow } from "../../../../../core/flows/model";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { duplicateFlow } from "@/lib/api";
import { needsYouWords } from "@/lib/flows-waiting";
import { settingCategories } from "@/lib/settings";
import { openSettings } from "@/lib/shell-events";
import { cn } from "@/lib/utils";
import { dayWords, flowName, ruleWords, scopeWords } from "./flows-model";

/** What a dialog of this page is open for. */
export type FlowDialog = { readonly kind: "new"; readonly from: string } | { readonly kind: "stored" } | null;

const TAG = "inline-flex h-[18px] shrink-0 items-center gap-1 rounded-[5px] border px-1.5 text-[11px] leading-none text-text-secondary";
/** A sentence at the top of a menu, not a heading over it. */
const MENU_LABEL = "text-label font-normal tracking-normal normal-case";
const PURPLE_DOT = <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--status-task-in_review)] forced-color-adjust-none" />;

export function FlowControls({ flows, flow, detail, text, waiting, workspace, compact, onChoose, onDialog }: {
  flows: readonly FlowSummary[];
  flow: FlowSummary;
  detail: FlowDetail | undefined;
  text: Flow | null;
  waiting: Readonly<Record<string, number>>;
  workspace: string;
  compact: boolean;
  onChoose: (flow: string) => void;
  onDialog: (dialog: FlowDialog) => void;
}) {
  const Icon = flow.builtIn ? Lock : Workflow;
  const proposal = detail?.proposals.filter(({ decision }) => decision === null).at(-1);
  // Settings has a section for flows once the server lists it among those it draws (`settingRegistryView`).
  const settings = settingCategories("workspace").some(({ id }) => id === "flows") ? (
    <DropdownMenuItem className="text-body" onSelect={() => openSettings({ section: "flows", workspace })}><Settings2 aria-hidden />Flow settings</DropdownMenuItem>
  ) : null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Flow: ${flowName(flow)}`}
            data-flow-picker={flow.id}
            title={flowName(flow)}
            className={cn("focus-ring relative inline-flex min-h-0 min-w-0 items-center gap-1.5 rounded-md border bg-card text-body font-medium transition-colors before:absolute before:inset-x-0 before:content-[''] hover:bg-surface-hover data-[state=open]:bg-surface-selected", compact ? "h-[30px] px-2 before:-inset-y-[7px]" : "h-control-md max-w-72 min-w-28 px-2.5 before:-inset-y-1")}
          >
            <Icon aria-hidden className={cn("size-3.5 shrink-0 text-text-tertiary", compact && "max-[400px]:hidden")} />
            <span className="truncate">{flowName(flow)}</span>
            {flow.builtIn ? (compact ? null : <span className={cn(TAG, "@max-[720px]/top-bar:hidden")} data-flow-tag="protected">Protected</span>) : flow.published && !compact ? <span className="shrink-0 font-normal text-text-tertiary @max-[560px]/top-bar:hidden">v{flow.published.number}</span> : null}
            <ChevronDown aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={compact ? "end" : "start"} className="max-h-[70dvh] w-80 max-w-[calc(100vw-16px)]">
          <DropdownMenuLabel className={MENU_LABEL}>Flows in {workspace}</DropdownMenuLabel>
          {flows.map((each) => {
            const count = waiting[each.id] ?? 0;
            const RowIcon = each.builtIn ? Lock : Workflow;
            return (
              <DropdownMenuItem key={each.id} data-flow-option={each.id} aria-current={each.id === flow.id ? "true" : undefined} onSelect={() => onChoose(each.id)} className="items-start gap-2.5 py-1.5 text-body">
                <RowIcon aria-hidden className="mt-0.5" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium">{flowName(each)}</span>
                    {each.builtIn ? <span className={TAG}>Protected</span> : each.published ? <span className="shrink-0 text-text-tertiary">v{each.published.number}</span> : null}
                    {each.draft ? <span className={TAG}>Draft</span> : null}
                    {each.waitingProposals > 0 ? <span className={TAG}>{PURPLE_DOT}Proposal</span> : null}
                  </span>
                  <span className="truncate text-label text-text-tertiary">{scopeWords(each)}</span>
                </span>
                {count > 0 ? <span className="flex shrink-0 items-center gap-1.5 text-label text-text-tertiary tabular-nums" aria-label={needsYouWords(count) ?? undefined}>{PURPLE_DOT}{count}</span> : null}
                <Check aria-hidden className={cn("size-4 shrink-0", each.id !== flow.id && "opacity-0")} />
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-body" onSelect={() => onDialog({ kind: "new", from: flows[0]!.id })}><Plus aria-hidden />New flow…</DropdownMenuItem>
          {settings}
        </DropdownMenuContent>
      </DropdownMenu>
      {compact ? null : flow.draft ? (
        <WaitingTag icon={<PencilLine aria-hidden className="size-3" />} short="Draft" title={`${flow.draft.author} saved a draft. Agents follow what is published.`}>Draft saved {dayWords(flow.draft.savedAt)}</WaitingTag>
      ) : proposal ? (
        <WaitingTag icon={<FileClock aria-hidden className="size-3" />} short="Proposal" title={proposal.note ?? "A proposed version waits on a person."}>Proposal from {proposal.proposedBy}</WaitingTag>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={`More about ${flowName(flow)}`} data-flow-menu="" className={cn("relative min-h-0 shrink-0 text-text-tertiary hover:text-foreground pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']", compact && "size-[30px]")}><Ellipsis aria-hidden className="size-4" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={compact ? "end" : "start"} className="w-64">
          {text ? <DropdownMenuLabel className={MENU_LABEL}>{ruleWords(text)}</DropdownMenuLabel> : null}
          {compact && flow.draft ? <DropdownMenuLabel className={MENU_LABEL}>Draft saved {dayWords(flow.draft.savedAt)}</DropdownMenuLabel> : null}
          <DropdownMenuItem className="text-body" onSelect={() => onDialog({ kind: "new", from: flow.id })}><CopyPlus aria-hidden />{flow.builtIn ? "Duplicate to edit" : "Duplicate"}</DropdownMenuItem>
          <DropdownMenuItem className="text-body" disabled={!detail} onSelect={() => onDialog({ kind: "stored" })}><Braces aria-hidden />Show the stored form</DropdownMenuItem>
          {settings ? <><DropdownMenuSeparator />{settings}</> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function WaitingTag({ icon, short, title, children }: { icon: ReactNode; short: string; title: string; children: ReactNode }) {
  return <span className={TAG} data-flow-tag={short.toLowerCase()} title={title}>{icon}<span className="@max-[1000px]/top-bar:hidden">{children}</span><span className="@min-[1000px]/top-bar:hidden @max-[720px]/top-bar:sr-only">{short}</span></span>;
}

/** New flow and Duplicate: a copy of one there is, as a draft. */
export function NewFlowDialog({ flows, from, workspace, onClose, onMade }: { flows: readonly FlowSummary[]; from: string; workspace: string; onClose: () => void; onMade: (flow: string) => void }) {
  const [source, setSource] = useState(from);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const copied = flows.find(({ id }) => id === source);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      onMade((await duplicateFlow({ ws: workspace, flow: source, name: name.trim() })).flow.id);
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-0 p-0 sm:max-w-lg" data-new-flow-dialog="">
        <DialogTitle className="border-b px-5 py-4">New flow</DialogTitle>
        <DialogDescription className="sr-only">A copy of a flow, as a draft.</DialogDescription>
        <form onSubmit={submit}>
          <div className="flex flex-col gap-4 px-5 py-4">
            <label className="flex flex-col gap-1.5 text-body font-medium">Name<Input autoFocus value={name} onChange={(event) => setName(event.target.value)} className="text-base font-normal md:text-body" /></label>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-flow-from" className="text-body font-medium">Start from</label>
              <Select value={source} onValueChange={setSource}>
                <SelectTrigger id="new-flow-from" className="w-full text-base md:text-body"><SelectValue /></SelectTrigger>
                <SelectContent>{flows.map((flow) => <SelectItem key={flow.id} value={flow.id}>{flowName(flow)}</SelectItem>)}</SelectContent>
              </Select>
              <p className="m-0 text-label text-muted-foreground">A copy of its stages, gates and outcomes. {copied?.published || copied?.builtIn ? "The original does not change." : "The original is a draft and does not change."}</p>
            </div>
            {refusal ? <p role="alert" className="m-0 text-label text-[var(--plain-risk-fg)]">{refusal}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t px-5 py-3">
            <p className="m-0 min-w-0 flex-1 basis-56 text-label text-muted-foreground">It starts as a draft that applies to nothing. Agents do not see it until it is published.</p>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!name.trim() || busy}>Create draft</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The flow as Staple keeps it: read, never written here. */
export function StoredFormDialog({ name, stored, draft, onClose }: { name: string; stored: string; draft: boolean; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const words = indentedJson(stored.trim());
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[80dvh] flex-col gap-0 p-0 sm:max-w-2xl" data-stored-form-dialog="">
        <div className="flex flex-col gap-1 border-b px-5 py-4 pr-14">
          <DialogTitle>The stored form of {name}</DialogTitle>
          <DialogDescription className="text-label">Staple writes it; it is not edited by hand.{draft ? " This is the draft: nothing is published yet." : ""}</DialogDescription>
        </div>
        <pre tabIndex={0} className="focus-ring-inset m-0 min-h-0 flex-1 overflow-auto px-5 py-4 font-mono text-[11px] leading-[17px]">{words}</pre>
        <div className="flex justify-end border-t px-5 py-3">
          <Button variant="outline" size="sm" onClick={() => void navigator.clipboard?.writeText(words).then(() => setCopied(true), () => undefined)}>{copied ? "Copied" : "Copy"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
