import { afterEach, describe, expect, it, vi } from "vitest";
import { AUTOPILOT_OPEN_KEY, heldOrder, loadRailFlag, railListLines, saveRailFlag } from "./rail-lists";

const same = (key: string) => key;
const upTo = (n: number) => Array.from({ length: n }, (_, i) => `r${i + 1}`);

describe("how many lines a list draws", () => {
  it("draws up to five, and from six keeps four and leaves the rest to the menu", () => {
    for (const n of [0, 1, 5]) expect(railListLines(upTo(n))).toEqual({ shown: upTo(n), more: [] });
    expect(railListLines(upTo(6))).toEqual({ shown: ["r1", "r2", "r3", "r4"], more: ["r5", "r6"] });
    expect(railListLines(upTo(12)).more).toHaveLength(8);
  });
});

describe("the order while someone is in the list", () => {
  it("keeps what was drawn where it was, drops what ended and puts what started at the end", () => {
    expect(heldOrder(["c", "new", "a", "newer", "b"], ["a", "b", "gone", "c"], same)).toEqual(["a", "b", "c", "new", "newer"]);
  });
});

describe("what this browser remembers of a list", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is kept only while it is a yes, under a key of its own", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) } });
    expect(loadRailFlag(AUTOPILOT_OPEN_KEY)).toBe(false);
    saveRailFlag(AUTOPILOT_OPEN_KEY, true);
    expect(loadRailFlag(AUTOPILOT_OPEN_KEY)).toBe(true);
    expect([...kept.keys()]).toEqual(["staple:rail:autopilot-open:v1"]);
    saveRailFlag(AUTOPILOT_OPEN_KEY, false);
    expect(kept.size).toBe(0);
  });

  it("is a no when storage cannot be read, and a write that fails is let go", () => {
    const refuse = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("window", { get localStorage() { return refuse(); } });
    expect(loadRailFlag(AUTOPILOT_OPEN_KEY)).toBe(false);
    expect(() => saveRailFlag(AUTOPILOT_OPEN_KEY, true)).not.toThrow();
  });
});
