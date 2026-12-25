/** Beside the canvas while a flow is edited: what is selected, the flow itself, a test of it, and what is stored. */
import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import type { FlowDetail } from "../../../../../../core/flow-actions";
import { inspectFields } from "../../../../../../core/flows/editor-model";
import { FLOW_FIELDS } from "../../../../../../core/flows/registry";
import { TAP } from "@/components/flows/ticket-words";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { AppliesTo, ScopeField, type Scope } from "./AppliesTo";
import { BlockForm, FIELD, Problem } from "./BlockForm";
import { problemsAt, renameFlow, setFlowField } from "./flow-edits";
import { Inspector } from "./Inspector";
import { StoredForm } from "./StoredForm";
import { TestResults } from "./TestResults";
import type { DraftTest } from "./use-draft-test";
import type { EditorTab, FlowEditor } from "./use-flow-editor";

export interface PanelParts {
  readonly editor: FlowEditor;
  readonly test: DraftTest;
  readonly detail: FlowDetail;
  readonly workspace: string;
  /** Where it applies once it has a version. */
  readonly scope: Scope;
  readonly onScope: (scope: Scope) => void;
  readonly onChanged: () => void;
}

const TABS: readonly { readonly id: EditorTab; readonly label: string }[] = [{ id: "inspect", label: "Inspect" }, { id: "flow", label: "Flow" }, { id: "test", label: "Test" }, { id: "definition", label: "Definition" }];

export function EditPanel({ over, onClose, ...parts }: PanelParts & { over: boolean; onClose: () => void }) {
  const { editor } = parts;
  return (
    <aside aria-label="What is being edited" data-flow-panel="" data-edit-panel="" data-over={over ? "" : undefined} className="staple-flow-panel flex min-h-0 flex-col border-l bg-card">
      <Tabs value={editor.tab} onValueChange={(tab) => editor.openTab(tab as EditorTab)} className="min-h-0 flex-1 gap-0">
        <div className="flex h-11 shrink-0 items-center border-b pr-2 pl-3">
          <TabsList variant="line" className="h-11! gap-1 p-0">
            {TABS.map(({ id, label }) => <TabsTrigger key={id} value={id} className="h-11 min-h-0 flex-none border-0 px-2 after:bottom-0!">{label}</TabsTrigger>)}
          </TabsList>
          {over ? <Button type="button" variant="ghost" size="icon-xs" aria-label="Close" title="Close" onClick={onClose} className={cn(TAP, "ml-auto text-text-tertiary hover:text-foreground")}><X aria-hidden /></Button> : null}
        </div>
        {TABS.map(({ id }) => (
          <TabsContent key={id} value={id} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto outline-none">
            {id === "inspect" ? <Sought editor={editor}><Inspector editor={editor} /></Sought> : id === "flow" ? <Sought editor={editor}><FlowTab {...parts} /></Sought> : id === "test" ? <TestResults editor={editor} test={parts.test} /> : <StoredForm flow={editor.flow} />}
          </TabsContent>
        ))}
      </Tabs>
    </aside>
  );
}

/** Goes to the first field with a problem each time the problems are asked for, and keeps the focus where what had it was replaced. */
export function Sought({ editor: { sought, selection }, children }: { editor: FlowEditor; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const last = useRef(sought);
  useEffect(() => {
    if (sought === last.current) return;
    last.current = sought;
    const field = host.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? host.current?.querySelector<HTMLElement>("[data-field-problem]");
    field?.scrollIntoView({ block: "center" });
    field?.focus({ preventScroll: true });
  });
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const key = selection ? `${selection.stage}:${selection.outcome}` : "";
    const moved = shown.current !== null && shown.current !== key;
    shown.current = key;
    if (moved && document.activeElement === document.body) host.current?.focus({ preventScroll: true });
  });
  return <div ref={host} tabIndex={-1} className="outline-none">{children}</div>;
}

export function FlowTab({ editor, detail, workspace, scope, onScope, onChanged }: PanelParts) {
  const { flow, problems, context, edit } = editor;
  const id = useId();
  const at = problemsAt(problems, null, null);
  const named = at("name");
  const whole = at("");
  return (
    <div className="flex flex-col gap-5 p-4" data-flow-tab="">
      {whole ? <Problem>{whole}</Problem> : null}
      <div className="flex flex-col gap-1.5" data-field="name">
        <label htmlFor={id} className="text-body font-medium">Name</label>
        <Input id={id} data-flow-name="" value={flow.name} aria-invalid={named ? true : undefined} aria-describedby={named ? `${id}-problem` : undefined} onChange={(event) => edit(renameFlow(flow, event.target.value), "name")} className={FIELD} />
        <Problem id={`${id}-problem`}>{named}</Problem>
      </div>
      {detail.published ? <ScopeField key={JSON.stringify(detail.appliesTo)} flow={detail} workspace={workspace} kinds={context.kinds} onChanged={onChanged} />
        : <AppliesTo value={scope} onChange={onScope} kinds={context.kinds} help="From when it is published." />}
      <BlockForm fields={inspectFields(FLOW_FIELDS, flow.fields, context, flow.extra)} at={at} set={(key, value) => edit(setFlowField(flow, key, value), `flow.${key}`)} />
    </div>
  );
}
