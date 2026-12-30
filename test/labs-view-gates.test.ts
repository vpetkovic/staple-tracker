/**
 * The web UI's view gates (`src/ui/app/src/lib/labs.ts`, `VIEW_GATES`) against the flag
 * registry: every gated view names a flag this build ships, still an experiment, that declares
 * the `ui` surface, with the scope the registry gives it. The UI is its own TypeScript program
 * and cannot import the registry, so the table is read from its source, as the server's gate
 * tables are checked against the real tools, commands and routes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isActiveLabFlag, labFlag } from "../src/core/labs-registry.js";

const SOURCE = readFileSync(new URL("../src/ui/app/src/lib/labs.ts", import.meta.url), "utf8");

/** `view -> { flag, scope }` as written in the table's literal. */
function parseViewGates(source: string): Array<{ view: string; flag: string; scope: string }> {
  const literal = /const VIEW_GATES: Partial<Record<ViewName, ViewGateEntry>> = \{([^}]*(?:\}[^}]*)*?)\};/.exec(source);
  if (!literal) throw new Error("VIEW_GATES literal not found in lib/labs.ts");
  return [...literal[1]!.matchAll(/(\w+):\s*\{\s*flag:\s*"([^"]+)",\s*scope:\s*"([^"]+)"\s*\}/g)].map((m) => ({ view: m[1]!, flag: m[2]!, scope: m[3]! }));
}

describe("the web UI's view gates", () => {
  it("are read from the table's literal", () => {
    expect(parseViewGates('const VIEW_GATES: Partial<Record<ViewName, ViewGateEntry>> = { graph: { flag: "agentFlows", scope: "workspace" } };')).toEqual([
      { view: "graph", flag: "agentFlows", scope: "workspace" },
    ]);
    expect(() => parseViewGates("nothing here")).toThrow(/not found/);
  });

  it("each name an experiment this build ships, with the ui surface and the registry's scope", () => {
    for (const gate of parseViewGates(SOURCE)) {
      const flag = labFlag(gate.flag);
      expect(flag, `${gate.view}: ${gate.flag}`).toBeDefined();
      expect(isActiveLabFlag(flag!), `${gate.view}: ${gate.flag} is still an experiment`).toBe(true);
      expect(flag!.surfaces, `${gate.view}: ${gate.flag} declares ui`).toContain("ui");
      expect(gate.scope, `${gate.view}: ${gate.flag} scope`).toBe(flag!.scope);
    }
  });

  it("register Pages as a computer-wide experiment", () => {
    expect(parseViewGates(SOURCE)).toEqual([{ view: "pages", flag: "pages", scope: "computer" }]);
  });
});
