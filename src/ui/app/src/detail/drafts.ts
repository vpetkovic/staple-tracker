import { useSyncExternalStore } from "react";

export function createDraftStore() {
  const memory = new Map<string, string>();
  const listeners = new Set<() => void>();
  const key = (workspace: string, issueId: string) => `staple:comment:${workspace}:${issueId}`;

  function read(workspace: string, issueId: string): string {
    const id = key(workspace, issueId);
    const cached = memory.get(id);
    if (cached !== undefined) return cached;
    try {
      const text = sessionStorage.getItem(id) ?? "";
      if (text) memory.set(id, text);
      return text;
    } catch {
      return "";
    }
  }

  function write(workspace: string, issueId: string, text: string) {
    const id = key(workspace, issueId);
    memory.set(id, text);
    try {
      if (text) sessionStorage.setItem(id, text);
      else sessionStorage.removeItem(id);
    } catch {
      // Storage can be disabled or full. Memory still spans drawer visits.
    }
    for (const notify of listeners) notify();
  }

  return {
    read,
    write,
    clear(workspace: string, issueId: string, sent: string) {
      // A pending POST can finish after a remount or while the user is typing.
      if (read(workspace, issueId) === sent) write(workspace, issueId, "");
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const drafts = createDraftStore();

export function useCommentDraft(workspace: string, issueId: string) {
  const text = useSyncExternalStore(drafts.subscribe, () => drafts.read(workspace, issueId), () => "");
  const setText = (value: string) => drafts.write(workspace, issueId, value);
  const clearDraft = () => drafts.clear(workspace, issueId, text);
  return [text, setText, clearDraft] as const;
}
