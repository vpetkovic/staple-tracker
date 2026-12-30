import { expect, it } from "vitest";
import { accessCommand, accessLabel, installationCommands, overallStatus } from "./model";

it("shows a problem ahead of a working workspace, and on ahead of off", () => {
  expect(overallStatus(["off", "on"])).toBe("on");
  expect(overallStatus(["on", "needs setup"])).toBe("needs setup");
  expect(overallStatus(["on", "limited access"])).toBe("limited access");
  expect(overallStatus(["paused after failures", "on"])).toBe("paused after failures");
  expect(overallStatus(["changed since approval", "off"])).toBe("changed since approval");
  expect(overallStatus([])).toBe("off");
});

it("says what an access name allows, and keeps a name it does not know", () => {
  expect(accessLabel("task.list")).toBe("List tasks");
  expect(accessLabel("task.future")).toBe("task.future");
});

it("copies a single access change for just one workspace and keeps maintenance machine-wide", () => {
  expect(accessCommand("example.notes", "harbor", "task.list", false)).toBe("staple plugins grants example.notes --ws harbor --grant task.list");
  expect(accessCommand("example.notes", "harbor", "task.list", true)).toBe("staple plugins grants example.notes --ws harbor --revoke task.list");
  expect(installationCommands("example.notes", true, true)).toEqual([
    ["Check", "staple plugins doctor example.notes"], ["Update", "staple plugins update example.notes"],
    ["Restore previous version", "staple plugins rollback example.notes"], ["Remove", "staple plugins remove example.notes"],
  ]);
  expect(installationCommands("example.notes", false, false)).toEqual([
    ["Check", "staple plugins doctor example.notes"], ["Remove", "staple plugins remove example.notes"],
  ]);
});
