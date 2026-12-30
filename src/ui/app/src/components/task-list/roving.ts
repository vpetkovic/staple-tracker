/**
 * "The list is exactly ONE tab stop" — R4 (STA-102), extracted from TreeGrid.
 *
 * Roving `tabIndex`: exactly one element in the list is tabbable, and the arrow keys move
 * which one. Every list in this app owes a user that contract, and there is nothing about
 * it that is specific to a tree — so it lives here, taking a flat array of keys, and both
 * the treegrid (whose keys interleave group headers with rows) and the flat list use it.
 *
 * Two behaviours that look like details and are not:
 *
 *   THE FOCUSED KEY CAN VANISH UNDER YOU. A row resolves away, a group empties, a filter
 *   changes. Falling back to the first key rather than to `null` is what keeps the list
 *   reachable by Tab at all — a list with no tabbable element is a list a keyboard user
 *   cannot enter.
 *
 *   FOCUS MOVES ONLY WHEN ASKED. `go()` sets a flag that the effect consumes; a re-render
 *   that merely changes which key is active must NOT steal focus from wherever the user
 *   actually is. Calling `.focus()` unconditionally in the effect is the standard way this
 *   hook goes wrong, and it presents as the page yanking focus back every 1.5s on the poll.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface RovingFocus {
  /** The key that currently holds `tabIndex=0`. Null only when the list is empty. */
  activeKey: string | null;
  /** Move the tab stop AND move real DOM focus there. */
  go: (key: string) => void;
  /** Move the tab stop without touching focus — for `onFocus`, which has already moved it. */
  set: (key: string) => void;
  /** `ref` callback factory: `<div ref={register(key)} />`. */
  register: (key: string) => (element: HTMLElement | null) => void;
}

export function useRovingFocus(keys: readonly string[]): RovingFocus {
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const moveFocus = useRef(false);

  const activeKey = focusKey && keys.includes(focusKey) ? focusKey : (keys[0] ?? null);
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;

  useEffect(() => {
    if (!moveFocus.current || !activeKey) return;
    const target = elements.current.get(activeKey);
    if (!target) return;
    moveFocus.current = false;
    target.focus();
  }, [activeKey]);

  const go = useCallback((key: string) => {
    moveFocus.current = true;
    setFocusKey(key);
  }, []);

  const set = useCallback((key: string) => {
    moveFocus.current = false;
    setFocusKey(key);
  }, []);

  /*
   * ONE ref callback per key, for the life of the list. A fresh function per render makes
   * React detach and re-attach every row's ref on every render, and hands a memoized row a
   * prop that never compares equal.
   */
  const refs = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const register = useCallback((key: string) => {
    let ref = refs.current.get(key);
    if (!ref) {
      ref = (element: HTMLElement | null) => {
        if (element) {
          elements.current.set(key, element);
          if (moveFocus.current && activeKeyRef.current === key) {
            moveFocus.current = false;
            element.focus();
          }
        } else {
          elements.current.delete(key);
        }
      };
      refs.current.set(key, ref);
    }
    return ref;
  }, []);

  return useMemo(() => ({ activeKey, go, set, register }), [activeKey, go, set, register]);
}

/**
 * Whether a key reached a row's handler from the row itself, not from a control inside it.
 *
 * A row that opens on Enter (or selects on Space) holds focusable controls of its own: the
 * `⋯`, a pull request link, a member's buttons. Their keydown bubbles to the row, and so does
 * a keydown inside a menu or card they open, because React propagates through a portal along
 * the component tree. Enter or Space on any of them belongs to that control, so a row acts
 * on those two keys only when this is true. Arrow keys and the rest still bubble as before.
 */
export function onRowItself(event: { target: EventTarget | null; currentTarget: EventTarget | null }): boolean {
  return event.target === event.currentTarget;
}

/** Clamp an index into a list — the move every arrow key makes. */
export function clampIndex(index: number, length: number): number {
  return Math.max(0, Math.min(length - 1, index));
}
