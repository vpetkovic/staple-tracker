/**
 * Editing on a phone: the stages as a list, each opening its settings over the whole screen. The canvas is
 * not edited there. Where an outcome goes is chosen in the stage it leaves.
 */
import { ArrowLeft, ArrowRight, ChevronRight, Plus, Settings2 } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useRef, useState, type ReactNode } from "react";
import { iconOf, outcomeFacts, stageFacts, stageIcon, stageLine } from "@/components/flows/flow-words";
import { OutcomeTag } from "@/components/flows/FlowTrail";
import { BottomSheet } from "@/components/nav/BottomSheet";
import { Button } from "@/components/ui/button";
import { useBackToClose } from "@/lib/back-to-close";
import { serializeFlow } from "../../../../../../core/flows/stored-form";
import { stageRole } from "../../../../../../core/flows/validate";
import { ruleWords } from "../flows-model";
import { FlowTab, Sought, type PanelParts } from "./EditPanel";
import { addFrom, Problems, stageEntries } from "./EditorBar";
import { flagWords } from "./flow-edits";
import { Inspector } from "./Inspector";
import { countWords, hasNothingToTest, StaleTest } from "./TestResults";
import { changedSince } from "./use-draft-test";

export function Outline(parts: PanelParts) {
  const { editor, test: { last } } = parts;
  const { flow, problems, selection, unsaved, busy } = editor;
  const [adding, setAdding] = useState(false);
  useBackToClose(adding, () => setAdding(false));
  const settings = editor.tab === "flow";
  const opened = settings || selection !== null;
  const close = () => { editor.select(null); };
  const stage = flow.stages.find(({ id }) => id === selection?.stage);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-flow-outline="">
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="mb-2 flex items-center justify-between gap-2 px-1 text-label text-text-tertiary"><Problems editor={editor} />{unsaved ? "Unsaved changes" : null}</div>
        <Row onClick={() => editor.openTab("flow")} icon={<Settings2 aria-hidden />} name={flow.name.trim() || "No name"} line={ruleWords(flow)} flag={problems.find((problem) => problem.stage === undefined)?.message} data-outline-flow="" />
        <div className="px-1 pt-2 text-label text-text-tertiary" data-last-test="">
          {hasNothingToTest(editor) ? "Nothing to test yet" : last ? <>Last test: {countWords(last.test)}<StaleTest changes={changedSince(last, serializeFlow(flow))} /></> : "Not tested"}
        </div>
        <ol role="list" aria-label="Stages" className="m-0 mt-2.5 flex list-none flex-col gap-2.5 p-0">
          {flow.stages.map((each) => {
            const Icon = iconOf(each);
            const facts = stageFacts(each);
            const wrong = problems.find((problem) => problem.stage === each.id);
            return (
              <li key={each.id}>
                <Row
                  onClick={() => editor.select({ stage: each.id, outcome: null })} icon={<Icon aria-hidden />} name={each.name || "No name"} line={stageRole(each) === undefined ? stageLine(facts) : stageRole(each) === "entry" ? "Start" : "End"}
                  flag={wrong && flagWords(flow, wrong)} added={editor.added.has(each.id)} data-outline-stage={each.id}
                >
                  {each.outcomes.length ? (
                    <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5">
                      {outcomeFacts(flow, each).map(({ key, label, to, when }) => <span key={key} className="flex min-w-0 flex-wrap items-center gap-1.5 text-label text-text-secondary"><OutcomeTag>{label}</OutcomeTag><ArrowRight aria-label="goes to" className="size-3 shrink-0 text-text-tertiary" />{to ?? "nowhere yet"}{when ? <span className="text-text-tertiary">when {when}</span> : null}</span>)}
                    </span>
                  ) : null}
                </Row>
              </li>
            );
          })}
        </ol>
        <button type="button" onClick={() => setAdding(true)} className="focus-ring mt-2.5 flex h-11 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border-strong text-body font-medium"><Plus aria-hidden className="size-4" />Add a stage</button>
        <p className="m-0 px-1 py-4 text-label text-text-tertiary">Outcomes are drawn on the diagram on a wider screen. Here each stage lists where its outcomes go.</p>
      </div>
      <SaveFoot editor={editor} busy={busy} />
      <BottomSheet open={adding} onOpenChange={setAdding} title="Add a stage" name="add-stage">
        {stageEntries().map((entry) => {
          const Icon = stageIcon(entry.block.kind);
          return <button key={entry.id} type="button" data-palette-block={entry.id} className="focus-ring-inset flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-surface-hover" onClick={() => { setAdding(false); addFrom(editor, entry); }}><Icon aria-hidden className="size-4 shrink-0 text-text-tertiary" /><span className="min-w-0"><span className="block text-reading font-medium">{entry.label}</span><span className="block text-label text-text-tertiary">{entry.description}</span></span></button>;
        })}
      </BottomSheet>
      <FullSheet open={opened} title={settings ? "Flow settings" : stage?.name || "Stage"} onClose={close} foot={<SaveFoot editor={editor} busy={busy} only />}>
        <Sought editor={editor}>{settings ? <FlowTab {...parts} /> : <Inspector editor={editor} />}</Sought>
      </FullSheet>
    </div>
  );
}

function Row({ icon, name, line, flag, added = false, onClick, children, ...data }: { icon: ReactNode; name: string; line: string; flag?: string; added?: boolean; onClick: () => void; children?: ReactNode } & Record<`data-${string}`, string>) {
  return (
    <button type="button" onClick={onClick} {...data} data-added={added ? "" : undefined} data-flagged={flag ? "" : undefined} className="focus-ring flex w-full items-start gap-3 rounded-lg border border-border-strong bg-card p-3 text-left data-[added]:border-dashed data-[added]:border-[var(--plain-ok-fg)] data-[flagged]:border-[var(--plain-risk-fg)]">
      <span className="staple-flow-kind">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium">{name}</span>
        <span className="block truncate text-label text-text-tertiary">{line}</span>
        {flag ? <span className="mt-1 block text-label wrap-anywhere text-[var(--plain-risk-fg)]">{flag}</span> : null}
        {children}
      </span>
      <ChevronRight aria-hidden className="mt-1 size-4 shrink-0 text-text-tertiary" />
    </button>
  );
}

function SaveFoot({ editor, busy, only = false }: { editor: PanelParts["editor"]; busy: boolean; only?: boolean }) {
  return (
    <div className="flex shrink-0 gap-2 border-t bg-card px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]">
      {only ? null : <Button variant="outline" className="h-11 flex-1" disabled={busy} onClick={editor.askDiscard}>Discard</Button>}
      <Button variant="outline" className="h-11 flex-1" disabled={busy || editor.unsaved === 0} onClick={() => void editor.save()}>Save draft</Button>
    </div>
  );
}

/** The whole screen, for a form: Back and the arrow close it, and what was set stays set. */
function FullSheet({ open, title, onClose, foot, children }: { open: boolean; title: string; onClose: () => void; foot: ReactNode; children: ReactNode }) {
  useBackToClose(open, onClose);
  const host = useRef<HTMLDivElement>(null);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content ref={host} data-sheet="flow-settings" aria-describedby={undefined} onOpenAutoFocus={(event) => { event.preventDefault(); host.current?.focus(); }} className="staple-sheet fixed inset-0 z-50 flex flex-col bg-card outline-none">
          <div className="flex shrink-0 items-center gap-1 border-b px-1.5 pt-[env(safe-area-inset-top)]">
            <DialogPrimitive.Close aria-label="Back to the stages" className="focus-ring flex size-11 shrink-0 items-center justify-center rounded-lg"><ArrowLeft aria-hidden className="size-5" /></DialogPrimitive.Close>
            <DialogPrimitive.Title className="m-0 min-w-0 flex-1 truncate text-[17px] font-semibold">{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close className="focus-ring h-11 shrink-0 rounded-lg px-3 text-body font-medium">Done</DialogPrimitive.Close>
          </div>
          <div className="staple-momentum min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
          {foot}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
