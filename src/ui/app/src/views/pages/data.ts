import { personActor } from "@/detail/parts/person";
import { apiRequest, queryString, type AuthError } from "@/lib/api";
import { currentWorkspace, useSession } from "@/lib/session";
import { useResource } from "@/lib/useStaple";

export interface PageSummary {
  id: string;
  name: string;
  title: string;
  updatedAt: string;
  currentRevision: number;
  changeSummary: string | null;
  tags: string[];
  projectId: string | null;
  state: "active" | "archived" | "retracted";
  retractedReason: string | null;
  snippet?: { text: string; match: boolean }[];
}
interface TicketDocument {
  identifier: string;
  key: string;
  title: string | null;
  issueTitle: string;
  projectId: string | null;
}
export interface PageIndex {
  synced: boolean;
  suggestion: TicketDocument | null;
  pages: PageSummary[];
  archived: PageSummary[];
  retracted: PageSummary[];
  projects: { id: string; name: string }[];
  tags: string[];
}
export interface Matches {
  pages: PageSummary[];
  bestTier: number;
  bestScore: number | null;
  ticketDocuments: TicketDocument[];
}
export interface PageDetail extends PageSummary {
  synced: boolean;
  author: string | null;
  project: string | null;
  headRevisionId: string;
  revision: number;
  revisionAt: string;
  body: string;
  tokens: number;
  inspection?: { revision: number; body: string };
  links: {
    identifier: string; issueTitle: string; status: string; kind: string;
    mode: "live" | "pinned"; revision: number; behind: number;
  }[];
  revisions: {
    revisionId: string; revision: number; revisionAt: string; author: string | null; changeSummary: string | null;
    retracted: boolean; pinnedBy: { identifier: string }[];
  }[];
}

export type AuthHandler = (error: AuthError) => void;

export function usePagesRead<T>(route: string, params: Record<string, string | number | undefined>, auth: AuthHandler, wait = false) {
  const { version } = useSession();
  const path = `/api/pages${route ? "/" + route : ""}${queryString(params)}`;
  return useResource(signal => apiRequest<T>(path, { signal }), [path, version], auth, path, wait, { stable: true });
}

export function usePageIndex(auth: AuthHandler, wait = false) {
  const session = useSession();
  const here = currentWorkspace(session);
  const slugs = here ? [here.slug] : session.workspaces.map(w => w.slug);
  const scope = JSON.stringify(slugs);
  return useResource(signal => Promise.all(slugs.map(async ws => ({
    ws, ...await apiRequest<PageIndex>(`/api/pages${queryString({ ws })}`, { signal }),
  }))), [scope, session.version], auth, scope, wait, { stable: true });
}

// Compare with the dialog's snapshot so a poll cannot turn another writer's edits into ours.
export function pageDetails(page: PageDetail | undefined, title: string, project: string, tags: string[]) {
  const projectId = project || null;
  return {
    ...(!page || title.trim() !== page.title ? { title: title.trim() } : {}),
    ...(!page || projectId !== page.projectId ? { projectId } : {}),
    ...(!page || tags.length !== page.tags.length || tags.some((tag, i) => tag !== page.tags[i]) ? { tags } : {}),
  };
}

export function postPage<T = unknown>(action: "" | "details" | "archive" | "unarchive" | "link" | "unlink" | "promote" | "retract" | "restore" | "revert", data: { ws: string; name: string } & Record<string, unknown>) {
  return apiRequest<T>(action ? `/api/pages/${action}` : "/api/pages", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...data, actor: personActor() }),
  });
}

export function readingText({ body: current, inspection, title }: Pick<PageDetail, "body" | "title" | "inspection">) {
  const body = inspection?.body ?? current;
  const heading = /^\s*#[ \t]+([^\r\n]+)(?:\r?\n|$)/.exec(body);
  return heading?.[1]?.trim() === title ? body.slice(heading[0].length).replace(/^(?:\r?\n)+/, "") : body;
}
