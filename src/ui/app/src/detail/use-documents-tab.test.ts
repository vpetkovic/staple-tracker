import { describe, expect, it } from "vitest";
import { shownDocumentKey } from "./tabs/use-documents-tab";

describe("the document shown on a live ticket", () => {
  it("selects the first arrival without requiring a click", () => {
    const key = shownDocumentKey([], undefined);
    expect(key).toBeUndefined();
    expect(shownDocumentKey(["notes"], key)).toBe("notes");
  });

  it("keeps an existing choice and falls back in preference order after deletion", () => {
    const key = shownDocumentKey(["notes", "plan", "spec"], "notes");
    expect(key).toBe("notes");
    expect(shownDocumentKey(["spec", "plan"], key)).toBe("plan");
    expect(shownDocumentKey(["brief", "spec", "design"], key)).toBe("design");
    expect(shownDocumentKey([], key)).toBeUndefined();
  });
});
