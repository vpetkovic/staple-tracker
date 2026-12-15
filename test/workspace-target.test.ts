/**
 * Where a workspace may be created: `/`, the home folder, the staple home (and anything in it,
 * or any folder whose `.staple/` would be it) and folders inside `.staple/`/`.tasks/` are
 * refused by `planSetup` and `initWorkspace`, so `init`, `add`, bare `staple`, MCP `init` and
 * the web UI agree. A workspace this computer already lists at such a place keeps opening.
 *
 * Also what a folder is: inside a linked worktree (and whose), and inside another workspace.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hub } from "../src/core/hub.js";
import { StapleError } from "../src/core/types.js";
import { initWorkspace } from "../src/core/workspace.js";
import { describeWorkspaceTarget, unsafeWorkspaceTarget } from "../src/core/workspace-target.js";
import { planSetup } from "../src/onboarding/setup.js";
import { previewAdd } from "../src/commands/add.js";
import { runCliAt, tempDir } from "./fixtures/characterize-support.js";

let root: string;
let saved: { HOME?: string; STAPLE_HOME?: string };

beforeEach(() => {
  root = tempDir("ws-target");
  saved = { HOME: process.env.HOME, STAPLE_HOME: process.env.STAPLE_HOME };
  process.env.HOME = join(root, "home");
  process.env.STAPLE_HOME = join(root, "home", ".staple");
  mkdirSync(join(root, "home", "code", "acme-app"), { recursive: true });
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const home = () => join(root, "home");
const project = () => join(root, "home", "code", "acme-app");

function refusal(run: () => unknown): StapleError {
  try {
    run();
  } catch (error) {
    if (error instanceof StapleError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("unsafeWorkspaceTarget", () => {
  it("names each unsafe kind and lets a project folder through", () => {
    expect(unsafeWorkspaceTarget("/")?.kind).toBe("root");
    // The default layout: `$HOME/.staple` is the staple home, so the home folder is caught there.
    expect(unsafeWorkspaceTarget(home())?.kind).toBe("staple_home");
    expect(unsafeWorkspaceTarget(join(home(), ".staple"))?.kind).toBe("staple_home");
    expect(unsafeWorkspaceTarget(join(home(), ".staple", "workspaces"))?.kind).toBe("staple_home");
    expect(unsafeWorkspaceTarget(join(project(), ".staple"))?.kind).toBe("workspace_data");
    expect(unsafeWorkspaceTarget(join(project(), ".tasks", "inner"))?.kind).toBe("workspace_data");
    expect(unsafeWorkspaceTarget(project())).toBeNull();
    expect(unsafeWorkspaceTarget(join(home(), "code"))).toBeNull();
  });

  it("refuses the home folder on its own when the staple home is elsewhere", () => {
    process.env.STAPLE_HOME = join(root, "elsewhere", "staple-home");
    expect(unsafeWorkspaceTarget(home())?.kind).toBe("home");
    // A folder whose `.staple/` WOULD be the staple home.
    process.env.STAPLE_HOME = join(root, "elsewhere", ".staple");
    expect(unsafeWorkspaceTarget(join(root, "elsewhere"))?.kind).toBe("staple_home");
  });

  it("follows a symlink to the home folder", () => {
    process.env.STAPLE_HOME = join(root, "elsewhere", "staple-home");
    const link = join(root, "link-to-home");
    symlinkSync(home(), link);
    expect(unsafeWorkspaceTarget(link)?.kind).toBe("home");
    expect(unsafeWorkspaceTarget(join(link, "code", "acme-app"))).toBeNull();
  });
});

describe("creating a workspace at an unsafe target", () => {
  it("initWorkspace refuses the home folder and writes nothing there", () => {
    const error = refusal(() => initWorkspace({ dir: home() }));
    expect(error.code).toBe("validation");
    expect(error.detail?.unsafeTarget).toEqual({ kind: "staple_home", path: home() });
    // The staple home itself (the hub) is all there is: no workspace files beside it.
    for (const file of ["staple.db", "AGENTS.md", ".gitignore", "repository.json"]) {
      expect(existsSync(join(home(), ".staple", file))).toBe(false);
    }
  });

  it("initWorkspace refuses the staple home, a folder inside it and a .staple folder", () => {
    mkdirSync(join(home(), ".staple", "nested"), { recursive: true });
    mkdirSync(join(project(), ".staple"), { recursive: true });
    for (const dir of [join(home(), ".staple"), join(home(), ".staple", "nested"), join(project(), ".staple")]) {
      expect(refusal(() => initWorkspace({ dir })).code).toBe("validation");
      expect(existsSync(join(dir, ".staple", "staple.db"))).toBe(false);
    }
  });

  it("planSetup blocks create and legacy adoption at an unsafe target, and previewAdd refuses it", () => {
    const plan = planSetup(home());
    expect(plan.action).toBe("blocked");
    expect(plan.blocker?.detail?.unsafeTarget).toMatchObject({ kind: "staple_home" });
    expect(plan.mutates).toBe(false);

    expect(planSetup(project()).action).toBe("create");

    // A legacy `.tasks` workspace in a folder that is now the home folder, not on this list.
    process.env.STAPLE_HOME = join(root, "hub-home");
    initWorkspace({ dir: project() }).store.db.close();
    renameSync(join(project(), ".staple"), join(project(), ".tasks"));
    renameSync(join(project(), ".tasks", "staple.db"), join(project(), ".tasks", "tasks.db"));
    process.env.HOME = project();
    process.env.STAPLE_HOME = join(root, "other-hub-home");
    const adopt = planSetup(project());
    expect(adopt.action).toBe("blocked");
    expect(adopt.blocker?.detail?.unsafeTarget).toMatchObject({ kind: "home" });
    expect(planSetup(project(), { migrate: true }).action).toBe("blocked");
    expect(refusal(() => previewAdd(project())).detail?.unsafeTarget).toMatchObject({ kind: "home" });
  });

  it("keeps opening a workspace this computer already lists at such a place", () => {
    // Made before the guard applied to it (an older init in $HOME), modelled by moving HOME.
    process.env.HOME = join(root, "elsewhere");
    process.env.STAPLE_HOME = join(root, "hub-home");
    const first = initWorkspace({ dir: project() });
    first.store.db.close();
    process.env.HOME = project();

    expect(unsafeWorkspaceTarget(project())?.kind).toBe("home");
    expect(planSetup(project()).action).toBe("open");
    const again = initWorkspace({ dir: project() });
    expect(again.created).toBe(false);
    expect(again.store.slug).toBe(first.store.slug);
    again.store.db.close();

    // Not listed here (a fresh staple home): adding it is creating a registration, and refused.
    process.env.STAPLE_HOME = join(root, "other-hub-home");
    expect(planSetup(project()).action).toBe("blocked");
    expect(refusal(() => initWorkspace({ dir: project() })).code).toBe("validation");
    const hub = Hub.open();
    try {
      expect(hub.list()).toEqual([]);
    } finally {
      hub.close();
    }
  });

  it("keeps opening a listed legacy workspace at such a place, and still refuses moving it there", () => {
    process.env.HOME = join(root, "elsewhere");
    process.env.STAPLE_HOME = join(root, "hub-home");
    initWorkspace({ dir: project() }).store.db.close();
    renameSync(join(project(), ".staple"), join(project(), ".tasks"));
    renameSync(join(project(), ".tasks", "staple.db"), join(project(), ".tasks", "tasks.db"));
    // Registered where it now is: the hub row follows the legacy path.
    initWorkspace({ dir: project() }).store.db.close();
    process.env.HOME = project();

    expect(planSetup(project()).action).toBe("adopt");
    expect(previewAdd(project()).action).toBe("adopt");
    const again = initWorkspace({ dir: project() });
    expect(again.created).toBe(false);
    again.store.db.close();
    // Moving it to `.staple/staple.db` makes a new database at an unsafe place.
    expect(planSetup(project(), { migrate: true }).action).toBe("blocked");
  });

  it("staple init in the home folder exits with the refusal and creates nothing", () => {
    const result = runCliAt(home(), ["init", "--json"], { HOME: home(), STAPLE_HOME: join(home(), ".staple") });
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("Refusing to create a workspace");
    expect(existsSync(join(home(), ".staple", "staple.db"))).toBe(false);
    expect(existsSync(join(home(), ".staple", "AGENTS.md"))).toBe(false);
  });
});

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=staple", "-c", "user.email=staple@example.invalid", ...args], { cwd, stdio: "pipe" });
}

describe("describeWorkspaceTarget", () => {
  it("names the main checkout of a linked worktree and the workspace above a folder", () => {
    const main = project();
    git(main, "init", "-q");
    git(main, "commit", "--allow-empty", "-q", "-m", "initial");
    mkdirSync(join(main, ".staple"));
    const worktree = join(root, "home", "code", "acme-app-feature");
    git(main, "worktree", "add", "-q", worktree);
    mkdirSync(join(worktree, "src", "deep"), { recursive: true });
    mkdirSync(join(main, "packages", "web"), { recursive: true });

    const inWorktree = describeWorkspaceTarget(join(worktree, "src", "deep"));
    expect(inWorktree.worktree).toEqual({ root: worktree, main });
    expect(inWorktree.parentWorkspace).toBe(main);
    expect(inWorktree.unsafe).toBeNull();

    const sub = describeWorkspaceTarget(join(main, "packages", "web"));
    expect(sub.worktree).toBeNull();
    expect(sub.parentWorkspace).toBe(main);

    // The staple home (`~/.staple`, the hub only) is not a workspace above every project.
    const hub = Hub.open();
    hub.close();
    expect(existsSync(join(home(), ".staple", "hub.db"))).toBe(true);
    expect(describeWorkspaceTarget(join(home(), "code")).parentWorkspace).toBeNull();

    // The workspace's own folder is not "inside" itself.
    expect(describeWorkspaceTarget(main)).toMatchObject({ worktree: null, parentWorkspace: null });
    expect(describeWorkspaceTarget(home()).unsafe?.kind).toBe("staple_home");
  });

  it("reports a worktree whose main checkout is gone without throwing", () => {
    const main = project();
    git(main, "init", "-q");
    git(main, "commit", "--allow-empty", "-q", "-m", "initial");
    const worktree = join(root, "wt");
    git(main, "worktree", "add", "-q", worktree);
    rmSync(join(main, ".git"), { recursive: true, force: true });
    expect(describeWorkspaceTarget(worktree).worktree).toEqual({ root: worktree, main: null });
  });
});
