import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { AttentionOverlapMeta, AttentionRow } from "@/lib/types";
import { OverlapDetails } from "./OverlapDetails";

function overlap(state: AttentionOverlapMeta["state"], inherited = false): AttentionRow {
  const issue = { repositoryId: "app", workspace: "app", issueId: "1", identifier: "APP-1", title: "Rename", checkoutAgent: state === "held" ? null : "ada" };
  const other = { repositoryId: "lib", workspace: "lib", issueId: "2", identifier: "LIB-2", title: "Update", checkoutAgent: "lee" };
  const files = ["shared.ts"];
  return {
    key: "app/overlap/key", workspace: "app", kind: "overlap", title: "Two tickets", ref: "APP-1", runId: null, label: "Overlap",
    since: "", ageSeconds: 0, detail: files.join(", "), dismissible: false, conflictId: null, conflict: null,
    action: { verb: "open", label: "Open", command: "" },
    meta: {
      state, inherited, pairKey: "key", issueId: issue.issueId, otherRepositoryId: other.repositoryId, otherIssueId: other.issueId,
      otherIdentifier: other.identifier, files, policy: "hold", version: "v1",
      ...(state === "deferred" ? { deferredIdentifier: "APP-1" } : {}),
      pair: { pairKey: "key", files, issue, other, matches: [{
        issue: { path: files[0]!, source: "worklog", at: null },
        other: { path: files[0]!, source: "branch", at: null, branchName: "topic", ...(inherited ? { inheritedFrom: "default branch" } : {}) },
      }] },
    },
  };
}

const render = (...rows: AttentionRow[]) => renderToStaticMarkup(<OverlapDetails rows={rows} onChanged={() => {}} />);

it("shows both sides and evidence for inherited paths without offering a decision", () => {
  const item = overlap("warning", true);
  item.meta!.pair!.other.pullRequests = ["team/app#19"];
  const html = render(item);
  expect(html).toContain("team/app#19");
  for (const text of ["APP-1", "LIB-2", "ada", "lee", "worklog", "topic", "shared.ts", "default branch"]) expect(html).toContain(text);
  expect(html).not.toMatch(/Proceed anyway|Defer APP-1/);
});

it("explains which ticket is held or asked to release and limits the available decisions", () => {
  const held = render(overlap("held"));
  expect(held).toContain("Pickup held");
  expect(held).toContain("Proceed anyway");
  expect(held).toContain("Defer APP-1");
  expect(held).not.toContain("Defer LIB-2");
  const warning = render(overlap("warning"));
  expect(warning).toContain("No pickup held");
  expect(warning).toContain("Defer LIB-2");
  expect(render(overlap("deferred"))).toContain("Release requested");
});
