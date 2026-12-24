import { describe, expect, it } from "vitest";
import {
  computeNextNightlyVersion,
  findLatestStableTag,
  formatUtcDate,
  nextMinorBase,
  planNightly,
  resolveNightlyPreviousRef,
} from "../scripts/plan-nightly.mjs";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const SHA_D = "d".repeat(40);

describe("nightly release planning", () => {
  it("picks the highest semver stable tag and ignores prerelease or non-version tags", () => {
    expect(
      findLatestStableTag([
        "v0.2.0",
        "v0.10.0",
        "v0.6.0",
        "v0.6.1",
        "v0.11.0-nightly.20261218.0",
        "v0.9.0-rc.1",
        "release-2026",
      ]),
    ).toBe("v0.10.0");
    expect(findLatestStableTag(["v0.1.0-rc.1", "latest"])).toBeNull();
  });

  it("computes the next minor base version after the latest stable tag", () => {
    expect(nextMinorBase("v0.6.0")).toBe("0.7.0");
    expect(nextMinorBase("v0.6.3")).toBe("0.7.0");
    expect(nextMinorBase("v1.9.2")).toBe("1.10.0");
    expect(nextMinorBase(null, "0.2.0")).toBe("0.3.0");
  });

  it("formats UTC dates and increments same-day sequence numbers", () => {
    const dateStamp = formatUtcDate(new Date("2026-12-18T02:00:00Z"));
    expect(dateStamp).toBe("20261218");

    expect(
      computeNextNightlyVersion({
        baseVersion: "0.7.0",
        dateStamp,
        publishedVersions: ["0.6.0", "0.7.0-nightly.20261217.3"],
      }),
    ).toBe("0.7.0-nightly.20261218.0");

    expect(
      computeNextNightlyVersion({
        baseVersion: "0.7.0",
        dateStamp,
        publishedVersions: [
          "0.7.0-nightly.20261218.0",
          "0.7.0-nightly.20261218.1",
          "0.7.0-nightly.20261218.9",
          "0.7.0-nightly.20261218.10",
        ],
      }),
    ).toBe("0.7.0-nightly.20261218.11");
  });

  it("skips when HEAD already matches the last published nightly commit", () => {
    const plan = planNightly({
      headSha: SHA_B,
      latestStableTag: "v0.6.0",
      latestStableSha: SHA_A,
      lastNightlyCommit: SHA_B,
      publishedVersions: ["0.6.0", "0.7.0-nightly.20261217.0"],
      now: new Date("2026-12-18T02:00:00Z"),
    });
    expect(plan.shouldPublish).toBe(false);
    expect(plan.reason).toBe("already-published-nightly");
    expect(plan.version).toBeNull();
  });

  it("skips when no commits landed since the latest stable tag", () => {
    const plan = planNightly({
      headSha: SHA_A,
      latestStableTag: "v0.6.0",
      latestStableSha: SHA_A,
      lastNightlyCommit: null,
      publishedVersions: ["0.6.0"],
      now: new Date("2026-12-18T02:00:00Z"),
    });
    expect(plan.shouldPublish).toBe(false);
    expect(plan.reason).toBe("no-commits-since-stable");
  });

  it("plans a new nightly when new commits landed after both stable and prior nightly", () => {
    const plan = planNightly({
      headSha: SHA_C,
      latestStableTag: "v0.6.0",
      latestStableSha: SHA_A,
      lastNightlyCommit: SHA_B,
      publishedVersions: ["0.6.0", "0.7.0-nightly.20261218.0"],
      now: new Date("2026-12-18T14:30:00Z"),
    });
    expect(plan).toEqual({
      shouldPublish: true,
      reason: "new-commits",
      channel: "nightly",
      distTag: "nightly",
      version: "0.7.0-nightly.20261218.1",
      tag: "v0.7.0-nightly.20261218.1",
      commit: SHA_C,
      latestStableTag: "v0.6.0",
      lastNightlyCommit: SHA_B,
      previousRef: SHA_B,
    });
  });

  it("publishes when forced even if HEAD matches the last nightly or stable commit", () => {
    const plan = planNightly({
      headSha: SHA_A,
      latestStableTag: "v0.6.0",
      latestStableSha: SHA_A,
      lastNightlyCommit: SHA_A,
      publishedVersions: ["0.6.0", "0.7.0-nightly.20261218.0"],
      now: new Date("2026-12-18T15:00:00Z"),
      force: true,
    });
    expect(plan.shouldPublish).toBe(true);
    expect(plan.reason).toBe("forced");
    expect(plan.version).toBe("0.7.0-nightly.20261218.1");
    expect(plan.distTag).toBe("nightly");
    expect(plan.previousRef).toBe("v0.6.0");
  });

  it("selects the commit-range base across first-after-stable, nightly-to-nightly, post-release, unreachable, and forced runs", () => {
    // Helper modeling a linear history: A -> B -> C -> D.
    const chain = [SHA_A, SHA_B, SHA_C, SHA_D];
    const linearAncestor = (ancestor: string, descendant: string) => {
      const i = chain.indexOf(ancestor);
      const j = chain.indexOf(descendant);
      return i !== -1 && j !== -1 && i <= j;
    };

    // First nightly after a stable release (no prior nightly).
    expect(
      resolveNightlyPreviousRef({
        headSha: SHA_B,
        latestStableTag: "v0.6.0",
        latestStableSha: SHA_A,
        lastNightlyCommit: null,
        isAncestor: linearAncestor,
      }),
    ).toBe("v0.6.0");

    // Subsequent nightly on the same post-stable line (A -> B -> C).
    expect(
      resolveNightlyPreviousRef({
        headSha: SHA_C,
        latestStableTag: "v0.6.0",
        latestStableSha: SHA_A,
        lastNightlyCommit: SHA_B,
        isAncestor: linearAncestor,
      }),
    ).toBe(SHA_B);

    // First nightly after a newer stable tag v0.7.0 at C (old nightly B is an ancestor of C).
    expect(
      resolveNightlyPreviousRef({
        headSha: SHA_D,
        latestStableTag: "v0.7.0",
        latestStableSha: SHA_C,
        lastNightlyCommit: SHA_B,
        isAncestor: linearAncestor,
      }),
    ).toBe("v0.7.0");

    // Prior nightly commit is not reachable from HEAD: fall back to latest stable tag.
    expect(
      resolveNightlyPreviousRef({
        headSha: SHA_C,
        latestStableTag: "v0.6.0",
        latestStableSha: SHA_A,
        lastNightlyCommit: "f".repeat(40),
        isAncestor: linearAncestor,
      }),
    ).toBe("v0.6.0");

    // Forced rebuild on the exact previous nightly commit (B -> B produces an empty range).
    const forced = planNightly({
      headSha: SHA_B,
      latestStableTag: "v0.6.0",
      latestStableSha: SHA_A,
      lastNightlyCommit: SHA_B,
      isAncestor: linearAncestor,
      publishedVersions: ["0.6.0", "0.7.0-nightly.20261218.0"],
      now: new Date("2026-12-18T16:00:00Z"),
      force: true,
    });
    expect(forced.shouldPublish).toBe(true);
    expect(forced.previousRef).toBe(SHA_B);

    // Hotfix tag merged after the previous nightly (B is not an ancestor of hotfix SHA_D, both ancestors of C).
    const hotfixAncestor = (ancestor: string, descendant: string) =>
      ancestor === descendant ||
      (ancestor === SHA_A && (descendant === SHA_B || descendant === SHA_C || descendant === SHA_D)) ||
      (ancestor === SHA_B && descendant === SHA_C) ||
      (ancestor === SHA_D && descendant === SHA_C);
    expect(
      resolveNightlyPreviousRef({
        headSha: SHA_C,
        latestStableTag: "v0.6.1",
        latestStableSha: SHA_D,
        lastNightlyCommit: SHA_B,
        isAncestor: hotfixAncestor,
      }),
    ).toBe(SHA_B);

    // No stable tag and no prior nightly.
    expect(
      resolveNightlyPreviousRef({
        headSha: SHA_A,
        latestStableTag: null,
        latestStableSha: null,
        lastNightlyCommit: null,
        isAncestor: linearAncestor,
      }),
    ).toBeNull();
  });
});
