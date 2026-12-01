/**
 * One workspace's Milestones page, decided from its list read when that read failed after the
 * list had loaded: milestones turned off under it is the "not turned on" page, any other
 * failure keeps the outline under the stale line. The read is stubbed with the answer under
 * test; the "no milestone kind" error is the real store guard's, through the real envelope.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertMilestoneKindConfigured } from "../../../../../core/milestones";
import { errorEnvelope } from "../../../../../core/types";
import { ApiError } from "@/lib/api";
import { SessionContext } from "@/lib/session";
import type { MilestoneListRow } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { listRow } from "./fixtures";
import { MilestonesView } from "./MilestonesView";

const reads = vi.hoisted(() => ({ calls: 0, list: { data: undefined as unknown, error: undefined as Error | undefined } }));

// The page's first read is its list; every other read (the queue, a section's work) has not answered.
vi.mock("@/lib/useStaple", () => ({
  useResource: () => {
    const read = reads.calls++ === 0 ? reads.list : { data: undefined, error: undefined };
    return { ...read, loading: read.data === undefined && read.error === undefined, reload: () => {} };
  },
}));

function missingKindError(): ApiError {
  try {
    assertMilestoneKindConfigured(["epic", "task", "bug"]);
  } catch (error) {
    return new ApiError(400, errorEnvelope(error));
  }
  throw new Error("the store accepted a workspace with no milestone kind");
}

const loaded: MilestoneListRow[] = [listRow({ milestone: { identifier: "APP-12", title: "October cut" } })];

function render(): string {
  const globals = globalThis as { window?: unknown };
  globals.window = { innerWidth: 1440, addEventListener() {}, removeEventListener() {} };
  reads.calls = 0;
  try {
    return renderToStaticMarkup(
      <SessionContext.Provider value={fakeSession({ mode: "workspace", ws: "app", workspaces: [{ slug: "app", prefix: "APP" }] })}>
        <MilestonesView onAuthError={() => {}} />
      </SessionContext.Provider>,
    );
  } finally {
    delete globals.window;
  }
}

afterEach(() => {
  reads.list = { data: undefined, error: undefined };
});

describe("one workspace's Milestones after a re-read fails", () => {
  it("says milestones are not turned on when they were turned off under a loaded list", () => {
    reads.list = { data: loaded, error: missingKindError() };
    const html = render();
    expect(html).toContain("Milestones are not turned on in app");
    expect(html).not.toContain('data-slot="stale-line"');
  });

  it("keeps the loaded list under the stale line for any other failure", () => {
    reads.list = { data: loaded, error: new ApiError(409, { error: "database is locked", message: "database is locked", code: "unknown" }) };
    const html = render();
    expect(html).toContain('data-milestones-view="app"');
    expect(html).toContain('data-slot="stale-line"');
    expect(html).toContain('title="database is locked"');
    expect(html).not.toContain("Milestones are not turned on");
  });
});
