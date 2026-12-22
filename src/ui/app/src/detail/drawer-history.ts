import type { Selection } from "@/lib/session";

export interface DrawerEntry extends Selection {
  label: string;
  tab: string;
}

export interface DrawerHistory {
  current: DrawerEntry | null;
  stack: readonly DrawerEntry[];
}

export const emptyDrawer: DrawerHistory = { current: null, stack: [] };

export function readableDrawerRef(ref: string): string | null {
  return ref.startsWith("~") || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(ref) ? null : ref;
}

/**
 * Follow the open drawer's selection. A closed drawer or a full record page ends the visit.
 *
 * A new ticket opens on `tab`. Previous/Next (J/K) pass the tab the reader is on, so reading the
 * Activity of five tickets in a row stays on Activity; a ticket without that tab opens on its
 * first (use-tab-frame.ts), and that is the tab its entry then records. Anything else, such as a
 * chip or a breadcrumb, starts on Overview.
 */
export function visitDrawer(history: DrawerHistory, selection: Selection | null, tab = "overview"): DrawerHistory {
  if (!selection) return emptyDrawer;
  const { current, stack } = history;
  if (current && current.workspace === selection.workspace) {
    if (current.ref === selection.ref) return history;
    // A connection can name the same ticket by number or by its pinned id.
    if (current.id === selection.ref || current.label === selection.ref || (current.id && current.id === selection.id)) {
      return { current: { ...current, ref: selection.ref }, stack };
    }
  }
  return {
    current: { ...selection, label: readableDrawerRef(selection.ref) ?? "previous ticket", tab },
    stack: current ? [...stack, current].slice(-50) : stack,
  };
}

/** Replace the provisional reference with the identity and tab the reader actually sees. */
export function rememberTab(history: DrawerHistory, id: string, identifier: string, tab: string): DrawerHistory {
  const { current, stack } = history;
  if (!current) return history;
  const previous = stack.at(-1);
  return {
    current: { ...current, id, label: readableDrawerRef(identifier) ?? "previous ticket", tab },
    stack: previous?.workspace === current.workspace && previous.id === id ? stack.slice(0, -1) : stack,
  };
}

export function backInDrawer(history: DrawerHistory): DrawerHistory {
  const current = history.stack.at(-1);
  return current ? { current, stack: history.stack.slice(0, -1) } : history;
}
