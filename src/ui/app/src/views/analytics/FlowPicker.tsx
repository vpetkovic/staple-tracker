/** The Flows lens' own control, beside the period: which flow the figures are for, and which of its versions. */
import { ChevronDown, Workflow } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { FlowAsk, FlowChoice } from "@/lib/analytics-api";
import { cn } from "@/lib/utils";
import { flowInView, flowKey, flowName } from "./flows-data";

export function FlowPicker({ flows, value, onChange, className }: { flows: readonly FlowChoice[]; value: FlowAsk; onChange: (next: FlowAsk) => void; className: string }) {
  const flow = flowInView(flows, value.flow ?? "");
  const version = flow?.versions.find(({ versionId }) => versionId === value.version);
  const versionWords = version ? `v${version.number}` : "all versions";
  const several = new Set(flows.map(({ workspace }) => workspace)).size > 1;
  // Two workspaces can have a flow of one name: with several on the list, the one chosen says whose it is.
  const place = flow && several ? flow.workspace : null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Flow: ${flow ? `${flowName(flow)}${place ? ` in ${place}` : ""}, ${versionWords}` : "All flows"}`} className={className} data-flow-picker>
          <Workflow aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
          <span className="truncate">{flow ? flowName(flow) : "All flows"}</span>
          {place ? <span className="max-w-[45%] shrink-0 truncate font-normal text-muted-foreground">{place}</span> : null}
          {flow ? <span className={cn("font-normal whitespace-nowrap text-muted-foreground", !version && "lg:max-xl:hidden")}>{versionWords}</span> : null}
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[min(28rem,70dvh)] w-64 overflow-y-auto">
        {flows.length > 1 ? (
          <DropdownMenuRadioGroup value={flow ? flowKey(flow) : ""} onValueChange={(next) => onChange(next ? { flow: next } : {})}>
            <DropdownMenuRadioItem value="" className="text-body">All flows</DropdownMenuRadioItem>
            {flows.map((each) => (
              <DropdownMenuRadioItem key={flowKey(each)} value={flowKey(each)} className="text-body">
                <span className="min-w-0 truncate">{flowName(each)}</span>
                {several ? <span className="ml-auto shrink-0 pl-3 text-label text-muted-foreground">{each.workspace}</span> : null}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        ) : null}
        {flow ? (
          <>
            {flows.length > 1 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="truncate text-label text-muted-foreground">Versions of {flowName(flow)}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={version?.versionId ?? ""} onValueChange={(next) => onChange({ flow: flowKey(flow), ...(next ? { version: next } : {}) })}>
              <DropdownMenuRadioItem value="" className="text-body">All versions</DropdownMenuRadioItem>
              {[...flow.versions].reverse().map(({ versionId, number }) => (
                <DropdownMenuRadioItem key={versionId} value={versionId} className="text-body">v{number}</DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
