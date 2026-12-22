/**
 * The one question every bare-letter shortcut has to ask first: is the user typing?
 *
 * The palette binds cmd-K and can afford to ignore focus; `c` (new task) and `[` (toggle
 * the rail) cannot. Without this they would fire out of the search box, the comment
 * editor and the dialog's own title field, which is how a shortcut becomes hostile.
 * Shared so that two mounts cannot disagree about what counts as typing.
 */
export function isTyping(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Is a modal surface open? Radix marks the rest of the page inert while any dialog is
 * up, so a shortcut that opened a second one would trap focus between the two.
 */
export function dialogIsOpen({ allowDetail = false } = {}): boolean {
  if (typeof document === "undefined") return false;
  // A shortcut owned by the detail panel can run inside its own Radix dialog.
  const modal = allowDetail ? "[role='dialog']:not([data-detail-overlay])" : "[role='dialog']";
  return document.querySelector("[data-slot='dialog-content'], " + modal) !== null;
}

/**
 * Is ANY floating surface open — a dialog, or a menu, a select's list or a popover? The
 * rail's shortcuts ask this rather than `dialogIsOpen`: `[` while the workspace
 * switcher's menu is up would collapse the rail out from under it, and Escape while a
 * select is open belongs to the select.
 *
 * Keyed on the vendored primitives' own `data-slot`s and on `role="menu"`, NOT on
 * `role="listbox"`: the task list is a listbox at rest (components/task-list), so that
 * role would say "open" on every visit to Tasks. Radix mounts these contents only while
 * open, so presence is the state.
 */
export function floatingSurfaceIsOpen(options?: { allowDetail?: boolean }): boolean {
  if (typeof document === "undefined") return false;
  return (
    dialogIsOpen(options) ||
    document.querySelector(
      "[role='menu'], [data-slot='dropdown-menu-content'], [data-slot='select-content'], [data-slot='popover-content']",
    ) !== null
  );
}

/**
 * Elements that own every key pressed inside them: the graph in full screen (a frame pinned
 * over the page that is still inside the drawer's DOM) and any `role="application"` widget,
 * such as the graph canvas, whose arrows, Space, Enter, F and digits are its own.
 */
export const KEY_OWNING_WIDGETS = "[data-graph-fullscreen], [role='application']";

/** The smallest slice of an element this module asks about, so a test can hand in a stub. */
interface Closest {
  closest(selector: string): unknown;
}

function asClosest(target: EventTarget | null): Closest | null {
  const candidate = target as Partial<Closest> | null;
  return candidate && typeof candidate.closest === "function" ? (candidate as Closest) : null;
}

/** Is `target` inside the graph in full screen or an application widget? */
export function insideKeyOwningWidget(target: EventTarget | null): boolean {
  return asClosest(target)?.closest(KEY_OWNING_WIDGETS) != null;
}

/** The parts of a keyboard event the detail-shortcut question reads. */
export interface ShortcutEvent {
  readonly defaultPrevented: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly target: EventTarget | null;
}

export interface DetailShortcutScope {
  /**
   * The dialog element that owns the shortcuts. A key whose target sits in another dialog
   * (a nested detail, a popover) reached this one only through React's portal bubbling, and
   * belongs to that dialog.
   */
  frame?: unknown;
  /** Is a surface over the frame open? Defaults to `floatingSurfaceIsOpen({ allowDetail: true })`. */
  surfaceOpen?: () => boolean;
}

/**
 * THE ONE QUESTION EVERY DETAIL SHORTCUT ASKS FIRST: is this key someone else's?
 *
 * Shared by the drawer's J/K, Alt+↑/↓ and Alt+← (detail/use-detail-frame.ts) and the record
 * page's D and 1 to 9 (detail/record/use-record-page.ts), so no two frames disagree. A key is
 * not a detail shortcut when:
 *   - an inner handler already used it (`defaultPrevented`);
 *   - an input method is composing it (`isComposing`, or Safari's keyCode 229);
 *   - the reader is typing in a field (`isTyping`);
 *   - it was pressed in the graph in full screen or an application widget, which own their
 *     keys (a `j` on the full-screen map must not move the drawer behind it);
 *   - it came from a dialog other than the frame's own;
 *   - a menu, select, popover or nested dialog is open.
 *
 * Escape is not decided here: Radix closes the drawer through `onEscapeKeyDown`, and the graph
 * takes Escape in the capture phase to close its full screen first.
 */
export function shouldIgnoreDetailShortcut(event: ShortcutEvent, scope: DetailShortcutScope = {}): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return true;
  const target = event.target;
  if (isTyping(target) || insideKeyOwningWidget(target)) return true;
  if (scope.frame !== undefined) {
    const owner = asClosest(target)?.closest("[role='dialog'], [role='alertdialog']") ?? null;
    if (owner !== scope.frame) return true;
  }
  return (scope.surfaceOpen ?? (() => floatingSurfaceIsOpen({ allowDetail: true })))();
}
