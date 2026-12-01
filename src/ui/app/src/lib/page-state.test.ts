import { describe, expect, it } from "vitest";
import { readState } from "./page-state";
import { readFor } from "./useStaple";

const failure = new Error("database is locked");

describe("readState: what a page's read lets it show", () => {
  it("is loading before anything has answered", () => {
    expect(readState({ data: undefined, error: undefined })).toEqual({ kind: "loading" });
  });

  it("is an error only when nothing has loaded", () => {
    expect(readState({ data: undefined, error: failure })).toEqual({ kind: "error", error: failure });
  });

  it("keeps a loaded answer when a later refetch fails, and says it is stale", () => {
    expect(readState({ data: ["APP-1"], error: failure })).toEqual({ kind: "ready", data: ["APP-1"], stale: failure });
  });

  it("treats an empty answer as an answer, not as loading", () => {
    expect(readState({ data: [], error: undefined })).toEqual({ kind: "ready", data: [], stale: undefined });
  });
});

describe("readFor: an answer held for another scope", () => {
  const held = { data: ["APP-1"], error: undefined, loading: false, answered: "app" };

  it("is this scope's answer when it was asked for this scope", () => {
    expect(readFor(held, "app")).toEqual({ data: ["APP-1"], error: undefined, loading: false });
  });

  it("reads as loading after the scope changed, neither the old rows nor the old empty answer", () => {
    expect(readFor(held, "web")).toEqual({ data: undefined, error: undefined, loading: true });
    expect(readFor({ ...held, data: [] }, "web")).toEqual({ data: undefined, error: undefined, loading: true });
    expect(readFor({ ...held, data: undefined, error: failure }, "web")).toEqual({ data: undefined, error: undefined, loading: true });
  });

  it("changes nothing for a read with no scope", () => {
    expect(readFor({ ...held, answered: undefined }, undefined)).toEqual({ data: ["APP-1"], error: undefined, loading: false });
  });
});
