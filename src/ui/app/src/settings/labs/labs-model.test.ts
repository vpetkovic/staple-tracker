/**
 * Settings → Labs, the pure half: what each row says in each state, who and when in words, the
 * nav's count, the All workspaces count, when a press asks first and what the confirmation
 * says, Details, and which former experiments are still listed. No DOM.
 */
import { describe, expect, it } from "vitest";
import {
  acrossCount,
  actorWord,
  asksFirst,
  changedElsewhere,
  commandFor,
  computerHint,
  confirmCopy,
  conflictWords,
  dependentsOf,
  detailsItems,
  formerLine,
  formerSince,
  ideaHref,
  ideaWorkspace,
  isRemotePage,
  labsMark,
  labsOnCount,
  mergeReport,
  flagsByPlace,
  movedPlaces,
  orderWorkspaces,
  ownPlaces,
  placeKey,
  provenance,
  reachWords,
  readerActor,
  recentFormer,
  refusalLine,
  restartNotice,
  rowCondition,
  rowWords,
  storedWords,
  switchView,
  takesEffectWords,
  whenWords,
  workspaceHint,
} from "./labs-model";
import { NOW, OWN_DEVICES, SHARED, SOLO, flag, report, workspace } from "./labs-fixture";

const ME = "ada";
const flows = flag({ id: "flows", title: "Agent flows" });
const escalate = flag({ id: "escalate", title: "Auto-escalate", requires: ["flows"] });

describe("a row's switch", () => {
  it("shows the effective value, a pending press over it, and locks only for the environment or a requirement", () => {
    expect(switchView(flag({ id: "a", effective: true }))).toEqual({ checked: true, locked: false });
    expect(switchView(flag({ id: "a", effective: false }), true)).toEqual({ checked: true, locked: false });
    expect(switchView(flag({ id: "a", effective: true, lockedBy: "env", source: "env" }))).toEqual({ checked: true, locked: true });
    expect(switchView(flag({ id: "a", lockedBy: "requires" }))).toEqual({ checked: false, locked: true });
    // A restart flag's thumb is the saved value, not the one this server keeps.
    expect(switchView(flag({ id: "a", effective: true, running: false, restartPending: true, takesEffect: "next-start" })).checked).toBe(true);
  });
});

describe("a row's note and line, state by state", () => {
  const words = (f: Parameters<typeof rowWords>[0], saving = false) => rowWords(f, [flows, escalate], ME, NOW, saving);

  it("off and never touched says nothing", () => {
    expect(words(flows)).toEqual({ note: null, reason: null });
    expect(rowCondition(flows)).toBe("plain");
  });

  it("on says who turned it on and when, with the full timestamp as the title", () => {
    const on = flag({ id: "flows", stored: true, effective: true, source: "workspace", changedBy: "ada", changedAt: "2026-12-09T09:00:00.000Z" });
    expect(words(on).note).toBe("Turned on by you · Dec 9");
    expect(words(on).noteTitle).toBeTruthy();
    const off = { ...on, stored: false, effective: false, changedBy: "kim", changedAt: "2026-12-02T09:00:00.000Z" };
    expect(words(off).note).toBe("Turned off by kim · Dec 2");
  });

  it("saving says so over the provenance", () => {
    expect(words(flows, true).note).toBe("Saving…");
  });

  it("on at next start", () => {
    const restart = flag({ id: "hub", scope: "computer", title: "Open on All workspaces", takesEffect: "next-start", stored: true, effective: true, running: false, restartPending: true, source: "config" });
    expect(rowCondition(restart)).toBe("restart");
    expect(words(restart)).toEqual({ note: "On at next start", reason: null });
    expect(restartNotice(restart)).toBe("Saved. Open on All workspaces turns on the next time Staple starts on this computer. This window stays as it is.");
  });

  it("set by the environment, a computer flag and a workspace flag", () => {
    const computer = flag({ id: "diffs", scope: "computer", stored: false, effective: true, source: "env", lockedBy: "env" });
    expect(words(computer)).toEqual({
      note: "Set by server environment",
      reason: "Locked on by STAPLE_LABS where Staple was started. Your saved choice (off) applies again when the variable is removed.",
    });
    const ws = flag({ id: "flows", effective: true, source: "env", lockedBy: "env" });
    expect(words(ws).reason).toBe("Locked on for every workspace this server opens, by STAPLE_LABS. Nothing is written to the workspace, so other computers are not affected.");
  });

  it("needs another: locked off, naming the requirement", () => {
    const needs = { ...escalate, lockedBy: "requires" as const };
    expect(words(needs)).toEqual({ note: "Needs Agent flows", reason: "Turn on Agent flows in this workspace first." });
  });

  it("paused: stored on, its requirement off", () => {
    const paused = { ...escalate, stored: true, lockedBy: "requires" as const, paused: true as const };
    expect(rowCondition(paused)).toBe("paused");
    expect(words(paused)).toEqual({ note: "Paused", reason: "Paused while Agent flows is off. It comes back on with it." });
  });

  it("differs on two devices, with the two answers", () => {
    const conflict = flag({ id: "flows", stored: true, effective: true, conflict: { id: "c1", local: true, remote: false, remoteAt: null, detectedAt: "2026-12-10T10:00:00.000Z" } });
    expect(words(conflict).note).toBe("Differs on two devices");
    expect(conflictWords(conflict)).toEqual({
      text: "This device has it on, and another device turned it off before the two synced. This device keeps it on until you choose.",
      keep: { label: "Keep on", take: "local" },
      take: { label: "Turn off", take: "remote" },
    });
    expect(conflictWords(flows)).toBeNull();
  });

  it("a lock outranks a conflict and a restart: the note says what a press does", () => {
    const both = flag({ id: "flows", lockedBy: "env", effective: true, conflict: { id: "c", local: true, remote: false, remoteAt: null, detectedAt: "x" }, restartPending: true });
    expect(rowCondition(both)).toBe("env");
  });

  it("changed elsewhere: by somebody on another device, by the reader elsewhere, on this computer", () => {
    expect(changedElsewhere(flag({ id: "flows", title: "Agent flows", effective: true, changedBy: "kim" }), ME, "alpha")).toEqual({
      line: "kim turned this on from another device, just now.",
      announce: "Agent flows was turned on in alpha by kim.",
    });
    expect(changedElsewhere(flag({ id: "flows", effective: false, changedBy: "ada" }), ME, "alpha").line).toBe("You turned this off from another window or the CLI, just now.");
    expect(changedElsewhere(flag({ id: "d", scope: "computer", title: "Diffs", effective: true }), ME, null)).toEqual({
      line: "This was turned on from another window or the CLI, just now.",
      announce: "Diffs was turned on on this computer.",
    });
  });

  it("a refusal names what failed, then the store's sentence", () => {
    expect(refusalLine(true, "The workspace database is locked by another process. Nothing changed.")).toBe(
      "Couldn't turn this on. The workspace database is locked by another process. Nothing changed.",
    );
  });
});

describe("who and when", () => {
  it("is relative under 24 hours and a short date after, with the year once it is not this year", () => {
    expect(whenWords("2026-12-10T11:59:40.000Z", NOW)).toBe("just now");
    expect(whenWords("2026-12-10T11:57:00.000Z", NOW)).toBe("3 minutes ago");
    expect(whenWords("2026-12-10T09:00:00.000Z", NOW)).toBe("3 hours ago");
    expect(whenWords("2026-12-08T12:00:00.000Z", NOW)).toBe("Dec 8");
    expect(whenWords("2025-11-02T12:00:00.000Z", NOW)).toBe("Nov 2, 2025");
  });

  it("names the reader you, anybody else by name, and has none for a computer flag or an untouched one", () => {
    expect(actorWord("ada", ME)).toBe("you");
    expect(actorWord("kim", ME)).toBe("kim");
    expect(actorWord(null, ME, true)).toBe("Someone");
    expect(readerActor("  ")).toBe("ui");
    expect(readerActor("ada")).toBe("ada");
    expect(provenance(flag({ id: "d", scope: "computer", stored: true, changedAt: "2026-12-09T00:00:00.000Z" }), ME, NOW)).toBeNull();
    expect(provenance(flows, ME, NOW)).toBeNull();
    expect(provenance(flag({ id: "x", stored: null, changedBy: "kim", changedAt: "2026-12-09T12:00:00.000Z" }), ME, NOW)?.text).toBe("Set back to its default by kim · Dec 9");
  });
});

describe("Details", () => {
  it("lists what it changes, when it applies and what it needs", () => {
    expect(detailsItems(flag({ id: "f", surfaces: ["ui", "cli", "mcp", "sync"] }), [])).toEqual(["Changes UI, CLI, MCP and sync"]);
    expect(detailsItems(flag({ id: "h", surfaces: ["ui"], takesEffect: "next-start", requires: ["flows"] }), [flows])).toEqual([
      "Changes UI",
      "Applies at next start",
      "Needs Agent flows",
    ]);
  });

  it("words when it takes effect and where it is stored, per scope", () => {
    expect(takesEffectWords({ scope: "computer", takesEffect: "immediately" })).toBe("Immediately, in every open window on this computer.");
    expect(takesEffectWords({ scope: "workspace", takesEffect: "immediately" })).toBe("Immediately here. On other devices as each one syncs.");
    expect(takesEffectWords({ scope: "computer", takesEffect: "next-start" })).toBe("The next time Staple starts on this computer.");
    expect(storedWords({ scope: "computer" })).toBe("~/.staple/config.json on this computer. Never synced.");
    expect(storedWords({ scope: "workspace" })).toContain("Synced to every device and member");
  });

  it("offers the command whose verb is the opposite of the switch", () => {
    expect(commandFor(flag({ id: "flows", effective: true }), "alpha")).toBe("staple labs off flows --ws alpha --person");
    expect(commandFor(flag({ id: "diffs", scope: "computer" }), null)).toBe("staple labs on diffs --person");
  });

  it("links an idea only when a workspace with its prefix is registered here", () => {
    const here = [{ slug: "alpha", prefix: "APP" }];
    expect(ideaWorkspace("I-APP-12", here)).toBe("alpha");
    expect(ideaWorkspace("I-ZED-3", here)).toBeNull();
    expect(ideaWorkspace(undefined, here)).toBeNull();
    expect(ideaHref("http://127.0.0.1:4440/?view=tasks&settings=labs", "I-APP-12", "alpha")).toBe("http://127.0.0.1:4440/?ws=alpha&view=plan&issue=I-APP-12");
  });
});

describe("counts", () => {
  const ws = (slug: string, on: boolean) => workspace(slug, [flag({ id: "flows", effective: on })]);

  it("counts this computer plus the workspace read, and a workspace experiment once across all of them", () => {
    const computer = { name: "studio", flags: [flag({ id: "a", scope: "computer", effective: true }), flag({ id: "b", scope: "computer" })] };
    expect(labsOnCount(report({ computer, workspaces: [ws("alpha", true)] }))).toBe(2);
    expect(labsOnCount(report({ computer, workspaces: [ws("alpha", true), ws("beta", true), ws("gamma", false)] }))).toBe(2);
    expect(labsOnCount(report({ computer, workspaces: [ws("alpha", false)] }))).toBe(1);
    expect(labsOnCount(null)).toBe(0);
  });

  it("draws nothing at zero", () => {
    expect(labsMark(0)).toBeNull();
    expect(labsMark(3)).toEqual({ text: "3 on", title: "3 experiments on" });
    expect(labsMark(1)?.title).toBe("1 experiment on");
  });

  it("says where an experiment is on across workspaces", () => {
    expect(acrossCount("flows", [ws("a", true), ws("b", false), ws("c", false)])).toBe("On in 1 of 3");
    expect(acrossCount("flows", [ws("a", false), ws("b", false), ws("c", false)])).toBe("Off in all 3");
    expect(acrossCount("flows", [ws("a", true), ws("b", true), ws("c", true)])).toBe("On in all 3");
    expect(acrossCount("flows", [ws("a", true)])).toBe("On");
  });

  it("orders workspaces as the switcher does, with the page's own first", () => {
    const order = [
      { slug: "alpha", prefix: "A" },
      { slug: "beta", prefix: "B" },
      { slug: "gamma", prefix: "G" },
    ];
    const rows = [{ slug: "gamma" }, { slug: "alpha" }, { slug: "beta" }];
    expect(orderWorkspaces(rows, order, "beta").map((row) => row.slug)).toEqual(["beta", "alpha", "gamma"]);
    expect(orderWorkspaces(rows, order, "").map((row) => row.slug)).toEqual(["alpha", "beta", "gamma"]);
  });
});

describe("who a change reaches, and when a press asks first", () => {
  it("asks only for a workspace experiment in a shared workspace", () => {
    expect(asksFirst(flows, SHARED)).toBe(true);
    expect(asksFirst(flows, OWN_DEVICES)).toBe(false);
    expect(asksFirst(flows, SOLO)).toBe(false);
    expect(asksFirst(flag({ id: "d", scope: "computer" }), SHARED)).toBe(false);
    expect(asksFirst(flows, null)).toBe(false);
  });

  it("words the reach and the group's hint", () => {
    expect(reachWords(SHARED)).toBe("3 members");
    expect(reachWords(OWN_DEVICES)).toBe("your 2 devices");
    expect(reachWords(SOLO)).toBe("this computer only");
    expect(workspaceHint(SHARED)).toBe("Synced. A change reaches every member.");
    expect(workspaceHint(SHARED, true)).toBe("Shared with 3 members. A change reaches all of them.");
    expect(workspaceHint(OWN_DEVICES)).toBe("Synced to your other devices");
    expect(workspaceHint(SOLO)).toBe("Only on this computer until this workspace syncs");
    expect(workspaceHint(null)).toBe("Each switch changes one workspace");
  });

  it("names the computer a remote page is served from", () => {
    expect(computerHint(false, "studio")).toBe("Every workspace here · never synced");
    expect(computerHint(true, "studio")).toBe("studio, the computer this page is served from · never synced");
    expect(isRemotePage("127.0.0.1")).toBe(false);
    expect(isRemotePage("localhost")).toBe(false);
    expect(isRemotePage("[::1]")).toBe(false);
    expect(isRemotePage("studio.tail1234.ts.net")).toBe(true);
    expect(isRemotePage("100.101.1.2")).toBe(true);
  });

  it("turning on names the workspace, the members, the devices, what it does and what stays", () => {
    const copy = confirmCopy({ flag: flows, value: true, ws: "alpha", members: SHARED, dependents: [], me: ME, now: NOW });
    expect(copy.title).toBe("Turn on Agent flows in alpha?");
    expect(copy.description).toBe("alpha is shared. This turns it on for all 3 members, on 5 devices, as each one syncs.");
    expect(copy.facts).toEqual([
      { label: "Reaches", value: "ada (you), kim, lee" },
      { label: "When on", value: flows.whenOn },
      { label: "If you turn it off later", value: flows.whenOff },
    ]);
    expect(copy.confirmLabel).toBe("Turn on for 3 members");
    expect(copy.busyLabel).toBe("Turning on…");
    expect(copy.line).toBe("Recorded in the workspace's history under your name.");
    expect(copy.stale).toBe(false);
  });

  it("turning off says what stops, what is kept and what pauses; an unknown device count is dropped", () => {
    const on = { ...flows, effective: true, stored: true };
    const dependents = dependentsOf("flows", [on, { ...escalate, effective: true, stored: true }, flag({ id: "other" })]);
    const copy = confirmCopy({ flag: on, value: false, ws: "alpha", members: { ...SHARED, devices: null }, dependents, me: ME, now: NOW });
    expect(copy.description).toBe("alpha is shared. This turns it off for all 3 members, as each one syncs.");
    expect(copy.facts.map((fact) => fact.label)).toEqual(["Reaches", "What stops", "What is kept", "Also pauses"]);
    expect(copy.facts.at(-1)?.value).toBe("Auto-escalate, which needs it. It comes back on with it.");
    expect(copy.confirmLabel).toBe("Turn off for 3 members");
    expect(copy.busyLabel).toBe("Turning off…");
  });

  it("goes stale in place when the flag already has the value", () => {
    const already = { ...flows, effective: true, stored: true, changedBy: "kim", changedAt: "2026-12-10T11:59:50.000Z" };
    const copy = confirmCopy({ flag: already, value: true, ws: "alpha", members: SHARED, dependents: [], me: ME, now: NOW });
    expect(copy).toMatchObject({ stale: true, title: "Already on in alpha", description: "kim turned on Agent flows a moment ago. Nothing more to do.", confirmLabel: "Close" });
  });
});

describe("the report on screen", () => {
  it("folds a write's answer in: this computer's flags and the workspace it answered, every other workspace kept", () => {
    const before = report({ workspaces: [workspace("alpha", [flows]), workspace("beta", [flows])] });
    const answer = report({ computer: { name: "studio", flags: [flag({ id: "d", scope: "computer", effective: true })] }, workspaces: [workspace("beta", [{ ...flows, effective: true }])] });
    const merged = mergeReport(before, answer);
    expect(merged.computer.flags[0]?.effective).toBe(true);
    expect(merged.workspaces.map((w) => [w.slug, w.flags[0]?.effective])).toEqual([
      ["alpha", false],
      ["beta", true],
    ]);
    expect(mergeReport(null, answer)).toBe(answer);
  });

  it("finds the places a poll moved, leaving out the ones this page wrote", () => {
    const before = report({ workspaces: [workspace("alpha", [flows, escalate])] });
    const after = report({ workspaces: [workspace("alpha", [{ ...flows, effective: true }, { ...escalate, effective: true }])] });
    expect(movedPlaces(before, after, new Set())).toEqual(["alpha:flows", "alpha:escalate"]);
    expect(movedPlaces(before, after, new Set([placeKey(flows, "alpha")]))).toEqual(["alpha:escalate"]);
    expect(movedPlaces(null, after, new Set())).toEqual([]);
    expect(placeKey(flag({ id: "d", scope: "computer" }), "alpha")).toBe("computer:d");
  });

  it("counts a dependent that paused or resumed with this page's own write as this page's doing", () => {
    const deeper = flag({ id: "deeper", requires: ["escalate"] });
    const before = report({ workspaces: [workspace("alpha", [{ ...flows, effective: true }, { ...escalate, effective: true }, { ...deeper, effective: true }]), workspace("beta", [{ ...escalate, effective: true }])] });
    const after = report({ workspaces: [workspace("alpha", [flows, { ...escalate, paused: true }, { ...deeper, paused: true }]), workspace("beta", [escalate])] });
    const own = ownPlaces(["alpha:flows"], flagsByPlace(after));
    expect([...own].sort()).toEqual(["alpha:deeper", "alpha:escalate", "alpha:flows"]);
    // Another workspace's dependent did not move because of this write.
    expect(movedPlaces(before, after, own)).toEqual(["beta:escalate"]);
  });
});

describe("no longer experiments", () => {
  const former = [
    { id: "saved", scope: "workspace" as const, title: "Saved filters", outcome: "graduated" as const, in: "0.5.0" },
    { id: "tables", scope: "workspace" as const, title: null, outcome: "removed" as const, in: "0.4.0" },
    { id: "old", scope: "computer" as const, title: "Old", outcome: "graduated" as const, in: "0.3.2" },
  ];

  it("lists what left in the last two minor releases, and everything from a source build", () => {
    expect(formerSince("0.5.2")).toBe("0.4.0");
    expect(recentFormer(former, "0.5.2").map((entry) => entry.id)).toEqual(["saved", "tables"]);
    expect(recentFormer(former, "0.4.0").map((entry) => entry.id)).toEqual(["saved", "tables", "old"]);
    expect(recentFormer(former, "0.6.0").map((entry) => entry.id)).toEqual(["saved"]);
    expect(formerSince("0.0.0-dev")).toBeNull();
    expect(recentFormer(former, "0.0.0-dev")).toHaveLength(3);
  });

  it("says where a graduated one lives now and what happened to a removed one's work", () => {
    expect(formerLine(former[0]!)).toBe("Part of Staple since v0.5.0. On for every workspace.");
    expect(formerLine(former[1]!)).toBe("Removed in v0.4.0. What it made is kept.");
  });
});
