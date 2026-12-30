import { apiRequest, queryString, type AuthError } from "@/lib/api";
import { currentWorkspace, useSession } from "@/lib/session";
import { useResource } from "@/lib/useStaple";

export interface PageSummary {
  id: string;
  name: string;
  title: string;
  updatedAt: string;
  changeSummary: string | null;
  tags: string[];
  projectId: string | null;
  state: "active" | "archived" | "retracted";
  retractedReason: string | null;
  snippet?: { text: string; match: boolean }[];
}
export interface PageIndex {
  pages: PageSummary[];
  archived: PageSummary[];
  retracted: PageSummary[];
  projects: { id: string; name: string }[];
  tags: string[];
}
export interface Matches {
  pages: PageSummary[];
  ticketDocuments: { identifier: string; key: string; title: string | null; issueTitle: string }[];
}
export interface PageDetail extends PageSummary {
  author: string | null;
  project: string | null;
  currentRevision: number;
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
    revision: number; revisionAt: string; author: string | null; changeSummary: string | null;
    retracted: boolean; pinnedBy: { identifier: string }[];
  }[];
}

export type AuthHandler = (error: AuthError) => void;

export function usePagesRead<T>(route: string, params: Record<string, string | number | undefined>, auth: AuthHandler, wait = false) {
  const { version } = useSession();
  const path = `/api/pages/${route}${queryString(params)}`;
  return useResource(signal => apiRequest<T>(path, { signal }), [path, version], auth, path, wait, { stable: true });
}

export function usePageIndex(auth: AuthHandler) {
  const session = useSession();
  const here = currentWorkspace(session);
  const slugs = here ? [here.slug] : session.workspaces.map(w => w.slug);
  const scope = JSON.stringify(slugs);
  return useResource(signal => Promise.all(slugs.map(async ws => ({
    ws, ...await apiRequest<PageIndex>(`/api/pages${queryString({ ws })}`, { signal }),
  }))), [scope, session.version], auth, scope, false, { stable: true });
}
