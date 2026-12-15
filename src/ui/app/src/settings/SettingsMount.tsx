/**
 * MOUNT POINT — the settings dialog. O7b (STA-141); R6b (STA-177) gave it a URL.
 *
 * The same shape as `CreateIssueMount`, and for the same reasons: rendered once in
 * App.tsx above the shell so it survives view switches and can sit over the detail
 * drawer, opened through a `lib/shell-events` verb so the open flag stays here rather
 * than being lifted into the header that happens to have the button, and mounted ONLY
 * while open so a half-typed new status id does not come back next time.
 *
 * ── THE URL IS THE OPEN FLAG ──────────────────────────────────────────────────────────
 *
 * Since R6b the flag is not a boolean but the `?settings` parameter, read through
 * `readSettingsRoute`, with `settings-ws` naming the workspace the per-workspace sections
 * edit. Four things can change them and all four go through the URL first:
 *
 *   the gear / the palette  — pushes ONE history entry carrying `?settings`;
 *   selecting a category    — replaces that entry with `?settings=<id>` (no new entry,
 *                             so Back still means "the page I was on");
 *   the workspace picker    — replaces it with `settings-ws=<slug>`, same reason;
 *   Back / forward          — `popstate` re-reads the URL, which is what closes the
 *                             shell on Back and reopens it on Forward. Back is held
 *                             for the dialog's guard: the entry goes back on and the
 *                             dialog leaves as the X does, asking over unsaved edits.
 *
 * Closing with the X or Esc pops the entry this mount pushed, so the URL and the dialog
 * cannot disagree; a deep-link arrival pushed nothing, so the parameter is stripped in
 * place instead. `closeAction` in settings-shell.ts is that choice, and it is tested.
 *
 * No bare-letter keyboard shortcut. `c` earned one because creating a task is the thing
 * you do twenty times a day; editing the workspace's settings is a thing you do twice a
 * year, and spending another single letter on it would take that letter away from
 * something that deserves it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  afterHistorySettles,
  leaveOverlays,
  overlayEntryIsOpen,
  popOverlay,
  pushOverlayEntry,
  replaceUrl,
  traversalKind,
  whenHistoryIsFree,
} from "@/lib/back-to-close";
import { onOpenSettings, onOpenWorkspacesPage } from "@/lib/shell-events";
import { rememberWorkspace } from "@/lib/session-workspace";
import { lazyNamed } from "@/lib/lazy";
import type { RepointRequest } from "./SettingsDialog";

/** The dialog, its editors and drag-and-drop load the first time Settings opens. */
const SettingsDialogChunk = lazyNamed(() => import("./SettingsDialog"), "SettingsDialog");
const SettingsDialog = SettingsDialogChunk.Component;
// A page that arrives with Settings open fetches the dialog alongside its first data.
if (typeof window !== "undefined" && readSettingsRoute(window.location.search) !== null) void SettingsDialogChunk.preload().catch(() => {});
import { closeAction, readSettingsRoute, withLabsRequest, withSettingsRoute, type SettingsRoute } from "./settings-shell";

export function SettingsMount() {
  const [route, setRoute] = useState<SettingsRoute | null>(() => readSettingsRoute(window.location.search));
  /**
   * The overlay entry WE pushed when the shell opened (lib/back-to-close.ts), or null after
   * a deep-link arrival, which pushed nothing. Decides how closing leaves: `closeAction`.
   */
  const entry = useRef<string | null>(null);
  /** What is open — read by the Back guard below. */
  const held = useRef(route);
  held.current = route;
  /** Bumped when Back was held; the dialog decides through its own guard (`leaveRequest`). */
  const [leaveRequest, setLeaveRequest] = useState(0);
  /** A request to move the open sheet; each new `seq` is one request (SettingsDialog). */
  const [repoint, setRepoint] = useState<RepointRequest | null>(null);

  useEffect(
    () =>
      onOpenSettings((request) => {
        const category = request.section ?? "";
        const workspace = request.workspace ?? "";
        // Queued behind whatever was closing when this was asked for — the drawer the gear
        // sits in, the palette — so the entry lands on top of the page, not under a Back.
        whenHistoryIsFree(() => {
          // Already open (the palette re-dispatching over an open shell): the dialog re-points
          // itself, through its unsaved-changes guard (`repointMoves`).
          if (readSettingsRoute(window.location.search)) {
            if (request.flag || request.labsAll) replaceUrl(withLabsRequest(window.location.href, request));
            setRepoint((previous) => ({ category, workspace, seq: (previous?.seq ?? 0) + 1 }));
            return;
          }
          entry.current = pushOverlayEntry(withLabsRequest(withSettingsRoute(window.location.href, category, workspace || null), request));
          setRoute({ category, workspace });
        });
      }),
    [],
  );

  useEffect(() => {
    // Back, Forward, or an overlay above the shell closing: the address says what is open.
    const onPop = () => {
      const next = readSettingsRoute(window.location.search);
      const open = held.current;
      /*
       * BACK DOES NOT DISCARD. The person's Back took Settings' own entry: it closes the way
       * the X does, through the dialog's unsaved-changes guard. The entry goes back on (so a
       * Keep leaves the page's Back unspent) and the dialog is asked to leave: clean, it
       * closes through `close` below at once; with unsaved edits it asks "Discard unsaved
       * changes?" first. Only the person's Back is held — a close or a navigation this app
       * started has already decided, and holding it would ask forever.
       */
      if (next === null && open !== null && entry.current !== null && traversalKind() === "overlay-back") {
        entry.current = null;
        // A label still being typed in commits when it loses focus, and the X gets that for
        // free (pressing it moves focus); Back does not, so the field is blurred here, before
        // the dialog is asked.
        const typing = document.activeElement;
        if (typing instanceof HTMLElement && typing.closest("[data-settings-dialog]")) typing.blur();
        whenHistoryIsFree(() => {
          entry.current = pushOverlayEntry(withSettingsRoute(window.location.href, open.category, open.workspace || null));
          setLeaveRequest((count) => count + 1);
        });
        return;
      }
      setRoute(next);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const focusCategory = useCallback((category: string) => {
    afterHistorySettles(() => replaceUrl(withSettingsRoute(window.location.href, category)));
    setRoute((current) => ({ category, workspace: current?.workspace ?? "" }));
  }, []);

  /**
   * The in-Settings workspace picker. Replaces the entry (Back still means "the page I was
   * on"), keeps the section, and is remembered as the default answer to "which workspace?".
   */
  const focusWorkspace = useCallback((workspace: string) => {
    rememberWorkspace(workspace);
    afterHistorySettles(() => {
      const current = readSettingsRoute(window.location.search);
      replaceUrl(withSettingsRoute(window.location.href, current?.category ?? "", workspace));
    });
    setRoute((held) => ({ category: held?.category ?? "", workspace }));
  }, []);

  const close = useCallback(() => {
    const ours = entry.current;
    entry.current = null;
    if (closeAction(ours !== null && overlayEntryIsOpen(ours)) === "history-back") {
      // Back past our entry and anything above it (a section's own entry on a phone); the
      // popstate handler closes the dialog once the browser has moved.
      popOverlay(ours!);
      return;
    }
    // A deep-link arrival: step out of any overlay entries above the page, then strip the
    // parameters in place.
    leaveOverlays(() => {
      replaceUrl(withSettingsRoute(window.location.href, null));
      setRoute(null);
    });
  }, []);

  // Going to the Workspaces page from a section closes Settings; App.tsx moves the page after.
  const open = route !== null;
  useEffect(() => (open ? onOpenWorkspacesPage(close) : undefined), [open, close]);

  const onOpenChange = useCallback(
    (open: boolean) => {
      if (!open) close();
    },
    [close],
  );

  if (!route) return null;
  return (
    <SettingsDialog
      open
      category={route.category}
      workspace={route.workspace}
      onCategoryChange={focusCategory}
      onWorkspaceChange={focusWorkspace}
      onOpenChange={onOpenChange}
      leaveRequest={leaveRequest}
      repoint={repoint}
    />
  );
}
