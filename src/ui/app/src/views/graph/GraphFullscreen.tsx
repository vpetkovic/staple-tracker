import { Dialog } from "radix-ui";
import { useCallback, useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { panelClass } from "@/detail/drawer";
import { useDetailFrame } from "@/detail/use-detail-frame";
import { useBackToClose } from "@/lib/back-to-close";
import { lazyNamed } from "@/lib/lazy";
import { pinSelection, SessionContext, useSession, type Selection } from "@/lib/session";
import { LoadingState } from "../ViewChrome";

const Panel = lazyNamed(() => import("@/detail/IssueDetailPanel"), "IssueDetailPanel", <LoadingState rows={6} />);

/** The frame itself becomes fixed. Moving a mounted graph into a portal
 * still forces a style and layout pass through every card in the drawing. */
export function GraphFullscreen({ open, onClose, frame, children }: {
  open: boolean;
  onClose: () => void;
  frame: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  useBackToClose(open, onClose);
  useLayoutEffect(() => {
    const root = frame.current;
    if (!open || !root) return;
    const restore: Array<() => void> = [];
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // A tab's fill-mode: both can keep a fixed containing block even after
    // its translate has finished. Neutralize only our own entry animations.
    for (let host = root.parentElement; host && host !== document.body; host = host.parentElement) {
      if (host.matches(".tab-fade-in, .staple-detail-panel")) {
        for (const animation of host.getAnimations()) {
          if (animation instanceof CSSAnimation && /^(tab-fade-in|staple-detail-(drawer|sheet)-in)$/.test(animation.animationName)) {
            animation.cancel();
          }
        }
        const style = host.style;
        const transform = style.transform;
        if (transform) {
          style.transform = "none";
          restore.push(() => { style.transform = transform; });
        }
      }
    }
    // Only existing siblings become inert. Menus and nested detail dialogs
    // portalled above this frame retain their own focus and Escape handling.
    for (let child: HTMLElement = root; child.parentElement; child = child.parentElement) {
      for (const sibling of child.parentElement.children) {
        if (sibling === child || !(sibling instanceof HTMLElement) || sibling.inert) continue;
        sibling.inert = true;
        restore.push(() => { sibling.inert = false; });
      }
      if (child.parentElement === document.body) break;
    }
    const focus = (selector: string) => root.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    focus('[data-testid="graph-canvas"]');
    if (!root.contains(document.activeElement)) focus("button:not(:disabled)");
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented) return;
      const controls = Array.from(root.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]"))
        .filter((item) => item.tabIndex >= 0 && !item.matches(":disabled") && item.getClientRects().length);
      const first = controls[0];
      const last = controls.at(-1);
      if (event.target !== (event.shiftKey ? first : last)) return;
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus({ preventScroll: true });
    };
    root.addEventListener("keydown", trap);
    return () => {
      root.removeEventListener("keydown", trap);
      for (const reset of restore) reset();
      document.body.style.overflow = overflow;
      // React restores the old selection at the end of its mutation phase.
      queueMicrotask(() => {
        if (root.isConnected && !root.hasAttribute("data-graph-fullscreen")) focus("[data-graph-fullscreen-toggle]");
      });
    };
  }, [open, frame]);
  return children;
}

/** On Map and Connections the shell selection already owns the underlying
 * record. Changing it would unmount the graph. Scope the real detail panel's
 * navigation and identity pin to a second dialog until the reader returns.
 *
 * The frame around the panel is the shell drawer's (detail/use-detail-frame.ts): J/K and
 * Alt+↑/↓ over the list, the drawer's history and Alt+← Back, the remembered mode, focus
 * returning to the ticket's row (else to the canvas), the dialog's name and the polite
 * announcement. Its keys stop here: the shell drawer this may be nested in sees them already
 * handled, and the graph behind ignores keys while this is open. */
export function GraphDetail({ initial, close, restoreFocus }: { initial: Selection; close: () => void; restoreFocus: () => void }) {
  const session = useSession();
  const [selection, setSelection] = useState(initial);
  useBackToClose(true, close);
  const open = useCallback((workspace: string, ref: string) => setSelection({ workspace, ref }), []);
  const pin = useCallback((workspace: string, ref: string, id: string) =>
    setSelection((current) => pinSelection(current, { workspace, ref, id }) ?? current), []);
  const frame = useDetailFrame({ selection, order: session.visibleOrder, rows: session.issues.data, open, pin });
  const { presentation } = frame;
  return (
    <Dialog.Root open onOpenChange={(next) => { if (!next) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay data-mode={presentation} className="staple-detail-scrim" />
        <Dialog.Content
          data-detail-overlay="" data-mode={presentation} aria-describedby={undefined}
          onCloseAutoFocus={(event) => { event.preventDefault(); if (!frame.returnFocus()) restoreFocus(); }}
          className={`staple-detail-panel fixed z-50 flex flex-col overflow-hidden bg-card text-foreground shadow-xl outline-none ${panelClass(presentation)}`}
          onEscapeKeyDown={frame.onEscapeKeyDown}
          onKeyDown={frame.onKeyDown}
        >
          <Dialog.Title className="sr-only">{frame.label}</Dialog.Title>
          <p role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-detail-announcer="">{frame.announcement}</p>
          <SessionContext.Provider value={{ ...session, selection, open, close, pin }}>
            <Panel.Component key={`${selection.workspace}:${selection.ref}`} selection={selection}
              mode={frame.mode} presentation={presentation} onToggleMode={frame.toggleMode}
              nav={frame.nav} back={frame.back} drawerTabs={frame.drawerTabs}
              onNavigate={frame.navigate}
              onClose={close} onAuthError={() => { /* The API broadcasts to the shell. */ }} />
          </SessionContext.Provider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
