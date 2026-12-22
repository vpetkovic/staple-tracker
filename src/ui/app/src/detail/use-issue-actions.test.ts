import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { issue } from "@/components/task-list/fixtures";
import { action } from "@/lib/api";
import { useIssueActions } from "./use-issue-actions";
import { useUpdate } from "./use-property-update";

vi.mock("@/lib/api", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/api")>(), action: vi.fn() }));

beforeEach(() => { vi.mocked(action).mockReset(); });

function actions(refresh: () => Promise<void>) {
  let controller!: ReturnType<typeof useIssueActions>;
  let editor!: ReturnType<typeof useUpdate>;
  function Panel() {
    controller = useIssueActions(refresh);
    editor = useUpdate(issue({}), "app", refresh);
    return null;
  }
  renderToStaticMarkup(createElement(Panel));
  return {
    run: () => controller.run({ route: "action", ws: "app", ref: "a", actor: { from: "person" }, payload: { type: "status", status: "done" } }),
    edit: () => editor.update({ type: "update", title: "new title" }),
  };
}

it.each(["run", "edit"] as const)("%s locks immediately and stays locked through the post-write read", async key => {
  let finish!: () => void;
  const refresh = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const send = actions(refresh)[key];
  const result = send();
  const duplicate = send();
  expect(action).toHaveBeenCalledOnce();
  await expect(duplicate).resolves.toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
  await expect(send()).resolves.toBe(false);
  finish();
  await expect(result).resolves.toBe(true);
});

it.each(["run", "edit"] as const)("%s unlocks on refusal without waiting for a refresh", async key => {
  vi.mocked(action).mockRejectedValue(new Error("refused"));
  const refresh = vi.fn(async () => {});
  const send = actions(refresh)[key];
  await expect(send()).resolves.toBe(false);
  await expect(send()).resolves.toBe(false);
  expect(action).toHaveBeenCalledTimes(2);
  expect(refresh).not.toHaveBeenCalled();
});
