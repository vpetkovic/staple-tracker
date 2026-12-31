import { z } from "zod";
import { stapleHome } from "../config/index.js";
import { readConnection } from "../core/cloud/connection.js";
import { readStoredRepositoryId } from "../core/repo-identity.js";
import { taskPageMetadata } from "../core/page-context.js";
import { searchTerms } from "../core/pages.js";
import { pagesOn } from "../core/pages-flag.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";

/** Only the human detail reader receives linked text. Retractions omit the body entirely. */
export function issuePages(store: WorkspaceStore, issueId: string) {
  if (!pagesOn()) return {};
  const pages = store.pages();
  return {
    pages: pages.listIssuePages(issueId).map(link => ({
      ...taskPageMetadata(link),
      pageId: link.pageId, headRevisionId: link.headRevisionId, missedRevisions: link.missedRevisions,
      author: link.author, revisionAt: link.revisionAt, retractedReason: link.retractedReason,
      ...(link.body === null ? {} : { body: link.body }),
    })),
    promotions: pages.documentPromotions(issueId),
  };
}

function revision(params: URLSearchParams, key: string): number {
  const raw = params.get(key);
  if (!raw || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new StapleError("validation", `Use a positive revision number for ${key}.`);
  }
  return Number(raw);
}

/** Read only local configuration. A broken connection file must not prevent reading local pages. */
function synced(store: WorkspaceStore): boolean {
  const id = readStoredRepositoryId(store.db);
  if (!id) return false;
  try {
    const connection = readConnection(stapleHome(), id);
    return connection !== null && !connection.removed;
  } catch {
    return false;
  }
}

/** A small database can give even a title hit almost no BM25 weight. Compare
 * the fields matched by the local winner before using its score to break ties. */
function matchTier(query: string, hit: { name: string; title: string; tags: string[] } | undefined): number {
  if (!hit) return 0;
  const words = (text: string) => searchTerms(text.normalize("NFD").replace(/\p{M}/gu, ""));
  const terms = words(query);
  const matches = (tokens: string[]) => (term: string) =>
    [...term].length < 2 ? tokens.includes(term) : tokens.some(token => token.startsWith(term));
  const inHeading = matches(words(`${hit.name} ${hit.title}`));
  if (terms.every(inHeading)) return 3;
  if (terms.some(inHeading) || terms.some(matches(words(hit.tags.join(" "))))) return 2;
  return 1;
}

/** The UI server enforces auth, GET and the Labs gate before dispatch. */
export function readPages(url: URL, resolve: (ws?: string) => { store: WorkspaceStore }) {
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
      synced: synced(store),
      suggestion: all.length ? null : pages.listPromotableDocuments(undefined, 1)[0] ?? null,
      pages: list.pages.filter(page => page.state === "active"),
      archived: list.pages.filter(page => page.state === "archived"),
      retracted: list.pages.filter(page => page.state === "retracted"),
      tags: [...new Set(all.flatMap(page => page.tags))].sort(),
      projects: store.projects().list().filter(p => used.has(p.id)).map(({ id, name, slug }) => ({ id, name, slug })),
    };
  }
  if (url.pathname === "/api/pages/search") {
    const query = params.get("q") ?? "";
    const matches = pages.searchPages(query, { project, tag, includeTicketDocs: params.get("includeTicketDocs") === "1" });
    const first = matches.pages[0];
    return { ...matches, bestTier: matchTier(query, first), bestScore: first?.score ?? null };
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
    const revisions = pages.listRevisions(name);
    // A retraction stays empty. Only the human reader asks to inspect the previous text alongside it.
    const previous = params.get("reader") === "1" && page.state === "retracted" && page.revisionId === page.headRevisionId
      ? revisions.find(r => !r.retracted) : undefined;
    return {
      ...page,
      synced: synced(store),
      inspection: previous ? { revision: previous.revision, body: pages.getPage(name, previous.revisionId).body } : undefined,
      project: page.projectId ? store.projects().get(page.projectId).name : null,
      links: pages.listPageLinks(name).map(({ body, missedRevisions, ...link }) => link),
      revisions,
    };
  }
  throw new StapleError("not_found", "Unknown Pages route.");
}

// The collection accepts GET and POST. All other mutations are POST-only.
export const PAGE_ACTIONS = new Set([
  "/api/pages/details", "/api/pages/archive", "/api/pages/unarchive", "/api/pages/revert",
  "/api/pages/retract", "/api/pages/restore", "/api/pages/link", "/api/pages/unlink", "/api/pages/promote",
]);

const ref = z.string().min(1);
const revisionRef = z.union([z.number().int().positive().safe(), ref]);
const target = z.object({ ws: ref.optional(), name: ref, actor: z.string().optional() });
const details = z.object({ title: ref.optional(), projectId: ref.nullish(), tags: z.array(ref).optional() });
const takeBack = z.object({ reason: z.string().optional(), baseRevision: revisionRef });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    throw new StapleError("validation", [issue.path.join("."), issue.message].filter(Boolean).join(": "));
  }
  return result.data;
}

/** Called only after the UI's token, method, Origin and Labs checks. */
export function writePages(path: string, body: Record<string, unknown>, resolve: (ws?: string) => { store: WorkspaceStore }, author: string) {
  const { name, ws } = parse(target, body);
  const pages = resolve(ws).store.pages();
  const decision = { author, person: { via: "ui" } };
  switch (path) {
    case "/api/pages": {
      const input = parse(details.extend({
        body: z.string(), baseRevision: revisionRef.or(z.literal(0)).optional(), changeSummary: z.string().nullish(),
      }), body);
      return pages.putPage(name, input.body, { ...input, author });
    }
    case "/api/pages/details":
      parse(target.merge(details).strict(), body);
      return pages.updateDetails(name, parse(details, body));
    case "/api/pages/archive": return pages.archivePage(name, decision);
    case "/api/pages/unarchive": return pages.unarchivePage(name, decision);
    case "/api/pages/revert": {
      const { revision, ...options } = parse(takeBack.extend({ revision: revisionRef }), body);
      return pages.revertPage(name, revision, { ...decision, ...options });
    }
    case "/api/pages/retract": return pages.retractPage(name, { ...decision, ...parse(takeBack, body) });
    case "/api/pages/restore": return pages.restorePage(name, { ...decision, ...parse(takeBack, body) });
    case "/api/pages/link": {
      const link = parse(z.object({ ref, mode: z.enum(["live", "pinned"]).optional(), revision: revisionRef.optional() }), body);
      return pages.linkPage(name, link.ref, { mode: link.mode, revision: link.revision, author });
    }
    case "/api/pages/unlink": return { removed: pages.unlinkPage(name, parse(z.object({ ref }), body).ref) };
    case "/api/pages/promote": {
      const input = parse(details.extend({ ref, key: ref }), body);
      const { ref: issue, key, ...metadata } = input;
      return pages.promoteDocumentToPage(issue, key, { ...metadata, name, author });
    }
    default: throw new StapleError("not_found", "Unknown Pages route.");
  }
}
