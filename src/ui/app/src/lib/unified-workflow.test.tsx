/**
 * The page's read of the unified workflow experiment: a computer experiment, read from the
 * bootstrap's `labs` map, off for anything the map does not carry, and the same whichever
 * workspace is in scope. Invented workspaces only.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionContext, type StapleSession } from "./session";
import { UNIFIED_WORKFLOW, unifiedWorkflowOn, useUnifiedWorkflow } from "./unified-workflow";

function Probe() {
  return <i data-on={String(useUnifiedWorkflow())} />;
}

const read = (over: Partial<StapleSession>): string =>
  /data-on="(true|false)"/.exec(
    renderToStaticMarkup(
      <SessionContext.Provider value={{ mode: "hub", ws: "", workspaces: [{ slug: "acme", prefix: "ACM" }], ...over } as StapleSession}>
        <Probe />
      </SessionContext.Provider>,
    ),
  )![1]!;

describe("the unified workflow on the page", () => {
  it("is the registry's id", () => {
    expect(UNIFIED_WORKFLOW).toBe("unifiedWorkflow");
  });

  it("fails closed: no map, a map without it, or off, reads off; a workspace's entry never turns it on", () => {
    expect(unifiedWorkflowOn(undefined)).toBe(false);
    expect(unifiedWorkflowOn({ computer: {}, workspaces: {} })).toBe(false);
    expect(unifiedWorkflowOn({ computer: { unifiedWorkflow: false }, workspaces: {} })).toBe(false);
    expect(unifiedWorkflowOn({ computer: {}, workspaces: { acme: { unifiedWorkflow: true } } })).toBe(false);
    expect(unifiedWorkflowOn({ computer: { unifiedWorkflow: true }, workspaces: {} })).toBe(true);
  });

  it("answers this computer's value through the session, on All workspaces and in one workspace alike", () => {
    expect(read({})).toBe("false");
    expect(read({ labs: { computer: { unifiedWorkflow: false }, workspaces: {} } })).toBe("false");
    const on = { computer: { unifiedWorkflow: true }, workspaces: { acme: {} } };
    expect(read({ labs: on })).toBe("true");
    expect(read({ labs: on, ws: "acme" })).toBe("true");
    expect(read({ labs: on, mode: "workspace", workspaces: [{ slug: "acme", prefix: "ACM" }] })).toBe("true");
  });
});
