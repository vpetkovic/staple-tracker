/**
 * The unified workflow's plan reads: every workspace's plan, a section each, and the rail's
 * started features. Both are `GET /api/plan` with a parameter; `fetch` is stubbed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAllWorkspacesPlan, getPlan, getStartedFeatures } from "./api";

function stubFetch(payload: unknown): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return { ok: true, status: 200, statusText: "200", json: async () => payload } as Response;
  });
  return urls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the plan's feature reads", () => {
  it("asks for every workspace's plan with scope=all", async () => {
    const urls = stubFetch({ scope: "all", workspaces: [] });
    expect(await getAllWorkspacesPlan()).toEqual({ scope: "all", workspaces: [] });
    expect(urls).toEqual(["/api/plan?scope=all"]);
  });

  it("asks for the rail's started features in one workspace or every workspace", async () => {
    const urls = stubFetch({ features: [], more: 0 });
    await getStartedFeatures({ ws: "acme" });
    await getStartedFeatures({ scope: "all" });
    await getStartedFeatures();
    expect(urls).toEqual(["/api/plan?ws=acme&summary=started", "/api/plan?scope=all&summary=started", "/api/plan?summary=started"]);
  });

  it("leaves the plan read itself as it was", async () => {
    const urls = stubFetch({ enabled: true, today: "2026-12-15", horizons: [], ideas: [] });
    await getPlan({ ws: "acme" });
    expect(urls).toEqual(["/api/plan?ws=acme"]);
  });
});
