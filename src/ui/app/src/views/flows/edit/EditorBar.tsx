/**
 * What the page's rows become while a flow is edited: the verbs in the top bar, the palette where the state
 * chips were, and one line that says whom the draft reaches. The palette is the registry's kinds of stage.
 */
import { Check, FlaskConical, PanelRight, PencilLine, Redo2, Trash2, TriangleAlert, Undo2, Upload, X } from "lucide-react";
import type { ReactNode } from "react";
import type { FlowDetail } from "../../../../../../core/flow-actions";
import { paletteEntries, type PaletteEntry } from "../../../../../../core/flows/editor-model";
import { BLOCK_TYPE } from "@/components/flows/FlowDiagram";
import { stageIcon } from "@/components/flows/flow-words";
import { TAP } from "@/components/flows/ticket-words";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { dayWords } from "../flows-model";
import { addStage } from "./flow-edits";
import { editedName, type FlowEditor } from "./use-flow-editor";

export const stageEntries = (): PaletteEntry[] => paletteEntries("stage");

/** Put a stage in the flow: where it was let go, or after the one selected. */
export function addFrom(editor: FlowEditor, entry: PaletteEntry, at?: { x: number; y: number }): void {
  const { flow, published, context, selection } = editor;
  const added = addStage(flow, entry, { at, after: selection?.stage, floor: context.floor, taken: new Set(published?.stages.map(({ id }) => id)) });
  editor.edit(added.flow);
  editor.select({ stage: added.id, outcome: null });
}

const VERB = "relative h-control-md min-h-0 gap-1.5 rounded-lg px-3 text-body pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";
/** Its words go before the bar has no room for the flow's name. */
const WORDS = "@max-[1000px]/top-bar:sr-only";

export function EditVerbs({ editor, onPublish }: { editor: FlowEditor; onPublish: () => void }) {
  const { problems, busy, unsaved, differs } = editor;
  return (
    <div className="flex items-center gap-2" data-edit-verbs="">
      <Button variant="ghost" className={cn(VERB, "@max-[1000px]/top-bar:px-2")} disabled={busy} onClick={editor.askDiscard} title="Discard the draft"><Trash2 aria-hidden className="hidden size-4 @max-[1000px]/top-bar:block" /><span className={WORDS}>Discard</span></Button>
      <Button variant="outline" className={cn(VERB, "@max-[1000px]/top-bar:px-2")} onClick={() => editor.openTab("test")} title="Test the draft"><FlaskConical aria-hidden className="size-4" /><span className={WORDS}>Test draft</span></Button>
      <Button variant="outline" className={VERB} disabled={busy || unsaved === 0} aria-keyshortcuts="Meta+S Control+S" onClick={() => void editor.save()}><span>Save<span className="@max-[800px]/top-bar:sr-only"> draft</span></span></Button>
      <PublishButton editor={editor} onPublish={onPublish} className={VERB} disabled={busy || problems.length > 0 || !differs} />
    </div>
  );
}

export function PublishButton({ editor: { problems, differs, version }, onPublish, className, disabled }: { editor: FlowEditor; onPublish: () => void; className?: string; disabled: boolean }) {
  return <Button className={className} disabled={disabled} data-publish="" title={problems.length ? "Fix what is wrong with the draft first" : differs ? undefined : `It says what v${version} says`} onClick={onPublish}><Upload aria-hidden className="size-4 @max-[800px]/top-bar:hidden" />Publish…</Button>;
}

const PILL = "inline-flex h-6 min-h-0 shrink-0 items-center gap-1 rounded-md border px-1.5 text-label font-medium";

export function Problems({ editor }: { editor: FlowEditor }) {
  const count = editor.problems.length;
  return (
    <span role="status" className="shrink-0" data-problem-count={count}>
      {count ? (
        <button type="button" onClick={editor.seekProblem} title="Go to the first" className={cn(TAP, PILL, "focus-ring border-[var(--plain-risk-border)] bg-[var(--plain-risk-bg)] text-[var(--plain-risk-fg)]")}><TriangleAlert aria-hidden className="size-3" />{count} {count === 1 ? "problem" : "problems"}</button>
      ) : <span className={cn(PILL, "border-[var(--plain-ok-border)] bg-[var(--plain-ok-bg)] text-[var(--plain-ok-fg)]")}><Check aria-hidden className="size-3" />No problems</span>}
    </span>
  );
}

export function EditToolbar({ editor, onPanel }: { editor: FlowEditor; /** Opens the panel where there is no room for it beside the canvas. */ onPanel?: () => void }) {
  return (
    <div className="staple-flow-mode flex h-11 shrink-0 items-center gap-2 border-b px-page" data-edit-toolbar="">
      <div role="toolbar" aria-label="Add a stage" className="flex min-w-0 items-center gap-2 overflow-x-auto py-1 [scrollbar-width:none] max-[900px]:gap-1.5">
        <span className="shrink-0 text-label text-text-tertiary max-[900px]:hidden" aria-hidden>Add</span>
        {stageEntries().map((entry) => {
          const Icon = stageIcon(entry.block.kind);
          return (
            <button
              key={entry.id} type="button" draggable data-palette-block={entry.id} title={entry.description} aria-label={`Add a stage: ${entry.label}`}
              onDragStart={(event) => { event.dataTransfer.setData(BLOCK_TYPE, entry.id); event.dataTransfer.effectAllowed = "copy"; }}
              onClick={() => addFrom(editor, entry)}
              className="focus-ring-inset relative inline-flex h-7 min-h-0 shrink-0 cursor-grab items-center gap-1.5 rounded-md border border-dashed border-border-strong px-2 text-label font-medium transition-colors hover:border-solid hover:bg-surface-hover active:cursor-grabbing"
            >
              <Icon aria-hidden className="size-3.5 text-text-tertiary" />{entry.label}
            </button>
          );
        })}
        <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border max-[900px]:mx-0" />
        <Button variant="ghost" size="icon-sm" className={cn(TAP, "size-7 shrink-0")} aria-label="Undo" title="Undo (⌘Z)" disabled={!editor.canUndo} onClick={editor.undo}><Undo2 aria-hidden /></Button>
        <Button variant="ghost" size="icon-sm" className={cn(TAP, "size-7 shrink-0")} aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!editor.canRedo} onClick={editor.redo}><Redo2 aria-hidden /></Button>
      </div>
      <span className="ml-auto flex shrink-0 items-center gap-2.5">
        <Problems editor={editor} />
        {editor.unsaved ? <span className="text-label text-text-tertiary max-lg:hidden" data-unsaved="">Unsaved changes</span> : null}
        {onPanel ? <Button variant="ghost" size="icon-sm" className={cn(TAP, "size-7")} aria-label="Show the settings" title="Show the settings" onClick={onPanel}><PanelRight aria-hidden /></Button> : null}
      </span>
    </div>
  );
}

/** Whom the draft reaches, in words. */
export const followWords = (version: number | null): string => (version === null ? "No agent follows it until you publish." : `Agents follow v${version} until you publish.`);

export function EditStrip({ editor, detail, refusal, phone = false, onLeave }: { editor: FlowEditor; detail: FlowDetail; refusal?: ReactNode; phone?: boolean; onLeave: () => void }) {
  const { unsaved, version, busy } = editor;
  const saved = detail.draft ? `Saved ${dayWords(detail.draft.savedAt)}` : "No draft saved yet";
  const state = [busy ? "Saving" : saved, unsaved ? `${unsaved} ${unsaved === 1 ? "change" : "changes"}${detail.draft ? " since" : ""}` : null].filter(Boolean).join(" · ");
  return (
    <div className="shrink-0 border-b bg-surface-sunken" data-edit-strip="">
      <div className="flex min-h-9 items-center gap-2.5 px-page py-1.5 text-label">
        <PencilLine aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        <p className="m-0 min-w-0 flex-1 text-text-secondary"><span className="font-medium text-foreground">{phone ? "Editing a draft." : `Editing a draft of ${editedName(editor)}.`}</span> {followWords(version)}</p>
        <span className={cn("shrink-0 text-text-tertiary", phone && "sr-only")}>{state}</span>
        <Button variant="ghost" size="icon-xs" className={cn(TAP, "-mr-1 shrink-0 text-text-tertiary hover:text-foreground")} aria-label="Stop editing" title="Stop editing (Esc)" onClick={onLeave}><X aria-hidden /></Button>
      </div>
      {editor.refusal ? <p role="alert" className="m-0 px-page pb-2 text-label wrap-anywhere text-[var(--plain-risk-fg)]">{editor.refusal}</p> : refusal}
    </div>
  );
}
