/**
 * Fixtures for where work stands against its sources (STA-797): a scratch home with workspaces
 * registered in its hub, git repositories with dated commits mapped as sources, and verdicts.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readConfig, updateConfig } from "../../src/config/file.js";
import { forgetRevisions, readStanding, type Standing } from "../../src/core/coordination/standing.js";
import { readStoredRepositoryId } from "../../src/core/repo-identity.js";
import { recordVerdict, type VerdictSource } from "../../src/core/source-verdicts.js";
import type { WorkspaceStore } from "../../src/core/store.js";
import type { Issue } from "../../src/core/types.js";
import { initWorkspace } from "../../src/core/workspace.js";

const DAY = 86_400_000;
/** An instant `days` from now; commits dated after a checkout land after its pin. */
export const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

export function standingHome() {
  const home = process.env.STAPLE_HOME = mkdtempSync(join(tmpdir(), "standing-"));
  forgetRevisions();
  const opened: WorkspaceStore[] = [];
  const dirs: string[] = [home];

  function workspace(slug: string): WorkspaceStore {
    const store = initWorkspace({ global: true, slug }).store;
    store.setSetting("labs.coordination", true, "vp", { via: "settings" });
    opened.push(store);
    return store;
  }

  function repository(name: string) {
    const dir = mkdtempSync(join(tmpdir(), name + "-git-"));
    dirs.push(dir);
    const git = (args: string[], date?: string) => execFileSync("git", args, {
      cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
    }).trim();
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Tester"]);
    git(["config", "user.email", "test@example.org"]);
    git(["config", "commit.gpgsign", "false"]);
    git(["config", "tag.gpgsign", "false"]);
    const commit = (file: string, text: string, date = at(0)) => {
      mkdirSync(join(dir, dirname(file)), { recursive: true });
      writeFileSync(join(dir, file), text);
      git(["add", file]);
      git(["commit", "-m", `${file}: ${text}`], date);
      return git(["rev-parse", "HEAD"]);
    };
    return { dir, git, commit, name: `github.com/team/${name}` };
  }

  /** Map one more repository to a clone on this computer, keeping the others. */
  const map = (name: string, dir: string) => updateConfig(home, { sources: { repositories: {
    ...readConfig(home).config.sources.repositories, [name]: dir,
  } } });

  function tempDir(prefix: string) {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }

  function close() {
    for (const store of opened.splice(0)) if (store.db.isOpen) store.db.close();
    delete process.env.STAPLE_HOME;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  }

  return { home, workspace, repository, map, tempDir, close };
}

export function sourceOf(store: WorkspaceStore, issue: Issue): VerdictSource {
  return { repositoryId: readStoredRepositoryId(store.db)!, issueId: issue.id, identifier: issue.identifier };
}

export function refOf(store: WorkspaceStore, issue: Issue) {
  return { repositoryId: readStoredRepositoryId(store.db)!, issueId: issue.id };
}

/** Everything one ticket's drawer reads: its edges, who uses it, its checkpoints. */
export function read(store: WorkspaceStore, issue: Issue): Promise<Standing> {
  const ref = refOf(store, issue);
  return readStanding(store, { consumers: [ref], producers: [{ ...ref, identifier: issue.identifier }], checkpoints: [ref] });
}

export const contract = (consumer: WorkspaceStore, producer: Issue, ticket: Issue, type: "contract" | "may-affect" = "contract") =>
  consumer.relation("set", { type, producer: producer.identifier, consumer: ticket.id });

export function verify(store: WorkspaceStore, ticket: Issue, source: VerdictSource,
  revision: { commit?: string | null; digest?: string | null; number?: number | null; tag?: string | null }, kind: "verify" | "not_affected" = "verify") {
  return recordVerdict(store, {
    consumer: ticket.id, source, kind, ...revision,
    ...(kind === "verify" ? { evidence: ["CI run #4611"] } : { reason: "The change does not touch what it uses" }),
  }, "claude");
}
