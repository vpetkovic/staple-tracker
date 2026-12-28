import type {DemoSnapshot} from './protocol.js';

export interface DemoRead {status: number; body: unknown; encoding?: 'base64'; contentType?: string}
export interface StaticDemoNode {
  snapshot: DemoSnapshot;
  trail?: string[];
  reads: Record<string, string>;
  next: Record<string, string>;
}

/** What every page of the app reads as it opens, exported at each step of the walkthrough. */
export const EXPORTED_READS: readonly string[] = ['/api/bootstrap', '/api/poll', '/api/settings', '/api/issues', '/api/graph', '/api/projects', '/api/plan', '/api/plan-files', '/api/attention', '/api/inbox', '/api/queues', '/api/queues?summary=1', '/api/queue', '/api/milestones?all=1', '/api/runs', '/api/overlaps', '/api/calibration', '/api/cloud/status', '/api/cloud/shared-workspaces', '/api/members-cache', '/api/labs', '/api/plan?summary=started', '/api/plan?scope=all', '/api/plan?scope=all&summary=started', '/api/flows/waiting', '/api/flows', '/api/flow?flow=staple-default', '/api/flow/versions?flow=staple-default', '/api/flow/editor', '/api/flow/tickets?flow=staple-default'];

/** Only resource selectors distinguish exported reads; presentation filters run in the UI. */
export function demoReadKey(path: string, body?: {action?: unknown; ref?: unknown}): string {
  const url = new URL(path, 'https://demo.invalid');
  const params = new URLSearchParams();
  // `root` selects one record's graph; `scope` and `summary` select the plan's other answers, `summary` the queue's.
  const selectors = ['ref', 'id', 'key', 'roleId', 'documents', 'parent', 'revision', 'issue', 'root', ...(url.pathname === '/api/plan' ? ['scope', 'summary'] : []), ...(url.pathname === '/api/queues' ? ['summary'] : [])];
  if (url.pathname === '/api/sources/detect') {
    selectors.push('type', 'repo', 'branch', 'tagPattern', 'prereleases');
    for (const path of url.searchParams.getAll('path')) params.append('path', path);
  }
  if (url.pathname === '/api/sources/change') {
    selectors.push('from', 'to');
    const local = (ref: string) => ref.replace(/^launchpad:/, '');
    params.set('source', local(url.searchParams.get('source') ?? ''));
    if (['true', '1'].includes(url.searchParams.get('all') ?? '')) params.set('all', '1');
    const consumers = url.searchParams.getAll('for').flatMap(value => value.split(',')).map(local).sort().join(',');
    if (consumers) params.set('for', consumers);
  }
  if (url.pathname === '/api/flow-gates/check') selectors.push('blocks');
  // `since` is the reader's own midnight: the demo has nothing finished on a flow to choose by it.
  if (url.pathname.startsWith('/api/flow/') || url.pathname === '/api/flow') selectors.push('flow');
  if (url.pathname === '/api/analytics/wrapped') selectors.push('year', 'edition');
  for (const key of selectors) {
    const value = url.searchParams.get(key);
    if (value !== null) params.set(key, value);
  }
  if (url.pathname.startsWith('/api/analytics') && url.pathname !== '/api/analytics/cost-model' && !url.pathname.startsWith('/api/analytics/wrapped')) {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const days = from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 : null;
    // These are generated sample periods, independent of the visitor's calendar date.
    params.set('period', !from ? 'all' : days && [7, 30, 90].includes(days) ? String(days) : from.endsWith('-01-01') ? 'ytd' : `${from}:${to}`);
  }
  if (body?.action) params.set('action', String(body.action));
  if (body?.ref) params.set('ref', String(body.ref));
  params.sort();
  return `${url.pathname}${params.size ? `?${params}` : ''}`;
}

/** Each page owns its position. No cookies, server writes or shared visitor state. */
export class StaticDemoSession {
  private history: string[] = [];
  private revision = 0;
  private node: StaticDemoNode | null = null;
  constructor(private readonly load: (id: string) => Promise<StaticDemoNode>) {}
  async start(position = 'start'): Promise<DemoSnapshot> {
    const node = await this.load(position);
    this.node = node;
    this.history = node.trail ?? (position === 'start' ? [] : [position]);
    return this.snapshot();
  }
  get position(): string { return this.history.at(-1) ?? 'start'; }
  snapshot(): DemoSnapshot {
    if (!this.node) throw new Error('Demo is still loading.');
    return {...this.node.snapshot, revision: this.revision, canGoBack: this.history.length > 0};
  }
  async move(path: string, body: {id?: unknown; revision?: unknown}): Promise<DemoSnapshot> {
    if (!this.node || body.revision !== this.revision) throw new Error('The conversation has advanced. Reload its latest state.');
    let next: string;
    if (path === '/demo/reset') next = 'start';
    else if (path === '/demo/back') {
      if (!this.history.length) throw new Error('Already at the first step.');
      next = this.history.length > 1 ? this.history[this.history.length - 2]! : 'start';
    } else {
      next = typeof body.id === 'string' ? this.node.next[body.id] ?? '' : '';
      if (!next) throw new Error('Choose a suggested reply for the current step.');
    }
    // Commit navigation only after the asset arrived, so interrupted loads can retry.
    const node = await this.load(next);
    if (path === '/demo/reset') this.history = [];
    else if (path === '/demo/back') this.history.pop();
    else this.history.push(next);
    this.node = node;
    this.revision++;
    return this.snapshot();
  }
  read(path: string, body?: {action?: unknown; ref?: unknown}): string | null {
    return this.node?.reads[demoReadKey(path, body)] ?? null;
  }
}
