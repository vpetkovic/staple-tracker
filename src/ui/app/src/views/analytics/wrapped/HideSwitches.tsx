/** What a picture or the Markdown leaves out before it leaves the computer. */
import { cn } from "@/lib/utils";
import type { Hiding } from "./chapters";

export function HideSwitches({ hide, onHide }: { hide: Hiding; onHide: (next: Hiding) => void }) {
  return (
    <div className="flex flex-col">
      <Switch label="Hide names" about="Workspaces become letters, titles become ticket numbers." on={hide.names} onChange={(names) => onHide({ ...hide, names })} />
      <Switch label="Hide money" about="Spend and cost are left out. The return stays." on={hide.money} onChange={(money) => onHide({ ...hide, money })} />
    </div>
  );
}

function Switch({ label, about, on, onChange }: { label: string; about: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="focus-ring-inset flex min-h-0 w-full items-center gap-3 rounded-md border-t py-2.5 text-left first:border-t-0 pointer-coarse:py-3">
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium">{label}</span>
        <span className="block text-label text-muted-foreground">{about}</span>
      </span>
      <span aria-hidden className={cn("flex h-5 w-8 shrink-0 items-center rounded-full p-0.5 transition-colors", on ? "justify-end bg-foreground forced-colors:bg-[Highlight]" : "justify-start bg-surface-active forced-colors:border")}>
        <span className="size-4 rounded-full bg-background shadow-xs" />
      </span>
    </button>
  );
}
