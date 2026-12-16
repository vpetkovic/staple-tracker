/**
 * The plan's filter field, shared by Features on one workspace and on All workspaces: a field on
 * a wide toolbar, a button that opens it on a narrower one, its own row on a phone.
 */
import { Search, X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export function PlanSearch({ text, onText, label = "Filter the plan" }: { text: string; onText: (text: string) => void; label?: string }) {
  const [opened, setOpened] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // A filter that is on is never hidden behind the button.
  const open = opened || text !== "";
  const toggle = () => {
    if (open) {
      onText("");
      setOpened(false);
      return;
    }
    setOpened(true);
    requestAnimationFrame(() => input.current?.focus());
  };
  return (
    <>
      <div className={cn("relative w-[200px] shrink-0", open ? "@max-[1100px]/plan:w-[180px] @max-[620px]/plan:order-last @max-[620px]/plan:w-full" : "@max-[1100px]/plan:hidden")}>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-text-tertiary" />
        <Input
          ref={input}
          aria-label={label}
          placeholder={`${label}…`}
          className="h-8 pl-8 @max-[620px]/plan:h-[38px] @max-[620px]/plan:text-base"
          value={text}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && text !== "") onText("");
          }}
        />
      </div>
      <Button variant="outline" size="icon" className="relative hidden size-8 @max-[1100px]/plan:inline-flex @max-[620px]/plan:min-h-0 @max-[620px]/plan:before:absolute @max-[620px]/plan:before:-inset-[5px] @max-[620px]/plan:before:content-['']" aria-label={open ? "Close the filter" : label} aria-expanded={open} onClick={toggle} data-plan-search-toggle>
        {open ? <X aria-hidden /> : <Search aria-hidden />}
      </Button>
    </>
  );
}

