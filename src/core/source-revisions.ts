import { createHash } from "node:crypto";
import { matchesGlob } from "node:path";
import { EVENT_ORDER } from "./event-log.js";
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "./db.js";
import { ExternalLinkStore } from "./integrations/link-store.js";
import { decodeSource, producerFact, type SourceDefinition } from "./sources.js";
import type { WorkspaceStore } from "./store.js";
import { sourceCache, sourceGit } from "./source-cache.js";
import { resolveSourceRepository, tagRefs, type SourceRepo } from "./source-repositories.js";

export type GitSource = Extract<SourceDefinition, { repository: string }>;
export interface SourcePin {
  commit?: string | null;
  digest?: string | null;
  number?: number | null;
  tag?: string | null;
  at?: string | null;
}
export interface RevisionEntry {
  at: string;
  commit?: string;
  message?: string;
  actor?: string;
  number?: number;
  prNumber?: number;
}
export interface SourceRevision extends SourcePin {
  state: "current" | "behind" | "may_be_behind" | "ahead" | "unknown" | "not_tracked_here";
  label?: string;
  message?: string;
  ref?: string;
  lastFetchAt?: string | null;
  newestAt?: string;
  delta?: number;
  history?: RevisionEntry[];
  warnings?: string[];
  draftCount?: number;
  newestDraftAt?: string;
}

const commands = sourceCache<string>(512);
function read(repo: SourceRepo, args: string[]) {
  return commands([repo.gitDir, repo.boundary, args], () => sourceGit(repo.gitDir, ["--git-dir", repo.gitDir, ...args]));
}

export async function resolveHistoricalCommit(gitDir: string, ref: string, beforeIso: string): Promise<string | null> {
  if (!Number.isFinite(Date.parse(beforeIso)) || ref.startsWith("-")) return null;
  const result = await sourceGit(gitDir, ["--git-dir", gitDir, "rev-list", "-1", "--before=" + beforeIso, ref, "--"]);
  return result.trim() || null;
}

const trees = sourceCache<{ digest: string; warnings: string[] }>();
function tree(repo: SourceRepo, commit: string, paths: string[]) {
  return trees([repo.gitDir, commit, paths], async () => {
    // ls-tree accepts directory prefixes, but unlike rev-list it does not expand
    // wildcard pathspecs. Read their common directories and filter the tree rows.
    const prefixes = paths.map(path => path.split(/[*?[]/, 1)[0]!).map((prefix, i) =>
      prefix === paths[i] ? prefix : prefix.slice(0, prefix.lastIndexOf("/") + 1));
    const args = [commit, "--", ...(prefixes.includes("") ? [] : new Set(prefixes))];
    const command = ["--git-dir", repo.gitDir, "ls-tree", "-r"];
    const raw = await sourceGit(repo.gitDir, [...command, ...args]);
    // Match quoted Unicode and special filenames by their unquoted spelling,
    // while hashing the original ls-tree output byte for byte.
    const names = raw.includes('\t"') ? (await sourceGit(repo.gitDir, [...command, "-z", "--name-only", ...args])).split("\0") : null;
    const missing = new Set(paths);
    const digest = createHash("sha256");
    for (const [index, row] of raw.split("\n").entries()) {
      if (!row) continue;
      const file = names?.[index] ?? row.slice(row.indexOf("\t") + 1);
      let selected = false;
      for (const path of paths) {
        if (file === path || file.startsWith(path + "/") || (/[*?[]/.test(path) && matchesGlob(file, path))) {
          missing.delete(path);
          selected = true;
        }
      }
      if (selected) digest.update(row + "\n");
    }
    return { digest: digest.digest("hex"), warnings: [...missing].map(path => `No files match ${path}`) };
  });
}

async function changes(repo: SourceRepo, range: string, paths: string[], firstParent: boolean, limit: number) {
  const flags = firstParent ? ["--first-parent"] : [];
  const args = [range, "--", ...paths];
  const [count, log] = await Promise.all([
    firstParent && repo.shallow && range === repo.commit ? undefined : read(repo, ["rev-list", ...flags, "--count", ...args]),
    read(repo, ["log", ...flags, "-" + limit, "--format=%H%x00%aI%x00%s", ...args]),
  ]);
  const history = log.trimEnd().split("\n").filter(Boolean).map(line => {
    const [commit, at, message] = line.split("\0");
    return { commit: commit!, at: at!, message };
  });
  return { count: count === undefined ? undefined : Number(count), history };
}

const ancestry = sourceCache<boolean>();
function ancestor(repo: SourceRepo, a: string, b: string) {
  return ancestry([repo.gitDir, repo.boundary, a, b], async () => {
    try { await read(repo, ["merge-base", "--is-ancestor", a, b]); return true; }
    catch (error) {
      if ((error as { code?: number }).code === 1) return false;
      throw error;
    }
  });
}

async function compare(repo: SourceRepo, source: GitSource, revision: SourceRevision, pin?: SourcePin): Promise<SourceRevision> {
  const current = revision.commit;
  if (!current || !pin?.commit || current === pin.commit || (revision.digest && revision.digest === pin.digest)) return revision;
  const previous = pin.commit;
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(previous)) return { ...revision, state: "unknown", message: "Invalid recorded commit" };
  try { await read(repo, ["cat-file", "-e", previous + "^{commit}"]); }
  catch { return { ...revision, state: "ahead", message: "Ahead of this computer, fetch to compare" }; }
  if (source.kind === "paths" && revision.digest && !pin.digest) {
    const pinTree = await tree(repo, previous, source.paths);
    if (pinTree.digest === revision.digest) return revision;
  }
  if (await ancestor(repo, current, previous)) {
    return { ...revision, state: "ahead",
      message: `Verified at ${pin.tag ?? previous.slice(0, 7)} on another computer; ${source.repository} here is at ${current.slice(0, 7)}` };
  }
  if (!await ancestor(repo, previous, current)) {
    return { ...revision, state: "unknown", message: `its recorded revision is not in ${source.repository}` };
  }
  const delta = await changes(repo, previous + ".." + current, source.paths ?? [], source.kind === "paths", 100);
  if (delta.count === 0 && source.paths) return revision;
  return { ...revision, state: "behind", delta: delta.count, history: delta.history };
}

type Release = { tag: string; commit: string };
type KnownReleases = Release[] | Promise<Release[]>;
type TagSource = Extract<GitSource, { kind: "tags" }>;

// Match version tags with an optional product prefix (sdk/v1.20, v1.20.0).
const version = /^(.*?\d+(?:\.\d+)+)(-[\w.-]+)?(?:\+[\w.-]+)?$/;
function parseTags(raw: string): Release[] {
  return raw.split("\n").filter(Boolean).map(line => {
    const [tag, object, peeled] = line.split(" ");
    return { tag: tag!, commit: peeled || object! };
  });
}

export async function releases(repo: SourceRepo, source: TagSource) {
  let list = parseTags(await tagRefs(repo, source.pattern));
  if (!list.some(item => version.test(item.tag))) {
    list = parseTags(await tagRefs(repo, source.pattern, "-creatordate"));
  }
  if (!source.prereleases) return list.filter(item => !version.exec(item.tag)?.[2]);
  // Git version sort puts rc.1 above the final version of the same release; lift every final release ahead of its prereleases.
  const ordered: Release[] = [];
  const emitted = new Set<number>();
  for (let i = 0; i < list.length; i++) {
    if (emitted.has(i)) continue;
    const match = version.exec(list[i]!.tag);
    if (match?.[2]) {
      const finalIndex = list.findIndex((item, idx) => idx > i && !emitted.has(idx) && item.tag === match[1]);
      if (finalIndex >= 0) {
        ordered.push(list[finalIndex]!);
        emitted.add(finalIndex);
      }
    }
    ordered.push(list[i]!);
    emitted.add(i);
  }
  return ordered;
}

async function tagRevision(repo: SourceRepo, source: TagSource, pin?: SourcePin, known?: KnownReleases): Promise<SourceRevision> {
  const list = await (known ?? releases(repo, source));
  const latest = list[0];
  const warnings: string[] = [];
  if (pin?.tag && pin.commit) {
    const recorded = list.find(item => item.tag === pin.tag) ??
      parseTags(await tagRefs(repo, source.pattern, "-v:refname", false)).find(item => item.tag === pin.tag);
    if (recorded && recorded.commit !== pin.commit) warnings.push(`${pin.tag} was moved`);
  }
  const range = latest ? latest.commit + ".." + repo.commit : repo.commit;
  const drafts = await changes(repo, range, source.paths ?? [], false, 1);
  const facts = { ref: repo.ref, lastFetchAt: repo.lastFetchAt, warnings, draftCount: drafts.count, newestDraftAt: drafts.history[0]?.at };
  if (!latest) return { ...facts, state: "may_be_behind", message: "No release yet" };
  const revision: SourceRevision = { ...facts, ...latest, label: latest.tag, state: drafts.count ? "may_be_behind" : "current" };
  const compared = await compare(repo, source, revision, pin);
  if (!source.paths && !warnings.length && pin?.tag) {
    const index = list.findIndex(item => item.tag === pin.tag);
    if (index > 0 && (compared.state === "behind" || latest.commit === pin.commit)) {
      return { ...compared, state: "behind", delta: index };
    }
  }
  return compared;
}

export async function resolveHistoricalRevision(
  source: GitSource,
  beforeIso: string,
  resolved?: SourceRepo | null,
): Promise<{ commit: string | null; digest: string | null; number: number | null; tag: string | null } | null> {
  const repo = resolved === undefined ? await resolveSourceRepository(source) : resolved;
  if (!repo) return null;
  const commit = await resolveHistoricalCommit(repo.gitDir, repo.ref, beforeIso);
  if (!commit) return null;
  if (source.kind === "paths") {
    const [content, latest] = await Promise.all([
      tree(repo, commit, source.paths),
      changes(repo, commit, source.paths, true, 1),
    ]);
    return { commit, digest: content.digest, number: latest.count ?? null, tag: null };
  }
  const historicalRepo: SourceRepo = { ...repo, commit };
  const list = await releases(historicalRepo, source);
  const latest = list[0];
  if (!latest) return { commit, digest: null, number: null, tag: null };
  return { commit: latest.commit, digest: null, number: null, tag: latest.tag };
}

export async function readGitRevision(source: GitSource, pin?: SourcePin): Promise<SourceRevision> {
  const repo = await resolveSourceRepository(source);
  if (!repo) return { state: "not_tracked_here", message: "Not tracked here" };
  return revisionAt(repo, source, pin);
}

export async function revisionAt(repo: SourceRepo, source: GitSource, pin?: SourcePin, known?: KnownReleases): Promise<SourceRevision> {
  const { ref, commit, lastFetchAt } = repo;
  try {
    if (source.kind === "tags") return await tagRevision(repo, source, pin, known);
    const [content, latest] = await Promise.all([
      tree(repo, commit, source.paths),
      changes(repo, commit, source.paths, true, 1),
    ]);
    return await compare(repo, source, {
      state: "current", ref, commit, lastFetchAt, ...content, newestAt: latest.history[0]?.at,
      ...(latest.count === undefined ? { label: commit.slice(0, 7) } : { label: "r" + latest.count, number: latest.count }),
    }, pin);
  } catch {
    // Git failures can contain private paths. Never expose stderr to a client.
    return { state: "unknown", ref, lastFetchAt, message: "Could not read this revision" };
  }
}

/** What a ticket-kind revision reads: a workspace store, or `ticketReader` over a read-only peer database. */
export type TicketRevisionReader = Pick<WorkspaceStore, "stmt" | "externalLinks">;

/** A ticket-kind revision reader over a bare connection, for a producer in another workspace. */
export function ticketReader(db: DatabaseSync): TicketRevisionReader {
  const reader: TicketRevisionReader = {
    stmt: (sql: string) => stmt(db, sql),
    externalLinks: () => new ExternalLinkStore(reader as WorkspaceStore),
  };
  return reader;
}

/**
 * A source's revisions, newest first, as this computer's clone has them: the merged path
 * changes (numbered like `rN`, or by short commit on a shallow clone) or the releases. Cached
 * like every other source read.
 */
export async function sourceHistory(repo: SourceRepo, source: GitSource, limit = 20, known?: KnownReleases): Promise<Array<RevisionEntry & { label: string }>> {
  if (source.kind === "paths") {
    const { count, history } = await changes(repo, repo.commit, source.paths, true, limit);
    return history.map((entry, index) => count === undefined
      ? { ...entry, label: entry.commit.slice(0, 7) }
      : { ...entry, number: count - index, label: "r" + (count - index) });
  }
  const list = (await (known ?? releases(repo, source))).slice(0, limit);
  if (!list.length) return [];
  const raw = await read(repo, ["log", "--no-walk=unsorted", "--format=%H%x00%aI%x00%s", ...list.map(item => item.commit), "--"]);
  const dates = new Map(raw.trimEnd().split("\n").filter(Boolean).map(line => {
    const [commit, at, message] = line.split("\0");
    return [commit!, { at: at!, message }] as const;
  }));
  return list.map(item => ({ commit: item.commit, at: dates.get(item.commit)?.at ?? "", message: dates.get(item.commit)?.message, label: item.tag }));
}

export function ticketRevision(store: TicketRevisionReader, id: string, kind: "manual" | "outcome", pin?: SourcePin): SourceRevision {
  const history: RevisionEntry[] = [];
  if (kind === "manual") {
    const raw = store.stmt("SELECT source FROM issues WHERE id = ?").get(id) as { source: string | null } | undefined;
    const bumps = raw?.source ? decodeSource(raw.source)?.bumps : undefined;
    if (bumps?.length) {
      for (const item of bumps) history.push({ at: item.at, actor: item.actor, message: item.note, number: item.number });
    } else {
      const rows = store.stmt(`SELECT created_at AS at, actor, json_extract(payload, '$.note') AS message
        FROM events WHERE issue_id=? AND kind='source_revised' ORDER BY ${EVENT_ORDER}`).all(id);
      for (const row of rows) history.push({ at: String(row.at), actor: String(row.actor), message: String(row.message) });
    }
  } else {
    const done = store.stmt(`SELECT created_at AS at, actor FROM events WHERE issue_id=? AND
      kind IN ('issue_created', 'status_changed') AND
      CASE kind WHEN 'issue_created' THEN json_extract(payload,'$.status') ELSE json_extract(payload,'$.to') END
        IN (SELECT id FROM workspace_statuses WHERE category='done') AND
      COALESCE(json_extract(payload,'$.from'), '') NOT IN (SELECT id FROM workspace_statuses WHERE category='done')
      ORDER BY ${EVENT_ORDER}`).all(id);
    for (const row of done) history.push({ at: String(row.at), actor: String(row.actor), message: "Done" });
    const first = history[0];
    if (first) {
      for (const pr of store.externalLinks().pullRequests([id]).get(id) ?? []) {
        // A cache refresh time says nothing about when a PR was merged.
        if (pr.state === "merged" && pr.mergedAt && Date.parse(pr.mergedAt) > Date.parse(first.at)) {
          history.push({ at: pr.mergedAt, prNumber: pr.number ?? undefined, commit: pr.mergeCommit, message: pr.key + " merged" });
        }
      }
      history.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    }
  }
  const number = history.length;
  if (!number) return { state: "current", message: "no revision yet", history };
  history.forEach((item, index) => { item.number = index + 1; });
  const delta = number - (pin?.number ?? number);
  return { number, label: "r" + number, history, newestAt: history.at(-1)?.at,
    state: delta > 0 ? "behind" : delta < 0 ? "ahead" : "current", delta };
}

/** Batch version of `ticketRevision` (without a pin): reuses decoded manual bumps and batches event/PR queries. */
export function ticketRevisions(
  store: TicketRevisionReader,
  items: ReadonlyArray<{ id: string; kind: "manual" | "outcome"; source?: ReturnType<typeof decodeSource> }>,
): Map<string, SourceRevision> {
  const result = new Map<string, SourceRevision>();
  if (!items.length) return result;
  const histories = new Map<string, RevisionEntry[]>();
  const manualNeedSource: string[] = [];
  const manualNeedEvents: string[] = [];
  const outcomeIds: string[] = [];

  for (const item of items) {
    if (histories.has(item.id)) continue;
    const history: RevisionEntry[] = [];
    histories.set(item.id, history);
    if (item.kind === "manual") {
      if (item.source === undefined) {
        manualNeedSource.push(item.id);
      } else if (item.source?.bumps?.length) {
        for (const bump of item.source.bumps) {
          history.push({ at: bump.at, actor: bump.actor, message: bump.note, number: bump.number });
        }
      } else {
        manualNeedEvents.push(item.id);
      }
    } else {
      outcomeIds.push(item.id);
    }
  }

  if (manualNeedSource.length) {
    const rows = store.stmt("SELECT id, source FROM issues WHERE id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(manualNeedSource)) as Array<{ id: string; source: string | null }>;
    const byId = new Map(rows.map(r => [r.id, r.source]));
    for (const id of manualNeedSource) {
      const raw = byId.get(id);
      const bumps = raw ? decodeSource(raw)?.bumps : undefined;
      if (bumps?.length) {
        const history = histories.get(id)!;
        for (const bump of bumps) {
          history.push({ at: bump.at, actor: bump.actor, message: bump.note, number: bump.number });
        }
      } else {
        manualNeedEvents.push(id);
      }
    }
  }

  if (manualNeedEvents.length) {
    const rows = store.stmt(`SELECT issue_id, created_at AS at, actor, json_extract(payload, '$.note') AS message
      FROM events WHERE kind='source_revised' AND issue_id IN (SELECT value FROM json_each(?))
      ORDER BY ${EVENT_ORDER}`).all(JSON.stringify(manualNeedEvents)) as Array<{
        issue_id: string; at: string; actor: string; message: string;
      }>;
    for (const row of rows) {
      histories.get(row.issue_id)?.push({ at: String(row.at), actor: String(row.actor), message: String(row.message) });
    }
  }

  if (outcomeIds.length) {
    const done = store.stmt(`SELECT issue_id, created_at AS at, actor FROM events
      WHERE issue_id IN (SELECT value FROM json_each(?)) AND
        kind IN ('issue_created', 'status_changed') AND
        CASE kind WHEN 'issue_created' THEN json_extract(payload,'$.status') ELSE json_extract(payload,'$.to') END
          IN (SELECT id FROM workspace_statuses WHERE category='done') AND
        COALESCE(json_extract(payload,'$.from'), '') NOT IN (SELECT id FROM workspace_statuses WHERE category='done')
      ORDER BY ${EVENT_ORDER}`).all(JSON.stringify(outcomeIds)) as Array<{
        issue_id: string; at: string; actor: string;
      }>;
    for (const row of done) {
      histories.get(row.issue_id)?.push({ at: String(row.at), actor: String(row.actor), message: "Done" });
    }
    const withFirst = outcomeIds.filter(id => (histories.get(id)?.length ?? 0) > 0);
    if (withFirst.length) {
      const prsByIssue = store.externalLinks().pullRequests(withFirst);
      for (const id of withFirst) {
        const history = histories.get(id)!;
        const firstAt = Date.parse(history[0]!.at);
        let added = false;
        for (const pr of prsByIssue.get(id) ?? []) {
          if (pr.state === "merged" && pr.mergedAt && Date.parse(pr.mergedAt) > firstAt) {
            history.push({ at: pr.mergedAt, prNumber: pr.number ?? undefined, commit: pr.mergeCommit, message: pr.key + " merged" });
            added = true;
          }
        }
        if (added) history.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      }
    }
  }

  for (const [id, history] of histories) {
    const number = history.length;
    if (!number) {
      result.set(id, { state: "current", message: "no revision yet", history });
    } else {
      history.forEach((entry, index) => { entry.number = index + 1; });
      result.set(id, { number, label: "r" + number, history, newestAt: history.at(-1)?.at, state: "current", delta: 0 });
    }
  }
  return result;
}

export async function readSourceRevision(store: WorkspaceStore, ref: string, pin?: SourcePin): Promise<SourceRevision> {
  const { id } = store.getIssue(ref);
  const fact = producerFact(store.db, id);
  const source = fact?.source?.definition;
  if (!source || fact?.contested) return { state: "unknown", message: "No unambiguous source" };
  return "repository" in source ? readGitRevision(source, pin) : ticketRevision(store, id, source.kind, pin);
}
