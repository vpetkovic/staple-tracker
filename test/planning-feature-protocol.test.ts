import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
it("the published planning contract states the person trust model", () => {
  for (const path of ["design/plan.md", "design/configuration.md"]) {
    const text = readFileSync(path, "utf8");
    expect(text).toMatch(/UI is the person/); expect(text).toMatch(/token is the person's/); expect(text).toMatch(/trusted not to impersonate/);
  }
});
it("the published docs describe planning as part of every workspace, with no switch to find", () => {
  const userDocs = ["docs/plan.md", "docs/cli.md", "docs/configuration.md", "docs/mcp-tools.md", "docs/web-ui.md", "docs/getting-started.md", "README.md", "skills/staple/SKILL.md", ".staple/AGENTS.md"];
  for (const path of userDocs) {
    const text = readFileSync(path, "utf8");
    for (const gone of ["features.planning", "plan enable", "--no-planning", "Settings → Features"]) expect(text, `${path} ${gone}`).not.toContain(gone);
    expect(text, path).not.toMatch(/planning \(experimental\)|planning is experimental/i);
  }
  expect(readFileSync("docs/plan.md", "utf8")).toContain("Part of every workspace");
  expect(readFileSync("docs/cli.md", "utf8")).not.toContain("Now, Next and Later");
});
