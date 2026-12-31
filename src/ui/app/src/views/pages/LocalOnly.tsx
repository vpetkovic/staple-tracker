import { HardDrive } from "lucide-react";

export function LocalOnly() {
  return (
    <p className="m-0 flex shrink-0 items-start gap-2 border-t bg-surface-sunken px-3 py-2 text-label text-text-secondary" data-pages-local="">
      <HardDrive aria-hidden className="mt-px size-3.5 shrink-0" />
      <span>Pages stay on this computer. Your tickets sync; pages do not yet.</span>
    </p>
  );
}
