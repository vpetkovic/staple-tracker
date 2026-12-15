/**
 * The Labs report store: a write's answer wins over reads asked for before it, an older read
 * never replaces a newer one, and a write marks every other place's report stale so a section
 * that switches to it reads again rather than drawing an old switch position.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LabsReport } from "@/lib/types";
import { flag, report, workspace } from "./labs-fixture";

const pending: Array<{ query: { ws?: string; all?: boolean }; resolve: (r: LabsReport) => void }> = [];
vi.mock("@/lib/api", () => ({
  getLabs: (query: { ws?: string; all?: boolean }) => new Promise<LabsReport>((resolve) => pending.push({ query, resolve })),
}));

const { labsSnapshot, loadLabs, putLabs } = await import("./labs-store");

const on = (value: boolean, slug = "alpha") => report({ workspaces: [workspace(slug, [flag({ id: "flows", effective: value })])] });
const shown = (query: { ws?: string; all?: boolean }) => labsSnapshot(query).report?.workspaces[0]?.flags[0]?.effective;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let n = 0;
beforeEach(() => {
  pending.length = 0;
  n += 1;
});
afterEach(() => vi.restoreAllMocks());

describe("the Labs report store", () => {
  it("drops a read that was asked for before a write answered", async () => {
    const q = { ws: `a${n}` };
    loadLabs(q, 1);
    putLabs(q, on(true));
    pending[0]!.resolve(on(false));
    await settle();
    expect(shown(q)).toBe(true);
  });

  it("never lets an older read replace a newer one", async () => {
    const q = { ws: `b${n}` };
    loadLabs(q, 1);
    loadLabs(q, 2);
    pending[1]!.resolve(on(true));
    await settle();
    pending[0]!.resolve(on(false));
    await settle();
    expect(shown(q)).toBe(true);
  });

  it("marks every other place stale on a write, and reads it again even for a version already asked for", async () => {
    const all = { all: true };
    const one = { ws: `c${n}` };
    loadLabs(all, 5);
    pending[0]!.resolve(on(false));
    await settle();
    putLabs(one, on(true));
    // Same version: a fresh entry would not be read again; a stale one is.
    loadLabs(all, 5);
    expect(pending).toHaveLength(2);
    expect(pending[1]!.query).toEqual(all);
    loadLabs(one, 5);
    loadLabs(one, 5);
    expect(pending).toHaveLength(3);
    expect(pending[2]!.query).toEqual(one);
  });
});
