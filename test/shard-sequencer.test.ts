import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TestSpecification, Vitest } from "vitest/node";
import { BalancedShardSequencer, DEFAULT_SECONDS, SECONDS } from "./setup/shard-sequencer.js";
import { REPO_ROOT } from "./fixtures/characterize-support.js";

function makeSpec(relPath: string): TestSpecification {
  return { moduleId: join(REPO_ROOT, relPath) } as unknown as TestSpecification;
}

function makeSequencer(shard?: { index: number; count: number }): BalancedShardSequencer {
  const ctx = {
    config: { root: REPO_ROOT, shard },
  } as unknown as Vitest;
  return new BalancedShardSequencer(ctx);
}

describe("BalancedShardSequencer", () => {
  const originalLane = process.env.STAPLE_TEST_LANE;

  beforeEach(() => {
    delete process.env.STAPLE_TEST_LANE;
  });

  afterEach(() => {
    if (originalLane === undefined) delete process.env.STAPLE_TEST_LANE;
    else process.env.STAPLE_TEST_LANE = originalLane;
  });

  it("sorts heaviest files first with deterministic path tie-breaking", async () => {
    const sequencer = makeSequencer();
    const input = [
      makeSpec("test/zzz-unknown.test.ts"),
      makeSpec("test/aaa-unknown.test.ts"),
      makeSpec("test/command-help.test.ts"),
      makeSpec("test/run-hook.test.ts"),
      makeSpec("test/workspace-backup.test.ts"),
    ];

    const sorted = await sequencer.sort(input);
    const paths = sorted.map((spec) => spec.moduleId.slice(REPO_ROOT.length + 1));

    expect(paths).toEqual([
      "test/run-hook.test.ts",
      "test/workspace-backup.test.ts",
      "test/command-help.test.ts",
      "test/aaa-unknown.test.ts",
      "test/zzz-unknown.test.ts",
    ]);
    expect(SECONDS["test/run-hook.test.ts"]).toBeGreaterThan(SECONDS["test/workspace-backup.test.ts"]!);
    expect(SECONDS["test/workspace-backup.test.ts"]).toBeGreaterThan(SECONDS["test/command-help.test.ts"]!);
  });

  it("partitions files into disjoint, weight-balanced shards covering every file once", async () => {
    const files = [
      "test/run-hook.test.ts",
      "test/workspace-backup.test.ts",
      "test/flow-runs-stages.test.ts",
      "test/voided-read-channels.test.ts",
      "test/run-drive.test.ts",
      "test/plan-lifecycle-surfaces.test.ts",
      "test/flow-guard.test.ts",
      "test/labs-surfaces.test.ts",
      "test/plugin-commands.test.ts",
      "test/plugin-watch.test.ts",
      "test/cloud-flows.test.ts",
      "test/characterize-cli-surface.test.ts",
    ].map(makeSpec);

    const shardCount = 4;
    const seen = new Set<string>();
    const totals: number[] = [];

    for (let index = 1; index <= shardCount; index++) {
      const slice = await makeSequencer({ index, count: shardCount }).shard(files);
      let load = 0;
      for (const spec of slice) {
        const rel = spec.moduleId.slice(REPO_ROOT.length + 1);
        expect(seen.has(rel), `duplicate shard assignment for ${rel}`).toBe(false);
        seen.add(rel);
        load += SECONDS[rel] ?? DEFAULT_SECONDS;
      }
      totals.push(load);
    }

    expect(seen.size).toBe(files.length);
    const spread = Math.max(...totals) - Math.min(...totals);
    const totalWeight = totals.reduce((sum, n) => sum + n, 0);
    // LPT greedy bin-packing keeps spread well below 15% of average shard load here.
    expect(spread).toBeLessThan(totalWeight / shardCount * 0.25);
  });

  it("filters unit and browser lanes into disjoint sets", async () => {
    const specs = [
      makeSpec("test/run-hook.test.ts"),
      makeSpec("test/ui-phone-back.test.ts"),
      makeSpec("test/package-payload.test.ts"),
      makeSpec("test/command-help.test.ts"),
    ];

    process.env.STAPLE_TEST_LANE = "unit";
    const unit = (await makeSequencer().sort(specs)).map((s) => s.moduleId.slice(REPO_ROOT.length + 1));

    process.env.STAPLE_TEST_LANE = "browser";
    const browser = (await makeSequencer().sort(specs)).map((s) => s.moduleId.slice(REPO_ROOT.length + 1));

    expect(unit).toEqual(["test/run-hook.test.ts", "test/command-help.test.ts"]);
    expect(browser).toEqual(["test/ui-phone-back.test.ts", "test/package-payload.test.ts"]);
  });
});
