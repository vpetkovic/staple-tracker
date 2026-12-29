import { describe, expect, it } from "vitest";
import { localWorkers, thisMachine } from "./setup/pool-size.js";

const GB = 1024 ** 3;

describe("the local test pool", () => {
  it("takes half the cores of an idle machine", () => {
    expect(localWorkers({ cores: 16, load: 0, availableBytes: 28 * GB })).toBe(8);
  });

  it("shrinks to the memory that is left", () => {
    expect(localWorkers({ cores: 16, load: 0, availableBytes: 4 * GB })).toBe(2);
  });

  it("leaves the cores other work is using", () => {
    expect(localWorkers({ cores: 16, load: 12.4, availableBytes: 28 * GB })).toBe(3);
  });

  it("still runs on an overloaded or tiny machine", () => {
    expect(localWorkers({ cores: 16, load: 74, availableBytes: 28 * GB })).toBe(1);
    expect(localWorkers({ cores: 1, load: 0, availableBytes: GB / 2 })).toBe(1);
  });

  it("reads this machine", () => {
    const machine = thisMachine();
    expect(machine.availableBytes).toBeGreaterThan(0);
    expect(localWorkers(machine)).toBeLessThanOrEqual(Math.max(1, machine.cores / 2));
  });
});
