/**
 * What is open beside the diagram: a stage or a ticket. One panel, its crumbs saying which: flow › stage ›
 * ticket. On a phone the same two views are the body of a sheet.
 */
import { ArrowUpRight, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { FlowTrail as Trail } from "../../../../../core/flow-tickets";
import { TAP } from "@/components/flows/ticket-words";
import { useTrail } from "@/components/flows/use-trail";
import { Button } from "@/components/ui/button";
import type { AuthError } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The desk's panel round one of the views. Focus comes to its title, and goes back to what opened it. */
export function FlowPanel({ crumbs, onOpenTicket, onClose, children, focusKey, over }: {
  crumbs: readonly { label: string; onClick?: () => void; mono?: boolean }[];
  onOpenTicket?: () => void;
  onClose: () => void;
  children: ReactNode;
  /** What is open: another one takes the focus again. */
  focusKey: string;
  /** It lies over the page, which has no room beside it. */
  over: boolean;
}) {
  const host = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  const [asked, landed] = [useRef<string | null>(null), useRef<string | null>(null)];
  // After every render: a ticket's title comes with its trail, some time after the panel opened.
  useEffect(() => {
    const active = document.activeElement;
    const within = host.current?.contains(active) === true;
    if (asked.current !== focusKey) {
      asked.current = focusKey;
      // One thing opened from inside another's panel goes back to what opened the first.
      if (!within) opener.current = active;
    }
    const title = landed.current === focusKey ? null : host.current?.querySelector<HTMLElement>(`[data-panel-title="${CSS.escape(focusKey)}"]`);
    if (!title) return;
    landed.current = focusKey;
    // Whoever moved on while it loaded stays where they are.
    if (within || active === opener.current || active === document.body) title.focus({ preventScroll: true });
  });
  useEffect(() => () => {
    if (document.activeElement !== document.body) return;
    // A decision can have moved the row that opened it to another group, or off the diagram.
    const back = opener.current?.isConnected && opener.current !== document.body ? opener.current
      : document.querySelector(`[data-flow-row="${CSS.escape(asked.current ?? "")}"]`) ?? document.querySelector('[data-flow-row][tabindex="0"]');
    if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  }, []);
  return (
    <aside ref={host} aria-label="Details" data-flow-panel="" data-over={over ? "" : undefined} className="staple-flow-panel flex min-h-0 flex-col border-l bg-card">
      <nav aria-label="Where this is" className="flex h-11 shrink-0 items-center gap-1 pr-2 pl-4 text-label text-text-tertiary">
        <ol role="list" className="m-0 flex min-w-0 flex-1 items-center gap-1 p-0">
          {crumbs.map(({ label, onClick, mono }, index) => (
            <li key={index} className={cn("flex min-w-0 items-center gap-1", index === crumbs.length - 1 && "shrink-0 text-foreground")}>
              {index > 0 ? <span aria-hidden>›</span> : null}
              {onClick ? <button type="button" onClick={onClick} className={cn(TAP, "focus-ring truncate rounded-sm hover:text-foreground")}>{label}</button> : <span aria-current={index === crumbs.length - 1 ? "page" : undefined} className={cn("truncate", mono && "font-mono text-[11px]")}>{label}</span>}
            </li>
          ))}
        </ol>
        {onOpenTicket ? <Button variant="ghost" size="icon-xs" aria-label="Open the ticket" title="Open the ticket (O)" onClick={onOpenTicket} className={cn(TAP, "text-text-tertiary hover:text-foreground")}><ArrowUpRight aria-hidden /></Button> : null}
        <Button variant="ghost" size="icon-xs" aria-label="Close" title="Close (Esc)" onClick={onClose} className={cn(TAP, "text-text-tertiary hover:text-foreground")}><X aria-hidden /></Button>
      </nav>
      {children}
    </aside>
  );
}

/** The way a ticket on the diagram took, read once it is pointed at for a moment: a pointer that crosses the stages asks for none. */
export function usePeek(workspace: string, version: number, onAuthError: (error: AuthError) => void): { peeked: { ticket: string; steps: Trail["steps"] } | null; onPeek: (ref: string | null) => void } {
  const [ref, setRef] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onPeek = useCallback((next: string | null) => {
    clearTimeout(timer.current);
    if (next === null) setRef(null);
    else timer.current = setTimeout(() => setRef(next), 80);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  const { data } = useTrail(workspace, ref, version, onAuthError);
  return { peeked: useMemo(() => (ref !== null && data ? { ticket: ref, steps: data.steps } : null), [ref, data]), onPeek };
}
