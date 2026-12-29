import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

/** The command inside a fix, in a chip with Copy. No clipboard over plain HTTP: then it selects the text. */
export function FixCommand({ command }: { command: string | null }) {
  const chip = useRef<HTMLElement>(null);
  const [done, setDone] = useState<"copied" | "selected" | null>(null);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), 2000);
    return () => clearTimeout(timer);
  }, [done]);
  if (!command) return null;
  const select = () => {
    try {
      const range = document.createRange();
      range.selectNodeContents(chip.current!);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      setDone("selected");
    } catch {
      // Nothing to fall back to; the command is still on screen to copy by hand.
    }
  };
  const copy = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(command);
        setDone("copied");
        return;
      }
    } catch {
      // Refused (no permission, insecure context): select it instead.
    }
    select();
  };
  return (
    <div className="flex min-w-0 items-center gap-1 pt-0.5">
      <code ref={chip} className="min-w-0 rounded-md border bg-background px-2 py-1 font-sans text-label wrap-anywhere select-all">
        {command}
      </code>
      <Button variant="ghost" size="icon" aria-label="Copy command" title={done === "selected" ? "Selected. Press Ctrl+C or ⌘C to copy" : "Copy command"} onClick={() => void copy()} className="relative size-8 min-h-0 shrink-0 rounded-lg text-text-tertiary hover:text-foreground pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5">
        {done === "copied" ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
      </Button>
      <span role="status" className="sr-only">
        {done === "copied" ? "Copied" : done === "selected" ? "Command selected. Press Ctrl+C or ⌘C to copy." : ""}
      </span>
    </div>
  );
}
