/**
 * Follow-ups and riders in the Queue page's pure parts: the plan join (`planRows`, riders apart
 * from the expansion), the preview's band, the words, and the strict-order hint the detail
 * drawer mirrors from the store. Rendered rows are queue-render.test.tsx's; layout and keys are
 * queue-lines.test.ts's.
 */
import { describe, expect, it } from "vitest";
import { queueAheadOf } from "@/detail/plain-actions";
import { effective, entry, followUpExample, queue } from "./fixtures";
import { effectivePreview, isPlanRider, planRows, ridersByEntry } from "./queue-model";
import { bandWords, followUpWords, whyNext } from "./queue-words";
import { afterThePlan } from "./use-workspace-queue";

const ids = (rows: ReadonlyArray<{ identifier: string }>) => rows.map((row) => row.identifier);

describe("the plan joined to its riders", () => {
  const view = followUpExample();
  const [epic, leaf] = planRows(view, [], "staple");

  it("puts each plan rider above the entry it rides before, apart from the expansion", () => {
    expect(ids(epic!.riders)).toEqual(["STA-81"]);
    expect(ids(epic!.expansion)).toEqual(["STA-52", "STA-55"]);
    expect(ids(leaf!.riders)).toEqual(["STA-80"]);
    // The leaf stays a leaf with its own row: the rider is not taken for it.
    expect(leaf!.expansion).toEqual([]);
    expect(leaf!.effective?.identifier).toBe("STA-70");
  });

  it("places a rider that names only `ridesBefore` by the entry holding that issue", () => {
    const older = queue({
      entries: [entry({ identifier: "STA-1", kind: "epic", planPosition: 1 })],
      effective: [
        effective({ identifier: "STA-9", position: 1, ridesWith: "STA-2", ridesBefore: "id-STA-2", ridesBeforeEntry: null }),
        effective({ identifier: "STA-2", position: 2, planPosition: 1, via: "STA-1" }),
      ],
    });
    expect(ids(ridersByEntry(older).get("id-STA-1") ?? [])).toEqual(["STA-9"]);
  });

  it("never mistakes a follow-up band rider for a plan rider", () => {
    const rider = view.effective.find((row) => row.identifier === "STA-93")!;
    expect(isPlanRider(rider)).toBe(false);
    expect([...ridersByEntry(view).values()].flat().map((row) => row.identifier)).toEqual(["STA-81", "STA-80"]);
  });
});

describe("the rows after the plan", () => {
  it("are split by the store's band, and an older server's rows are the open work", () => {
    expect(ids(afterThePlan(followUpExample()).followUps)).toEqual(["STA-91", "STA-93", "STA-88"]);
    expect(ids(afterThePlan(followUpExample()).unqueued)).toEqual(["STA-12"]);
    const old = queue({ effective: [effective({ identifier: "STA-3", unqueued: true })] });
    expect(afterThePlan(old)).toEqual({ followUps: [], unqueued: [old.effective[0]] });
    expect(afterThePlan(null)).toEqual({ followUps: [], unqueued: [] });
  });

  it("leave the follow-up band out of the open-work preview", () => {
    expect(ids(effectivePreview(followUpExample()).unqueued)).toEqual(["STA-12"]);
  });
});

describe("the words", () => {
  const view = followUpExample();
  const row = (identifier: string) => view.effective.find((candidate) => candidate.identifier === identifier)!;

  it("says what a riding finding unblocks when it is the next pick", () => {
    const rider = { ...row("STA-80"), eligibility: "eligible" as const };
    expect(whyNext(rider, [row("STA-52"), row("STA-81"), row("STA-55")], true)).toEqual({
      wide: "#4 in the order · ahead of it: 1 waiting · it blocks STA-70",
      narrow: "#4 in the order · ahead: 1 waiting · blocks STA-70",
    });
  });

  it("says follow-ups go first when there is no plan", () => {
    expect(whyNext(row("STA-91"), [], false).wide).toBe("No plan, so agents take follow-ups first, most urgent first");
  });

  it("heads the follow-up band, and the band after it says it comes after them", () => {
    expect(followUpWords(1, true)).toEqual({ title: "Follow-ups", count: "1 follow-up", rest: "found in other work · agents take it after the plan, most urgent first" });
    expect(bandWords(2, true, true).rest).toBe("agents take these in list order once the plan and follow-ups run out");
    expect(bandWords(2, false, true).rest).toBe("agents take these in list order once follow-ups run out");
    expect(bandWords(2, true).rest).toBe("agents take these in list order once the plan runs out");
  });
});

describe("the strict-order hint, with riders in the plan band", () => {
  it("counts a ready rider as plan work ahead, by effective position, though it has no plan number", () => {
    const view = followUpExample({ planReady: false });
    const rows = view.effective.map((row) => (row.identifier === "STA-80" ? { ...row, eligibility: "eligible" as const } : row));
    expect(rows.find((row) => row.identifier === "STA-80")!.planPosition).toBeNull();
    // Taking the leaf STA-70 (#5) first: the rider at #4 is ahead of it.
    expect(queueAheadOf(rows, "id-STA-70")).toEqual({ identifier: "STA-80", title: "STA-80 title" });
    // Taking a follow-up while the rider is ready: the rider, a plan-band row, comes first.
    expect(queueAheadOf(rows, "id-STA-91")?.identifier).toBe("STA-80");
    // A follow-up band row is never ahead of anything: it is `unqueued`.
    const only = rows.map((row) => (row.unqueued ? row : { ...row, eligibility: "blocked" as const }));
    expect(queueAheadOf(only, "id-STA-12")).toBeNull();
  });
});
