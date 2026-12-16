/**
 * MOUNT POINT — the create dialog.
 *
 * Already rendered once in App.tsx, above the shell and outside every view, which is
 * what lets the dialog sit over any view and over the detail drawer without either
 * owning it.
 *
 * This file owns exactly two things — the ways in, and the open flag. The form lives in
 * CreateIssueDialog and is only mounted while open, so its state resets between opens
 * and a half-typed task never comes back from a previous session.
 *
 * Two ways in, deliberately:
 *   - `c`, the convention every issue tracker shares;
 *   - a visible control, because a keyboard-only affordance is undiscoverable.
 *
 * THE VISIBLE CONTROL IS THE FIRST ROW OF THE NAVIGATION RAIL. It was once a floating
 * pill in the bottom-right corner, then a button in the header; it is now the full-width
 * "New task" at the top of the rail (`components/nav/NavRail.tsx`), which reaches this
 * state through `lib/shell-events`, so the open flag stays here rather than being lifted
 * into a component that does not care about it.
 */
import { useEffect, useRef, useState } from "react";
import { floatingSurfaceIsOpen, isTyping } from "@/lib/keyboard";
import { canCreateTask, useOptionalSession } from "@/lib/session";
import { onOpenCreateIssue, type CreateIssueRequest } from "@/lib/shell-events";
import { lazyNamed } from "@/lib/lazy";
import { useBackToClose } from "@/lib/back-to-close";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { ideasOffered } from "@/lib/unified-views";

/** The create dialog loads the first time it opens. */
const CreateIssueDialog = lazyNamed(() => import("./CreateIssueDialog"), "CreateIssueDialog").Component;
/** New idea's capture (the unified workflow's create menu and `I`), loaded the first time it opens. */
const CaptureIdeaDialog = lazyNamed(() => import("./CaptureIdeaDialog"), "CaptureIdeaDialog").Component;

/**
 * The bare letter a key press asks the create mount for, or null. `C` is New task, as it always
 * was. While the unified workflow is on, `E` is New epic and `I` New idea (where this page can
 * capture one), as the create menu teaches; off, they are nobody's, as before.
 */
export function createKeyRequest(key: string, scope: { unified: boolean; ideas: boolean }): CreateIssueRequest | null {
  const letter = key.toLowerCase();
  if (key.length !== 1) return null;
  if (letter === "c") return {};
  if (!scope.unified) return null;
  if (letter === "e") return { kind: "epic" };
  if (letter === "i" && scope.ideas) return { idea: true };
  return null;
}

/** Is the key's target a row that keeps its own letters (an Inbox row: `e` dismisses it)? */
function ownsLetters(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-attention-row]") !== null;
}

export function CreateIssueMount() {
  const [open, setOpen] = useState(false);
  /** The kind a caller asked for (`openCreateIssue({ kind })`); the C key asks for none. */
  const [kind, setKind] = useState<string | undefined>(undefined);
  /** An idea to capture rather than a ticket to create (`openCreateIssue({ idea: true })`). */
  const [idea, setIdea] = useState(false);
  // Phone Back closes the form (lib/back-to-close.ts).
  useBackToClose(open, () => setOpen(false));
  /**
   * With no workspace to put a task in (the first run), neither way in opens the form: the page
   * offers no New task, and C does nothing. Read through a ref so the listeners stay put.
   */
  const session = useOptionalSession();
  const allowed = useRef(true);
  allowed.current = session === null || canCreateTask(session);
  // The experiment and whether this page can capture an idea, for the E and I keys.
  const letters = useRef({ unified: false, ideas: false });
  letters.current = { unified: unifiedWorkflowOn(session?.labs), ideas: session !== null && ideasOffered(session) };

  useEffect(
    () =>
      onOpenCreateIssue((request) => {
        if (!allowed.current) return;
        setKind(request.kind);
        setIdea(request.idea === true);
        setOpen(true);
      }),
    [],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const request = createKeyRequest(event.key, letters.current);
      if (request === null) return;
      // A modifier means the user meant cmd-C / ctrl-C / alt-C, none of which are ours.
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // `isTyping`: a bare letter must not fire out of a text box. `floatingSurfaceIsOpen`:
      // a dialog, menu, select or popover owns the key while it is up. A second dialog
      // over the palette would trap focus between the two, and one over a row's menu
      // would stack on top of it. The menu content happens to stop keydown on its own
      // (components/ui/dropdown-menu.tsx); this guard must not lean on that.
      if (isTyping(event.target) || floatingSurfaceIsOpen()) return;
      // E or I a page already acted on is that page's, and so is any letter on a focused Inbox row,
      // where `e` means dismiss even on a row that cannot be (an approval): it must never open
      // New epic instead. C is untouched by this, as it always was.
      if ((request.kind !== undefined || request.idea === true) && (event.defaultPrevented || ownsLetters(event.target))) return;
      if (!allowed.current) return;
      event.preventDefault();
      setKind(request.kind);
      setIdea(request.idea === true);
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Mounted only while open: the form's state resets with it, by construction.
  if (!open) return null;
  if (idea) return <CaptureIdeaDialog open onOpenChange={setOpen} />;
  return <CreateIssueDialog open onOpenChange={setOpen} initialKind={kind} />;
}
