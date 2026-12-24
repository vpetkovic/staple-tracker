import { stapleHome } from "../../config/home.js";
import { withHub } from "../hub-read.js";
import { ticketPrefix } from "../ids.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import { sourceCache, sourceGit } from "../source-cache.js";
import type { SourceRepo } from "../source-repositories.js";
import { releases, type GitSource } from "../source-revisions.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { readRegistered } from "../workspace-tickets.js";
import { pathsOverlap } from "./overlap-paths.js";
import { readStanding, ticketKey, type EdgeStanding, type StandingOptions } from "./standing.js";

export interface DiffLine { oldNo: number | null; newNo: number | null; sign: "+" | "-" | " "; text: string }
export interface DiffHunk { header: string; lines: DiffLine[] }
export interface ChangedFile {
  path: string;
  oldPath: string | null;
  status: "added" | "modified" | "deleted" | "renamed" | "mode";
  added: number | null;
  removed: number | null;
  binary: boolean;
}
export interface SourceChangeFile extends ChangedFile {
  inScope: boolean;
  tooLarge: boolean;
  tooLargeCommand?: string;
  tooLargeUrl?: string | null;
  hunks: DiffHunk[] | null;
}

const MAX_FILES = 300;
const MAX_UNFOLDED = 20;
const MAX_LINES = 2000;
const MAX_BYTES = 256 * 1024;
const cachedFiles = sourceCache<ChangedFile[]>();
const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const diffFlags = ["--no-ext-diff", "--no-textconv", "--no-color", "-M"];

// --raw adds status and object identities to numstat in the same Git invocation.
// Both sections follow the same diff queue. -z keeps tabs and newlines in names.
function parseFiles(output: string): ChangedFile[] {
  const fields = output.split("\0");
  const statuses: ChangedFile["status"][] = [];
  let i = 0;
  while (fields[i]?.startsWith(":")) {
    const [, , before, after, code] = fields[i++]!.split(" ");
    const renamed = code!.startsWith("R");
    statuses.push(renamed ? "renamed" : code === "A" ? "added" : code === "D" ? "deleted"
      : before === after ? "mode" : "modified");
    i += renamed ? 2 : 1;
  }
  return statuses.map(status => {
    const row = fields[i++]!;
    const first = row.indexOf("\t"), second = row.indexOf("\t", first + 1);
    const added = row.slice(0, first), removed = row.slice(first + 1, second);
    const name = row.slice(second + 1);
    const oldPath = name ? null : fields[i++]!;
    const path = name || fields[i++]!;
    const binary = added === "-" || removed === "-";
    return { path, oldPath, status, binary, added: binary ? null : Number(added), removed: binary ? null : Number(removed) };
  });
}

export function changedFilesBetween(repoDir: string, fromCommit: string, toCommit: string, sourcePaths: readonly string[] = []) {
  if (!commitId.test(fromCommit) || !commitId.test(toCommit)) throw new StapleError("validation", "Supply two source commits.");
  return cachedFiles([repoDir, fromCommit, toCommit, sourcePaths], async () => {
    const raw = await sourceGit(repoDir, ["diff", "--numstat", "--raw", "--no-abbrev", "-z", ...diffFlags,
      fromCommit, toCommit, "--", ...sourcePaths]);
    return parseFiles(raw);
  });
}

export function narrowFiles<T extends Pick<ChangedFile, "path" | "oldPath">>(files: readonly T[], watches: readonly string[] | null) {
  const watchesWholeSource = !watches?.length;
  const matchedFiles: T[] = [], outsideFiles: T[] = [];
  for (const file of files) {
    const matched = watchesWholeSource || watches.some(path => pathsOverlap(path, file.path) || (file.oldPath && pathsOverlap(path, file.oldPath)));
    (matched ? matchedFiles : outsideFiles).push(file);
  }
  return { watchesWholeSource, matchedFiles, outsideFiles, matchedCount: matchedFiles.length,
    totalCount: files.length, spared: !matchedFiles.length && files.length > 0 };
}

function parseHunks(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let oldNo = 0, newNo = 0;
  for (const row of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (header) {
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      hunks.push({ header: row, lines: [] });
      continue;
    }
    const sign = row[0];
    if (sign !== "+" && sign !== "-" && sign !== " ") continue;
    hunks.at(-1)?.lines.push({ oldNo: sign === "+" ? null : oldNo++, newNo: sign === "-" ? null : newNo++, sign, text: row.slice(1) });
  }
  return hunks;
}

function markTooLarge(file: SourceChangeFile, repository: string, to: string) {
  const path = file.path.split("/").map(encodeURIComponent).join("/");
  const blob = repository.startsWith("github.com/") ? "blob" : repository.startsWith("gitlab.com/") ? "-/blob" : null;
  const arg = /^[\w./-]+$/.test(file.path) ? file.path : "'" + file.path.replaceAll("'", "'\\''") + "'";
  file.tooLarge = true;
  file.tooLargeCommand = `git show ${to} -- ${arg}`;
  file.tooLargeUrl = blob ? `https://${repository}/${blob}/${to}/${path}` : null;
}

// Read bounded batches so folded files get the same size warnings without
// launching up to 300 processes. Only parse hunks for the first 20 visible files.
async function readPatches(dir: string, from: string, to: string, batch: SourceChangeFile[],
  visit: (file: SourceChangeFile, patch: string | null) => void): Promise<void> {
  const paths = batch.flatMap(file => file.oldPath ? [file.oldPath, file.path] : [file.path]);
  let raw: string;
  try {
    raw = await sourceGit(dir, ["--literal-pathspecs", "diff", "--raw", "-z", "-U3", ...diffFlags, from, to, "--", ...paths]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
    if (batch.length === 1) return visit(batch[0]!, null);
    const half = Math.floor(batch.length / 2);
    await readPatches(dir, from, to, batch.slice(0, half), visit);
    return readPatches(dir, from, to, batch.slice(half), visit);
  }
  // Git orders both sections by path, while the display puts watched files
  // first. The NUL-separated raw section avoids decoding quoted patch headers.
  const split = raw.indexOf("\0\0");
  const names = raw.slice(0, split).split("\0");
  const patches = raw.slice(split + 2).split(/(?=^diff --git )/m);
  const byPath = new Map<string, string>();
  let i = 0;
  for (const patch of patches) {
    if (names[i++]?.includes(" R")) i++;
    byPath.set(names[i++]!, patch);
  }
  for (const file of batch) {
    const patch = byPath.get(file.path);
    if (!patch) throw new Error("Missing patch for changed file");
    visit(file, patch);
  }
}

async function drawFiles(repo: SourceRepo, repository: string, from: string, to: string,
  narrowed: ReturnType<typeof narrowFiles<ChangedFile>>, includeAll: boolean) {
  const files = [...narrowed.matchedFiles, ...narrowed.outsideFiles].slice(0, MAX_FILES)
    .map((row, index): SourceChangeFile => ({ ...row, inScope: index < narrowed.matchedCount, tooLarge: false, hunks: null }));
  let unfolded = 0;
  const candidates = files.filter(file => {
    if (file.binary || file.status === "mode") return false;
    if (file.added! + file.removed! <= MAX_LINES) return true;
    markTooLarge(file, repository, to);
    return false;
  });
  for (let i = 0; i < candidates.length; i += MAX_UNFOLDED) {
    await readPatches(repo.gitDir, from, to, candidates.slice(i, i + MAX_UNFOLDED), (file, patch) => {
      if (patch === null || Buffer.byteLength(patch) > MAX_BYTES || patch.split("\n", MAX_LINES + 2).length > MAX_LINES + 1) {
        markTooLarge(file, repository, to);
      } else if (file.status !== "deleted" && (file.inScope || includeAll) && unfolded < MAX_UNFOLDED) {
        file.hunks = parseHunks(patch);
        unfolded++;
      }
    });
  }
  return files;
}

export interface SourceChangeRequest extends StandingOptions {
  source: string;
  from?: string;
  to?: string;
  forConsumers?: string[];
  includeAll?: boolean;
}

function sourceRef(store: WorkspaceStore, options: SourceChangeRequest) {
  const parts = options.source.trim().split(":");
  const ref = parts.pop()!;
  if (!ref || parts.length > 1 || parts[0] === "") throw new StapleError("validation", "Supply a source ticket or workspace:ticket.");
  const workspace = parts[0] ?? ticketPrefix(ref);
  if (!workspace || workspace === store.slug || workspace === store.prefix) {
    const ticket = store.getIssue(ref);
    const repositoryId = readStoredRepositoryId(store.db);
    if (repositoryId) return { repositoryId, issueId: ticket.id, identifier: ticket.identifier };
  } else {
    const source = withHub(options.home ?? stapleHome(), null, hub => {
      const row = hub.prepare("SELECT prefix FROM workspaces WHERE slug=? OR prefix=?").get(workspace, workspace);
      return row && readRegistered(hub, "prefix", String(row.prefix), (db, registration) => {
        const ticket = db.prepare("SELECT id, identifier FROM issues WHERE identifier=? OR id=?").get(ref.toUpperCase(), ref);
        return ticket && { repositoryId: registration.repositoryId, issueId: String(ticket.id), identifier: String(ticket.identifier) };
      }, options);
    });
    if (source) return source;
  }
  throw new StapleError("not_found", "Source ticket is not available here.");
}

export interface SourceChangeConsumer {
  workspace: string | null;
  repositoryId: string;
  issueId: string;
  identifier: string;
  title: string | null;
  status: string | null;
  category: string | null;
  watches: string[];
  baseCommit: string | null;
  baseLabel: string | null;
  sameBaseAsSelected: boolean;
  matchedCount: number | null;
  totalCount: number | null;
  spared: boolean;
  state: "behind" | "may_be_behind" | "current" | "follow_up" | "verified";
  decidedLabel?: string;
}

function decision(edge: EdgeStanding): Pick<SourceChangeConsumer, "state" | "decidedLabel"> {
  if (edge.narrowed?.spared) return { state: "current" };
  if (edge.verifiedVia) return { state: "verified", decidedLabel: edge.verification.text };
  if (edge.state === "follow_up") return { state: "follow_up", decidedLabel: "Follow-up " + edge.followUpRef };
  if (edge.state === "behind" || edge.state === "may_be_behind") return { state: edge.state };
  if (edge.baseline.basis === "not_affected") return { state: "current", decidedLabel: "Not affected" };
  if (edge.baseline.basis === "verify") return { state: "verified", decidedLabel: "Verified at " + edge.baseline.label };
  return { state: "current" };
}

async function metadata(repo: SourceRepo, definition: GitSource, from: string, to: string) {
  const [count, log] = await Promise.all([
    sourceGit(repo.gitDir, ["rev-list", "--count", from + ".." + to, "--", ...definition.paths ?? []]),
    sourceGit(repo.gitDir, ["log", "-1", "--format=%aI%x00%s", to, "--"]),
  ]);
  const [headDate, subject] = log.trimEnd().split("\0");
  const pr = /(?:\(#|pull request #|!)(\d+)\b/i.exec(subject ?? "");
  return { commitCount: Number(count), headCommit: to, headDate, ...(pr && { prNumber: Number(pr[1]) }) };
}

/** One selected comparison, plus each user's own coalesced base and counts. */
export async function readSourceChange(store: WorkspaceStore, options: SourceChangeRequest) {
  const ref = sourceRef(store, options);
  const key = ticketKey(ref);
  const standing = await readStanding(store, { producers: [ref] }, options);
  const source = standing.input.sources.get(key);
  const definition = source?.fact?.source?.definition;
  if (!definition || !("repository" in definition)) throw new StapleError("validation", "Choose a path or tag source to compare files.");
  const now = standing.now(key)!;
  const repo = standing.book.repos.get(key);
  const users = standing.users(key);
  const selected = options.forConsumers?.map(id => {
    const edge = users.find(({ consumer: c }) => [c.issueId, c.identifier, c.workspace + ":" + c.identifier].includes(id));
    if (!edge) throw new StapleError("validation", `${id} does not use this source.`);
    return edge;
  }) ?? [];
  const first = selected[0] ?? users.find(edge => edge.state === "behind") ?? users.find(edge => edge.baseline.revision?.commit);
  const draft = options.to === "draft" || (!options.to && !!now.draft);
  const history = new Map(now.history.map(row => [row.label, row.commit]));
  // Older baselines need not appear in the short history shown on a source card.
  // Resolve only the requested positions, without loading the repository's entire log.
  const labels = [options.from, options.to, ...users.map(edge => edge.baseline.revision?.commit ? null : edge.baseline.label)];
  const missing = [...new Set(labels.filter((label): label is string =>
    !!label && label !== "draft" && !commitId.test(label) && !history.has(label)))];
  if (repo && missing.length) {
    if (definition.kind === "tags") {
      for (const entry of await releases(repo, definition)) history.set(entry.tag, entry.commit);
    } else if (now.revision?.number) {
      for (const label of missing) {
        const number = /^r[1-9]\d*$/.test(label) ? Number(label.slice(1)) : NaN;
        if (!(number <= now.revision.number)) continue;
        const sha = await sourceGit(repo.gitDir, ["rev-list", "--first-parent", "--max-count=1",
          "--skip=" + (now.revision.number - number), repo.commit, "--", ...definition.paths]);
        if (sha.trim()) history.set(label, sha.trim());
      }
    }
  }
  const resolve = (label: string) => {
    const commit = history.get(label) ?? (commitId.test(label) ? label : null);
    if (!commit && repo) throw new StapleError("validation", `Unknown source revision ${label}.`);
    return commit;
  };
  const base = (edge: EdgeStanding) => edge.baseline.revision?.commit ?? history.get(edge.baseline.label ?? "") ?? null;
  const toCommit = draft ? repo?.commit ?? null : options.to ? resolve(options.to) : now.revision?.commit ?? null;
  const toLabel = draft ? now.draft?.label ?? "draft" : options.to ?? now.revision?.label ?? null;
  const fromCommit = options.from ? resolve(options.from) : (first && base(first)) ?? (draft ? now.revision?.commit : now.history[1]?.commit) ?? null;
  const fromLabel = options.from ?? first?.baseline.label ?? now.history.find(row => row.commit === fromCommit)?.label ?? null;
  const compare = async (from: string | null, watches: string[]) => {
    if (!repo || !from || !toCommit) return null;
    try { return narrowFiles(await changedFilesBetween(repo.gitDir, from, toCommit, definition.paths), watches); }
    catch { return null; } // Missing objects or shallow history cannot prove that nothing matched.
  };
  const consumers: SourceChangeConsumer[] = await Promise.all(users.map(async edge => {
    const { workspace, repositoryId, issueId, identifier, title, status, category } = edge.consumer;
    const baseCommit = base(edge);
    const delta = await compare(baseCommit, edge.watches);
    return { workspace, repositoryId, issueId, identifier, title, status, category, watches: edge.watches,
      baseCommit, baseLabel: edge.baseline.label, sameBaseAsSelected: baseCommit === fromCommit,
      matchedCount: delta?.matchedCount ?? null, totalCount: delta?.totalCount ?? null, spared: delta?.spared ?? false, ...decision(edge) };
  }));
  const group = selected.length ? selected.filter(edge => base(edge) === fromCommit || edge === first) : first ? [first] : [];
  const watches = group.every(edge => edge.watches.length) ? [...new Set(group.flatMap(edge => edge.watches))] : [];
  const delta = await compare(fromCommit, watches);
  const { repository } = definition;
  const fields = {
    source: { ...ref, workspace: source.ticket?.workspace, name: definition.name, definition }, repository,
    repo: repository.split("/").at(-1), branch: repo?.ref.replace(/^refs\/(heads\/|remotes\/[^/]+\/)/, "") ?? definition.branch ?? null,
    draft, revoked: source.fact?.state === "revoked", fromCommit, fromLabel, toCommit, toLabel, consumers, watches,
    sparedCount: consumers.filter(c => c.spared).length, totalFiles: delta?.totalCount ?? null, matchedCount: delta?.matchedCount ?? null,
    watchesWholeSource: !watches.length, truncated: (delta?.totalCount ?? 0) > MAX_FILES,
  };
  if (!repo || !fromCommit || !toCommit || !delta) {
    return { ...fields, state: repo ? "unavailable" as const : "not_here" as const, files: null,
      headCommit: toCommit, headDate: null, commitCount: null, prNumber: undefined };
  }
  const [info, files] = await Promise.all([
    metadata(repo, definition, fromCommit, toCommit),
    drawFiles(repo, repository, fromCommit, toCommit, delta, !!options.includeAll),
  ]).catch(() => { throw new StapleError("validation", "Could not read the source comparison on this computer."); });
  return { ...fields, ...info, state: "ready" as const, files };
}

export type SourceChange = Awaited<ReturnType<typeof readSourceChange>>;
