import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../../config/home.js";
import { stmt } from "../db.js";
import { insertEvent } from "../event-log.js";
import { withHub, type PeerReaders } from "../hub-read.js";
import { isCheckoutBacked, readStoredRepositoryId } from "../repo-identity.js";
import { databaseFile } from "../run-attachment.js";
import type { OverlapPolicy } from "../settings-registry.js";
import type { WorkspaceStore } from "../store.js";
import { ticketBranches } from "../ticket-branch.js";
import { normalizePaths } from "../ticket-paths.js";
import { StapleError, type Issue, type PersonDecision } from "../types.js";
import { standingSql } from "../visibility.js";
import { readRegistered } from "../workspace-tickets.js";
import { branchReader, gitDirectory, sameCheckout, type StackParent } from "./overlap-git.js";
import { isPattern, pathsOverlap, worklogPaths } from "./overlap-paths.js";

import { pairKeyOf } from "./overlap-key.js";

export { pairKeyOf, pathsOverlap, worklogPaths };

export interface OverlapOptions extends PeerReaders {
  policy?: OverlapPolicy;
  home?: string;
  hub?: DatabaseSync;
  repoRoot?: string;
  /** Include the evidence needed to explain a warning, without changing pickup. */
  inbox?: boolean;
}

export interface OverlapTicket {
  repositoryId: string;
  workspace: string;
  issueId: string;
  identifier: string;
  title: string;
  checkoutAgent: string | null;
  inReview?: boolean;
  checkoutAt?: string | null;
  branchName?: string;
  unchecked?: boolean;
  head?: string;
  pullRequests?: string[];
}

export interface OverlapFile {
  path: string;
  source: "branch" | "worklog" | "declared";
  branchName?: string;
  at: string | null;
  /** This branch's version is identical to the target or a verified stack parent. */
  inheritedFrom?: string;
  parentHead?: string;
}

export interface UncheckedBranch {
  identifier: string;
  workspace: string;
  branch: string;
  reason: "branch_not_on_this_computer";
}

export interface OverlapPair {
  pairKey: string;
  issue: OverlapTicket;
  other: OverlapTicket;
  files: string[];
  matches: Array<{ issue: OverlapFile; other: OverlapFile }>;
}

export interface OverlapDecision {
  pairKey: string;
  repositoryId: string;
  issueId: string;
  otherRepositoryId: string;
  otherIssueId: string;
  otherIdentifier: string;
  files: string[];
  decision: "defer" | "proceed";
  actor: string;
  at: string;
}

export interface OverlapScan {
  overlaps: OverlapPair[];
  uncheckedBranches: UncheckedBranch[];
  policy: OverlapPolicy;
  decisions: Array<OverlapDecision & { otherWorkspace: string }>;
}

export interface OverlapPrediction extends OverlapScan {
  checked: boolean;
  predictionSkipped: "no_declared_paths_or_branch" | null;
  held: boolean;
}

type Claim = {
  ticket: OverlapTicket;
  files: Map<string, OverlapFile>;
  checkoutAt: string | null;
  hasBranch: boolean;
  isReview?: boolean;
  hasInherited?: boolean;
  unchecked?: UncheckedBranch;
};

interface PatternEntry {
  pat: string;
  firstSeg: string | null;
  prefix: string | null;
  indices: number[];
}

interface ClaimIndex {
  byTicketKey: Map<string, { claim: Claim; index: number }>;
  byExactPath: Map<string, number[]>;
  exactPathsByFirstSeg: Map<string, string[]>;
  allExactPaths: string[];
  byPattern: Map<string, PatternEntry>;
  patternsByFirstSeg: Map<string, PatternEntry[]>;
  wildcardPatterns: PatternEntry[];
  claimPatterns: OverlapFile[][];
  patternMatchesCache: Map<string, number[]>;
  exactToPatternCache: Map<string, number[]>;
}

function firstSegmentOf(path: string): string {
  const slash = path.indexOf("/");
  return slash < 0 ? path : path.slice(0, slash);
}

function patternMeta(pat: string): { firstSeg: string | null; prefix: string | null } {
  const segs = (pat.endsWith("/") ? pat + "**/*" : pat).split("/");
  let k = 0;
  while (k < segs.length && !/[*?]/.test(segs[k]!)) k++;
  if (k === 0) return { firstSeg: null, prefix: null };
  return { firstSeg: segs[0]!, prefix: segs.slice(0, k).join("/") };
}

function matchesLiteralPrefix(prefix: string | null, exactPath: string): boolean {
  if (prefix === null) return true;
  return exactPath === prefix || (exactPath.startsWith(prefix) && exactPath.charCodeAt(prefix.length) === 47);
}

function buildClaimIndex(claims: Claim[]): ClaimIndex {
  const byTicketKey = new Map<string, { claim: Claim; index: number }>();
  const byExactPath = new Map<string, number[]>();
  const exactPathsByFirstSeg = new Map<string, string[]>();
  const allExactPaths: string[] = [];
  const byPattern = new Map<string, PatternEntry>();
  const patternsByFirstSeg = new Map<string, PatternEntry[]>();
  const wildcardPatterns: PatternEntry[] = [];
  const claimPatterns: OverlapFile[][] = new Array(claims.length);

  for (let i = 0; i < claims.length; i++) {
    const claim = claims[i]!;
    byTicketKey.set(`${claim.ticket.repositoryId}\0${claim.ticket.issueId}`, { claim, index: i });
    const pats: OverlapFile[] = [];
    for (const file of claim.files.values()) {
      const p = file.path;
      if (isPattern(p)) {
        pats.push(file);
        let entry = byPattern.get(p);
        if (!entry) {
          const meta = patternMeta(p);
          entry = { pat: p, firstSeg: meta.firstSeg, prefix: meta.prefix, indices: [] };
          byPattern.set(p, entry);
          if (meta.firstSeg === null) {
            wildcardPatterns.push(entry);
          } else {
            let list = patternsByFirstSeg.get(meta.firstSeg);
            if (!list) { list = []; patternsByFirstSeg.set(meta.firstSeg, list); }
            list.push(entry);
          }
        }
        entry.indices.push(i);
      } else {
        let list = byExactPath.get(p);
        if (!list) {
          list = [];
          byExactPath.set(p, list);
          allExactPaths.push(p);
          const seg = firstSegmentOf(p);
          let segList = exactPathsByFirstSeg.get(seg);
          if (!segList) { segList = []; exactPathsByFirstSeg.set(seg, segList); }
          segList.push(p);
        }
        list.push(i);
      }
    }
    claimPatterns[i] = pats;
  }

  return {
    byTicketKey, byExactPath, exactPathsByFirstSeg, allExactPaths,
    byPattern, patternsByFirstSeg, wildcardPatterns, claimPatterns,
    patternMatchesCache: new Map(), exactToPatternCache: new Map(),
  };
}

function livePatternMatchesForExact(index: ClaimIndex, exactPath: string): number[] {
  const cached = index.exactToPatternCache.get(exactPath);
  if (cached) return cached;
  const segList = index.patternsByFirstSeg.get(firstSegmentOf(exactPath));
  if (!segList?.length && !index.wildcardPatterns.length) {
    index.exactToPatternCache.set(exactPath, EMPTY_INDICES);
    return EMPTY_INDICES;
  }
  const found = new Set<number>();
  const scan = (entries: PatternEntry[] | undefined) => {
    if (!entries) return;
    for (const entry of entries) {
      if (!matchesLiteralPrefix(entry.prefix, exactPath)) continue;
      if (!pathsOverlap(entry.pat, exactPath)) continue;
      for (const j of entry.indices) found.add(j);
    }
  };
  scan(segList);
  scan(index.wildcardPatterns);
  const result = found.size ? [...found].sort((x, y) => x - y) : EMPTY_INDICES;
  index.exactToPatternCache.set(exactPath, result);
  return result;
}

function liveMatchesForPattern(index: ClaimIndex, pat: string): number[] {
  const cached = index.patternMatchesCache.get(pat);
  if (cached) return cached;
  const { firstSeg, prefix } = patternMeta(pat);
  const found = new Set<number>();
  const exactPool = firstSeg === null ? index.allExactPaths : (index.exactPathsByFirstSeg.get(firstSeg) ?? EMPTY_STRINGS);
  for (const exactPath of exactPool) {
    if (!matchesLiteralPrefix(prefix, exactPath)) continue;
    if (!pathsOverlap(pat, exactPath)) continue;
    for (const j of index.byExactPath.get(exactPath)!) found.add(j);
  }
  for (const entry of index.byPattern.values()) {
    if (!pathsOverlap(pat, entry.pat)) continue;
    for (const j of entry.indices) found.add(j);
  }
  const result = found.size ? [...found].sort((x, y) => x - y) : EMPTY_INDICES;
  index.patternMatchesCache.set(pat, result);
  return result;
}

const EMPTY_INDICES: number[] = [];
const EMPTY_STRINGS: string[] = [];

function candidateIndicesFor(index: ClaimIndex, a: Claim, minJ: number): number[] {
  if (!a.files.size) return EMPTY_INDICES;
  const found = new Set<number>();
  for (const file of a.files.values()) {
    const p = file.path;
    if (isPattern(p)) {
      for (const j of liveMatchesForPattern(index, p)) if (j >= minJ) found.add(j);
    } else {
      const exact = index.byExactPath.get(p);
      if (exact) for (const j of exact) if (j >= minJ) found.add(j);
      for (const j of livePatternMatchesForExact(index, p)) if (j >= minJ) found.add(j);
    }
  }
  return found.size ? [...found].sort((x, y) => x - y) : EMPTY_INDICES;
}

function repositoryOf(store: WorkspaceStore) {
  // Unbound scratch workspaces still have a local identity. Never join them by slug.
  return store.inScope("overlap.repositoryId", () => readStoredRepositoryId(store.db) ?? "local:" + store.slug);
}

function compare(a: Claim, b: Claim, bPatterns?: OverlapFile[]): OverlapPair | null {
  const files = new Set<string>();
  const matches: OverlapPair["matches"] = [];
  const patterns = bPatterns ?? [...b.files.values()].filter(file => isPattern(file.path));
  for (const issue of a.files.values()) {
    // Compare concrete branch diffs by lookup, even when both branches touch thousands of files.
    const exact = b.files.get(issue.path);
    const candidates = isPattern(issue.path) ? b.files.values() : exact ? [exact, ...patterns] : patterns;
    for (const other of candidates) {
      if (!pathsOverlap(issue.path, other.path)) continue;
      matches.push({ issue, other });
      if (!isPattern(issue.path)) files.add(issue.path);
      else if (!isPattern(other.path)) files.add(other.path);
      else { files.add(issue.path); files.add(other.path); }
    }
  }
  if (!files.size) return null;
  const sorted = [...files].sort();
  const pairKey = pairKeyOf(a.ticket.repositoryId, a.ticket.issueId, b.ticket.repositoryId, b.ticket.issueId, sorted);
  return { pairKey, issue: a.ticket, other: b.ticket, files: sorted, matches };
}

type ClaimRow = {
  id: string; identifier: string; title: string; category: string; checkout_agent: string | null; checkout_at: string | null;
  paths: string | null; body: string | null; worklog_at: string | null;
};

/** Only locally cached PRs carry head information. Read the current links once
 * per workspace. A stack parent also needs matching local tips and ancestry. */
function inboxPullRequests(db: DatabaseSync, ids: string[]) {
  type Link = Pick<StackParent, "head" | "branch"> & {
    issue_id: string; key: string; parentBranch: string | null; parentHead: string | null;
  };
  const rows = stmt(db, `SELECT l.issue_id, r.display_key AS key,
      json_extract(c.status_json, '$.pullRequest.headBranch') AS branch,
      json_extract(c.status_json, '$.pullRequest.headSha') AS head,
      json_extract(p.status_json, '$.pullRequest.headBranch') AS parentBranch,
      json_extract(p.status_json, '$.pullRequest.headSha') AS parentHead
    FROM external_links l
    JOIN external_resources r ON r.id=l.resource_id AND r.kind='pull_request'
    JOIN external_private_cache c ON c.resource_id=r.id AND (r.fetched_at IS NULL OR c.fetched_at>=r.fetched_at)
    LEFT JOIN external_resources parent ON parent.id=l.parent_resource_id
    LEFT JOIN external_private_cache p ON p.resource_id=parent.id
      AND (parent.fetched_at IS NULL OR p.fetched_at>=parent.fetched_at)
      AND json_extract(p.status_json, '$.id') IN ('open','draft')
    WHERE l.issue_id IN (SELECT value FROM json_each(?))
      AND json_extract(c.status_json, '$.id') IN ('open','draft')
    ORDER BY l.issue_id, r.display_key`).all(JSON.stringify(ids)) as unknown as Link[];
  const links = new Map<string, Link[]>();
  for (const row of rows) {
    const tickets = links.get(row.issue_id) ?? [];
    tickets.push(row);
    links.set(row.issue_id, tickets);
  }
  return links;
}

function claimsIn(db: DatabaseSync, workspace: string, repositoryId: string, dir: string | null,
  includeReview: boolean, unchecked: UncheckedBranch[], inbox = false, candidates?: readonly Issue[]): Claim[] {
  if (candidates && candidates.length === 0) return [];
  const candidateById = candidates ? new Map(candidates.map(issue => [issue.id, issue])) : null;
  const rows = candidateById
    ? stmt(db, `SELECT i.id, i.identifier, i.title, i.checkout_agent, i.checkout_at, i.paths,
        s.category, r.body, r.created_at AS worklog_at
      FROM issues i JOIN workspace_statuses s ON s.id=i.status
      LEFT JOIN documents d ON d.issue_id=i.id AND d.key='worklog'
      LEFT JOIN document_revisions r ON r.issue_id=i.id AND r.key=d.key AND r.revision=d.current_revision AND ${standingSql(db)}
      WHERE i.id IN (SELECT value FROM json_each(?))
      ORDER BY i.rowid`).all(JSON.stringify([...candidateById.keys()])) as ClaimRow[]
    : stmt(db, `SELECT i.id, i.identifier, i.title, i.checkout_agent, i.checkout_at, i.paths,
        s.category, r.body, r.created_at AS worklog_at
      FROM issues i JOIN workspace_statuses s ON s.id=i.status
      LEFT JOIN documents d ON d.issue_id=i.id AND d.key='worklog'
      LEFT JOIN document_revisions r ON r.issue_id=i.id AND r.key=d.key AND r.revision=d.current_revision AND ${standingSql(db)}
      WHERE s.category='active' OR (s.category='review' AND ?)
        OR (i.checkout_agent IS NOT NULL AND s.category NOT IN ('done','cancelled','review'))
      ORDER BY i.rowid`).all(Number(includeReview)) as ClaimRow[];
  const branches = ticketBranches({ db }, rows.map(row => row.id));
  const links = inbox && branches.size ? inboxPullRequests(db, [...branches.keys()]) : null;
  let read: ReturnType<typeof branchReader> | undefined;
  const claims: Claim[] = [];
  for (const row of rows) {
    const candidate = candidateById?.get(row.id);
    const branch = branches.get(row.id);
    const review = row.category === "review" && candidate?.id !== row.id;
    if (review && !branch) continue;
    const files = new Map<string, OverlapFile>();
    // A declaration or worklog is independent evidence, even for a file inherited from a stack.
    const add = (file: OverlapFile) => {
      if (!files.has(file.path) || files.get(file.path)?.inheritedFrom) files.set(file.path, file);
    };
    let unavailable = false;
    let head: string | undefined;
    let pullRequests: string[] | undefined;
    let uncheckedEntry: UncheckedBranch | undefined;
    if (branch) {
      read ??= branchReader(dir);
      const matches = links?.get(row.id)?.filter(link => link.branch === branch.name);
      const only = matches?.length === 1 ? matches[0] : undefined;
      const parent = only?.parentHead && only.parentBranch
        ? { ...only, parentHead: only.parentHead, parentBranch: only.parentBranch } : undefined;
      const diff = read(branch, review, inbox ? { parent } : undefined);
      head = diff?.head;
      if (head) pullRequests = matches?.filter(link => link.head === head).map(link => link.key);
      if (diff?.merged) continue;
      if (!diff) {
        uncheckedEntry = { identifier: row.identifier, workspace, branch: branch.name, reason: "branch_not_on_this_computer" };
        unchecked.push(uncheckedEntry);
      }
      unavailable = !diff;
      for (const path of diff?.paths ?? []) {
        const inheritedFrom = diff?.inherited?.get(path);
        add({ path, source: "branch", branchName: branch.name, at: branch.setAt,
          ...(inheritedFrom ? { inheritedFrom } : {}),
          ...(parent && inheritedFrom === parent.parentBranch ? { parentHead: parent.parentHead } : {}) });
      }
    }
    if (row.body) for (const path of worklogPaths(row.body)) add({ path, source: "worklog", at: row.worklog_at });
    const declared: string[] | undefined = candidate ? candidate.paths : row.paths ? JSON.parse(row.paths) : undefined;
    for (const path of declared ?? []) add({ path, source: "declared", at: null });
    const ticket = { workspace, repositoryId, issueId: row.id, identifier: row.identifier, title: row.title, checkoutAgent: row.checkout_agent,
      ...(inbox ? { checkoutAt: row.checkout_at, inReview: review, branchName: branch?.name, unchecked: unavailable, head, pullRequests } : {}) };
    let hasInherited = false;
    if (inbox) {
      for (const file of files.values()) {
        if (file.inheritedFrom) { hasInherited = true; break; }
      }
    }
    claims.push({ ticket, files, checkoutAt: row.checkout_at, hasBranch: !!branch,
      ...(review ? { isReview: true } : {}),
      ...(hasInherited ? { hasInherited: true } : {}),
      ...(uncheckedEntry ? { unchecked: uncheckedEntry } : {}) });
  }
  return claims;
}

function decisionsIn(db: DatabaseSync, repositoryId: string): OverlapDecision[] {
  const rows = stmt(db, `SELECT pair_key AS pairKey, issue_id AS issueId, other_repository_id AS otherRepositoryId,
    other_issue_id AS otherIssueId, other_identifier AS otherIdentifier, files_json, decision, actor, at
    FROM overlap_decisions WHERE cleared_at IS NULL ORDER BY at DESC`).all() as Array<Omit<OverlapDecision, "files" | "repositoryId"> & { files_json: string }>;
  return rows.map(({ files_json, ...row }) => ({ ...row, repositoryId, files: JSON.parse(files_json) }));
}

function directory(path: string, home: string) {
  return path && isCheckoutBacked(path, home) ? gitDirectory(dirname(path)) : null;
}

function context(store: WorkspaceStore, options: OverlapOptions, mode: "observe" | "predict" = "observe") {
  return store.inScope(JSON.stringify(["overlap.ctx", options.policy ?? null, options.home ?? null, options.repoRoot ?? null, mode]), () => {
    const policy = options.policy ?? store.getSetting("queue.overlapPolicy") as OverlapPolicy;
    const home = options.home ?? stapleHome();
    const repositoryId = readStoredRepositoryId(store.db) ?? "local:" + store.slug;
    const path = databaseFile(store.db) ?? "";
    const dir = options.repoRoot ? gitDirectory(options.repoRoot) : directory(path, home);
    // In review, an unmerged branch remains visible but cannot hold a new pickup.
    const includeReview = mode === "observe" || policy === "warn";
    return { policy, home, repositoryId, path, dir, includeReview };
  });
}

type LiveClaims = ReturnType<typeof readClaims>;

function projectLive(base: LiveClaims, dropReview: boolean, stripInbox: boolean): LiveClaims {
  if (!dropReview && !stripInbox) return base;
  const filtered = dropReview ? base.claims.filter(c => !c.isReview) : base.claims;
  const claims = stripInbox
    ? filtered.map(c => ({
        ...c,
        ticket: {
          workspace: c.ticket.workspace,
          repositoryId: c.ticket.repositoryId,
          issueId: c.ticket.issueId,
          identifier: c.ticket.identifier,
          title: c.ticket.title,
          checkoutAgent: c.ticket.checkoutAgent,
        },
      }))
    : filtered;
  const index = buildClaimIndex(claims);
  const decisions = dropReview
    ? base.decisions.filter(d => index.byTicketKey.has(`${d.otherRepositoryId}\0${d.otherIssueId}`))
    : base.decisions;
  return { ...base, claims, index, decisions };
}

// A queue read can predict many candidates. Share only the live side within
// that read, never a candidate or a result across different borrowed hubs.
function liveClaims(store: WorkspaceStore, options: OverlapOptions, ctx = context(store, options)): LiveClaims {
  const read = () => readClaims(store, options, ctx);
  if (options.hub || options.borrowedHub || options.openByPath) return read();
  const cache = store.inScope("overlap.liveCache", () => new Map<string, LiveClaims>());
  const wantInbox = !!options.inbox;
  const cacheKey = (includeReview: boolean, inbox: boolean) =>
    JSON.stringify([ctx.policy, includeReview, ctx.dir, ctx.home, inbox]);
  const key = cacheKey(ctx.includeReview, wantInbox);
  const hit = cache.get(key);
  if (hit) return hit;

  let value: LiveClaims | undefined;
  // Reuse a superset scan already materialized in this readScope when lossless:
  // - includeReview=true with no review claims is identical to includeReview=false
  // - inbox=true with no inherited stack files projects identically to inbox=false
  if (!ctx.includeReview) {
    const superset = cache.get(cacheKey(true, wantInbox));
    if (superset) {
      value = superset.hasReviewClaims ? projectLive(superset, true, false) : superset;
    }
  }
  if (!value && !wantInbox) {
    for (const rev of [ctx.includeReview, true]) {
      const inboxBase = cache.get(cacheKey(rev, true));
      if (inboxBase && !inboxBase.hasInherited) {
        const dropReview = rev && !ctx.includeReview && inboxBase.hasReviewClaims;
        value = projectLive(inboxBase, dropReview, true);
        break;
      }
    }
  }
  value ??= read();
  cache.set(key, value);
  return value;
}

/** Read each registered database through the hub's identity checks. Keep no foreign handles. */
function readClaims(store: WorkspaceStore, options: OverlapOptions, ctx: ReturnType<typeof context>) {
  const { policy, home, repositoryId, path, dir, includeReview } = ctx;
  const uncheckedBranches: UncheckedBranch[] = [];
  const claims = claimsIn(store.db, store.slug, repositoryId, dir, includeReview, uncheckedBranches, options.inbox);
  const seenKeys = new Set(claims.map(c => `${c.ticket.repositoryId}\0${c.ticket.issueId}`));
  const records = decisionsIn(store.db, repositoryId);
  function collect(hub: DatabaseSync) {
    const peers = stmt(hub, `SELECT prefix, path, repository_id FROM workspaces WHERE path <> ? AND repository_id IS NOT NULL
      ${dir ? "" : "AND repository_id = ?"} ORDER BY slug`).all(path, ...(dir ? [] : [repositoryId]));
    for (const peer of peers) {
      try {
        const otherDir = directory(String(peer.path), home);
        if (peer.repository_id !== repositoryId && !sameCheckout(dir, otherDir)) continue;
        readRegistered(hub, "prefix", String(peer.prefix), (db, row) => {
          const other = claimsIn(db, row.slug, row.repositoryId, otherDir, includeReview, uncheckedBranches, options.inbox);
          for (const c of other) {
            const key = `${row.repositoryId}\0${c.ticket.issueId}`;
            if (!seenKeys.has(key)) { seenKeys.add(key); claims.push(c); }
          }
          records.push(...decisionsIn(db, row.repositoryId));
        }, options);
      } catch { /* An unreadable registration cannot hide other live claims. */ }
    }
  }
  if (options.hub) collect(options.hub);
  else if (dir || path) withHub(home, undefined, collect, options.borrowedHub);
  const index = buildClaimIndex(claims);
  const decisions = records.flatMap(d => {
    const other = index.byTicketKey.get(`${d.otherRepositoryId}\0${d.otherIssueId}`)?.claim;
    // A later checkout begins a new claim. An old Defer must not spring back to life.
    if (!other || (d.decision === "defer" && other.checkoutAt && other.checkoutAt > d.at)) return [];
    return [{ ...d, otherWorkspace: other.ticket.workspace }];
  });
  const proceeded = new Set(records.filter(d => d.decision === "proceed").map(d => d.pairKey));
  const hasReviewClaims = claims.some(c => c.isReview);
  const hasInherited = claims.some(c => c.hasInherited);
  return { claims, index, policy, uncheckedBranches, decisions, proceeded, hasReviewClaims, hasInherited };
}

function compareClaims(live: ReturnType<typeof liveClaims>, target?: Claim, firstOnly = false): OverlapScan {
  const { claims, index, policy, decisions, uncheckedBranches, proceeded } = live;
  const overlaps: OverlapPair[] = [];
  if (target) {
    if (target.files.size) {
      for (const j of candidateIndicesFor(index, target, 0)) {
        const b = claims[j]!;
        if (target.ticket.issueId === b.ticket.issueId && target.ticket.repositoryId === b.ticket.repositoryId) continue;
        const pair = compare(target, b, index.claimPatterns[j]);
        if (pair && !proceeded.has(pair.pairKey)) {
          overlaps.push(pair);
          if (firstOnly) break;
        }
      }
    }
  } else {
    for (let i = 0; i < claims.length; i++) {
      const a = claims[i]!;
      if (!a.files.size) continue;
      for (const j of candidateIndicesFor(index, a, i + 1)) {
        const b = claims[j]!;
        if (a.ticket.issueId === b.ticket.issueId && a.ticket.repositoryId === b.ticket.repositoryId) continue;
        const pair = compare(a, b, index.claimPatterns[j]);
        if (pair && !proceeded.has(pair.pairKey)) overlaps.push(pair);
      }
    }
  }
  return { policy, overlaps, uncheckedBranches, decisions };
}

export function predictOverlaps(store: WorkspaceStore, issues: readonly Issue[], options: OverlapOptions = {}): Map<string, OverlapPrediction> {
  const predictions = new Map<string, OverlapPrediction>();
  if (!issues.length) return predictions;
  const ctx = context(store, options, "predict");
  const allUnchecked: UncheckedBranch[] = [];
  const built = claimsIn(store.db, store.slug, ctx.repositoryId, ctx.dir, ctx.includeReview, allUnchecked, options.inbox, issues);
  const byId = new Map(built.map(claim => [claim.ticket.issueId, claim]));
  let live: ReturnType<typeof liveClaims> | undefined;
  for (const issue of issues) {
    const candidate = byId.get(issue.id);
    if (!candidate || (!candidate.files.size && !candidate.hasBranch)) {
      predictions.set(issue.id, { policy: ctx.policy, checked: false, predictionSkipped: "no_declared_paths_or_branch",
        overlaps: [], uncheckedBranches: [], decisions: [], held: false });
      continue;
    }
    live ??= liveClaims(store, options, ctx);
    const result = compareClaims(live, candidate);
    if (candidate.unchecked && !live.index.byTicketKey.has(`${ctx.repositoryId}\0${issue.id}`)) {
      result.uncheckedBranches = [...result.uncheckedBranches, candidate.unchecked];
    }
    predictions.set(issue.id, { ...result, checked: true, predictionSkipped: null,
      held: result.policy === "hold" && result.overlaps.length > 0 });
  }
  return predictions;
}

export function predictOverlap(store: WorkspaceStore, issue: Issue, options: OverlapOptions = {}): OverlapPrediction {
  return predictOverlaps(store, [issue], options).get(issue.id)!;
}

export function detectObservedOverlaps(store: WorkspaceStore, issue: Issue, options: OverlapOptions = {}): OverlapScan {
  const ctx = context(store, options);
  const live = liveClaims(store, options, ctx);
  const target = live.index.byTicketKey.get(`${ctx.repositoryId}\0${issue.id}`)?.claim;
  return target ? compareClaims(live, target) : { policy: ctx.policy, overlaps: [], decisions: [], uncheckedBranches: [] };
}

/** First non-proceeded observed overlap for each active issue, sharing one `context()` and `liveClaims()` read. */
export function firstObservedOverlaps(store: WorkspaceStore, issueIds: readonly string[], options: OverlapOptions = {}): Map<string, OverlapPair> {
  const first = new Map<string, OverlapPair>();
  if (!issueIds.length) return first;
  const ctx = context(store, options);
  const live = liveClaims(store, options, ctx);
  for (const issueId of issueIds) {
    const target = live.index.byTicketKey.get(`${ctx.repositoryId}\0${issueId}`)?.claim;
    if (!target) continue;
    const pair = compareClaims(live, target, true).overlaps[0];
    if (pair) first.set(issueId, pair);
  }
  return first;
}

export function activeDeferrals(store: WorkspaceStore, options: OverlapOptions = {}): Map<string, OverlapDecision & { otherWorkspace: string }> {
  const ctx = context(store, options);
  const live = liveClaims(store, options, ctx);
  const result = new Map<string, OverlapDecision & { otherWorkspace: string }>();
  for (const d of live.decisions) {
    if (d.decision === "defer" && d.repositoryId === ctx.repositoryId && !result.has(d.issueId)) {
      result.set(d.issueId, d);
    }
  }
  return result;
}

export function listWorkspaceOverlaps(store: WorkspaceStore, options: OverlapOptions = {}): OverlapScan {
  return compareClaims(liveClaims(store, options));
}

export interface InboxOverlap {
  pair: OverlapPair;
  policy: OverlapPolicy;
  state: "warning" | "held" | "deferred";
  inherited: boolean;
  version: string;
  deferredIdentifier?: string;
}

/** An open parent still contributes its changes against a third branch. Only
 * the comparison with the parent itself duplicates that work. */
function inheritedMatch(file: OverlapFile, peer: OverlapTicket): boolean {
  return file.inheritedFrom === "default branch" ||
    (!!file.parentHead && file.parentHead === peer.head && file.inheritedFrom === peer.branchName);
}

/** Observed overlaps are advisory, even under hold. Only the queue knows whether
 * a planned candidate really is being held, as opposed to waiting on another gate. */
export function inboxOverlaps(store: WorkspaceStore, options: OverlapOptions = {}): InboxOverlap[] {
  return store.readScope(() => {
    const evidence = { ...options, inbox: true };
    const { policy, decisions, overlaps } = listWorkspaceOverlaps(store, evidence);
    const deferred = new Map(decisions.filter(d => d.decision === "defer").map(d => [d.pairKey, d]));
    const rows = new Map<string, InboxOverlap>();
    function add(pair: OverlapPair, held: boolean) {
      const { issue, other, pairKey } = pair;
      if (issue.workspace !== store.slug && other.workspace !== store.slug) return;
      const decision = deferred.get(pairKey);
      const state = decision ? "deferred" : held ? "held" : "warning";
      const inherited = pair.matches.every(m => inheritedMatch(m.issue, other) || inheritedMatch(m.other, issue));
      const deferredIdentifier = decision ? (issue.issueId === decision.issueId && issue.repositoryId === decision.repositoryId ? issue : other).identifier : undefined;
      // Both workspaces must see the same revision regardless of which end was read first.
      const claims = [issue, other].map(t => [t.repositoryId, t.issueId, t.checkoutAt, t.checkoutAgent, t.branchName, t.unchecked, t.head]).sort();
      const version = createHash("sha256").update(JSON.stringify([pairKey, claims, state, decision?.at, deferredIdentifier, inherited])).digest("hex");
      rows.set(pairKey, { pair, state, policy, inherited, deferredIdentifier, version });
    }
    for (const pair of overlaps) add(pair, false);
    if (policy === "hold" || deferred.size) {
      const candidates = store.queue().effectiveQueue().rows.filter(row => !row.foreign && !row.unqueued
        && row.eligibility === "blocked" && (row.detail?.coordination?.overlap?.held || row.detail?.coordination?.deferred));
      if (candidates.length) {
        const issues = store.issuesById(candidates.map(row => row.issueId));
        const candidateIssues = candidates.map(row => issues.get(row.issueId)).filter((issue): issue is Issue => !!issue);
        const predictions = predictOverlaps(store, candidateIssues, evidence);
        for (const row of candidates) {
          const prediction = predictions.get(row.issueId);
          if (!prediction) continue;
          const held = !!row.detail?.coordination?.overlap?.held && prediction.held;
          for (const pair of prediction.overlaps) {
            if (held || deferred.has(pair.pairKey)) add(pair, held);
          }
        }
      }
    }
    return [...rows.values()];
  });
}

type PersonAction = { actor: string; person?: PersonDecision | null };
export type OverlapDecisionInput = Omit<OverlapDecision, "repositoryId" | "pairKey" | "at"> & PersonAction;

/** An explicit web decision names the exact current pair. A stale sheet must never
 * authorize a different checkout, changed paths, or a handoff the person did not see. */
export function validateWebOverlap(store: WorkspaceStore, input: OverlapDecisionInput, version: unknown) {
  const files = normalizePaths(input.files);
  if (!files) throw new StapleError("validation", "An overlap needs its current shared files.");
  const key = pairKeyOf(repositoryOf(store), input.issueId, input.otherRepositoryId, input.otherIssueId, files);
  const matches = ({ pairKey, issue, other }: OverlapPair) => {
    const [own, peer] = issue.issueId === input.issueId && issue.workspace === store.slug ? [issue, other] : [other, issue];
    return key === pairKey && own.workspace === store.slug && own.issueId === input.issueId && peer.identifier === input.otherIdentifier;
  };
  if (version !== undefined) {
    const current = inboxOverlaps(store).find(row => matches(row.pair));
    if (current && current.version === version) {
      const { issue, other } = current.pair;
      const own = issue.issueId === input.issueId && issue.workspace === store.slug ? issue : other;
      if (current.state === "held" && own === issue) return;
      if (current.state === "deferred" && own.identifier === current.deferredIdentifier && input.decision === "proceed") return;
      if (current.state === "warning" && !current.inherited
        && (input.decision === "proceed" || (issue.checkoutAgent && other.checkoutAgent))) return;
    }
  } else {
    // Queue can defer a predicted match under either policy. Autopilot can
    // allow a held candidate in a milestone outside the queue to proceed.
    const issue = store.getIssue(input.issueId);
    if (detectObservedOverlaps(store, issue).overlaps.some(matches)) return;
    if (!issue.checkoutAgent && store.checkoutExpectedStatuses().includes(issue.status)) {
      const prediction = predictOverlap(store, issue);
      if ((input.decision === "defer" || prediction.held) && prediction.overlaps.some(matches)) return;
    }
  }
  throw new StapleError("conflict", "This overlap has changed. Refresh and review the two tickets again.");
}

function requirePerson(input: PersonAction) {
  if (!input.person?.via?.trim() || !input.actor?.trim()) throw new StapleError("validation", "Only a person can decide an overlap.");
  return input.person.via;
}

export function recordOverlapDecision(store: WorkspaceStore, input: OverlapDecisionInput): OverlapDecision {
  const via = requirePerson(input);
  const files = normalizePaths(input.files)?.sort();
  if (!files || !input.otherRepositoryId || !input.otherIssueId || !input.otherIdentifier || !["proceed", "defer"].includes(input.decision)) {
    throw new StapleError("validation", "An overlap decision needs two tickets, their shared files and defer or proceed.");
  }
  return store.journaled(() => {
    const repositoryId = repositoryOf(store);
    const issueId = store.liveTarget(input.issueId).id;
    const { otherRepositoryId, otherIssueId, otherIdentifier, decision, actor } = input;
    if (repositoryId === otherRepositoryId && issueId === otherIssueId) throw new StapleError("validation", "An overlap needs two distinct tickets.");
    if (repositoryId === otherRepositoryId) store.liveTarget(otherIssueId);
    const pairKey = pairKeyOf(repositoryId, issueId, otherRepositoryId, otherIssueId, files);
    const at = store.journal.mutationAt();
    store.db.prepare(`INSERT INTO overlap_decisions
      (pair_key, issue_id, other_repository_id, other_issue_id, other_identifier, files_json, decision, actor, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(pair_key) DO UPDATE SET issue_id=excluded.issue_id, other_repository_id=excluded.other_repository_id,
        other_issue_id=excluded.other_issue_id, other_identifier=excluded.other_identifier, files_json=excluded.files_json,
        decision=excluded.decision, actor=excluded.actor, at=excluded.at, cleared_at=NULL`)
      .run(pairKey, issueId, otherRepositoryId, otherIssueId, otherIdentifier, JSON.stringify(files), decision, actor, at);
    const result = { pairKey, repositoryId, issueId, otherRepositoryId, otherIssueId, otherIdentifier, files, decision, actor, at };
    insertEvent(store.db, { kind: decision === "defer" ? "overlap_deferred" : "overlap_proceeded", issueId, actor,
      payload: { ...result, via } });
    return result;
  });
}

export function clearOverlapDecision(store: WorkspaceStore, input: PersonAction & { pairKey: string }): boolean {
  const via = requirePerson(input);
  return store.journaled(() => {
    const row = store.db.prepare("UPDATE overlap_decisions SET cleared_at=? WHERE pair_key=? AND cleared_at IS NULL RETURNING issue_id")
      .get(store.journal.mutationAt(), input.pairKey);
    if (!row) return false;
    insertEvent(store.db, { kind: "overlap_decision_cleared", issueId: String(row.issue_id), actor: input.actor,
      payload: { pairKey: input.pairKey, via } });
    return true;
  });
}

type DeferralOptions = OverlapOptions & { observed?: OverlapScan };

export function activeDeferralFor(store: WorkspaceStore, issueId: string, options: DeferralOptions = {}) {
  if (!store.stmt("SELECT 1 FROM overlap_decisions WHERE issue_id=? AND decision='defer' AND cleared_at IS NULL").get(issueId)) return null;
  const decisions = options.observed?.decisions ?? liveClaims(store, options).decisions;
  const repositoryId = repositoryOf(store);
  return decisions.find(d => d.decision === "defer" && d.repositoryId === repositoryId && d.issueId === issueId) ?? null;
}

export function releaseRequestedFor(store: WorkspaceStore, issueId: string, options: DeferralOptions = {}) {
  if (!store.getIssue(issueId).checkoutAgent) return null;
  const held = activeDeferralFor(store, issueId, options);
  if (!held) return null;
  const { otherIdentifier, otherWorkspace, files, actor: by, at } = held;
  return { otherIdentifier, otherWorkspace, files, by, at,
    message: `Overlap with ${otherIdentifier} in ${otherWorkspace}. ${by} asks you to release this ticket at the next handoff.` };
}

export interface OverlapFeedback {
  overlapWarnings: OverlapPair[];
  releaseRequested: ReturnType<typeof releaseRequestedFor>;
}

/** Advisory only. Call after the write transaction so a missing repo or failed scan cannot roll it back. */
export function overlapFeedback(store: WorkspaceStore, ref: string): Partial<OverlapFeedback> {
  try {
    const issue = store.getIssue(ref);
    const observed = detectObservedOverlaps(store, issue);
    const releaseRequested = releaseRequestedFor(store, issue.id, { observed });
    if (!observed.overlaps.length && !releaseRequested) return {};
    return { overlapWarnings: observed.overlaps, releaseRequested };
  } catch {
    return {};
  }
}
