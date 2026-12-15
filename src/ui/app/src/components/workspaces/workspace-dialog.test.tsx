/**
 * The Add workspace dialog without a DOM: the path arithmetic behind the field and the
 * breadcrumbs, folder badges, the status line, the Find checklist's groups, the words for every
 * one of the seventeen verdicts, and the preview pane drawn for each.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DiscoverCandidate, FolderEntry, WorkspaceVerdict } from "@/lib/types";
import { WORKSPACE_CLASSIFICATIONS } from "@/lib/types";
import { numberingLine, prefixLine, statsLine, verdictWords, writeLabel } from "@/lib/workspace-text";
import { VerdictPane } from "./InspectPreview";
import { phoneVerdictLine, writtenFiles } from "./WorkspaceDialog";
import {
  addChosenVerb,
  crumbsOf,
  defaultChoice,
  discoverGroups,
  discoverProgress,
  discoverReport,
  filterEntries,
  folderBadges,
  folderRowName,
  ghostOf,
  joinPath,
  parentPath,
  parseTyped,
  refusalWords,
  statusLine,
} from "./workspace-dialog-model";

function entry(name: string, over: Partial<FolderEntry> = {}): FolderEntry {
  return { name, path: `/home/me/code/${name}`, git: false, workspace: null, registered: null, readable: true, ...over };
}

function verdict(classification: WorkspaceVerdict["classification"], over: Partial<WorkspaceVerdict> = {}): WorkspaceVerdict {
  return {
    intent: "add",
    classification,
    path: "/home/me/code/acme-app",
    displayPath: "~/code/acme-app",
    reason: "the server's reason.",
    cause: null,
    actionable: ["create", "register", "legacy", "resume", "absent_match", "moved", "git_subdir"].includes(classification),
    workspace: { slug: "acme-app", prefix: "ACM", layout: "current", dbPath: "/home/me/code/acme-app/.staple/staple.db" },
    prefix: null,
    writes: [],
    listed: null,
    redirect: null,
    migration: null,
    unsafe: null,
    repair: null,
    stats: null,
    ...over,
  };
}

const CREATE_WRITES: WorkspaceVerdict["writes"] = [
  { path: "/home/me/code/acme-app/.staple/staple.db", role: "database", optional: false },
  { path: "/home/me/code/acme-app/.staple/AGENTS.md", role: "guide", optional: false },
  { path: "/home/me/code/acme-app/.staple/.gitignore", role: "gitignore", optional: true },
];

/** One verdict per classification, as the server would answer it. */
const SAMPLES: Record<WorkspaceVerdict["classification"], WorkspaceVerdict> = {
  create: verdict("create", { writes: CREATE_WRITES, prefix: { allocated: "ACM", natural: "ACM", heldBy: null } }),
  register: verdict("register", { stats: { tasks: 23, lastChange: "2026-12-01T10:00:00.000Z" } }),
  registered: verdict("registered", { listed: { slug: "acme-app", prefix: "ACM", path: "/home/me/code/acme-app/.staple/staple.db", state: "available" } }),
  legacy: verdict("legacy", {
    workspace: { slug: "billing-api", prefix: "BIL", layout: "legacy", dbPath: "/home/me/code/acme-app/.tasks/tasks.db" },
    migration: { from: "/home/me/code/acme-app/.tasks/tasks.db", to: "/home/me/code/acme-app/.staple/staple.db" },
    stats: { tasks: 84, lastChange: null },
  }),
  resume: verdict("resume", { migration: { from: "/home/me/code/acme-app/.tasks/tasks.db", to: "/home/me/code/acme-app/.staple/staple.db" } }),
  absent_match: verdict("absent_match", { listed: { slug: "acme-app", prefix: "ACM", path: null, state: "absent" } }),
  absent_mismatch: verdict("absent_mismatch", { listed: { slug: "acme-app", prefix: "ACM", path: null, state: "absent" } }),
  moved: verdict("moved", { listed: { slug: "acme-app", prefix: "ACM", path: "/mnt/old/acme-app/.staple/staple.db", state: "missing" } }),
  worktree: verdict("worktree", { workspace: null, redirect: { kind: "worktree", path: "/home/me/code/staple-tracker", workspace: { slug: "staple", prefix: "STA" } } }),
  inside_workspace: verdict("inside_workspace", { workspace: null, redirect: { kind: "inside_workspace", path: "/home/me/code/staple-tracker", workspace: { slug: "staple", prefix: "STA" } } }),
  git_subdir: verdict("git_subdir", { writes: CREATE_WRITES, redirect: { kind: "repository_root", path: "/home/me/code/pdf-tools", workspace: null } }),
  name_taken: verdict("name_taken", { writes: CREATE_WRITES, listed: { slug: "acme-app", prefix: "ACM", path: "/x", state: "available" } }),
  conflict: verdict("conflict", { reason: "Its task prefix WOR already belongs to workshop." }),
  blocked: verdict("blocked", { workspace: null, reason: "Two task databases are here.", repair: { command: "staple doctor --dir /home/me/code/acme-app" } }),
  unsafe: verdict("unsafe", { workspace: null, unsafe: { kind: "home" }, path: "/home/me", displayPath: "~" }),
  not_found: verdict("not_found", { workspace: null, cause: "no_folder" }),
  denied: verdict("denied", { workspace: null, cause: "permission" }),
};

describe("the path field's arithmetic", () => {
  it("splits what is typed into the folder to list and the name being typed", () => {
    expect(parseTyped("")).toEqual({ kind: "empty" });
    expect(parseTyped("code")).toEqual({ kind: "relative" });
    expect(parseTyped("~")).toEqual({ kind: "path", dir: "~", partial: "", whole: "~" });
    expect(parseTyped("~/")).toEqual({ kind: "path", dir: "~", partial: "", whole: "~" });
    expect(parseTyped("/")).toEqual({ kind: "path", dir: "/", partial: "", whole: "/" });
    expect(parseTyped("~/code/")).toEqual({ kind: "path", dir: "~/code", partial: "", whole: "~/code" });
    expect(parseTyped("~/code/ac")).toEqual({ kind: "path", dir: "~/code", partial: "ac", whole: "~/code/ac" });
    expect(parseTyped("/srv")).toEqual({ kind: "path", dir: "/", partial: "srv", whole: "/srv" });
  });

  it("joins and climbs paths the way the page writes them", () => {
    expect(joinPath("~", "code")).toBe("~/code");
    expect(joinPath("/", "srv")).toBe("/srv");
    expect(joinPath("~/code/", "acme")).toBe("~/code/acme");
    expect(parentPath("~/code/acme")).toBe("~/code");
    expect(parentPath("/srv")).toBe("/");
    expect(parentPath("~")).toBeNull();
    expect(parentPath("/")).toBeNull();
  });

  it("filters by the last segment and ghosts the first match's rest", () => {
    const rows = [entry("acme-app"), entry("Archive"), entry("billing")];
    expect(filterEntries(rows, "a").map((r) => r.name)).toEqual(["acme-app", "Archive"]);
    expect(filterEntries(rows, "").length).toBe(3);
    expect(ghostOf(rows, "ac")).toEqual({ name: "acme-app", rest: "me-app" });
    expect(ghostOf(rows, "billing")).toBeNull();
    expect(ghostOf(rows, "zz")).toBeNull();
    expect(ghostOf(rows, "")).toBeNull();
  });

  it("draws breadcrumbs from the home folder or the root", () => {
    expect(crumbsOf("~/code/acme")).toEqual([
      { label: "~", path: "~" },
      { label: "code", path: "~/code" },
      { label: "acme", path: "~/code/acme" },
    ]);
    expect(crumbsOf("/mnt/vault")).toEqual([
      { label: "/", path: "/" },
      { label: "mnt", path: "/mnt" },
      { label: "vault", path: "/mnt/vault" },
    ]);
    expect(crumbsOf("~")).toEqual([{ label: "~", path: "~" }]);
  });
});

describe("a folder row", () => {
  it("wears words for what it holds", () => {
    expect(folderBadges(entry("a", { git: true })).map((b) => b.label)).toEqual(["Git"]);
    expect(folderBadges(entry("a", { git: true, workspace: "current" })).map((b) => b.label)).toEqual(["Git", "Workspace"]);
    expect(folderBadges(entry("a", { workspace: "legacy" })).map((b) => [b.label, b.tone])).toEqual([["Older workspace", "warn"]]);
    expect(folderBadges(entry("a", { git: true, workspace: "current", registered: "acme" })).map((b) => [b.label, b.tooltip])).toEqual([
      ["Git", "Git repository"],
      ["On your list", "On your list as acme"],
    ]);
    expect(folderBadges(entry("a", { readable: false, git: true })).map((b) => b.label)).toEqual(["No access"]);
    expect(folderRowName(entry("timecards", { git: true, workspace: "legacy" }))).toBe("timecards, git, older workspace");
  });

  it("is counted in the status line, with hidden folders and the cap", () => {
    expect(statusLine({ total: 63, hidden: 1, truncated: false, limit: 500 }, { partial: "", shown: 63 }, false)).toEqual({ text: "63 folders · 1 hidden", hidden: "show" });
    expect(statusLine({ total: 63, hidden: 1, truncated: false, limit: 500 }, { partial: "", shown: 64 }, true)).toEqual({ text: "63 folders", hidden: "hide" });
    expect(statusLine({ total: 63, hidden: 0, truncated: false, limit: 500 }, { partial: "t", shown: 2 }, false)).toEqual({ text: '2 of 63 folders start with "t"', hidden: null });
    expect(statusLine({ total: 900, hidden: 0, truncated: true, limit: 500 }, { partial: "", shown: 500 }, false).text).toBe("Showing the first 500 folders. Type to narrow.");
    expect(statusLine({ total: 1, hidden: 0, truncated: false, limit: 500 }, { partial: "", shown: 1 }, false)).toEqual({ text: "1 folder", hidden: null });
  });
});

describe("Find in a folder's checklist", () => {
  const found = (dir: string, state: DiscoverCandidate["state"], registrable: boolean, over: Partial<DiscoverCandidate> = {}): DiscoverCandidate => ({
    dir,
    dbPath: `${dir}/.staple/staple.db`,
    layout: "current",
    ambiguous: false,
    aliased: false,
    journalState: null,
    slug: dir.slice(dir.lastIndexOf("/") + 1),
    prefix: "XYZ",
    readError: null,
    state,
    registeredPath: null,
    registrable,
    reason: "its slug is registered with a different prefix",
    ...over,
  });
  const candidates = [
    found("/c/snippets", "unregistered", true),
    found("/c/infra", "moved", true, { registeredPath: "/mnt/old/infra" }),
    found("/c/staple", "registered", false),
    found("/c/old", "ambiguous", false),
    found("/c/home-ws", "unregistered", false, { reason: "it is in an unsafe place for a workspace" }),
    found("/c/clash", "slug-conflict", false),
  ];

  it("groups what a search found by what adding would do, and chooses what can be added", () => {
    expect(discoverGroups(candidates).map((g) => [g.label, g.rows.map((r) => r.slug), g.choosable])).toEqual([
      ["Ready to add", ["snippets"], true],
      ["Moved", ["infra"], true],
      ["Already on your list", ["staple"], false],
      ["Cannot be added", ["old", "home-ws", "clash"], false],
    ]);
    expect([...defaultChoice(candidates)]).toEqual(["/c/snippets", "/c/infra"]);
  });

  it("refuses a second copy of a workspace still on this computer instead of offering it as moved", () => {
    const available = new Set(["infra"]);
    expect(discoverGroups(candidates, available).find((g) => g.key === "moved")).toBeUndefined();
    expect(discoverGroups(candidates, available).find((g) => g.key === "refused")!.rows.map((r) => r.slug)).toContain("infra");
    expect([...defaultChoice(candidates, available)]).toEqual(["/c/snippets"]);
    expect(refusalWords(candidates[1]!, available)).toBe("infra is on your list and its folder is still there. Staple will not choose between two copies.");
  });

  it("says why one cannot be added, and counts the search", () => {
    expect(refusalWords(candidates[3]!)).toBe("Two task databases, .staple and .tasks. Staple will not choose one.");
    expect(refusalWords(candidates[5]!)).toBe("A workspace with this name is on your list with another task prefix.");
    expect(refusalWords(candidates[4]!)).toBe("It is in a place that cannot be a workspace.");
    // A register failure is worded by its state, never by the server's sentence.
    expect(refusalWords({ state: "failed", reason: "the hub registers docs-site elsewhere", slug: "docs-site" })).not.toMatch(/hub|registry|fleet/);
    expect(refusalWords(found("/x", "in-migration", false))).toBe("A move to .staple is unfinished here.");
    expect(discoverProgress({ scannedDirs: 1284, candidates: candidates.slice(0, 5) })).toBe("1,284 folders read · 5 found");
    expect(discoverReport({ scannedDirs: 3912, elapsedMs: 4100, deniedCount: 2, truncated: true, limitReached: false, maxDepth: 6 })).toBe(
      "Read 3,912 folders in 4.1 s. 2 folders could not be read. Stopped at 6 levels deep in some places.",
    );
    expect(addChosenVerb(4)).toBe("Add 4 workspaces");
    expect(addChosenVerb(1)).toBe("Add 1 workspace");
  });
});

describe("the words for every verdict", () => {
  it("covers all seventeen classifications", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...WORKSPACE_CLASSIFICATIONS].sort());
  });

  it("names the verdict, the verb and the consent", () => {
    const table = Object.fromEntries(Object.entries(SAMPLES).map(([key, v]) => {
      const words = verdictWords(v);
      return [key, [words.eyebrow, words.verb, words.action.kind]];
    }));
    expect(table).toEqual({
      create: ["New workspace", "Create workspace", "confirm"],
      register: ["Existing workspace", "Add to list", "confirm"],
      registered: ["On your list", "Open acme-app", "open"],
      legacy: ["Older workspace", "Add to list", "confirm"],
      resume: ["Unfinished move", "Finish the move", "confirm"],
      absent_match: ["On your list, not attached", "Attach here", "confirm"],
      absent_mismatch: ["A different workspace", "Attach here", "none"],
      moved: ["Moved workspace", "Use this location", "confirm"],
      worktree: ["Git worktree", "Open staple", "open"],
      inside_workspace: ["Inside a workspace", "Open staple", "open"],
      git_subdir: ["New workspace", "Create workspace", "confirm"],
      name_taken: ["New workspace", "Create workspace", "none"],
      conflict: ["Cannot be added", "Add to list", "none"],
      blocked: ["Needs repair first", "Add to list", "none"],
      unsafe: ["Not a project folder", "Create workspace", "none"],
      not_found: ["", "Create workspace", "none"],
      denied: ["", "Create workspace", "none"],
    });
    expect(verdictWords(SAMPLES.create).footer).toBe("Nothing is written until you choose Create workspace.");
    expect(verdictWords(SAMPLES.unsafe).lead).toBe("Your home folder cannot be a workspace.");
    expect(verdictWords(SAMPLES.unsafe).footer).toBe("Choose a folder inside it, or create a workspace without a folder.");
    expect(verdictWords(SAMPLES.not_found).fieldError).toBe("No folder at this path.");
    expect(verdictWords(SAMPLES.denied).fieldError).toBe("Staple cannot read this folder.");
    expect(verdictWords(verdict("not_found", { cause: "not_directory" })).fieldError).toBe("This is a file, not a folder.");
  });

  it("changes the legacy verb and consent when the move is opted into", () => {
    expect(verdictWords(SAMPLES.legacy, { migrate: true })).toMatchObject({ verb: "Move and add", footer: "The database moves to .staple, and a backup copy of the old one is kept." });
    expect(verdictWords(SAMPLES.legacy, { migrate: false })).toMatchObject({ verb: "Add to list", footer: "Nothing in the folder changes." });
  });

  it("says when adding an existing workspace writes the files it lacks", () => {
    const lacking = verdict("register", { writes: [{ path: "/home/me/code/acme-app/.staple/AGENTS.md", role: "guide", optional: false }] });
    expect(verdictWords(SAMPLES.register).footer).toBe("Nothing in the folder changes.");
    expect(verdictWords(lacking).footer).toBe("Nothing is written until you choose Add to list. Only the files listed are added.");
    const html = renderToStaticMarkup(<VerdictPane verdict={lacking} choices={{ gitignore: true, migrate: false, name: "" }} actions={{ onChoices: () => {}, onBrowse: () => {}, onNested: () => {}, onWithoutFolder: () => {}, onCheckAgain: () => {} }} git={false} home={null} />);
    expect(html).toContain(".staple/AGENTS.md");
    expect(html).not.toContain("Untouched");
  });

  it("words a locate that points at another workspace as a mismatch, not as adding", () => {
    expect(verdictWords(verdict("conflict", { intent: "locate", reason: "This folder holds docs-site (DOC), not infra-ops (INF)." }))).toMatchObject({
      eyebrow: "A different workspace",
      footer: "Locate needs a folder that already holds this workspace.",
    });
    expect(verdictWords(SAMPLES.conflict).footer).toBe("Two workspaces cannot share a prefix.");
  });

  it("sends a worktree with no listed workspace to its main checkout", () => {
    const words = verdictWords(verdict("worktree", { workspace: null, redirect: { kind: "worktree", path: "/home/me/code/staple-tracker", workspace: null } }));
    expect(words).toMatchObject({ verb: "Go to the main checkout", action: { kind: "browse", path: "/home/me/code/staple-tracker" } });
    expect(words.lead).toBe("This folder is a worktree of staple-tracker.");
  });

  it("words locate's own verdicts", () => {
    expect(verdictWords(verdict("absent_mismatch", { intent: "locate", listed: { slug: "field-notes", prefix: "FLD", path: null, state: "absent" } }))).toMatchObject({
      lead: "This folder holds a different workspace.",
      sub: "field-notes on your list has another sync identity, so Staple will not attach it.",
      action: { kind: "none" },
    });
    expect(verdictWords(verdict("not_found", { intent: "locate", cause: "no_workspace", listed: { slug: "field-notes", prefix: "FLD", path: null, state: "absent" } })).fieldError).toBe(
      "No workspace in this folder. Locate needs a folder that already holds field-notes.",
    );
  });

  it("says the prefix, the numbering, the counts and file names plainly", () => {
    expect(numberingLine("VIT")).toBe("Tasks are numbered VIT-1, VIT-2, and so on");
    expect(prefixLine({ allocated: "VIT", natural: "VIT", heldBy: null })).toBe("VIT is free");
    expect(prefixLine({ allocated: "VI2", natural: "VIT", heldBy: "vitness" })).toBe("VIT belongs to vitness, so this one gets VI2");
    expect(statsLine({ tasks: 23, lastChange: "2026-12-01T10:00:00.000Z" }, new Date("2026-12-10T00:00:00Z"))).toBe("23 tasks · last change December 1");
    expect(statsLine({ tasks: 1, lastChange: null })).toBe("1 task");
    expect(writeLabel("/home/me/code/a/.staple/staple.db", "/home/me/code/a")).toBe(".staple/staple.db");
    expect(writeLabel("/home/me/.staple/workspaces/r.db", null, "/home/me")).toBe("~/.staple/workspaces/r.db");
  });

  it("names the verdict in one line on a phone", () => {
    expect(phoneVerdictLine(SAMPLES.create)).toBe("acme-app · New workspace (ACM)");
    expect(phoneVerdictLine(SAMPLES.not_found)).toBe("No folder at this path.");
    expect(phoneVerdictLine(SAMPLES.worktree)).toBe("staple · Git worktree (STA)");
  });

  it("lists exactly the files the add wrote", () => {
    const at = { workspace: { dbPath: "/home/me/code/acme-app/.staple/staple.db" } };
    expect(writtenFiles(SAMPLES.create, { ...at, created: true, guideWritten: true, gitignoreWritten: false, migrated: false }).map((f) => f.role)).toEqual(["database", "guide"]);
    expect(writtenFiles(SAMPLES.legacy, { ...at, created: false, guideWritten: true, gitignoreWritten: false, migrated: true })).toEqual([
      { path: "/home/me/code/acme-app/.staple/staple.db", role: "database" },
      { path: "/home/me/code/acme-app/.staple/AGENTS.md", role: "guide" },
    ]);
    expect(writtenFiles(SAMPLES.register, { ...at, created: false, guideWritten: false, gitignoreWritten: false, migrated: false })).toEqual([]);
    // A companion the preview said was missing is listed with the guide the add reports.
    const lacking = verdict("register", { writes: [{ path: "/home/me/code/acme-app/.staple/repository.json", role: "manifest", optional: false }] });
    expect(writtenFiles(lacking, { ...at, created: false, guideWritten: true, gitignoreWritten: true, migrated: false }).map((f) => f.role)).toEqual(["guide", "gitignore", "manifest"]);
  });
});

describe("the preview pane", () => {
  const actions = { onChoices: () => {}, onBrowse: () => {}, onNested: () => {}, onWithoutFolder: () => {}, onCheckAgain: () => {} };
  const draw = (v: WorkspaceVerdict, choices = { gitignore: true, migrate: false, name: "" }) =>
    renderToStaticMarkup(<VerdictPane verdict={v} choices={choices} actions={actions} git={true} home="/home/me" />);

  it("draws a pane for every classification, with its eyebrow", () => {
    for (const [classification, v] of Object.entries(SAMPLES)) {
      const html = draw(v);
      expect(html).toContain(`data-verdict="${classification}"`);
      const eyebrow = verdictWords(v).eyebrow;
      if (eyebrow) expect(html).toContain(eyebrow);
    }
  });

  it("lists what a create writes, the .gitignore switch, and Details with the prefix", () => {
    const html = draw(SAMPLES.create);
    expect(html).toContain(".staple/staple.db");
    expect(html).toContain("How coding agents use this workspace");
    expect(html).toContain('role="switch"');
    expect(html).toContain("ACM is free");
    expect(html).toContain("Nothing else in this folder is changed.");
    expect(draw(SAMPLES.create, { gitignore: false, migrate: false, name: "" })).toContain("The database would be committed with your code");
  });

  it("offers the legacy move behind an unchecked box, and the way out of each redirect and refusal", () => {
    expect(draw(SAMPLES.legacy)).toMatch(/data-migrate-checkbox="[^"]*"/);
    expect(draw(SAMPLES.legacy)).not.toContain("checked=\"\"");
    expect(draw(SAMPLES.inside_workspace)).toContain("Make this folder its own workspace");
    expect(draw(SAMPLES.git_subdir)).toContain("Use the repository root instead");
    expect(draw(SAMPLES.unsafe)).toContain("Create a workspace without a folder");
    expect(draw(SAMPLES.blocked)).toContain("staple doctor --dir ~/code/acme-app");
    const two = draw(verdict("blocked", { workspace: null, reason: "Ambiguous workspace: new /x/.staple/staple.db legacy /x/.tasks/tasks.db.", repair: { command: "staple doctor --dir /x" } }));
    expect(two).toContain("Two task databases are here.");
    expect(two).toContain("A terminal can tell them apart:");
    expect(draw(SAMPLES.name_taken)).toContain('aria-invalid="true"');
  });
});
