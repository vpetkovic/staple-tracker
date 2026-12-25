/**
 * Where a flow applies: nowhere, everywhere nothing nearer says otherwise, one task type, or one ticket,
 * epic or milestone and what is in it. A flow is put somewhere once it has a version to give there, so what
 * is chosen for one without any is kept by this browser and said as it is published.
 */
import { useId, useState } from "react";
import type { FlowSummary } from "../../../../../../core/flow-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError, scopeFlow } from "@/lib/api";
import { kindLabel } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { FIELD, HELP, Problem } from "./BlockForm";

/** As `staple flow scope` takes it: `none`, `workspace`, `kind:bug`, or the ref of a ticket, an epic or a milestone. */
export type Scope = string;
export const NOWHERE: Scope = "none";
const ISSUE = "issue";
const isIssue = (scope: Scope): boolean => scope !== NOWHERE && scope !== "workspace" && !scope.startsWith("kind:");

/** Whether it says a place. A ticket's still needs its ref. */
export const isPlace = (scope: Scope): boolean => scope.trim() !== "";

/** Where the flow applies now. One that applies at several places is said by the first. */
export function scopeOf(flow: Pick<FlowSummary, "appliesTo">): Scope {
  const place = flow.appliesTo[0];
  return !place ? NOWHERE : place.kind === "workspace" ? "workspace" : place.kind === "kind" ? `kind:${place.id}` : place.ref;
}

const key = (workspace: string, flow: string) => `staple:flows:applies-to:v1:${workspace}:${flow}`;
export function rememberScope(workspace: string, flow: string, scope: Scope): void {
  try {
    if (scope === NOWHERE) window.localStorage.removeItem(key(workspace, flow));
    else window.localStorage.setItem(key(workspace, flow), scope);
  } catch {
    /* only what the publish dialog starts from */
  }
}
export function rememberedScope(workspace: string, flow: string): Scope {
  try {
    return window.localStorage.getItem(key(workspace, flow)) || NOWHERE;
  } catch {
    return NOWHERE;
  }
}

export function AppliesTo({ value, onChange, kinds, problem, help }: { value: Scope; onChange: (scope: Scope) => void; kinds: readonly string[]; problem?: string | null; help?: string }) {
  const id = useId();
  const chosen = isIssue(value) ? ISSUE : value;
  // A task type that is gone since is still said.
  const types = chosen.startsWith("kind:") && !kinds.includes(chosen.slice(5)) ? [...kinds, chosen.slice(5)] : kinds;
  const described = [help && `${id}-help`, problem && `${id}-problem`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-applies-to="">
      <label htmlFor={id} className="text-body font-medium">Applies to</label>
      <Select value={chosen} onValueChange={(next) => onChange(next === ISSUE ? "" : next)}>
        <SelectTrigger id={id} aria-describedby={described} className={cn(FIELD, "w-full")}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NOWHERE}>Nothing yet</SelectItem>
          <SelectItem value="workspace">Workspace default</SelectItem>
          {types.map((kind) => <SelectItem key={kind} value={`kind:${kind}`}>Task type: {kindLabel(kind)}</SelectItem>)}
          <SelectItem value={ISSUE}>A ticket, epic or milestone</SelectItem>
        </SelectContent>
      </Select>
      {chosen === ISSUE ? <Input aria-label="The ticket, epic or milestone it applies to" placeholder="APP-12" autoCapitalize="characters" autoComplete="off" value={value} onChange={(event) => onChange(event.target.value)} aria-invalid={problem ? true : undefined} aria-describedby={described} className={cn(FIELD, "font-mono")} /> : null}
      {help ? <p id={`${id}-help`} className={HELP}>{help}</p> : null}
      <Problem id={`${id}-problem`}>{problem}</Problem>
    </div>
  );
}

/** The other flow a place belongs to, from a refusal that asks whether to take it. */
export const takesPlace = (error: unknown): boolean => error instanceof ApiError && error.detail?.confirm === "replace";

/** Of a published flow, which applies or stops applying at once: it is no part of a version. */
export function ScopeField({ flow, workspace, kinds, onChanged }: { flow: FlowSummary; workspace: string; kinds: readonly string[]; onChanged: () => void }) {
  const now = scopeOf(flow);
  const [scope, setScope] = useState(now);
  const [refusal, setRefusal] = useState<{ message: string; replace: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const apply = async (replace: boolean) => {
    setBusy(true);
    setRefusal(null);
    try {
      await scopeFlow({ ws: workspace, flow: flow.id, scope: scope.trim(), ...(replace ? { replace } : {}) });
      onChanged();
    } catch (error) {
      setRefusal({ message: error instanceof Error ? error.message : String(error), replace: takesPlace(error) });
    } finally {
      setBusy(false);
    }
  };
  const changed = scope.trim() !== now;
  return (
    <div className="flex flex-col gap-2">
      <AppliesTo value={scope} onChange={(next) => { setScope(next); setRefusal(null); }} kinds={kinds} problem={refusal && !refusal.replace ? refusal.message : null} help={flow.appliesTo.length > 1 ? "It applies at several places. Choosing one here replaces them all." : "Not part of a version: changing it takes effect at once."} />
      {changed ? (
        <div className="flex flex-col gap-2 rounded-lg border bg-surface-sunken px-3 py-2.5 text-label text-text-secondary">
          <p className="m-0">{refusal?.replace ? "Another flow applies there. Tickets claimed from then on follow this one instead." : scope === NOWHERE ? "Tickets already on it stay. No other follows it." : `Tickets claimed from now on follow v${flow.published?.number ?? 1} there.`}</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" className="h-7 min-h-0" disabled={busy || !isPlace(scope)} onClick={() => void apply(refusal?.replace === true)}>{refusal?.replace ? "Take its place" : "Apply now"}</Button>
            <Button type="button" size="sm" variant="outline" className="h-7 min-h-0" disabled={busy} onClick={() => { setScope(now); setRefusal(null); }}>Cancel</Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
