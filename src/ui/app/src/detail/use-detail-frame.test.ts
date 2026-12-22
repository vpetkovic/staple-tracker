/**
 * The detail frame's decisions (use-detail-frame.ts). The suite has no DOM, so the hook's
 * wiring is exercised in the browser; what is pinned here is what it decides: which key asks
 * for what, how the dialog is named, and what a screen reader hears after J/K.
 */
import { describe, expect, it } from "vitest";
import { row } from "@/components/task-list/fixtures";
import { DETAIL_FALLBACK_LABEL, detailKeyAction, detailLabel, navigationAnnouncement, rowFor, type DetailKey } from "./use-detail-frame";

const press = (key: string, over: Partial<DetailKey> = {}): DetailKey => ({ key, altKey: false, shiftKey: false, metaKey: false, ctrlKey: false, ...over });

describe("the frame's keys", () => {
  it("J and Alt+↓ go to the next ticket, K and Alt+↑ to the previous, Alt+← goes back", () => {
    expect(detailKeyAction(press("j"))).toBe("next");
    expect(detailKeyAction(press("ArrowDown", { altKey: true }))).toBe("next");
    expect(detailKeyAction(press("k"))).toBe("prev");
    expect(detailKeyAction(press("ArrowUp", { altKey: true }))).toBe("prev");
    expect(detailKeyAction(press("ArrowLeft", { altKey: true }))).toBe("back");
  });

  it("leaves bare arrows to scrolling, and chords to the browser", () => {
    expect(detailKeyAction(press("ArrowDown"))).toBeNull();
    expect(detailKeyAction(press("ArrowLeft"))).toBeNull();
    expect(detailKeyAction(press("ArrowLeft", { altKey: true, shiftKey: true }))).toBeNull();
    expect(detailKeyAction(press("j", { metaKey: true }))).toBeNull();
    expect(detailKeyAction(press("k", { ctrlKey: true }))).toBeNull();
    expect(detailKeyAction(press("J", { shiftKey: true }))).toBeNull();
    expect(detailKeyAction(press("j", { altKey: true }))).toBeNull();
  });
});

describe("naming the dialog and announcing the ticket", () => {
  const rows = [
    row({ id: "uuid-12", identifier: "STA-12", title: "Fix the login race" }),
    { ...row({ id: "uuid-12-app", identifier: "STA-12", title: "Another workspace's twelve" }), workspace: "app" },
    row({ id: "idea-uuid", identifier: "I-STA-3", title: "Larkspur visitor welcome", kind: "idea" }),
  ];

  it("finds the list's row by number, by id or by the pinned id, in the ticket's own workspace", () => {
    expect(rowFor(rows, { workspace: "staple", ref: "STA-12" })?.issue.id).toBe("uuid-12");
    expect(rowFor(rows, { workspace: "app", ref: "STA-12" })?.issue.id).toBe("uuid-12-app");
    expect(rowFor(rows, { workspace: "staple", ref: "uuid-12" })?.issue.identifier).toBe("STA-12");
    expect(rowFor(rows, { workspace: "staple", ref: "STA-99", id: "uuid-12" })?.issue.identifier).toBe("STA-12");
    expect(rowFor(rows, { workspace: "staple", ref: "STA-99" })).toBeNull();
    expect(rowFor(null, { workspace: "staple", ref: "STA-12" })).toBeNull();
  });

  it("names the dialog for the ticket, falling back to the stable name the browser tests find", () => {
    expect(detailLabel(rows[0]!)).toBe("STA-12: Fix the login race");
    expect(detailLabel(null)).toBe(DETAIL_FALLBACK_LABEL);
    expect(DETAIL_FALLBACK_LABEL).toBe("Issue detail");
    // An unpromoted idea keeps the stable name: its selection can be an internal id.
    expect(detailLabel(rows[2]!)).toBe("Issue detail");
  });

  it("announces the ticket J/K moved to by number and title, or by its number alone", () => {
    expect(navigationAnnouncement(rows[0]!, { workspace: "staple", ref: "STA-12" })).toBe("STA-12, Fix the login race");
    expect(navigationAnnouncement(null, { workspace: "staple", ref: "STA-40" })).toBe("STA-40");
    // Never an internal id.
    expect(navigationAnnouncement(null, { workspace: "staple", ref: "cd54f644-a93e-4072-bd41-d0bde794c5cb" })).toBe("");
  });
});
