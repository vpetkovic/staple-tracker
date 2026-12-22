import { describe, expect, it } from "vitest";
import type { BreakdownRow } from "@/lib/plan-types";
import { reconcileBreakdown } from "./tabs/use-plan-breakdown";

const base: BreakdownRow[] = [
  { id: "one", key: "1", title: "Saved", estimate: null, dependsOn: [], acceptance: null, owner: null, notes: null },
];
const changed = [{ ...base[0]!, title: "Remote" }];
const draft = [{ ...base[0]!, title: "Typing" }];
const clean = { base, revision: "1", draft: base, open: null };

describe("plan breakdown polling", () => {
  it("keeps an open edit across both equivalent and changed payloads, including its write revision", () => {
    const editing = { ...clean, draft, open: 0 };
    expect(reconcileBreakdown(editing, structuredClone(base), "1")).toBe(editing);
    expect(reconcileBreakdown(editing, changed, "2")).toBe(editing);
    expect(reconcileBreakdown({ ...clean, open: 0 }, changed, "2").draft).toBe(base);
  });

  it("ignores equal payloads and adopts changes when clean and closed", () => {
    expect(reconcileBreakdown(clean, structuredClone(base), "1")).toBe(clean);
    expect(reconcileBreakdown(clean, changed, "2")).toMatchObject({ base: changed, draft: changed, revision: "2" });
  });

  it("keeps unsaved changes after closing and accepts the corresponding save", () => {
    const dirty = { ...clean, draft, submitted: draft };
    expect(reconcileBreakdown(dirty, changed, "2")).toBe(dirty);
    expect(reconcileBreakdown(dirty, structuredClone(draft), "2")).toMatchObject({ base: draft, revision: "2" });
  });

  it("accepts server-assigned ids for newly saved rows without replacing the focused draft", () => {
    const added = [{ ...base[0]!, id: undefined }];
    const editing = { ...clean, base: [], draft: added, submitted: added, open: 0 };
    const state = reconcileBreakdown(editing, base, "2");
    expect(state.draft).toBe(added);
    expect(state.base[0]?.id).toBe("one");
    expect(state.revision).toBe("2");
  });

  it("advances the write revision after blur without overwriting the next field in progress", () => {
    const next = [{ ...draft[0]!, notes: "Still typing" }];
    const editing = { ...clean, draft: next, submitted: draft, open: 0 };
    const state = reconcileBreakdown(editing, structuredClone(draft), "2");
    expect(state.draft).toBe(next);
    expect(state.revision).toBe("2");
    expect(state.open).toBe(0);
  });
});
