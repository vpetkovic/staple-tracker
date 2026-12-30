import { featureOffError, surfaceFlagSources } from "../core/labs-gates.js";
import { flagState } from "../core/labs-registry.js";
import { PAGES_LAB, pagesOn } from "../core/pages-flag.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";

function revision(params: URLSearchParams, key: string): number {
  const raw = params.get(key);
  if (!raw || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new StapleError("validation", `Use a positive revision number for ${key}.`);
  }
  return Number(raw);
}

/** Auth and GET enforcement belong to the UI server. Gate before even resolving a workspace. */
export function readPages(url: URL, resolve: (ws?: string) => { store: WorkspaceStore }) {
  const sources = surfaceFlagSources();
  if (!pagesOn(sources)) throw featureOffError(flagState(PAGES_LAB, sources), sources);
  const params = url.searchParams;
  const { store } = resolve(params.get("ws") ?? undefined);
  const pages = store.pages();
  const project = params.get("project") || undefined;
  const tag = params.get("tag") || undefined;
  if (url.pathname === "/api/pages") {
    const list = pages.listPages({ state: "all", project, tag });
    const all = project || tag ? pages.listPages({ state: "all" }).pages : list.pages;
    const used = new Set(all.map(page => page.projectId));
    return {
      ...list,
      pages: list.pages.filter(page => page.state === "active"),
      archived: list.pages.filter(page => page.state === "archived"),
      retracted: list.pages.filter(page => page.state === "retracted"),
      tags: [...new Set(all.flatMap(page => page.tags))].sort(),
      projects: store.projects().list().filter(p => used.has(p.id)).map(({ id, name, slug }) => ({ id, name, slug })),
    };
  }
  if (url.pathname === "/api/pages/search") {
    return pages.searchPages(params.get("q") ?? "", { project, tag, includeTicketDocs: params.get("includeTicketDocs") === "1" });
  }

  if (url.pathname === "/api/pages/get" || url.pathname === "/api/pages/diff") {
    const name = params.get("name");
    if (!name) throw new StapleError("validation", "Give the page name.");
    if (url.pathname === "/api/pages/diff") {
      return {
        from: pages.getPage(name, revision(params, "from")).body,
        to: pages.getPage(name, revision(params, "to")).body,
      };
    }
    const page = pages.getPage(name, params.has("rev") ? revision(params, "rev") : undefined);
    return {
      ...page,
      project: page.projectId ? store.projects().get(page.projectId).name : null,
      links: pages.listPageLinks(name).map(({ body, missedRevisions, ...link }) => link),
      revisions: pages.listRevisions(name),
    };
  }
  throw new StapleError("not_found", "Unknown Pages route.");
}
