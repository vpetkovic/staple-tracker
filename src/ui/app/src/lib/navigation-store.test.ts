import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAVE_AFTER_MS, createNavigationStore } from "./navigation-store";

const A = "plan,tree,milestones,graph/autopilot,queue,flows";
const B = "graph,tree,plan,milestones/autopilot,queue,flows";

/** A store whose saves the test answers itself. */
function fixture() {
  const asked: { value: string; done: () => void; refuse: (why: string) => void }[] = [];
  const store = createNavigationStore((value) => new Promise<void>((resolve, reject) => asked.push({ value, done: resolve, refuse: (why) => reject(new Error(why)) })));
  return { store, asked, values: () => asked.map((one) => one.value) };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("saving the navigation's order", () => {
  it("follows each move at once and saves once, after the moves stop", async () => {
    const { store, values, asked } = fixture();
    for (const value of [A, B, A, B]) {
      store.change(value);
      expect(store.state()).toMatchObject({ value, saving: true, problem: null });
      await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS - 100);
    }
    expect(values()).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(values()).toEqual([B]);
    asked[0]!.done();
    await settle();
    expect(store.state()).toMatchObject({ value: B, saving: false, problem: null });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(values()).toEqual([B]);
  });

  it("saves at once when the editor closes, and nothing when there is nothing to save", async () => {
    const { store, values } = fixture();
    void store.flush();
    store.change(A);
    void store.flush();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(values()).toEqual([A]);
  });

  it("writes nothing for a move taken back before it was saved", async () => {
    const { store, values } = fixture();
    store.change(A);
    store.change("");
    expect(store.state().saving).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(values()).toEqual([]);
  });

  it("sends what came while a save was on its way after it, never two at once", async () => {
    const { store, asked, values } = fixture();
    store.change(A);
    void store.flush();
    store.change(B);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    expect(values()).toEqual([A]);
    asked[0]!.done();
    await settle();
    expect(values()).toEqual([A, B]);
    expect(store.state()).toMatchObject({ value: B, saving: true });
    // Back to what was saved first while the second is on its way: that is a change to save too.
    store.change(A);
    asked[1]!.done();
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    expect(values()).toEqual([A, B, A]);
  });

  it("puts the saved order back when a save is refused, and says why until the next move", async () => {
    const { store, asked } = fixture();
    store.heard(A, store.readMark());
    store.change(B);
    void store.flush();
    asked[0]!.refuse("not from here");
    await settle();
    expect(store.state()).toMatchObject({ value: A, saving: false, problem: "not from here" });
    store.change(B);
    expect(store.state().problem).toBeNull();
  });
});

describe("a save refused once the editor is closed", () => {
  it("is still to be said, until it is put away; what the open editor said is over when it closes", async () => {
    const { store, asked } = fixture();
    const leave = store.attend();
    store.change(A);
    void store.flush();
    asked[0]!.refuse("no");
    await settle();
    expect(store.state()).toMatchObject({ problem: "no", attended: true });
    leave();
    expect(store.state()).toMatchObject({ problem: null, attended: false });

    const leaveAgain = store.attend();
    store.change(B);
    leaveAgain();
    asked[1]!.refuse("the disk is full");
    await settle();
    expect(store.state()).toMatchObject({ value: "", problem: "the disk is full", attended: false });
    store.dismiss();
    expect(store.state().problem).toBeNull();
  });
});

describe("hearing the navigation's order from the computer", () => {
  it("takes what a read brings: another device's order, and the default of a server that names none", () => {
    const { store } = fixture();
    const drawn = vi.fn();
    store.subscribe(drawn);
    store.heard(A, store.readMark());
    store.heard(A, store.readMark());
    expect(store.state().value).toBe(A);
    expect(drawn).toHaveBeenCalledTimes(1);
    store.heard(undefined, store.readMark());
    expect(store.state().value).toBe("");
  });

  it("keeps the moves being made, and falls back to what was heard under them if they are refused", async () => {
    const { store, asked } = fixture();
    store.change(B);
    store.heard(A, store.readMark());
    expect(store.state().value).toBe(B);
    void store.flush();
    asked[0]!.refuse("no");
    await settle();
    expect(store.state().value).toBe(A);
  });

  it("ignores a read asked before the last save ended: it may carry the order before it", async () => {
    const { store, asked } = fixture();
    store.change(B);
    const mark = store.readMark();
    void store.flush();
    asked[0]!.done();
    await settle();
    store.heard("", mark);
    expect(store.state().value).toBe(B);
  });
});
