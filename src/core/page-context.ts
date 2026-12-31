import type { PageStore } from "./page-store.js";
import { pagesOn } from "./pages-flag.js";
import type { WorkspaceStore } from "./store.js";

type PageLink = ReturnType<PageStore["listIssuePages"]>[number];

/** Links resolve the text for readers in the UI. Only explicit page reads should send it to an agent. */
export function pageLinkMetadata(link: PageLink) {
  const { body: _body, author: _author, revisionAt: _at, ...metadata } = link;
  return metadata;
}

/** Keep the task payload independent of document expansion and of future fields on link rows. */
export function taskPageMetadata(link: PageLink) {
  return {
    name: link.name,
    title: link.title,
    state: link.state,
    linkKind: link.mode,
    revision: link.revision,
    revisionId: link.revisionId,
    latestRevision: link.currentRevision,
    behind: link.behind,
    changeSummary: link.changeSummary,
    ...(link.retractedReason !== null ? { retractedReason: link.retractedReason } : {}),
    tokens: link.tokens,
  };
}

export function taskPages(store: WorkspaceStore, issueId: string) {
  if (!pagesOn()) return {};
  return { pages: store.pages().listIssuePages(issueId).map(taskPageMetadata) };
}
