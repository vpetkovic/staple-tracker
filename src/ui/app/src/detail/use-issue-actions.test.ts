import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { issue } from "@/components/task-list/fixtures";
import { planOf } from "@/views/plan/fixtures";
import { action, planWrite } from "@/lib/api";
import { useIssueActions } from "./use-issue-actions";
import { usePlanWrite } from "./plan-record";
import { useHorizonSchedule, useUpdate } from "./use-property-update";

vi.mock("@/lib/api", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/api")>(), action: vi.fn(), planWrite: vi.fn() }));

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

it.each(["epic", "idea"] as const)("reports pinned work to the %s Roadmap editor and clears it on a clean move", async kind => {
  const refresh = vi.fn();
  const notice = vi.fn();
  let move!: (horizon: string) => Promise<unknown>;
  function Panel() {
    const epic = useHorizonSchedule(issue({ id: "a" }), "app", refresh, notice);
    const idea = usePlanWrite("app", refresh, notice);
    move = kind === "epic" ? epic.schedule : horizon => idea.write("update", { ref: "a", horizon });
    return null;
  }
  renderToStaticMarkup(createElement(Panel));
  const answer = { plan: planOf(), idea: null };
  vi.mocked(planWrite).mockResolvedValueOnce({
    ...answer,
    stayedOnMilestone: [{ identifier: "APP-7", title: "Docs", milestoneIdentifier: "APP-1", milestoneTitle: "Now" }],
  }).mockResolvedValueOnce(answer);
  await move("next");
  expect(planWrite).toHaveBeenLastCalledWith(kind === "epic" ? "epic-horizon" : "update", expect.objectContaining({ ref: "a", horizon: "next" }));
  expect(notice).toHaveBeenLastCalledWith("APP-7 stayed on Now (added directly).");
  await move("later");
  expect(notice).toHaveBeenLastCalledWith("");
  expect(refresh).toHaveBeenCalledTimes(2);
});
