/**
 * THE NAVIGATION'S ORDER ON THIS PAGE: the value saved for this computer, and the moves being made
 * in the editor. The page follows each move at once; the computer is told once the moves stop, for
 * every save makes every open page read its data again. The bootstrap brings the saved value, so the
 * order is known before the first paint and a change made on another device arrives with the next read.
 *
 * Moves not saved yet win over what is read. The last save wins between devices. A save that is
 * refused puts the saved order back and says why: in the editor while one is open, and in the shell's
 * corner when it was closed before the answer came (`components/nav/NavigationNotice.tsx`).
 */
import { useSyncExternalStore } from "react";
import { saveNavigation } from "./api";
import { navOrderOf, readNavTokens, type NavOrder } from "./nav-order";
import { describeRefusal } from "./refusal";

/** How long after the last move the order is saved. */
export const SAVE_AFTER_MS = 600;

export interface NavigationState {
  /** The order in use, as it is stored (`lib/nav-order.ts`). */
  readonly value: string;
  /** A move is not saved yet. */
  readonly saving: boolean;
  /** Why the last save was refused, until the next move. */
  readonly problem: string | null;
  /** An editor is open: it says the problem, so nothing else does. */
  readonly attended: boolean;
}

export function createNavigationStore(save: (value: string) => Promise<unknown>) {
  let saved = "";
  /** The moves the computer does not have yet. */
  let draft: string | null = null;
  let problem: string | null = null;
  let sending = false;
  let editors = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Counts the saves that ended: a read asked before the last one may carry the order before it. */
  let saves = 0;
  let state: NavigationState = { value: "", saving: false, problem: null, attended: false };
  const listeners = new Set<() => void>();
  const emit = () => {
    state = { value: draft ?? saved, saving: draft !== null, problem, attended: editors > 0 };
    for (const listener of listeners) listener();
  };

  const flush = async (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    // While a save is on its way, its end sends what came after it.
    if (draft === null || sending) return;
    const value = draft;
    sending = true;
    try {
      await save(value);
      saved = value;
      if (draft === value) draft = null;
    } catch (error) {
      // A newer order than the refused one is still to be tried.
      if (draft === value) {
        draft = null;
        problem = describeRefusal(error).message;
      }
    }
    sending = false;
    saves += 1;
    emit();
    if (timer === undefined) await flush();
  };

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** A move: on the page now, saved once the moves stop. */
    change(value: string) {
      if (value === state.value) return;
      clearTimeout(timer);
      timer = undefined;
      problem = null;
      if (value === saved && !sending) draft = null;
      else {
        draft = value;
        timer = setTimeout(() => void flush(), SAVE_AFTER_MS);
      }
      emit();
    },
    /** Save now what waits to be saved: the page is going away. */
    flush,
    /** An editor opened. Answers what to call when it closes: a problem it said is over, and what waits is saved. */
    attend() {
      editors += 1;
      emit();
      return () => {
        editors -= 1;
        problem = null;
        emit();
        void flush();
      };
    },
    /** The problem was read, and put away. */
    dismiss() {
      problem = null;
      emit();
    },
    /** Taken before a read of the bootstrap and handed back with its answer (`heard`). */
    readMark: () => saves,
    /** The value a read of the bootstrap brought. */
    heard(value: string | undefined, mark: number) {
      const next = value ?? "";
      if (mark !== saves || next === saved) return;
      saved = next;
      if (draft === null) emit();
    },
  };
}

export const navigationStore = createNavigationStore((value) => saveNavigation(value));

/** The order in use and what is happening to it; the component draws again when either changes. */
export function useNavigation(): NavigationState {
  return useSyncExternalStore(navigationStore.subscribe, navigationStore.state, navigationStore.state);
}

let read: { value: string; order: NavOrder } | null = null;

/** The order in use, repaired; the same object while the value is the same. */
export function navigationOrder(): NavOrder {
  const { value } = navigationStore.state();
  if (read?.value !== value) read = { value, order: navOrderOf(readNavTokens(value)) };
  return read.order;
}
