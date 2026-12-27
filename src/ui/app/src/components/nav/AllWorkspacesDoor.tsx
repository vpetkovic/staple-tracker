/**
 * The door a page opened for one workspace (`--single`, `--db`, `STAPLE_DB`) keeps to the rest.
 *
 * Its head is the workspace's name as words, not a menu of one, so the way to every other
 * workspace is one icon at the head's right end, where the chevrons sit on a page that can
 * switch (`layout-grid`, four tiles). The server says where this computer's page for every
 * workspace is (`/api/bootstrap` `allWorkspaces`):
 *
 *   running here     the icon is a link to it: one click. Its tooltip names the address.
 *   running, far     open on the computer at an address this device cannot reach (a phone on
 *                    the tailnet): the popover says so.
 *   not running      the icon opens a 304px popover with the command that starts one,
 *                    `staple open`, with Copy, and "Check again". A page never starts a server.
 *
 * The popover asks again each time it opens, and "Check again" asks again: the answer is a
 * fresh `/api/bootstrap`, which probes this home's recorded servers and caches nothing.
 *
 * The narrow rail's tile and the phone's pill open the same answer as a list (`DoorRows`): the
 * workspace on screen, a hairline, and the All workspaces row, which is how those two widths
 * reach All workspaces on a page that can switch.
 */
import { Check, ExternalLink, LayoutGrid } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CommandLine } from "@/components/plain/States";
import { getBootstrap } from "@/lib/api";
import { ALL_WORKSPACES_LABEL, scopeName, useSessionNav } from "@/lib/session";
import { onOpenAllWorkspacesDoor } from "@/lib/shell-events";
import type { Bootstrap } from "@/lib/types";
import { cn } from "@/lib/utils";
import { SHEET_ROW_SIZE } from "./BottomSheet";

export type DoorAnswer = NonNullable<Bootstrap["allWorkspaces"]> | null;

/** "127.0.0.1:4440" from "http://127.0.0.1:4440/": the address as a person reads it. */
export function doorAddress(url: string): string {
  return url.replace(/^[a-z]+:\/\//i, "").replace(/\/$/, "");
}

/** What the door says, from the server's answer: a link, a far page, or the command. */
export type DoorState = { kind: "link"; url: string; address: string } | { kind: "far"; address: string } | { kind: "closed" };

export function doorState(answer: DoorAnswer | undefined): DoorState {
  if (!answer) return { kind: "closed" };
  const address = doorAddress(answer.url);
  return answer.reachable ? { kind: "link", url: answer.url, address } : { kind: "far", address };
}

/** The door's tooltip and accessible name. */
export function doorLabel(state: DoorState): { tooltip: string; name: string } {
  if (state.kind === "link") return { tooltip: `${ALL_WORKSPACES_LABEL} · ${state.address}`, name: `${ALL_WORKSPACES_LABEL}, opens ${state.address}` };
  return { tooltip: ALL_WORKSPACES_LABEL, name: ALL_WORKSPACES_LABEL };
}

/**
 * The server's answer, starting from the bootstrap the page has, asked again by `check()`.
 * `checking` is true while a check is in flight.
 */
export function useDoor(): { state: DoorState; check: () => void; checking: boolean } {
  const session = useSessionNav();
  const [answer, setAnswer] = useState<DoorAnswer | undefined>(session.allWorkspaces);
  const [checking, setChecking] = useState(false);
  useEffect(() => setAnswer(session.allWorkspaces), [session.allWorkspaces]);
  const check = useCallback(() => {
    setChecking(true);
    void getBootstrap()
      .then((boot) => setAnswer(boot.allWorkspaces ?? null), () => undefined)
      .finally(() => setChecking(false));
  }, []);
  return { state: doorState(answer), check, checking };
}

/** Where the other page is, in words, for a page that cannot open it from here. */
function farSentence(host: string, address: string): string {
  return `${ALL_WORKSPACES_LABEL} is open on ${host}, at an address this device cannot reach (${address}).`;
}

/** The popover's body when the door is not a link: the command, Copy, and Check again. */
export function DoorExplainer({ state, check, checking, compact = false }: { state: DoorState; check: () => void; checking: boolean; compact?: boolean }) {
  const session = useSessionNav();
  const host = session.host?.name || "this computer";
  const remote = session.host?.remote === true;
  return (
    <div data-door-explainer className={cn("flex flex-col gap-2", compact ? "px-2 pb-2" : "")}>
      {state.kind === "far" ? (
        <p className="m-0 text-label text-text-secondary">{farSentence(host, state.address)}</p>
      ) : (
        <>
          <p className="m-0 text-label text-text-secondary">
            This page was opened for {scopeName(session)} only. To see every workspace on {remote ? host : "this computer"}, run this in a terminal{remote ? " there" : ""}:
          </p>
          <CommandLine text="staple open" className="w-full" />
        </>
      )}
      <p className="m-0 text-label text-text-tertiary">
        {state.kind === "far" ? null : <>Then this button opens it. </>}
        <button
          type="button"
          data-door-check
          onClick={check}
          disabled={checking}
          className="rounded-sm font-medium text-text-secondary underline underline-offset-2 hover:text-foreground focus-ring disabled:opacity-60 pointer-coarse:min-h-11"
        >
          {checking ? "Checking…" : "Check again"}
        </button>
      </p>
    </div>
  );
}

/** The full rail's door: a 28px icon at the head's right end. A link when it can be, else the popover. */
export function AllWorkspacesDoor() {
  const { state, check, checking } = useDoor();
  const [open, setOpen] = useState(false);
  const label = doorLabel(state);
  // The palette's "Open All workspaces" opens this popover when the door is not a link.
  useEffect(() => onOpenAllWorkspacesDoor(() => setOpen(true)), []);
  // Each time it opens it asks again.
  useEffect(() => {
    if (open) check();
  }, [open, check]);
  // "Check again" that finds a page turns the button into the link: the focus moves onto it rather than to the page's body.
  const link = useRef<HTMLAnchorElement>(null);
  const wasOpen = useRef(false);
  if (open) wasOpen.current = true;
  useEffect(() => {
    if (state.kind !== "link" || !wasOpen.current) return;
    wasOpen.current = false;
    link.current?.focus();
  }, [state.kind]);
  const iconClass =
    "relative flex size-7 shrink-0 items-center justify-center rounded-[6.4px] text-text-tertiary transition-colors hover:bg-surface-hover hover:text-foreground focus-ring-inset data-[state=open]:bg-surface-hover pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-2 pointer-coarse:before:content-['']";
  if (state.kind === "link") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <a ref={link} href={state.url} aria-label={label.name} data-all-workspaces-door="link" className={iconClass}>
            <LayoutGrid aria-hidden className="size-4" />
          </a>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label.tooltip}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button type="button" aria-label={label.name} aria-haspopup="dialog" aria-expanded={open} data-all-workspaces-door="popover" className={iconClass}>
              <LayoutGrid aria-hidden className="size-4" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label.tooltip}</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" side="bottom" sideOffset={6} className="w-[304px] p-4" data-all-workspaces-popover aria-label={ALL_WORKSPACES_LABEL}>
        <p className="m-0 mb-2 text-body font-medium text-foreground">{ALL_WORKSPACES_LABEL}</p>
        <DoorExplainer state={state} check={check} checking={checking} />
      </PopoverContent>
    </Popover>
  );
}

/** The All workspaces mark, drawn: a ring with its left half filled. The same glyph on every platform. */
export function AllWorkspacesGlyph({ className }: { className?: string }) {
  return (
    <svg aria-hidden data-all-workspaces-glyph viewBox="0 0 12 12" className={cn("size-[13px]", className)}>
      <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M6 1.4a4.6 4.6 0 0 0 0 9.2z" fill="currentColor" />
    </svg>
  );
}

/**
 * The narrow rail's popover and the phone's sheet on a page for one workspace: the workspace,
 * a hairline, then All workspaces, a link when it can be, else its one line and the command.
 */
export function DoorRows({ phone, tile }: { phone: boolean; tile: ReactNode }) {
  const session = useSessionNav();
  const { state, check, checking } = useDoor();
  // Opened, it asks again.
  useEffect(() => check(), [check]);
  const host = session.host?.name || "this computer";
  const rowClass = cn("flex w-full min-w-0 items-center text-left", phone ? SHEET_ROW_SIZE : "min-h-9 gap-2.5 rounded-lg px-2 py-1");
  // Its second line makes it a status row.
  const allClass = cn(rowClass, phone && "h-13");
  const nameClass = cn("min-w-0 truncate font-medium", !phone && "text-body");
  const line =
    state.kind === "link" ? `Opens ${state.address}` : state.kind === "far" ? `Open on ${host}, not reachable from this device` : `Not open. Run staple open on ${host}.`;
  const allBody = (
    <>
      <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
        <AllWorkspacesGlyph />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={nameClass}>{ALL_WORKSPACES_LABEL}</span>
        <span data-door-line className="truncate text-label text-text-tertiary">{line}</span>
      </span>
    </>
  );
  return (
    <div data-door-rows className={cn("flex flex-col", phone ? "" : "p-1")}>
      <div className={rowClass} aria-current="true">
        {tile}
        <span className={cn(nameClass, "flex-1")}>{scopeName(session)}</span>
        <Check aria-hidden className="size-4 shrink-0 text-foreground" />
      </div>
      <div role="separator" className="-mx-1 my-1 h-px bg-border" />
      {state.kind === "link" ? (
        <a href={state.url} data-all-workspaces-door="link" aria-label={doorLabel(state).name} className={cn(allClass, "hover:bg-surface-hover focus-ring-inset")}>
          {allBody}
          <ExternalLink aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        </a>
      ) : (
        <>
          <div className={allClass} data-all-workspaces-door="closed">
            {allBody}
          </div>
          <div className={phone ? "px-1" : undefined}>
            <DoorExplainer state={state} check={check} checking={checking} compact />
          </div>
        </>
      )}
    </div>
  );
}
