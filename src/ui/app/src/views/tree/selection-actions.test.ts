/**
 * Which rows a selection's action goes to, and how the answer is said.
 */
import { describe, expect, it } from "vitest";
import { row } from "@/components/task-list/fixtures";
import { batchActor, batchItems, cancelConfirmation, plainReason, selectedRows, summarize } from "./selection-actions";

const a = row({ id: "id-a", identifier: "STA-1" });
const b = { ...row({ id: "id-b", identifier: "MAR-1" }), workspace: "marketing" };
const c = row({ id: "id-c", identifier: "STA-3" });
const order = (...refs: Array<[string, string]>) => refs.map(([workspace, ref]) => ({ workspace, ref }));

describe("selectedRows", () => {
  it("is empty without a selection", () => {
    expect(selectedRows([a, b, c], new Set(), order(["staple", "STA-1"]))).toEqual([]);
  });

  it("takes the selected rows in screen order, then any the screen order does not hold", () => {
    const visible = order(["staple", "STA-3"], ["marketing", "MAR-1"]);
    expect(selectedRows([a, b, c], new Set(["id-a", "id-b", "id-c"]), visible).map((r) => r.issue.identifier)).toEqual([
      "STA-3",
      "MAR-1",
      "STA-1",
    ]);
  });

  it("leaves out a selected id the list no longer shows", () => {
    expect(selectedRows([a], new Set(["id-a", "id-gone"]), []).map((r) => r.issue.id)).toEqual(["id-a"]);
  });
});

describe("batchItems", () => {
  it("sends each row to its own workspace, by id", () => {
    expect(batchItems([a, b])).toEqual([
      { ws: "staple", ref: "id-a" },
      { ws: "marketing", ref: "id-b" },
    ]);
  });
});

describe("summarize", () => {
  it("says what was asked and lists every row that changed and every row that did not", () => {
    const summary = summarize(
      { op: "priority", priority: "high" },
      { changed: ["STA-1", "STA-3"], unchanged: [{ ref: "MAR-1", reason: "already high priority" }] },
    );
    expect(summary).toEqual({
      heading: "Set priority to high",
      counts: "2 changed, 1 not changed",
      changed: ["STA-1", "STA-3"],
      unchanged: [{ ref: "MAR-1", reason: "already high priority" }],
    });
  });

  it("does not mention unchanged rows when every row changed", () => {
    expect(summarize({ op: "cancel" }, { changed: ["STA-1"], unchanged: [] }).counts).toBe("1 changed");
  });

  it("names each action as it was asked", () => {
    expect(summarize({ op: "queue" }, { changed: [], unchanged: [] }).heading).toBe("Queue");
    expect(summarize({ op: "label", label: "docs" }, { changed: [], unchanged: [] }).heading).toBe("Add label docs");
    expect(summarize({ op: "cancel" }, { changed: [], unchanged: [] }).heading).toBe("Cancel");
  });
});

describe("plainReason", () => {
  it("keeps the store's first clause, which is the reason, without the identifier the summary prints", () => {
    expect(
      plainReason(
        "STA-9 has no estimate, and queue.requireEstimate is on. Estimate it first (staple estimate, MCP set_estimate), or ask a person.",
        "STA-9",
      ),
    ).toBe("has no estimate, and queue.requireEstimate is on");
    expect(
      plainReason(
        'ACM-4 is parked behind a review gate awaiting vp; resolve it with `staple approve ACM-4` or `staple request-changes ACM-4 -m "..."` before changing its status',
        "ACM-4",
      ),
    ).toBe("parked behind a review gate awaiting vp");
    expect(plainReason("already queued", "STA-1")).toBe("already queued");
    expect(plainReason("Issue not found: STA-99", "STA-99")).toBe("Issue not found: STA-99");
  });

  it("is what the summary shows for an unchanged row", () => {
    const summary = summarize({ op: "cancel" }, { changed: [], unchanged: [{ ref: "ACM-4", reason: "ACM-4 is parked behind a review gate awaiting vp; resolve it first" }] });
    expect(summary.unchanged).toEqual([{ ref: "ACM-4", reason: "parked behind a review gate awaiting vp" }]);
  });
});

describe("cancelConfirmation", () => {
  it("names one task by its identifier", () => {
    expect(cancelConfirmation([a]).title).toBe("Cancel STA-1?");
  });

  it("counts many and names the first five", () => {
    const many = Array.from({ length: 7 }, (_, i) => row({ id: `id-${i}`, identifier: `STA-${i + 1}` }));
    const confirm = cancelConfirmation(many);
    expect(confirm.title).toBe("Cancel 7 tasks?");
    expect(confirm.description).toMatch(/^STA-1, STA-2, STA-3, STA-4, STA-5 and 2 more will be marked cancelled/);
  });
});

describe("batchActor", () => {
  it("signs priority and label with the person's name, as the drawer's editors do", () => {
    expect(batchActor({ op: "priority", priority: "high" }, "vp")).toBe("vp");
    expect(batchActor({ op: "label", label: "docs" }, "vp")).toBe("vp");
    expect(batchActor({ op: "label", label: "docs" }, undefined)).toBeUndefined();
  });

  it("signs queue and cancel as the page, as the row's queue and status menus do", () => {
    expect(batchActor({ op: "queue" }, "vp")).toBeUndefined();
    expect(batchActor({ op: "cancel" }, "vp")).toBeUndefined();
  });
});
