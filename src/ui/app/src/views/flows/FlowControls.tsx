/**
 * What the Flows page has beside its name: the flow it shows, a tag for a draft or a proposal that waits,
 * and the flow's menu. Portalled into the top bar on a desk and into the header on a phone.
 */
import { Braces, Check, ChevronDown, CopyPlus, Ellipsis, FileClock, History, Lock, PencilLine, Plus, Settings2, Workflow } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { FlowDetail, FlowSummary } from "../../../../../core/flow-actions";
import { indentedJson } from "../../../../../core/flows/json-source";
import type { Flow } from "../../../../../core/flows/model";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useBackToClose } from "@/lib/back-to-close";
import { needsYouWords } from "@/lib/flows-waiting";
import { settingCategories } from "@/lib/settings";
import { openSettings } from "@/lib/shell-events";
import { cn } from "@/lib/utils";
import { dayWords, flowName, ruleWords, scopeWords } from "./flows-model";
import type { ToPublish } from "./PublishDialog";

/** What a dialog of this page is open for. */
export type FlowDialog =
  | { readonly kind: "new"; readonly from: string; /** That one is asked to be copied. */ readonly copy: boolean }
  | { readonly kind: "publish"; readonly next: ToPublish }
  | { readonly kind: "dismiss" | "adopt"; readonly proposal: string }
  | { readonly kind: "stored" | "versions" }
  | null;

const TAG = "inline-flex h-[18px] shrink-0 items-center gap-1 rounded-[5px] border px-1.5 text-[11px] leading-none text-text-secondary";
/** A sentence at the top of a menu, not a heading over it. */
const MENU_LABEL = "text-label font-normal tracking-normal normal-case";
const PURPLE_DOT = <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--status-task-in_review)] forced-color-adjust-none" />;

export function FlowControls({ flows, flow, detail, text, waiting, workspace, compact, editing = null, onChoose, onEdit, onDialog }: {
  flows: readonly FlowSummary[];
  flow: FlowSummary;
  detail: FlowDetail | undefined;
  text: Flow | null;
  waiting: Readonly<Record<string, number>>;
  workspace: string;
  compact: boolean;
  /** What stands for the flow while it is edited: the name as it is typed, and the version it would become. */
  editing?: { readonly name: string; readonly version: number } | null;
  onChoose: (flow: string) => void;
  /** Absent for one nobody can edit here. */
  onEdit?: () => void;
  onDialog: (dialog: FlowDialog) => void;
}) {
  const Icon = flow.builtIn ? Lock : Workflow;
  const proposal = detail?.proposals.filter(({ decision }) => decision === null).at(-1);
  const name = editing?.name.trim() || flowName(flow);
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
            aria-label={`Flow: ${name}`}
            data-flow-picker={flow.id}
            title={name}
            className={cn("focus-ring relative inline-flex min-h-0 min-w-0 items-center gap-1.5 rounded-md border bg-card text-body font-medium transition-colors before:absolute before:inset-x-0 before:content-[''] hover:bg-surface-hover data-[state=open]:bg-surface-selected", compact ? "h-[30px] px-2 before:-inset-y-[7px]" : "h-control-md max-w-72 min-w-28 px-2.5 before:-inset-y-1")}
          >
            <Icon aria-hidden className={cn("size-3.5 shrink-0 text-text-tertiary", compact && "max-[400px]:hidden")} />
            <span className="truncate">{name}</span>
            {editing && !compact ? <span className="shrink-0 font-normal text-text-tertiary @max-[900px]/top-bar:hidden">v{editing.version} draft</span> : flow.builtIn ? (compact ? null : <span className={cn(TAG, "@max-[720px]/top-bar:hidden")} data-flow-tag="protected">Protected</span>) : flow.published && !compact ? <span className="shrink-0 font-normal text-text-tertiary @max-[560px]/top-bar:hidden">v{flow.published.number}</span> : null}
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
          <DropdownMenuItem className="text-body" onSelect={() => onDialog({ kind: "new", from: flows[0]!.id, copy: false })}><Plus aria-hidden />New flow…</DropdownMenuItem>
          {settings}
        </DropdownMenuContent>
      </DropdownMenu>
      {editing ? <span className={TAG} data-flow-tag="editing"><PencilLine aria-hidden className="size-3" />Draft</span> : compact ? null : flow.draft ? (
        <WaitingTag icon={<PencilLine aria-hidden className="size-3" />} short="Draft" title={`${flow.draft.author} saved a draft. Agents follow what is published. Open it.`} onPress={onEdit}>Draft saved {dayWords(flow.draft.savedAt)}</WaitingTag>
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
          {onEdit && !editing ? <DropdownMenuItem className="text-body" onSelect={onEdit}><PencilLine aria-hidden />{flow.draft ? "Edit the draft" : "Edit"}</DropdownMenuItem> : null}
          <DropdownMenuItem className="text-body" onSelect={() => onDialog({ kind: "new", from: flow.id, copy: true })}><CopyPlus aria-hidden />{flow.builtIn ? "Duplicate to edit" : "Duplicate"}</DropdownMenuItem>
          {flow.builtIn ? null : <DropdownMenuItem className="text-body" disabled={!detail} onSelect={() => onDialog({ kind: "versions" })}><History aria-hidden />Versions</DropdownMenuItem>}
          <DropdownMenuItem className="text-body" disabled={!detail} onSelect={() => onDialog({ kind: "stored" })}><Braces aria-hidden />Show the stored form</DropdownMenuItem>
          {settings ? <><DropdownMenuSeparator />{settings}</> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function WaitingTag({ icon, short, title, onPress, children }: { icon: ReactNode; short: string; title: string; onPress?: () => void; children: ReactNode }) {
  const Tag = onPress ? "button" : "span";
  return <Tag {...(onPress ? { type: "button", onClick: onPress } : {})} className={cn(TAG, onPress && "focus-ring relative min-h-0 hover:bg-surface-hover hover:text-foreground before:absolute before:-inset-x-1 before:-inset-y-2.5 before:content-['']")} data-flow-tag={short.toLowerCase()} title={title}>{icon}<span className="@max-[1000px]/top-bar:hidden">{children}</span><span className="@min-[1000px]/top-bar:hidden @max-[720px]/top-bar:sr-only">{short}</span></Tag>;
}

/** The flow as Staple keeps it: read, never written here. */
export function StoredFormDialog({ name, stored, draft, onClose }: { name: string; stored: string; draft: boolean; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  useBackToClose(true, onClose);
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
