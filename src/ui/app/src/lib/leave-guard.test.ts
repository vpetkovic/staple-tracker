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
