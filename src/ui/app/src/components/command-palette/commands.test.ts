/**
 * U7 — the parts of the palette that can be quietly wrong.
 *
 * A palette feels broken long before it *is* broken: one bad tie-break and the issue you
 * typed the identifier of sits third. So the properties pinned here are ordering
 * properties, not "does it return something" properties.
 *
 * Relative imports, no "@/…": there is no vitest config at the repo root, so the app's
 * alias does not exist at test time.
 */
import { describe, expect, it } from "vitest";
import type { Issue, IssueRow, IssueStatus } from "../../lib/types";
import {
  buildCommands,
  paletteGroups,
  filterCommands,
  fuzzyScore,
  issueCommand,
  orderCommands,
  pickSavedFilters,
  rankIssues,
  rememberCommand,
  RECENTS_LIMIT,
  TEXT_PAGES,
  type PaletteContext,
} from "./commands";

function row(identifier: string, title: string, overrides: Partial<Issue> = {}): IssueRow {
  return {
    workspace: "staple",
    // C3 added `claim` to the wire row. The palette does not read it; this is here so
    // the fixture stays an honest IssueRow rather than a subset the compiler tolerates.
    claim: null,
    issue: {
      id: `id-${identifier}`,
      identifier,
      title,
      description: null,
      status: "todo",
      statusVersion: 0,
      kind: "task",
      priority: "medium",
      parentId: null,
      depth: 0,
      assignee: null,
      createdBy: null,
      labels: [],
      acceptanceCriteria: null,
      blockParentUntilDone: false,
      unblockOwner: null,
      unblockAction: null,
      originKind: "user",
      originId: null,
      idempotencyKey: null,
      checkoutAgent: null,
      checkoutAt: null,
      blockedTransitionAt: null,
      // STA-81. null = no estimate recorded, which is not the same as zero.
      estimatedSeconds: null,
      startedAt: null,
      completedAt: null,
      cancelledAt: null,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
      ...overrides,
    },
  };
}

const context = (overrides: Partial<PaletteContext> = {}): PaletteContext => ({
  planningEnabled: true,
  selection: null,
  selectionStatus: null,
  view: "tree",
  ws: "",
  assignee: "",
  workspaces: [{ slug: "staple", prefix: "STA" }],
  hub: false,
  ...overrides,
});

describe("fuzzyScore", () => {
  it("drops a non-match instead of ranking it last", () => {
    // The difference between null and a low score is a palette that shows seven
    // irrelevant rows under a three-letter query, which is how one stops being trusted.
    expect(fuzzyScore("zzz", "STA-13")).toBeNull();
    expect(fuzzyScore("qxy", "Command palette")).toBeNull();
  });

  it("orders exact above prefix above contiguous above scattered", () => {
    const exact = fuzzyScore("sta-13", "STA-13")!;
    const prefix = fuzzyScore("sta-1", "STA-13")!;
    const contiguous = fuzzyScore("pal", "command palette")!;
    const scattered = fuzzyScore("cpl", "command palette")!;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(contiguous);
    expect(contiguous).toBeGreaterThan(scattered);
  });

  it("rewards a hit that starts a word over one buried mid-word", () => {
    expect(fuzzyScore("but", "the export button")!).toBeGreaterThan(fuzzyScore("but", "distributed")!);
  });

  it("prefers the shorter of two prefix matches", () => {
    expect(fuzzyScore("sta-1", "STA-1")!).toBeGreaterThan(fuzzyScore("sta-1", "STA-1000")!);
  });

  it("is case-insensitive and treats an empty query as neutral", () => {
    expect(fuzzyScore("STA", "sta-9")).toBe(fuzzyScore("sta", "STA-9"));
    expect(fuzzyScore("", "anything")).toBe(0);
  });
});

describe("rankIssues", () => {
  const rows = [
    row("STA-1", "Command palette groundwork"),
    row("STA-13", "Migrate the UI stack"),
    row("STA-42", "Fix STA-13 regression"),
  ];

  it("puts the identifier you typed first, even when another title mentions it", () => {
    const ranked = rankIssues(rows, "STA-13");
    expect(ranked[0]?.row.issue.identifier).toBe("STA-13");
  });

  it("finds an issue by title when the identifier does not match", () => {
    const ranked = rankIssues(rows, "palette");
    expect(ranked.map((r) => r.row.issue.identifier)).toEqual(["STA-1"]);
  });

  it("returns nothing rather than everything for a query that matches nothing", () => {
    expect(rankIssues(rows, "zzzz")).toEqual([]);
  });

  it("falls back to the server's order for an empty query, and honours the limit", () => {
    expect(rankIssues(rows, "").map((r) => r.row.issue.identifier)).toEqual(["STA-1", "STA-13", "STA-42"]);
    expect(rankIssues(rows, "  ", 2)).toHaveLength(2);
  });
});

describe("buildCommands", () => {
  it("offers no issue actions when nothing is selected", () => {
    const commands = buildCommands(context());
    expect(commands.filter((c) => c.group === "actions")).toEqual([]);
  });

  it("offers every status except the one the issue already has", () => {
    const commands = buildCommands(
      context({ selection: { workspace: "staple", ref: "STA-13" }, selectionStatus: "todo" }),
    );
    const statuses = commands
      .filter((c) => c.action.type === "status")
      .map((c) => (c.action as { status: IssueStatus }).status);
    expect(statuses).not.toContain("todo");
    /**
     * BACK TO 6 — Q2 (STA-144) closed Q1's follow-up.
     *
     * STA-143 added `awaiting_approval` to `ISSUE_STATUSES`, which this list is built
     * from, and the palette briefly offered a "set status awaiting_approval" the store
     * REFUSES: the status is reachable only through `gate`, which records WHO must
     * approve, and a parked issue with no named owner is a queue nobody drains. The
     * entry is suppressed; the detail panel's "Request approval" is where it lives now,
     * because that surface can ask for the owner and this one cannot.
     *
     * So the count is 8 statuses, minus the one it already has, minus this one.
     */
    expect(statuses).not.toContain("awaiting_approval");
    expect(statuses).toHaveLength(6);
  });

  it("routes checkout through a page, because the agent name has to be typed", () => {
    const commands = buildCommands(context({ selection: { workspace: "staple", ref: "STA-13" } }));
    expect(commands.find((c) => c.id === "checkout")?.action).toEqual({ type: "page", page: "checkout" });
    expect(commands.find((c) => c.id === "release")?.action).toEqual({ type: "release" });
  });

  it("offers every other view in the navigation's order, never the one you are on", () => {
    /*
     * Filtered on the ACTION type rather than on the group. O7b (STA-141) put the
     * settings command in the `view` group — it changes what the workspace is rather
     * than narrowing what you are looking at — so "everything in the view group" stopped
     * meaning "every view switch". The action type is what this test was always about.
     */
    const views = buildCommands(context({ view: "tree" })).filter((c) => c.action.type === "view");
    // In the navigation's order, the view on screen left out. Estimates keeps its command (it opens
    // the Estimates lens of Analytics), and Analytics is last, as on the rail.
    expect(views.map((c) => c.id)).toEqual(["view:attention", "view:plan", "view:milestones", "view:graph", "view:pages", "view:autopilot", "view:queue", "view:flows", "view:calibration", "view:budget", "view:analytics"]);
    const fromInbox = buildCommands(context({ view: "attention" })).filter((c) => c.action.type === "view");
    expect(fromInbox.map((c) => c.id)).toEqual(["view:tree", "view:plan", "view:milestones", "view:graph", "view:pages", "view:autopilot", "view:queue", "view:flows", "view:calibration", "view:budget", "view:analytics"]);
  });

  it("offers Go to Pages only while the view is visible", () => {
    expect(buildCommands(context({})).find(c => c.id === "view:pages")?.label).toBe("Go to Pages");
    expect(buildCommands(context({ hiddenViews: new Set(["pages"]) })).some(c => c.id === "view:pages")).toBe(false);
  });

  it("offers Plan everywhere: with planning not set up, and on All workspaces", () => {
    for (const over of [{ planningEnabled: false }, { planningEnabled: false, hub: true, ws: "" }]) {
      expect(buildCommands(context({ view: "tree", ...over })).find((c) => c.id === "view:plan")?.label).toBe("Go to Plan");
    }
  });

  it("names the calibration view in plain words, and still finds it by its old name", () => {
    const command = buildCommands(context({ view: "tree" })).find((c) => c.id === "view:calibration")!;
    // One name everywhere: the rail, the tab bar, the header and the palette say "Estimates".
    expect(command.label).toBe("Go to Estimates");
    // The view id stays `calibration`, and the page's former name still reaches it.
    expect(command.keywords).toContain("calibration");
    expect(command.keywords).toContain("estimate accuracy");
  });

  it("calls the attention view Inbox, and still finds it by its old name", () => {
    const command = buildCommands(context({ view: "tree" })).find((c) => c.id === "view:attention")!;
    expect(command.label).toBe("Go to Inbox");
    expect(command.keywords).toContain("attention");
  });

  it("offers no issue filter commands on the Estimates report, which is not an issue list", () => {
    const onCalibration = buildCommands(context({ view: "calibration" })).map((c) => c.id);
    expect(onCalibration.filter((id) => id.startsWith("filter:"))).toEqual([]);
    const onTasks = buildCommands(context({ view: "tree" })).map((c) => c.id);
    expect(onTasks).toContain("filter:assignee");
  });

  it("names the views as the rail does, and still answers to the internal value", () => {
    const commands = buildCommands(context({ view: "graph" }));
    const tasks = commands.find((c) => c.id === "view:tree");
    expect(tasks?.label).toBe("Go to Tasks");
    expect(tasks?.action).toEqual({ type: "view", view: "tree" });
    // "tree" is nowhere on the label, but a reader who types it is not left with nothing.
    expect(filterCommands(commands, "tree").map((c) => c.id)).toContain("view:tree");
    expect(filterCommands(commands, "tasks").map((c) => c.id)).toContain("view:tree");
  });

  /**
   * O7b (STA-141) — the vocabulary editor is reachable from the palette, always, with no
   * issue selected. It is the second way in (the header gear is the first), and a command
   * that only appeared when something was open would be a command nobody finds.
   */
  it("always offers the workspace settings dialog", () => {
    const settings = buildCommands(context()).find((c) => c.id === "settings");
    expect(settings?.action).toEqual({ type: "settings" });
  });

  it("opens Settings on Labs, found by its name or by experiments, from any page", () => {
    for (const hub of [false, true]) {
      const commands = buildCommands(context({ hub, ws: "" }));
      const labs = commands.find((c) => c.id === "settings:labs");
      expect(labs?.label).toBe("Settings: Labs");
      expect(labs?.action).toEqual({ type: "settings", section: "labs" });
      expect(filterCommands(commands, "experiments")[0]?.id).toBe("settings:labs");
    }
  });

  /**
   * The status commands come from the CONFIGURED vocabulary when one is handed over, and
   * fall back to the built-in seven when it is not — which is what keeps every other test
   * in this file describing the shipped default.
   */
  it("offers the configured statuses, by their configured labels", () => {
    const commands = buildCommands(
      context({
        selection: { workspace: "staple", ref: "STA-13" },
        selectionStatus: "todo",
        statuses: [
          { id: "todo", label: "Queued" },
          { id: "pairing", label: "Pairing" },
          { id: "done", label: "Shipped" },
        ],
      }),
    ).filter((c) => c.action.type === "status");

    // `todo` is the selection's own status and is not offered.
    expect(commands.map((c) => c.id)).toEqual(["status:pairing", "status:done"]);
    expect(commands.map((c) => c.label)).toEqual(["Set status → Pairing", "Set status → Shipped"]);
    expect(commands[0]!.action).toEqual({ type: "status", status: "pairing" });
  });

  it("only offers to clear the assignee filter when one is set", () => {
    expect(buildCommands(context()).some((c) => c.id === "filter:assignee:clear")).toBe(false);
    expect(buildCommands(context({ assignee: "kim" })).some((c) => c.id === "filter:assignee:clear")).toBe(true);
  });

  it("keeps workspace switching out of workspace mode entirely", () => {
    expect(buildCommands(context({ hub: false })).some((c) => c.id.startsWith("ws:"))).toBe(false);
    const hub = buildCommands(
      context({ hub: true, ws: "staple", workspaces: [{ slug: "staple", prefix: "STA" }, { slug: "other", prefix: "OTH" }] }),
    );
    expect(hub.map((c) => c.id).filter((id) => id.startsWith("ws:"))).toEqual(["ws:all", "ws:other"]);
  });

  it("gathers the workspace verbs in a Workspaces group: add, find, without a folder, manage, locate each, then switch", () => {
    const hub = buildCommands(
      context({
        hub: true,
        ws: "staple",
        workspaces: [{ slug: "staple", prefix: "STA" }, { slug: "other", prefix: "OTH" }],
        needsAttention: [{ slug: "infra-ops" }, { slug: "field-notes" }],
      }),
    ).filter((c) => c.group === "workspace");
    expect(hub.map((c) => c.label)).toEqual([
      "Add workspace…",
      "Find workspaces in a folder…",
      "Create a workspace without a folder…",
      "Manage workspaces",
      "Locate infra-ops…",
      "Locate field-notes…",
      "Switch to All workspaces",
      "Switch to other",
    ]);
    expect(hub.find((c) => c.label === "Manage workspaces")).toMatchObject({ hint: "2 need attention", action: { type: "view", view: "workspaces" } });
    expect(hub.find((c) => c.label === "Locate infra-ops…")!.action).toEqual({ type: "workspaceDialog", request: { mode: "locate", slug: "infra-ops" } });
    expect(hub.find((c) => c.label === "Add workspace…")!.action).toEqual({ type: "workspaceDialog", request: { mode: "folder" } });
    // A workspace called "add" keeps its own switch: the verbs' ids never collide with a slug's.
    const ids = buildCommands(context({ hub: true, ws: "", workspaces: [{ slug: "add", prefix: "ADD" }] })).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Manage workspaces is the one way to the view: no second "Go to Workspaces".
    expect(buildCommands(context({ hub: true })).some((c) => c.label === "Go to Workspaces")).toBe(false);
  });

  it("leads with the Workspaces group when its best match is the palette's best, keeping its own order among close matches", () => {
    const all = buildCommands(
      context({ hub: true, ws: "acme-app", workspaces: [{ slug: "acme-app", prefix: "ACM" }, { slug: "docs-site", prefix: "DOC" }, { slug: "vitness", prefix: "VIT" }], needsAttention: [{ slug: "infra-ops" }] }),
    );
    // "docs": Enter switches to docs-site, as before the group existed.
    const docs = paletteGroups(all, "docs");
    expect(docs.workspacesFirst).toBe(true);
    expect(docs.workspaces[0]!.label).toBe("Switch to docs-site");
    // "works": the verbs first, in the group's order, then Manage and Locate, then the switches.
    const works = paletteGroups(all, "works");
    expect(works.workspacesFirst).toBe(true);
    expect(works.workspaces.slice(0, 5).map((c) => c.label)).toEqual([
      "Add workspace…",
      "Find workspaces in a folder…",
      "Create a workspace without a folder…",
      "Manage workspaces",
      "Locate infra-ops…",
    ]);
    // No query: Actions lead, as the palette always opened.
    expect(paletteGroups(all, "").workspacesFirst).toBe(false);
    expect(paletteGroups(buildCommands(context({ hub: false })), "open all").workspaces[0]!.label).toBe("Open All workspaces");
    expect(paletteGroups(buildCommands(context({ hub: false })), "open all").workspacesFirst).toBe(true);
  });

  it("offers a page for one workspace only the door to the rest", () => {
    const single = buildCommands(context({ hub: false })).filter((c) => c.group === "workspace");
    expect(single.map((c) => [c.label, c.action])).toEqual([["Open All workspaces", { type: "allWorkspaces" }]]);
  });
});

/**
 * W5 (STA-117) — the handoff-risk commands of STA-108 §3F.
 *
 * Two properties are worth pinning and neither is "the commands exist". The first is that
 * the action stays PLAIN DATA: the whole reason this file has no React in it is that a
 * command is a serialisable object, and a closure smuggled into an action would work
 * perfectly while quietly making the palette untestable. The second is that the risk
 * judgement is NOT made here — the counts have to come from `handoffRiskOf` in
 * lib/filters.ts, or the palette will one day advertise "3 issues" over a filter that
 * selects four.
 */
describe("handoff-risk commands", () => {
  const ACTIVE = "2026-09-01T12:00:00Z";
  const before = (seconds: number) => new Date(Date.parse(ACTIVE) - seconds * 1000).toISOString();

  /** Held by an agent whose last checkpoint is `checkpointAgo` seconds behind its activity. */
  const held = (identifier: string, checkpointAgo: number | null): IssueRow => ({
    ...row(identifier, `task ${identifier}`, { status: "in_progress", checkoutAgent: "opus-a" }),
    claim: {
      heldBy: "opus-a",
      checkoutAt: before(6 * 60 * 60),
      lastActivityAt: ACTIVE,
      heldSeconds: 6 * 60 * 60,
      idleSeconds: 30,
      scope: "local",
      lease: null,
    },
    worklog:
      checkpointAgo === null
        ? null
        : { key: "worklog", revisions: 3, updatedAt: before(checkpointAgo), author: "opus-a" },
  });

  const board = () => [
    held("STA-1", 4 * 60 * 60), // busy, four hours behind its own handoff → stale
    held("STA-2", 5 * 60), // checkpointed five minutes ago → not a risk
    held("STA-3", null), // nothing written down at all → none
    held("STA-4", null),
    row("STA-5", "unheld backlog item"), // nobody holding it → not a finding
  ];

  const handoff = (over: Partial<PaletteContext> = {}) =>
    buildCommands(context(over)).filter((c) => c.id.startsWith("filter:handoff"));

  it("offers one command per risk, in the registry's order", () => {
    expect(handoff().map((c) => c.id)).toEqual(["filter:handoff:stale", "filter:handoff:none"]);
    expect(handoff().every((c) => c.group === "filter")).toBe(true);
  });

  it("targets the lib/filters.ts dimension by name and value", () => {
    // The action is generic over dimensions on purpose — see the note on CommandAction.
    expect(handoff().map((c) => c.action)).toEqual([
      { type: "dimension", dimension: "handoff", values: ["stale"] },
      { type: "dimension", dimension: "handoff", values: ["none"] },
    ]);
  });

  it("stays plain data — a serialisable object, never a closure", () => {
    const commands = handoff({ rows: board() });
    expect(JSON.parse(JSON.stringify(commands))).toEqual(commands);
  });

  it("counts what each command would select, using the filter's own predicate", () => {
    const hints = handoff({ rows: board() }).map((c) => c.hint);
    expect(hints).toEqual(["1 issue", "2 issues"]);
  });

  it("answers the question before the click when nothing is at risk", () => {
    // "none" rather than a hidden command: a healthy board is the answer the orchestrator
    // came for, and a command that disappears when it is true is one nobody ever learns.
    expect(handoff({ rows: [row("STA-9", "quiet")] }).map((c) => c.hint)).toEqual(["none", "none"]);
  });

  it("still offers the commands before any rows have loaded, with no invented count", () => {
    expect(handoff().map((c) => c.hint)).toEqual([undefined, undefined]);
  });

  it("is findable by words that appear in no label", () => {
    const all = buildCommands(context({ rows: board() }));
    expect(filterCommands(all, "abandoned").map((c) => c.id)).toEqual(["filter:handoff:none"]);
    // Both, and only both. The order between them is `fuzzyScore`'s shorter-haystack
    // tie-break rather than anything this feature promises, so it is not asserted.
    expect(filterCommands(all, "handoff").map((c) => c.id).sort()).toEqual([
      "filter:handoff:none",
      "filter:handoff:stale",
    ]);
  });
});

describe("orderCommands", () => {
  const commands = buildCommands(
    context({ selection: { workspace: "staple", ref: "STA-13" }, selectionStatus: "todo" }),
  );

  it("floats commands acting on the open issue above everything else", () => {
    const ordered = orderCommands(commands, ["view:graph"], true);
    expect(ordered[0]?.group).toBe("actions");
    // Even though view:graph is the single most recent command.
    expect(ordered.findIndex((c) => c.id === "view:graph")).toBeGreaterThan(0);
  });

  it("promotes recents when there is no selection to be contextual about", () => {
    const noSelection = buildCommands(context());
    const ordered = orderCommands(noSelection, ["filter:assignee"], false);
    expect(ordered[0]?.id).toBe("filter:assignee");
  });

  it("orders the recent tier most-recent-first", () => {
    const noSelection = buildCommands(context({ assignee: "kim" }));
    const ordered = orderCommands(noSelection, ["filter:assignee:clear", "view:graph"], false);
    expect(ordered.slice(0, 2).map((c) => c.id)).toEqual(["filter:assignee:clear", "view:graph"]);
  });

  it("is stable — it never reshuffles commands within a tier", () => {
    const ordered = orderCommands(commands, [], false);
    expect(ordered.map((c) => c.id)).toEqual(commands.map((c) => c.id));
  });
});

describe("rememberCommand", () => {
  it("moves a repeat to the front instead of duplicating it", () => {
    expect(rememberCommand(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
  });

  it("caps the list so an MRU stays an MRU", () => {
    let list: string[] = [];
    for (let i = 0; i < RECENTS_LIMIT + 4; i += 1) list = rememberCommand(list, `cmd-${i}`);
    expect(list).toHaveLength(RECENTS_LIMIT);
    expect(list[0]).toBe(`cmd-${RECENTS_LIMIT + 3}`);
  });
});

describe("filterCommands", () => {
  const commands = buildCommands(
    context({ selection: { workspace: "staple", ref: "STA-13" }, selectionStatus: "todo" }),
  );

  it("matches on keywords the label never shows", () => {
    // "claim" is what an agent calls it; the label says "Start working on it as…".
    expect(filterCommands(commands, "claim").map((c) => c.id)).toContain("checkout");
  });

  it("says what the drawer says, in plain words, with the old jargon kept as keywords", () => {
    const label = (id: string) => commands.find((c) => c.id === id)?.label;
    expect(label("checkout")).toBe("Start working on it as…");
    expect(label("release")).toBe("Stop working on it");
    for (const command of commands) expect(command.label, command.id).not.toMatch(/check ?out|checkout|release the|handoff|worklog/i);
    // Still found by the words an agent uses.
    expect(filterCommands(commands, "release").map((c) => c.id)).toContain("release");
    expect(filterCommands(commands, "worklog").length).toBeGreaterThan(0);
  });

  it("narrows to one command for an unambiguous query", () => {
    expect(filterCommands(commands, "in_review").map((c) => c.id)).toEqual(["status:in_review"]);
  });

  it("returns the list untouched for an empty query", () => {
    expect(filterCommands(commands, "  ").map((c) => c.id)).toEqual(commands.map((c) => c.id));
  });
});

describe("issueCommand", () => {
  it("carries the workspace, so a hub jump lands in the right file", () => {
    const command = issueCommand(row("STA-13", "Migrate the UI stack"), true);
    expect(command.action).toEqual({ type: "open", workspace: "staple", ref: "STA-13" });
    expect(command.hint).toBe("staple · todo");
  });

  it("drops the workspace from the hint in workspace mode, where it is noise", () => {
    expect(issueCommand(row("STA-13", "Migrate the UI stack"), false).hint).toBe("todo");
  });
});

describe("a plan record's commands come from its lifecycle", () => {
  const IDEA_ID = "1d4e7a52-0c6e-4b8e-9a51-3f1f3c0b9d21";
  const shaped = {
    id: IDEA_ID,
    title: "Coach shares a program",
    promoted: false,
    actions: [
      { id: "edit", label: "Edit title and brief", who: "anyone" as const },
      { id: "unshape", label: "Back to exploring", who: "person" as const },
      { id: "drop", label: "Drop", who: "person" as const },
      { id: "promote", label: "Promote to epic", who: "anyone" as const },
    ],
  };
  const actionsOf = (commands: ReturnType<typeof buildCommands>) => commands.filter((command) => command.group === "actions");

  it("offers an idea exactly its one-click plan actions, and no status, start or stop", () => {
    const commands = actionsOf(buildCommands(context({ selection: { workspace: "staple", ref: IDEA_ID }, planRecord: shaped })));
    expect(commands.map((command) => command.label)).toEqual(["Back to exploring", "Drop", "Promote to epic"]);
    expect(commands.map((command) => command.action)).toEqual([
      { type: "plan", verb: "update", body: { ref: IDEA_ID, maturity: "exploring" } },
      { type: "plan", verb: "update", body: { ref: IDEA_ID, maturity: "dropped" } },
      { type: "plan", verb: "promote", body: { ref: IDEA_ID } },
    ]);
  });

  it("never shows the idea's id or a draft identifier as a hint", () => {
    const commands = actionsOf(buildCommands(context({ selection: { workspace: "staple", ref: IDEA_ID }, planRecord: shaped })));
    for (const command of commands) {
      expect(command.hint).toBe("Coach shares a program");
      expect(command.hint).not.toContain(IDEA_ID);
      expect(command.hint).not.toContain("~");
    }
  });

  it("offers a shipped idea nothing, and a held-back action not at all", () => {
    const shipped = { ...shaped, actions: [{ id: "adopt", label: "Adopt existing work", who: "anyone" as const }] };
    expect(actionsOf(buildCommands(context({ selection: { workspace: "staple", ref: IDEA_ID }, planRecord: shipped })))).toEqual([]);
    const held = { ...shaped, actions: [{ id: "promote", label: "Promote to epic", who: "anyone" as const, disabledReason: "Not yet." }] };
    expect(actionsOf(buildCommands(context({ selection: { workspace: "staple", ref: IDEA_ID }, planRecord: held })))).toEqual([]);
  });

  it("never runs Scaffold in one click: it is a preview first, in the drawer", () => {
    const scaffoldable = { ...shaped, actions: [...shaped.actions, { id: "scaffold", label: "Scaffold epic and tasks", who: "anyone" as const }] };
    const commands = actionsOf(buildCommands(context({ selection: { workspace: "staple", ref: IDEA_ID }, planRecord: scaffoldable })));
    expect(commands.map((command) => command.label)).toEqual(["Back to exploring", "Drop", "Promote to epic"]);
    expect(commands.some((command) => command.action.type === "plan" && command.action.verb === "scaffold")).toBe(false);
  });

  it("keeps a promoted record's epic commands, and adds the plan actions its state offers", () => {
    const promoted = { ...shaped, promoted: true, actions: [{ id: "reset_baseline", label: "Reset baseline to the plan", who: "person" as const }, { id: "open_epic", label: "Open the epic", who: "anyone" as const }] };
    const labels = actionsOf(buildCommands(context({ selection: { workspace: "staple", ref: "STA-90" }, selectionStatus: "todo", planRecord: promoted }))).map((command) => command.label);
    expect(labels).toContain("Stop working on it");
    expect(labels).toContain("Reset baseline to the plan");
    expect(labels).not.toContain("Open the epic");
  });
});

describe("saved filters in the palette", () => {
  const saved = [
    { name: "In review", address: "?view=tasks&status=in_review" },
    { name: "Silent claims", address: "?view=graph&claim=stale" },
  ];
  const ids = (overrides: Partial<PaletteContext>) => buildCommands(context(overrides)).map((command) => command.id);

  it("offers one entry per saved filter that opens its address, named for it", () => {
    const commands = buildCommands(context({ savedFilters: saved }));
    const opens = commands.filter((command) => command.action.type === "savedFilter");
    expect(opens.map((command) => [command.label, command.hint, command.action])).toEqual([
      ["Saved filter: In review", "Tasks", { type: "savedFilter", name: "In review", address: "?view=tasks&status=in_review" }],
      ["Saved filter: Silent claims", "Graph", { type: "savedFilter", name: "Silent claims", address: "?view=graph&claim=stale" }],
    ]);
    // Found by its name, as a person would type it.
    expect(filterCommands(commands, "silent")[0]?.id).toBe("saved:open:silent claims");
  });

  it("offers save where the view is filtered, and rename and delete once there is something saved", () => {
    expect(ids({ savedFilters: [] })).toContain("saved:save");
    expect(ids({ savedFilters: [] })).not.toContain("saved:rename");
    expect(ids({ savedFilters: [] })).not.toContain("saved:delete");
    expect(ids({ savedFilters: saved })).toEqual(expect.arrayContaining(["saved:save", "saved:rename", "saved:delete"]));
    // The Estimates report filters nothing: there is no filter on screen to save, but the
    // saved ones still open, rename and delete from it.
    const onReport = ids({ view: "calibration", savedFilters: saved });
    expect(onReport).not.toContain("saved:save");
    expect(onReport).toEqual(expect.arrayContaining(["saved:open:in review", "saved:rename", "saved:delete"]));
  });

  it("offers nothing about saved filters with no workspace to hold them (All workspaces)", () => {
    expect(ids({ savedFilters: null }).filter((id) => id.startsWith("saved:"))).toEqual([]);
    expect(ids({}).filter((id) => id.startsWith("saved:"))).toEqual([]);
  });

  it("does not offer to open an address naming a view this build does not have", () => {
    const list = [...saved, { name: "From the future", address: "?view=someday" }];
    expect(ids({ savedFilters: list })).not.toContain("saved:open:from the future");
    expect(pickSavedFilters(list, "future").map((entry) => entry.name)).toEqual(["From the future"]);
  });

  it("the pick pages list every filter, then the ones matching what is typed", () => {
    expect(pickSavedFilters(saved, "").map((entry) => entry.name)).toEqual(["In review", "Silent claims"]);
    expect(pickSavedFilters(saved, "claim").map((entry) => entry.name)).toEqual(["Silent claims"]);
    expect(pickSavedFilters(saved, "zzz")).toEqual([]);
  });

  it("submits typed text on the naming pages only: a pick page chooses a row", () => {
    expect([...TEXT_PAGES].sort()).toEqual(["assignee", "checkout", "rename-filter-to", "save-filter"]);
  });
});
