/**
 * The plan's filter field, shared by Features on one workspace and on All workspaces: a field on
 * a wide toolbar, a button that opens it on a narrower one, its own row on a phone.
 */
import { Search, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * `overlay` (Features' one line, unified workflow): under 620px of the page an open field takes the
 * line over, its close button inside it, instead of a row of its own under the line. `"header"`
 * (a phone's title row): the button at every width, and an open field takes the whole title row
 * over, as Tasks' search does, until it is closed or emptied.
 *
 * `beside` (without `overlay`): a 38px control a phone's bar has no room for, at the end of the
 * open field's own row under 620px of the page. Not drawn above that, nor while the field is closed.
 */
export function PlanSearch({ text, onText, label = "Filter the plan", overlay = false, beside }: { text: string; onText: (text: string) => void; label?: string; overlay?: boolean | "header"; beside?: ReactNode }) {
  const [opened, setOpened] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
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
  if (overlay) {
    // Closing over the line gives focus back to the line's button, which comes back as the field goes.
    const close = () => {
      onText("");
      setOpened(false);
      requestAnimationFrame(() => button.current?.focus());
    };
    const header = overlay === "header";
    return (
      <>
        <div
          data-open={open ? "" : undefined}
          className={cn(
            header
              ? open
                ? "absolute inset-0 z-10 flex items-center gap-1.5 bg-card px-2"
                : "hidden"
              : "relative w-[200px] shrink-0",
            header
              ? null
              : open
              ? "@max-[1100px]/plan:w-[180px] @max-[620px]/plan:absolute @max-[620px]/plan:inset-0 @max-[620px]/plan:z-10 @max-[620px]/plan:flex @max-[620px]/plan:w-auto @max-[620px]/plan:items-center @max-[620px]/plan:gap-1.5 @max-[620px]/plan:bg-card @max-[620px]/plan:px-2"
              : "@max-[1100px]/plan:hidden",
          )}
          data-plan-search-field=""
        >
          <div className="relative w-full min-w-0 flex-1">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-text-tertiary" />
            <Input
              ref={input}
              aria-label={label}
              placeholder={`${label}…`}
              className={header ? "h-[38px] pl-8 text-base md:text-body" : "h-8 pl-8 @max-[620px]/plan:h-[38px] @max-[620px]/plan:text-base"}
              value={text}
              onChange={(event) => onText(event.target.value)}
              onKeyDown={(event) => {
                // Escape clears the text, and with none left closes the field; it never leaves the page.
                if (event.key !== "Escape") return;
                event.stopPropagation();
                if (text !== "") onText("");
                else if (opened) close();
                else event.currentTarget.blur();
              }}
              data-plan-filter=""
            />
          </div>
          {/* Over the line, the field carries its own way back; above 620px the line's button does. */}
          {open ? (
            <Button variant="outline" size="icon" className={cn("relative size-8 min-h-0 shrink-0", header ? "inline-flex" : "hidden @max-[620px]/plan:inline-flex")} aria-label="Close the filter" onClick={close} data-plan-search-close>
              <X aria-hidden />
            </Button>
          ) : null}
        </div>
        <Button
          ref={button}
          variant="outline"
          size="icon"
          className={cn("relative size-8 min-h-0", header ? (open ? "hidden" : "inline-flex") : cn("hidden @max-[1100px]/plan:inline-flex", open && "@max-[620px]/plan:hidden"))}
          aria-label={open ? "Close the filter" : label}
          aria-expanded={open}
          onClick={toggle}
          data-plan-search-toggle
        >
          {open ? <X aria-hidden /> : <Search aria-hidden />}
        </Button>
      </>
    );
  }
  return (
    <>
      <div className={cn("relative w-[200px] shrink-0", open ? "@max-[1100px]/plan:w-[180px] @max-[620px]/plan:order-last @max-[620px]/plan:w-full" : "@max-[1100px]/plan:hidden", open && beside && "@max-[620px]/plan:w-[calc(100%-46px)]")}>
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
      {open && beside ? <span className="hidden @max-[620px]/plan:order-last @max-[620px]/plan:block">{beside}</span> : null}
      <Button variant="outline" size="icon" className="relative hidden size-8 @max-[1100px]/plan:inline-flex @max-[620px]/plan:min-h-0 @max-[620px]/plan:before:absolute @max-[620px]/plan:before:-inset-[5px] @max-[620px]/plan:before:content-['']" aria-label={open ? "Close the filter" : label} aria-expanded={open} onClick={toggle} data-plan-search-toggle>
        {open ? <X aria-hidden /> : <Search aria-hidden />}
      </Button>
    </>
  );
}

