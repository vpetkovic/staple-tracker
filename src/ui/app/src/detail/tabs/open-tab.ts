/** Kept independent of the registry so a row opening a tab need not load every panel. */
const OPEN_TAB = "staple:detail-open-tab";

export interface TabOptions {
  anchor?: string;
  lens?: "list" | "map";
  focusComment?: boolean;
}

export interface TabIntent extends TabOptions {
  tabId: string;
}

export type TabAlias = Pick<TabIntent, "tabId" | "anchor" | "lens">;

export function resolveTabAlias(id: string): TabAlias | null {
  if (id === "external-links") return { tabId: "relations", anchor: "external-links" };
  if (id === "map") return { tabId: "relations", lens: "map" };
  return null;
}

/** A visible tab always wins. Once folded, Map also has a home on an idea's Connections. */
export function resolveTabIntent(tabs: readonly { id: string }[], id: string, options?: TabOptions): TabIntent | null {
  const has = (target: string) => tabs.some(tab => tab.id === target);
  if (has(id)) return { tabId: id, ...options };
  const alias = resolveTabAlias(id);
  if (!alias) return null;
  if (has(alias.tabId)) return { ...alias, ...options };
  if (id === "map" && has("idea-connections")) return { ...alias, tabId: "idea-connections", ...options };
  return null;
}

// Documents reads its pin on mount, one render after the frame received the event.
let pendingDocument: { ref: string | null; key: string } | null = null;

function request(tabId: string, options: TabOptions | string | undefined, ref: string | null): TabIntent {
  pendingDocument = typeof options === "string" && options ? { ref, key: options } : null;
  return typeof options === "object" ? { tabId, ...options } : { tabId };
}

/** The original (tabId, documentKey, issueRef) form still pins a document. */
export function openDetailTab(tabId: string, options?: TabOptions | string, ref: string | null = null): void {
  const intent = request(tabId, options, ref);
  window.dispatchEvent(new CustomEvent(OPEN_TAB, { detail: typeof options === "object" ? intent : tabId }));
}

export function openActivityComment(): void {
  openDetailTab("activity", { focusComment: true });
}

/** Subscribe to in-place changes. Older callers and the record page only need the id. */
export function onOpenDetailTab(handler: (tabId: string, options?: TabOptions) => void): () => void {
  const listener = (event: Event) => {
    const { detail } = event as CustomEvent<string | TabIntent>;
    if (typeof detail === "string") handler(detail);
    else if (typeof detail?.tabId === "string") {
      const { tabId, ...options } = detail;
      handler(tabId, options);
    }
  };
  window.addEventListener(OPEN_TAB, listener);
  return () => window.removeEventListener(OPEN_TAB, listener);
}

/** Consume the pin even on a mismatch so it cannot leak into a later visit. */
export function takePendingDocumentKey(ref: string): string | null {
  const pending = pendingDocument;
  pendingDocument = null;
  return pending !== null && (pending.ref === null || pending.ref === ref) ? pending.key : null;
}

/** The next panel has no event listener yet. Only that panel can take this request. */
let arrival: { ref: string; intent: TabIntent } | null = null;

export function openTabOnArrival(ref: string, tabId: string, options?: TabOptions | string): void {
  arrival = { ref, intent: request(tabId, options, ref) };
}

export function takeArrivalIntent(ref: string): TabIntent | null {
  const pending = arrival;
  arrival = null;
  if (!pending) return null;
  if (pending.ref === ref) return pending.intent;
  if (pendingDocument?.ref === pending.ref) pendingDocument = null;
  return null;
}

export function takeArrivalTab(ref: string): string | null {
  return takeArrivalIntent(ref)?.tabId ?? null;
}
