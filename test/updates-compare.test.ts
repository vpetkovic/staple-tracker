import { describe, expect, it } from "vitest";
import { compareBuilds, type BuildIdentity } from "../src/core/updates/compare.js";

const commit = "ab".repeat(20);
const stable = (version: string): BuildIdentity => ({ channel: "stable", version });
const nightly = (suffix: string): BuildIdentity => ({ channel: "nightly", version: "0.7.0-nightly." + suffix });
const dev = { channel: "dev", version: "0.2.0-master.1a2b3c4" } as const;
const switchChannel = { allowChannelSwitch: true };

describe("build comparison", () => {
  it.each([dev, nightly("20261224.0"), stable("0.6.1"), stable("not-semver")])(
    "recognizes the same commit before interpreting $version", (build) => {
      const current = { ...build, commit };
      const candidate = { ...stable("0.7.0"), commit: commit.toUpperCase() };
      expect(compareBuilds(current, candidate)).toMatchObject({ relation: "same", isUpdate: false });
      expect(compareBuilds(candidate, current, switchChannel)).toMatchObject({ relation: "same", isUpdate: false });
    },
  );

  it.each(["1.2.4", "1.3.0", "2.0.0", "1.10.0", "10.0.0"])("orders 1.2.3 below %s", (higher) => {
    expect(compareBuilds(stable("1.2.3"), stable(higher))).toMatchObject({ relation: "upgrade", isUpdate: true });
    expect(compareBuilds(stable(higher), stable("1.2.3"))).toMatchObject({ relation: "downgrade", isUpdate: false });
  });

  it("accepts absent commit provenance and does not treat two missing commits as a match", () => {
    expect(compareBuilds({ ...stable("0.1.0"), commit: null }, stable("0.2.0")).isUpdate).toBe(true);
    expect(compareBuilds(stable("1.0.0"), stable("1.0.0"))).toMatchObject({ relation: "same", isUpdate: false });
  });

  it.each([["20261224.2", "20261224.10"], ["20261224.10", "20261225.0"], ["20261231.3", "20270101.0"]])(
    "orders nightly %s below %s", (lower, higher) => {
      expect(compareBuilds(nightly(lower), nightly(higher))).toMatchObject({ relation: "upgrade", isUpdate: true });
      expect(compareBuilds(nightly(higher), nightly(lower))).toMatchObject({ relation: "downgrade", isUpdate: false });
    },
  );

  it.each([dev, nightly("20261224.0")])("refuses implicit switches between $channel and stable", (other) => {
    for (const [from, to] of [[other, stable("0.7.0")], [stable("0.7.0"), other]] as const) {
      expect(compareBuilds(from, to)).toMatchObject({ relation: "channel_mismatch", isUpdate: false });
    }
  });

  it("places nightlies above the prior patch and below their final stable version on explicit switch", () => {
    const preview = nightly("20261224.0");
    expect(compareBuilds(stable("0.6.1"), preview, switchChannel)).toMatchObject({
      channelSwitch: true, relation: "upgrade", isUpdate: true,
    });
    expect(compareBuilds(preview, stable("0.7.0"), switchChannel)).toMatchObject({
      channelSwitch: true, relation: "upgrade", schemaAheadWarning: true,
    });
    expect(compareBuilds(preview, stable("0.6.1"), switchChannel)).toMatchObject({
      channelSwitch: true, relation: "downgrade", isUpdate: false, schemaAheadWarning: true,
    });
    expect(compareBuilds(stable("0.7.0"), preview, switchChannel)).toMatchObject({
      channelSwitch: true, relation: "downgrade", isUpdate: false,
    });
  });

  it("distinguishes an explicit channel change from a version increase", () => {
    expect(compareBuilds({ channel: "dev", version: "0.7.0" }, stable("0.7.0"), switchChannel)).toMatchObject({
      relation: "same", channelSwitch: true, isUpdate: false,
    });
    expect(compareBuilds(dev, stable("0.7.0"), switchChannel)).toMatchObject({
      relation: "upgrade", channelSwitch: true, isUpdate: true,
    });
  });

  it("ignores build metadata and orders prerelease identifiers by SemVer", () => {
    const local = (version: string): BuildIdentity => ({ channel: "dev", version });
    expect(compareBuilds(local("1.0.0+first"), local("1.0.0+second")).relation).toBe("same");
    expect(compareBuilds(local("1.0.0-dev.9"), local("1.0.0-dev.11")).relation).toBe("upgrade");
    expect(compareBuilds(local("1.0.0-dev.11"), local("1.0.0-dev.alpha")).relation).toBe("upgrade");
    expect(compareBuilds(local("1.0.0-dev"), local("1.0.0-dev.alpha")).relation).toBe("upgrade");
  });

  it("warns on schema regression even if stable has a higher version", () => {
    const current = { ...nightly("20261224.0"), workspaceSchema: 38, hubSchema: 10 };
    const target = { ...stable("0.7.0"), workspaceSchema: 38, hubSchema: 10 };
    expect(compareBuilds(current, target, switchChannel).schemaAheadWarning).toBe(false);
    expect(compareBuilds(current, { ...target, workspaceSchema: 37 }, switchChannel).schemaAheadWarning).toBe(true);
    expect(compareBuilds(current, { ...target, hubSchema: 9 }, switchChannel).schemaAheadWarning).toBe(true);
  });

  it.each(["", "v1.2.3", "1.2", "01.2.3", "1.02.3", "1.2.03", " 1.2.3", "1.2.3-beta..2", "1.2.3-01"])(
    "fails closed for invalid version %j", (version) => {
      expect(compareBuilds(stable(version), stable("9.0.0"))).toMatchObject({ relation: "invalid", isUpdate: false });
      expect(compareBuilds(stable("0.0.0"), stable(version))).toMatchObject({ relation: "invalid", isUpdate: false });
    },
  );

  it.each(["20260229.0", "20261301.2", "20261224.01", "20261224.a", "2026122.0", "20261224"])(
    "rejects malformed nightly stamp %s", (suffix) => {
      expect(compareBuilds(nightly("20260101.0"), nightly(suffix))).toMatchObject({ relation: "invalid", isUpdate: false });
    },
  );

  it.each(["", "a".repeat(7), "x".repeat(40), "f".repeat(41)])("never trusts malformed SHA %j", (bad) => {
    const current = { ...stable("0.1.0"), commit: bad };
    const target = { ...stable("0.2.0"), commit: bad };
    expect(compareBuilds(current, target)).toMatchObject({ relation: "invalid", isUpdate: false });
  });
});
