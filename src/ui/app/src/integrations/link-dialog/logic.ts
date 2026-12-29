/**
 * The link dialog's decisions, without a DOM: what the field sends, how answers merge and
 * group, what a row's tag says, how the scope and a failed source read, and where the
 * selection goes. The component only wires these to state and requests.
 */
import { canonicalAzureDevOpsUrl, isServices, servesUrl } from "../../../../../core/integrations/azure-devops-url";
import type { Issue } from "@/lib/types";
import type { ConnectionHealthSnapshot } from "../../../../../core/integrations/contracts";
import { connectionStatus, type ConnectionView } from "../connection-status";
import { containerLabel, linkTone, providerName, savedAge, stateLabel, toneRank, type LinkTone } from "../link-state";
import { resourceKey, uniqueHits, type MappingTarget, type MixedResults, type SearchFailure, type SearchHit, type SearchScope, type SourceItem } from "../model";
import type { KindFilter } from "./last-kind";

export type ItemKind = "issue" | "pull_request";

/** A pasted https link is resolved; anything else, empty text included, is a search. */
export function queryKind(text: string): "preview" | "search" {
  return /^https:\/\//i.test(text.trim()) ? "preview" : "search";
}

/** The `mapping {allWorkspaces:true}` answer. */
export interface MappingAnswer {
  workspaces: Array<{ workspace: string; targets: MappingTarget[] }>;
  targets: MappingTarget[];
}

/** The scope a search will use, from the mapping alone: the label before the first answer arrives. */
export function scopeFromMapping(mapping: MappingAnswer, ws: string, allWorkspaces: boolean): SearchScope {
  const own = !allWorkspaces && ws ? mapping.workspaces.find((w) => w.workspace === ws)?.targets ?? [] : [];
  if (own.length) return { mode: "workspace", workspaces: [ws], targets: own };
  if (!mapping.targets.length) return { mode: "none", workspaces: [], targets: [] };
  return {
    mode: allWorkspaces || !ws ? "all" : "configured",
    workspaces: mapping.workspaces.filter((w) => w.targets.length).map((w) => w.workspace),
    targets: mapping.targets,
  };
}

/** The kinds to ask for. Linear has no pull requests, so a Linear source drops that request. */
export function searchKinds(filter: KindFilter, containerKey: string | null, targets: readonly MappingTarget[]): ItemKind[] {
  const kinds: ItemKind[] = filter === "all" ? ["issue", "pull_request"] : [filter];
  const narrowed = containerKey ? targets.find((t) => t.key === containerKey) : undefined;
  return narrowed && narrowed.providerId !== "github" ? kinds.filter((k) => k === "issue") : kinds;
}

/** Numbers requests so an answer for an older input can be dropped. */
export function createLatest() {
  let current = 0;
  return { next: () => ++current, isLatest: (n: number) => n === current };
}

export interface ResultGroup {
  key: string;
  label: string;
  providerId: string;
  hits: SearchHit[];
}

/**
 * A saved issue or PR can still say open long after it closed. When browsing, use saved
 * rows only for sources that could not answer, even if a live page is empty.
 * Explicit searches still look through the full saved history.
 */
export function defaultResults(answer: MixedResults): MixedResults {
  if (answer.execution === "cached_only") return answer;
  const failed = new Set(answer.failures.flatMap((failure) => failure.targetKeys));
  const fallback = answer.scope.targets.filter((target) => failed.has(target.key));
  const cached = answer.cached.filter(({ item }) => fallback.some((target) => matchesTarget(target, item)));
  return { ...answer, cached };
}

function matchesTarget(target: MappingTarget, item: SourceItem): boolean {
  const { providerId, host, scopeId } = item.ref;
  return target.providerId === providerId && target.host === host && target.scopeId === scopeId && holds(target, item);
}

/**
 * One list from every answer (both kinds, every page): a saved copy and a live read of the
 * same item appear once, the live one winning. Live hits group under their target, saved-only
 * hits under the mapped target they belong to (after its live hits), else under their
 * repository or team key; each group keeps the server's order.
 */
export function groupResults(answers: ReadonlyArray<Pick<MixedResults, "cached" | "remote">>, targets: readonly MappingTarget[],
  /** ClickUp workspace and monday.com account names (`workspaceNames`), so two workspaces' saved copies are told apart. */
  workspaces?: ReadonlyMap<string, string>): ResultGroup[] {
  const remote = answers.flatMap((a) => a.remote);
  const live = new Set(remote.map((h) => resourceKey(h.item)));
  const merged = uniqueHits(answers.flatMap((a) => a.cached), remote);
  const groups = new Map<string, ResultGroup>();
  const add = (key: string, label: string, providerId: string, hit: SearchHit) => {
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { key, label, providerId, hits: [] }));
    if (!group.hits.some((h) => resourceKey(h.item) === resourceKey(hit.item))) group.hits.push(hit);
  };
  for (const hit of remote) {
    const target = targets.find((t) => t.key === hit.targetKey);
    add(`target:${hit.targetKey}`, target?.name ?? containerLabel(hit.item, workspaces), hit.item.ref.providerId, hit);
  }
  for (const hit of merged) {
    if (live.has(resourceKey(hit.item))) continue;
    const ref = hit.item.ref;
    const mapped = targets.find((t) => matchesTarget(t, hit.item));
    if (mapped) {
      add(`target:${mapped.key}`, mapped.name ?? containerLabel(hit.item, workspaces), ref.providerId, hit);
      continue;
    }
    const label = containerLabel(hit.item, workspaces);
    add(`saved:${ref.providerId}:${ref.scopeId}:${label}`, label, ref.providerId, hit);
  }
  return [...groups.values()];
}

/**
 * Whether a saved copy belongs to a mapped target: its repository, team or Azure DevOps project, for
 * ClickUp the space or one of the lists it sat in when read, for monday.com the board it sat on, for Jira the project it sat in. Linear project membership is optional on older copies.
 */
function holds(target: MappingTarget, item: SearchHit["item"]): boolean {
  if (target.providerId.includes("/")) return item.ref.containerId === target.containerId;
  // Linear issues belong to teams and Jira issues to sites. Project mappings need the saved project ID.
  if ((target.providerId === "linear" && target.kind === "project") || target.providerId === "jira")
    return "projectId" in item && item.projectId === target.containerId;
  if (target.kind === "space") return "spaceId" in item && item.spaceId === target.containerId;
  if (target.kind === "list") return "listIds" in item && !!item.listIds?.includes(target.containerId);
  if (target.kind === "board") return "boardId" in item && item.boardId === target.containerId;
  return target.containerId.toLowerCase() === item.ref.containerId.toLowerCase();
}

export type LinkTag = { kind: "here" } | { kind: "elsewhere"; label: string } | null;

/** What the end of a row says: linked to the target task, to others, or nothing. */
export function linkTag(associations: readonly Issue[], targetId: string | null, linkedHere: boolean): LinkTag {
  if (linkedHere) return { kind: "here" };
  const others = associations.filter((a) => a.id !== targetId);
  if (others.length === 0) return null;
  return { kind: "elsewhere", label: others.length === 1 ? `Linked to ${others[0]!.identifier}` : `Linked to ${others.length} tasks` };
}

const sources = (n: number) => `${n} source${n === 1 ? "" : "s"}`;

/** The scope control's label: the scope the server says it used. */
export function scopeLabel(scope: Pick<SearchScope, "mode" | "targets">, workspace: string): string {
  switch (scope.mode) {
    case "workspace": return `${workspace} · ${sources(scope.targets.length)}`;
    case "configured": return `Everything mapped · ${sources(scope.targets.length)}`;
    case "all": return `All workspaces · ${sources(scope.targets.length)}`;
    case "none": return "Nothing to search";
  }
}

/** Why an unmapped workspace searches everything: the first line of the scope menu. */
export function scopeNote(scope: Pick<SearchScope, "mode">, workspace: string): string | null {
  return scope.mode === "configured" ? `${workspace} has no sources of its own, so it searches everything mapped.` : null;
}

/** One line per failed source, in the words Settings uses for the connection's state. */
export function failureLine(failure: SearchFailure, targets: readonly MappingTarget[]): string {
  const named = failure.targetKeys.map((key) => targets.find((t) => t.key === key));
  const provider = named.find(Boolean)?.providerId;
  const status = connectionStatus({ connectionId: failure.connectionId ?? "", state: failure.state, message: failure.message,
    action: null, identity: null, checkedAt: new Date().toISOString(), retryAfterSeconds: null } satisfies ConnectionHealthSnapshot);
  const names = named.map((t) => (t ? sourceName(t) : "a source no longer chosen")).join(", ");
  return `${provider ? providerName(provider) : "A connection"} ${status.label.toLowerCase()} on this computer. Could not load all results for ${names}.`;
}

/** Next or previous key, wrapping at both ends. */
export function moveSelection(keys: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (keys.length === 0) return null;
  const at = current === null ? -1 : keys.indexOf(current);
  if (at < 0) return keys[delta === 1 ? 0 : keys.length - 1]!;
  return keys[(at + delta + keys.length) % keys.length]!;
}

/** After a new list arrives: the same item when it is still there, else the first. */
export function keepSelection(keys: readonly string[], previous: string | null): string | null {
  if (previous !== null && keys.includes(previous)) return previous;
  return keys[0] ?? null;
}

/** The preview's freshness: read within the minute, the saved copy's age, or never read. */
export function freshnessLine(item: SourceItem, now = Date.now()): { text: string; stale: boolean } {
  const age = savedAge(item, now);
  if (!age) return { text: "Linked by URL, not read yet", stale: false };
  return { text: age.short === "now" ? "Read just now" : age.sentence, stale: age.stale };
}

/** The target an `outside_scope` refusal offers to map, when it resolved one. */
export function outsideScopeTarget(error: unknown): MappingTarget | null {
  if (typeof error !== "object" || error === null) return null;
  const detail = (error as { detail?: unknown }).detail;
  if (typeof detail !== "object" || detail === null) return null;
  const { reason, target } = detail as { reason?: unknown; target?: unknown };
  return reason === "outside_scope" && typeof target === "object" && target !== null ? (target as MappingTarget) : null;
}

/** A source's name for the screen. One mapped before names were stored is named by its kind, never by its key. */
export function sourceName(target: Pick<MappingTarget, "name" | "kind">): string {
  return target.name ?? `Unnamed ${target.kind}`;
}

/**
 * What a list of results is the answer to. The list on screen may be linked from only while
 * it still answers what the field, the filter and the source menu say now.
 */
export function answerFor(text: string, kind: KindFilter, containerKey: string | null): string {
  return JSON.stringify([text.trim(), kind, containerKey]);
}

/**
 * The connection to read an item through, so the server never has to choose between two
 * accounts on one host: the one serving the source a live result came from; for a pasted
 * link, a ready connection on its host, preferring one that serves a source in scope. Where one
 * host serves several organizations (Linear, Azure DevOps), only that organization's connection fits.
 */
export function connectionFor(
  where: { providerId?: string; host: string; scopeId?: string; url?: string },
  targetKey: string | undefined,
  targets: readonly MappingTarget[],
  connections: ReadonlyArray<Pick<ConnectionView, "id" | "providerId" | "host" | "health"> & { scopeId?: string; organization?: string }>,
): string | undefined {
  const served = targets.find((t) => t.key === targetKey)?.connectionId;
  if (served) return served;
  const ready = connections.filter((c) => (!where.providerId || c.providerId === where.providerId) && c.host === where.host && c.health?.state === "ready"
    && (where.scopeId === undefined || c.scopeId === undefined || c.scopeId === where.scopeId)
    // A pasted Azure DevOps address names its organization or Server collection.
    && (where.url === undefined || c.organization === undefined || servesUrl({ host: c.host, organization: c.organization }, where.url)));
  const inScope = new Set(targets.map((t) => t.connectionId));
  const builtins = ready.filter(c => !c.providerId.includes("/"));
  const choices = builtins.length ? builtins : ready;
  return (choices.find((c) => inScope.has(c.id)) ?? choices[0])?.id;
}

/** Where a pasted link lives, for choosing its connection: its host, and for Azure DevOps its organization or collection. */
export function pastedPlace(url: string): { host: string; url?: string } {
  const canonical = canonicalAzureDevOpsUrl(url) ?? url;
  return { host: new URL(canonical).host, url: canonical };
}

/** What the header calls a connection: its provider, and where two share one, which account or organization. */
export function connectionLabel(connection: ConnectionView, all: readonly ConnectionView[]): string {
  const name = providerName(connection.providerId, "pluginId" in connection ? connection.provider?.label : undefined);
  if (all.filter((c) => c.providerId === connection.providerId).length < 2) return name;
  const place =
    "pluginId" in connection ? connection.label ?? connection.account ?? connection.host
    : connection.providerId === "azure_devops" ? (isServices(connection.host) ? connection.organization : `${connection.host}/${connection.organization}`)
    : connection.providerId === "github" ? connection.account
    : connection.health?.identity?.organization ?? null;
  return place ? `${name} · ${place}` : name;
}

// ---- the default list's status filter and sort

/**
 * A provider status the default list can be filtered by. Keyed by provider and the status's
 * name, so GitHub's Open and Linear's In Progress never merge, and one picked earlier is still
 * known (to list and untick) after the items that had it are gone from the list.
 */
export interface StatusChoice {
  key: string;
  providerId: string;
  label: string;
  tone: LinkTone;
}

/** The status an item can be filtered by; null when no state was read. */
export function statusChoice(item: SourceItem): StatusChoice | null {
  const label = stateLabel(item);
  if (!label) return null;
  return { key: `${item.ref.providerId}:${label.toLowerCase()}`, providerId: item.ref.providerId, label, tone: linkTone(item) };
}

export interface StatusOption extends StatusChoice {
  /** Loaded items with this status. */
  count: number;
}

export interface StatusOptionGroup {
  providerId: string;
  options: StatusOption[];
}

/**
 * The filter's options: every status across the loaded items, by provider (in the order the
 * providers first appear), earliest workflow stage first, then in order of appearance. A
 * status still picked but no longer loaded stays, with a count of 0, so it can be unticked.
 */
export function statusOptions(groups: readonly ResultGroup[], picked: readonly StatusChoice[]): StatusOptionGroup[] {
  const byKey = new Map<string, StatusOption>();
  for (const hit of groups.flatMap((g) => g.hits)) {
    const choice = statusChoice(hit.item);
    if (!choice) continue;
    const seen = byKey.get(choice.key);
    if (seen) seen.count += 1;
    else byKey.set(choice.key, { ...choice, count: 1 });
  }
  for (const choice of picked) if (!byKey.has(choice.key)) byKey.set(choice.key, { ...choice, count: 0 });
  const providers = new Map<string, StatusOption[]>();
  for (const option of byKey.values()) {
    const list = providers.get(option.providerId) ?? [];
    list.push(option);
    providers.set(option.providerId, list);
  }
  return [...providers].map(([providerId, options]) => ({
    providerId,
    // Array sort is stable: equal ranks keep the order they appeared in.
    options: [...options].sort((a, b) => toneRank(a.tone) - toneRank(b.tone)),
  }));
}

export type ResultSortMode = "recent" | "id" | "status";
export interface ResultSort {
  mode: ResultSortMode;
  direction: "asc" | "desc";
}
export const DEFAULT_RESULT_SORT: ResultSort = { mode: "recent", direction: "asc" };

export const RESULT_SORT_MODES: ReadonlyArray<{ id: ResultSortMode; label: string; hint: string; directions?: { asc: string; desc: string } }> = [
  { id: "recent", label: "Recently updated", hint: "The order each source returns" },
  { id: "id", label: "ID", hint: "By number, within each source", directions: { asc: "Lowest first", desc: "Highest first" } },
  { id: "status", label: "Status", hint: "By workflow stage, within each source", directions: { asc: "Open first", desc: "Closed first" } },
];

/** The number a key ends with (`#104`, `ENG-131`, `owner/repo#10`), or null. */
export function trailingNumber(key: string): number | null {
  const match = /(\d+)\D*$/.exec(key);
  return match ? Number(match[1]) : null;
}

/** Natural key order: by the trailing number when both have one, else case-insensitively. */
export function compareKeys(a: string, b: string): number {
  const na = trailingNumber(a);
  const nb = trailingNumber(b);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  if (na !== null && nb !== null) return 0;
  return a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
}

/**
 * The default list as the filter and sort say: hits without a picked status drop (picked
 * statuses OR), empty groups drop, and each group sorts on its own, keeping the groups' order.
 * Ties keep the server's order, which is most recently updated first.
 */
export function arrangeResults(groups: readonly ResultGroup[], picked: readonly StatusChoice[], sort: ResultSort): ResultGroup[] {
  const keys = new Set(picked.map((p) => p.key));
  const sign = sort.direction === "asc" ? 1 : -1;
  const compare = (a: SearchHit, b: SearchHit) =>
    sort.mode === "id" ? sign * compareKeys(a.item.key, b.item.key)
    : sort.mode === "status" ? sign * (toneRank(linkTone(a.item)) - toneRank(linkTone(b.item)))
    : 0;
  const out: ResultGroup[] = [];
  for (const group of groups) {
    let hits = keys.size ? group.hits.filter((h) => keys.has(statusChoice(h.item)?.key ?? "")) : group.hits;
    if (!hits.length) continue;
    if (sort.mode !== "recent") hits = [...hits].sort(compare);
    out.push(hits === group.hits ? group : { ...group, hits });
  }
  return out;
}

export const countHits = (groups: readonly ResultGroup[]) => groups.reduce((n, g) => n + g.hits.length, 0);

/** The Filter trigger's accessible name: the whole state. */
export function filterTriggerName(picked: readonly StatusChoice[]): string {
  return picked.length ? `Filter: status ${picked.map((p) => p.label).join(", ")}` : "Filter by status";
}

/** The Sort trigger's visible words. */
export function sortTriggerText(sort: ResultSort): string {
  return sort.mode === "recent" ? "Sort" : `Sort: ${RESULT_SORT_MODES.find((m) => m.id === sort.mode)!.label}`;
}

/** The Sort trigger's accessible name: the mode and the reading of its direction. */
export function sortTriggerName(sort: ResultSort): string {
  const mode = RESULT_SORT_MODES.find((m) => m.id === sort.mode)!;
  return mode.directions ? `Sort: ${mode.label}, ${mode.directions[sort.direction].toLowerCase()}` : `Sort: ${mode.label}`;
}

/** What the empty list says when the filter left nothing of what is loaded. */
export function filteredEmpty(picked: number, total: number, kind: KindFilter): { heading: string; note: string } {
  const [one, many] = kind === "issue" ? ["issue", "issues"] : kind === "pull_request" ? ["pull request", "pull requests"] : ["item", "items"];
  return {
    heading: picked === 1 ? "Nothing loaded has this status." : "Nothing loaded has these statuses.",
    note: `The filter covers the ${total} ${total === 1 ? one : many} loaded so far.`,
  };
}

/**
 * The least height a folded description keeps when the preview is short: all of a short one
 * (60px or less), else about three lines. Taken from the text's own height, never the clip's,
 * so the floor cannot change what it is measured from. Before the first measurement, the full floor.
 */
export function descriptionFloor(proseHeight: number | null): number {
  return proseHeight !== null && proseHeight <= 60 ? proseHeight : 80;
}
