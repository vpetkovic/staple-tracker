/** The flow as Staple keeps it: read, with Copy, and never written by hand. */
import { useMemo, useState } from "react";
import { indentedJson } from "../../../../../../core/flows/json-source";
import type { Flow } from "../../../../../../core/flows/model";
import { serializeFlow } from "../../../../../../core/flows/stored-form";
import { Button } from "@/components/ui/button";

export function StoredForm({ flow }: { flow: Flow }) {
  const [copied, setCopied] = useState<string | null>(null);
  const words = useMemo(() => indentedJson(serializeFlow(flow)), [flow]);
  return (
    <div className="flex flex-col gap-3 p-4" data-stored-form="">
      <div className="flex items-start gap-3">
        <p className="m-0 flex-1 text-label text-muted-foreground">The stored form. Staple writes it; it is not edited by hand.</p>
        <Button type="button" variant="outline" size="sm" className="h-7 min-h-0" onClick={() => void navigator.clipboard?.writeText(words).then(() => setCopied(words), () => undefined)}>{copied === words ? "Copied" : "Copy"}</Button>
      </div>
      <pre tabIndex={0} aria-label="The stored form" className="focus-ring-inset m-0 overflow-x-auto rounded-lg border bg-surface-sunken p-3 font-mono text-[11px] leading-[17px]">{words}</pre>
    </div>
  );
}
