import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PluginProvider } from "@/integrations/connection-status";
import { ProviderMark } from "@/integrations/parts";
import { ApiError, integrationConfigure } from "@/lib/api";
import type { ConfigValues, FieldProblem } from "../../../../../core/plugins/config-schema";
import { InlineError } from "../form/primitives";

const action = "relative min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2";

export function PluginConnectionForm({ provider, ws, onCancel, onSaved, onDirtyChange }: {
  provider: PluginProvider;
  ws?: string;
  onCancel: () => void;
  onSaved: () => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [problems, setProblems] = useState<FieldProblem[]>([]);

  // Native autofocus can put the first label behind the phone sheet header.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      form.current?.querySelector<HTMLElement>("input, select, button")?.focus({ preventScroll: true });
      const bounds = form.current?.getBoundingClientRect();
      if (bounds && (bounds.top < 64 || bounds.bottom > window.innerHeight - 64))
        form.current?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !form.current?.contains(event.target as Node)) return;
      event.stopPropagation();
      event.preventDefault();
      onCancel();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [onCancel]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const config: ConfigValues = {};
    for (const field of provider.config) {
      const value = data.get(field.key);
      if (field.type === "boolean") config[field.key] = data.has(field.key);
      else if (typeof value === "string" && value !== "") config[field.key] = field.type === "number" ? Number(value) : value;
    }
    setError("");
    setProblems([]);
    setPending(true);
    try {
      await integrationConfigure({ action: "configure", providerId: provider.id, config }, ws);
      await onSaved();
    } catch (caught) {
      const fields = caught instanceof ApiError ? caught.detail?.fields : null;
      if (Array.isArray(fields) && fields.length && fields.every(p => provider.config.some(f => f.key === p.field))) {
        setProblems(fields);
        document.getElementById(id + fields[0].field)?.focus();
      } else setError(caught instanceof Error ? caught.message : String(caught));
      setPending(false);
    }
  }

  return (
    <form ref={form} onSubmit={submit} onChange={() => onDirtyChange(true)} noValidate className="scroll-mt-20 space-y-3" aria-labelledby={id}>
      <div className="flex items-center gap-3">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-background">
          <ProviderMark providerId={provider.id} className="size-4" />
        </span>
        <p id={id} title={provider.id} className="min-w-0 text-body font-medium wrap-anywhere">Connect {provider.label}</p>
      </div>
      <div className="space-y-3 @min-[30rem]:ml-10">
        <div className="grid gap-3 @min-[30rem]:grid-cols-2">
          {provider.config.map((field) => {
            const fieldId = id + field.key;
            const problem = problems.find(p => p.field === field.key);
            const help = [field.description, field.type === "envVar" && "Name of the variable, not the secret itself."].filter(Boolean).join(" ");
            const common = {
              id: fieldId, name: field.key, "aria-required": field.required,
              "aria-invalid": Boolean(problem),
              "aria-describedby": [help && fieldId + "-help", problem && fieldId + "-error"].filter(Boolean).join(" ") || undefined,
            };
            const label = <Label htmlFor={fieldId} className="min-w-0 gap-1 text-label leading-snug font-medium wrap-anywhere">
              {field.label}{field.required && <span aria-hidden className="text-text-tertiary">*</span>}
            </Label>;
            return (
              <div key={field.key} className="min-w-0 space-y-1.5 wrap-anywhere">
                {field.type === "boolean" ? (
                  <div className="flex min-h-9 items-center gap-2">
                    <input {...common} type="checkbox" defaultChecked={field.default} className="focus-ring size-4 shrink-0 accent-foreground text-base md:text-body" />
                    {label}
                  </div>
                ) : <>
                  {label}
                  {field.type === "enum" ? (
                    <select {...common} defaultValue={field.default ?? ""} className="focus-ring h-9 w-full min-w-0 rounded-md border bg-field px-2 text-base md:text-body">
                      <option value="">Choose…</option>
                      {field.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : (
                    <Input {...common} defaultValue={field.default} type={field.type === "number" ? "number" : "text"}
                      placeholder={field.placeholder} autoComplete="off" spellCheck={false} className="min-h-0 text-base md:text-body" />
                  )}
                </>}
                {help && <p id={fieldId + "-help"} className="text-label text-muted-foreground">{help}</p>}
                {problem && <InlineError id={fieldId + "-error"}>{field.label} {problem.message}</InlineError>}
              </div>
            );
          })}
        </div>
        {error && <InlineError>{error}</InlineError>}
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={pending} className={action}>
            {pending && <Loader2 aria-hidden className="size-3.5 animate-spin" />}Save
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onCancel} className={action}>Cancel</Button>
        </div>
      </div>
    </form>
  );
}
