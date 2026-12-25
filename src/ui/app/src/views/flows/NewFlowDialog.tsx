/** New flow and Duplicate: a copy of one there is, as a draft that opens for editing. */
import { useState, type FormEvent } from "react";
import type { FlowSummary } from "../../../../../core/flow-actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { duplicateFlow } from "@/lib/api";
import { useBackToClose } from "@/lib/back-to-close";
import { cn } from "@/lib/utils";
import { AppliesTo, isPlace, NOWHERE, type Scope } from "./edit/AppliesTo";
import { FIELD, HELP, Problem } from "./edit/BlockForm";
import { flowName } from "./flows-model";

export function NewFlowDialog({ flows, from, copy, workspace, kinds, onClose, onMade }: {
  flows: readonly FlowSummary[];
  from: string;
  /** One flow was asked to be duplicated: the copy is named after it, and the name is ready to be typed over. */
  copy: boolean;
  workspace: string;
  kinds: readonly string[];
  onClose: () => void;
  /** The copy, and where the person means it to apply: the publish dialog starts from that. */
  onMade: (flow: string, scope: Scope) => void;
}) {
  const [source, setSource] = useState(from);
  const copied = flows.find(({ id }) => id === source);
  const [name, setName] = useState(copy && copied ? `${flowName(copied)} copy` : "");
  const [scope, setScope] = useState(NOWHERE);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  useBackToClose(true, onClose);
  const ready = name.trim() !== "" && isPlace(scope) && !busy;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const { flow } = await duplicateFlow({ ws: workspace, flow: source, name: name.trim() });
      onMade(flow.id, scope.trim());
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-0 p-0 sm:max-w-lg" data-new-flow-dialog="">
        <DialogTitle className="truncate border-b py-4 pr-14 pl-5">{copy && copied ? `Duplicate ${flowName(copied)}` : "New flow"}</DialogTitle>
        <DialogDescription className="sr-only">A copy of a flow, as a draft.</DialogDescription>
        <form onSubmit={submit}>
          <div className="flex flex-col gap-4 px-5 py-4">
            <label className="flex flex-col gap-1.5 text-body font-medium">Name<Input autoFocus value={name} onFocus={(event) => event.target.select()} onChange={(event) => setName(event.target.value)} className={FIELD} /></label>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="new-flow-from" className="text-body font-medium">Start from</label>
              <Select value={source} onValueChange={setSource}>
                <SelectTrigger id="new-flow-from" className={cn(FIELD, "w-full")}><SelectValue /></SelectTrigger>
                <SelectContent>{flows.map((flow) => <SelectItem key={flow.id} value={flow.id}>{flowName(flow)}</SelectItem>)}</SelectContent>
              </Select>
              <p className={HELP}>A copy of its stages, gates and outcomes. {copied?.published || copied?.builtIn ? "The original does not change." : "The original is a draft and does not change."}</p>
            </div>
            <AppliesTo value={scope} onChange={setScope} kinds={kinds} help="From when it is published. You are asked again then." />
            {refusal ? <Problem>{refusal}</Problem> : null}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
            <p className="m-0 min-w-0 flex-1 basis-56 text-label text-muted-foreground">It opens as a draft. Agents do not see it until it is published.</p>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!ready}>Create draft</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
