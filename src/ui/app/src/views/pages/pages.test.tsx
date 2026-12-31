import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Markdown } from "@/lib/markdown";
import { holdLeaving } from "@/lib/leave-guard";
import { finishPagesNavigation, goPage, readPagesPlace, returnToRecord, setPagesPlace, withPagesPlace } from "@/lib/pages-place";
import { SessionContext } from "@/lib/session";
import { withShellState } from "@/lib/session-url";
import { emptyFilters } from "@/lib/filters";
import { takeArrivalTab, takePendingDocumentKey } from "@/detail/tabs/open-tab";
import { fakeSession } from "@/views/fake-session";
import { PageDiff } from "./PageHistory";
import { Reader } from "./PageReader";
import { Row, TicketMatches } from "./PagesView";
import { pageDetails, type PageDetail } from "./data";

it("renders real Markdown headings for a document outline", () => {
  const html = renderToStaticMarkup(<Markdown text={"# One\n## Two\n### Three"} />);
  for (const level of [1, 2, 3]) expect(html).toContain(`<h${level} `);
});

const page: PageDetail = {
  synced: false, headRevisionId: "r6", id: "id", name: "guide", title: "Guide", updatedAt: "2026-01-01", revisionAt: "2026-01-01",
  project: "Sales", projectId: "p", state: "active", retractedReason: null, author: "Sam", tags: [],
  changeSummary: "Changed price", currentRevision: 6, revision: 6, body: "# Guide\r\n\r\n## Price", tokens: 20,
  links: [{ identifier: "EX-2", issueTitle: "Paid plans", status: "todo", kind: "task", mode: "pinned", revision: 2, behind: 4 }],
  revisions: Array.from({ length: 6 }, (_, i) => ({
    revisionId: `r${6 - i}`, revision: 6 - i, revisionAt: "2026-01-01", author: "Sam", changeSummary: null,
    retracted: false, pinnedBy: i === 4 ? [{ identifier: "EX-2" }] : [],
  })),
};
const session = fakeSession({ view: "pages" });
const render = (content: React.ReactNode) => renderToStaticMarkup(<SessionContext value={session}>{content}</SessionContext>);
const reader = (over: Partial<PageDetail> = {}) => render(<Reader page={{ ...page, ...over }} ws="acme" onAuthError={vi.fn()} />);
afterEach(() => setPagesPlace({}));

it("renders snippet spans as escaped text, with ticket results folded separately", () => {
  const hit = { ...page, snippet: [{ text: "<b>", match: false }, { text: "Price", match: true }] };
  const html = render(<>
    <Row ws="acme" page={hit} />
    <TicketMatches groups={[{ ws: "acme", pages: [], bestTier: 0, bestScore: null, ticketDocuments: [{ key: "notes", projectId: null, title: "Private notes", issueTitle: "Paid plans", identifier: "EX-2" }] }]} startOpen={false} />
  </>);
  expect(html).toMatch(/&lt;b&gt;<mark[^>]+>Price<\/mark>/);
  expect(html).toMatch(/aria-expanded="false"[^>]*data-pages-fold="In ticket documents"/);
  expect(html).not.toContain("Private notes");
});

it("only removes a duplicate title and keeps the pinned revision and cost visible", () => {
  const html = reader();
  expect(html).not.toContain("<h1");
  expect(html).toMatch(/<h2[^>]*>Price<\/h2>/);
  expect(html).toContain("Pinned to r2");
  expect(html).toContain("4 behind");
  expect(html).toContain("About 20 tokens to read");
  expect(reader({ body: "# Another heading" })).toMatch(/<h1[^>]*>Another heading<\/h1>/);
  expect(reader({ revision: 2 })).toContain("You are reading revision 2. The latest is 6.");
});

it("keeps five revisions, pinned records and word-level comparisons", () => {
  setPagesPlace({ mode: "history" });
  const html = reader();
  expect(html.match(/data-document-revision=/g)).toHaveLength(5);
  expect(html).toContain("Show all 6 revisions");
  expect(html).toContain("Pinned by");
  expect(html).toContain("Compare with previous");
  const diff = render(<PageDiff pair={{ from: "Cost is low", to: "Cost is high" }} from={1} to={2} title="Changes" />);
  expect(diff).toContain('data-diff-word="add"');
  expect(diff).toContain("One column");
  expect(diff).toContain("Side by side");
});

it("updates search without asking to discard unsaved work, but guards opening a page", () => {
  const ask = vi.fn();
  const release = holdLeaving(ask);
  try {
    goPage({ query: "mar" });
    expect(ask).not.toHaveBeenCalled();
    goPage({ open: { ws: "acme", name: "other" } });
    expect(ask).toHaveBeenCalledOnce();
  } finally { release(); }
});

it("shows the retraction author, time, reason and last standing body in the reader", () => {
  const html = reader({
    state: "retracted", retractedReason: "Out of date", body: "", tokens: 0,
    inspection: { revision: 5, body: "# Guide\n\nLast standing text" },
    revisions: [{ ...page.revisions[0]!, retracted: true, author: "Pat", revisionAt: "2026-05-01" }],
  });
  expect(html).toMatch(/Retracted by Pat.*<time dateTime="2026-05-01".*Out of date.*Last standing text/);
  expect(html).not.toContain("<h1");
});

it("round-trips a record origin across history, asks before leaving and reopens Documents with the page selected", () => {
  const url = withPagesPlace("https://example.test/?view=pages", {
    open: { ws: "acme", name: "guide" }, mode: "history", from: 2, to: 6,
    back: { ws: "acme", ref: "EX-2", view: "tree", full: false, title: "Paid plans" },
  });
  expect(new URL(url).searchParams.get("back-view")).toBe("tasks");
  expect(new URL(url).searchParams.get("back-title")).toBe("Paid plans");
  const place = readPagesPlace(new URL(url).search);
  expect(place.back?.title).toBe("Paid plans");
  expect(new URL(withPagesPlace(url, { ...place, back: { ...place.back!, view: "attention" } })).searchParams.get("back-view")).toBe("inbox");
  expect(place).toMatchObject({ open: { ws: "acme", name: "guide" }, mode: "history", from: 2, to: 6 });
  setPagesPlace(place);
  expect(reader()).toMatch(/Back to EX-2.*Paid plans/);
  const session = { open: vi.fn(), setView: vi.fn() };
  const release = holdLeaving(() => {});
  try {
    returnToRecord(session, place.back!, page.id);
    expect(session.setView).not.toHaveBeenCalled();
  } finally { release(); }
  returnToRecord(session, place.back!, page.id);
  expect(session.setView).toHaveBeenCalledWith("tree");
  finishPagesNavigation("tree");
  expect(session.open).toHaveBeenCalledWith("acme", "EX-2");
  expect(takeArrivalTab("EX-2")).toBe("documents");
  expect(takePendingDocumentKey("EX-2")).toBe("page:id");
  const next = withShellState(url, { ws: "", view: "tree", filters: emptyFilters(), focus: null, run: null });
  expect(new URL(next).search).toBe("?view=tasks");
});

it("guards leaving the editor for Read or History without blocking search", () => {
  setPagesPlace({ open: { ws: "acme", name: page.name }, mode: "edit" });
  const ask = vi.fn();
  const release = holdLeaving(ask);
  try {
    goPage({ query: "New text" });
    expect(ask).not.toHaveBeenCalled();
    goPage({ mode: "history" });
    goPage({ mode: "read" });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(reader()).toContain("Editing revision 6");
  } finally { release(); }
});

it.each([null, "", "  "])("identifies later revisions with an empty summary (%j)", changeSummary => {
  const html = render(<Row ws="acme" page={{ ...page, changeSummary }} />);
  expect(html).toContain("Revision 6");
  expect(html).not.toContain("First revision");
});

it("leaves untouched metadata out of an edit even after reselecting the same tags", () => {
  const snapshot = { ...page, tags: ["team", "sales"] };
  expect(pageDetails(snapshot, "New title", "p", ["team", "sales"])).toEqual({ title: "New title" });
  expect(pageDetails(snapshot, "Guide", "", [])).toEqual({ projectId: null, tags: [] });
  expect(pageDetails(snapshot, "Guide", "p", ["team", "pricing"])).toEqual({ tags: ["team", "pricing"] });
});
