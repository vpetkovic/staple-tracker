/** Who holds the way out of a page, and for how long. */
import { expect, it, vi } from "vitest";
import { holdLeaving, leaving } from "./leave-guard";

it("goes at once with nothing held, and otherwise when whoever holds it says so", () => {
  const go = vi.fn();
  leaving(go);
  expect(go).toHaveBeenCalledTimes(1);
  let held = () => {};
  const release = holdLeaving((next) => { held = next; });
  leaving(go);
  expect(go).toHaveBeenCalledTimes(1);
  held();
  expect(go).toHaveBeenCalledTimes(2);
  // Another took over: the first one's release is not its.
  const second = holdLeaving(() => {});
  release();
  leaving(go);
  expect(go).toHaveBeenCalledTimes(2);
  second();
  leaving(go);
  expect(go).toHaveBeenCalledTimes(3);
});

it("asks once about a step made of several, and again about the next", () => {
  const asked: (() => void)[] = [];
  const release = holdLeaving((next) => void asked.push(next));
  const went: string[] = [];
  const inner = () => leaving(() => went.push("the page"));
  leaving(() => {
    went.push("the workspace");
    inner();
  });
  expect([asked.length, went]).toEqual([1, []]);
  asked[0]!();
  expect([asked.length, went]).toEqual([1, ["the workspace", "the page"]]);
  inner();
  expect(asked.length).toBe(2);
  // One that fails leaves the guard as it was.
  expect(() => leaving(() => { throw new Error("no"); })).not.toThrow();
  expect(() => asked[2]!()).toThrow("no");
  inner();
  expect(asked.length).toBe(4);
  release();
});
