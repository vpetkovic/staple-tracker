/**
 * The record page's address and its one fact beyond the open ticket: shown as a page, on which
 * tab. `?issue=APP-12&page=full&tab=overview`. Invented refs only.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  askRecordPage,
  bindRecordPage,
  openPageFromDrawer,
  recordBehindDrawer,
  FIRST_TAB,
  forgetRecordPage,
  readRecordPageUrl,
  recordPageState,
  resetRecordPageForTests,
  syncRecordPageFromUrl,
  withRecordPage,
  withRecordPageState,
} from "./record-page";

afterEach(() => resetRecordPageForTests());

describe("the record page's address", () => {
  it("is a ticket with page=full, on its tab or Overview", () => {
    expect(readRecordPageUrl("?issue=APP-12&page=full&tab=work")).toEqual({ tab: "work" });
    expect(readRecordPageUrl("?issue=APP-12&page=full")).toEqual({ tab: FIRST_TAB });
    expect(readRecordPageUrl("?issue=APP-12&page=full&tab=")).toEqual({ tab: FIRST_TAB });
    // No ticket, or any other page value: not a record page.
    expect(readRecordPageUrl("?page=full&tab=work")).toBeNull();
    expect(readRecordPageUrl("?issue=APP-12&page=drawer")).toBeNull();
    expect(readRecordPageUrl("?issue=APP-12")).toBeNull();
  });

  it("is written in and taken out with every other parameter kept", () => {
    const href = "http://127.0.0.1/?ws=acme&view=plan&issue=APP-12";
    expect(withRecordPage(href, { tab: "map" })).toBe("http://127.0.0.1/?ws=acme&view=plan&issue=APP-12&page=full&tab=map");
    expect(withRecordPage(`${href}&page=full&tab=map`, null)).toBe(href);
  });
});

describe("the record page's state", () => {
  it("follows the address on arrival and after Back, and keeps nothing once it says drawer", () => {
    syncRecordPageFromUrl("?issue=APP-12&page=full&tab=files");
    expect(recordPageState()).toMatchObject({ tab: "files", fromDrawer: false, entry: null });
    expect(withRecordPageState("http://127.0.0.1/?issue=APP-12")).toBe("http://127.0.0.1/?issue=APP-12&page=full&tab=files");
    syncRecordPageFromUrl("?issue=APP-12");
    expect(recordPageState()).toBeNull();
    expect(withRecordPageState("http://127.0.0.1/?issue=APP-12&page=full&tab=files")).toBe("http://127.0.0.1/?issue=APP-12");
  });

  it("retains the pinned host through drawer navigation and replaces it on Open full view", () => {
    const host = { workspace: "acme", ref: "APP-12", id: "original" };
    const other = { workspace: "other", ref: "APP-12" };
    syncRecordPageFromUrl("?issue=APP-12&page=full&tab=work");
    bindRecordPage({ workspace: "acme", ref: "APP-12" });
    bindRecordPage(host);
    bindRecordPage(other);
    expect(recordBehindDrawer(other)).toBe(host);
    expect(recordBehindDrawer({ ...other, ref: "APP-23" })).toBe(host);
    expect(recordBehindDrawer(host)).toBeNull();
    expect(recordPageState()?.tab).toBe("work");
    openPageFromDrawer();
    bindRecordPage(other);
    expect(recordBehindDrawer(other)).toBeNull();
    expect(recordPageState()).toMatchObject({ record: other, tab: "overview" });
  });

  it("asks another record on Overview from a page, and forgets the page when the ticket closes", () => {
    syncRecordPageFromUrl("?issue=APP-12&page=full&tab=files");
    askRecordPage();
    expect(recordPageState()?.tab).toBe("overview");
    forgetRecordPage();
    expect(recordPageState()).toBeNull();
  });
});
