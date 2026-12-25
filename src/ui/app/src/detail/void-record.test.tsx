/**
 * A voided record in the detail, and Void in its ⋯ menu: what each layout draws, and that nothing
 * is offered the store would refuse. The dialog itself opens in a browser (test/void-ui.test.ts).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RelationActions } from "@/components/relate/ConnectionGroups";
import { SessionContext } from "@/lib/session";
import type { Issue, IssueDetail } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { detail, issue } from "./detail-fixture";
import type { DetailPresentation } from "./drawer";
import { DetailContent } from "./IssueDetailPanel";
import { actionContextOf, relateOffered, useIssueActions } from "./IssueActions";
import { overflowItems, plainRefusal, primaryItem, statusItems } from "./plain-actions";
import { MapTab } from "./tabs/MapTab";
import { describeEvent } from "./timeline";
import { voidOffered } from "./VoidRecord";

const noop = () => {};
const VOIDED = { at: "2026-12-01T10:00:00.000Z", by: "Ada Person", reason: "Filed twice", root: "uuid-1" };
const labs = (on: boolean) => ({ computer: {}, workspaces: { local: { retraction: on } } });

function Content({ d, presentation }: { d: IssueDetail; presentation: DetailPresentation }) {
  const controller = useIssueActions(noop);
  return (
    <DetailContent detail={d} presentation={presentation} expanded={presentation === "full"} mode="workspace" controller={controller} refresh={noop} onAuthError={noop} requestOpen={false} onRequestApproval={noop} onCloseRequest={noop} onReview={noop} />
  );
}

const of = (patch: Partial<Issue>, more: Partial<IssueDetail> = {}) => detail({ workspace: "local", issue: issue({ status: "cancelled", ...patch }), ...more } as Partial<IssueDetail>);

function render(d: IssueDetail, on: boolean, presentation: DetailPresentation = "drawer"): string {
  return renderToStaticMarkup(
    <SessionContext.Provider value={{ ...fakeSession(), labs: labs(on) }}>
      <Content d={d} presentation={presentation} />
    </SessionContext.Provider>,
  );
}

const notice = (html: string) => /<div[^>]*data-voided=""[\s\S]*?<\/div><\/div>|<div[^>]*data-voided=""[\s\S]*?<\/p><\/div>/.exec(html)?.[0] ?? "";

describe("a voided record", () => {
  it("says who voided it, when and why, in every layout, and offers Restore only while the experiment is on", () => {
    for (const presentation of ["drawer", "full", "sheet"] as const) {
      const html = render(of({ voided: VOIDED }), true, presentation);
      expect(notice(html), presentation).toContain("Ada Person");
      expect(notice(html), presentation).toContain("Filed twice");
      expect(html, presentation).toMatch(/<button[^>]*data-action="restore"[^>]*>Restore<\/button>/);
      const off = render(of({ voided: VOIDED }), false, presentation);
      expect(notice(off), presentation).toContain("Filed twice");
      expect(off, presentation).not.toContain('data-action="restore"');
      expect(off, presentation).toContain("turn on Retract mistaken output");
    }
  });

  it("names the record it was voided with, and restores that one", () => {
    const html = render(of({ voided: { ...VOIDED, root: "root" } }, { voidedWith: { id: "root", identifier: "APP-80", title: "Wrong epic" } }), true);
    expect(html).toContain(">APP-80</button>");
    expect(html).toMatch(/data-action="restore"[^>]*>Restore APP-80</);
  });

  it("sends the reader to the idea, not to a restore, when its scaffold was undone", () => {
    const html = render(of({ voided: { ...VOIDED, root: "root" } }, { voidedWith: { id: "root", identifier: "I-APP-8", title: "Checkout" }, scaffoldUndone: "I-APP-8" }), true);
    expect(html).toContain("Its scaffold was undone. Scaffold I-APP-8 again to make this task afresh.");
    expect(html).not.toContain('data-action="restore"');
  });

  it("offers no other action, edit of its title or status", () => {
    const d = of({ voided: VOIDED, status: "cancelled" });
    const ctx = actionContextOf(d, { worker: "bot", person: "Ada" });
    expect(primaryItem(ctx)).toBeNull();
    expect(overflowItems(ctx)).toEqual([]);
    expect(statusItems(ctx).filter((item) => item.call)).toEqual([]);
    const html = render(d, true);
    expect(html).not.toContain('data-action="primary"');
    expect(html).not.toContain("data-edit-title");
    // The same ticket, cancelled and not voided, has all three.
    const cancelled = actionContextOf(of({}), { worker: "bot", person: "Ada" });
    expect(primaryItem(cancelled)?.id).toBe("reopen");
    expect(statusItems(cancelled).some((item) => item.call)).toBe(true);
    expect(render(of({}), true)).not.toContain("data-voided");
  });

  it("explains a refusal another writer meets in plain words", () => {
    expect(plainRefusal('APP-3 "Wrong" was voided by Ada Person on 2026-12-01: Filed twice.', "validation")).toMatch(/^This was voided/);
  });
});

describe("Void in ⋯", () => {
  it("is offered only while the experiment is on in the ticket's own workspace, and never on a milestone or a voided record", () => {
    const session = (on: boolean) => ({ labs: labs(on) });
    expect(voidOffered(session(true), of({}))).toBe(true);
    expect(voidOffered(session(true), of({ kind: "idea" }))).toBe(true);
    expect(voidOffered(session(false), of({}))).toBe(false);
    expect(voidOffered(null, of({}))).toBe(false);
    expect(voidOffered(session(true), { ...of({}), workspace: "elsewhere" })).toBe(false);
    expect(voidOffered(session(true), of({ kind: "milestone" }))).toBe(false);
    expect(voidOffered(session(true), of({ voided: VOIDED }))).toBe(false);
  });
});

describe("Relate, wherever it is offered", () => {
  const session = { ...fakeSession(), labs: { computer: { unifiedWorkflow: true }, workspaces: { local: { coordination: true, retraction: true } } } };
  const html = (d: IssueDetail, what: "connections" | "map") =>
    renderToStaticMarkup(
      <SessionContext.Provider value={session}>
        {what === "connections" ? <RelationActions detail={d} /> : <MapTab detail={d} workspace="local" refresh={noop} onAuthError={noop} />}
      </SessionContext.Provider>,
    );

  it("is not offered on a voided record, which nothing new may name", () => {
    const [standing, gone] = [of({ status: "todo" }), of({ voided: VOIDED })];
    expect([standing, gone].map((d) => relateOffered(session, d))).toEqual([true, false]);
    for (const what of ["connections", "map"] as const) {
      expect(html(standing, what), what).toMatch(/Relate<\/button>/);
      expect(html(gone, what), what).not.toMatch(/Relate<\/button>/);
    }
  });
});

describe("the activity thread", () => {
  it("says a void with its reason, and its restore", () => {
    const event = (kind: string, payload: Record<string, unknown>) => describeEvent({ seq: 1, kind, actor: "Ada Person", payload, createdAt: "2026-12-01T10:00:00.000Z" } as never);
    expect(event("issue_voided", { reason: "Filed twice", from: "todo", to: "cancelled" })?.summary).toBe("voided it: Filed twice");
    expect(event("retraction_restored", { from: "cancelled", to: "todo" })?.summary).toBe("restored it after a void");
    expect(event("retraction_restored", { commentId: "c" })?.summary).toBe("restored something that was retracted");
    expect(event("retraction_restored", { key: "notes", revision: 3, reason: "it was right" })?.summary).toBe("restored notes: it was right");
    expect(event("idea_unscaffolded", { reason: "wrong breakdown" })?.summary).toBe("undid its scaffold: wrong breakdown");
  });
});
