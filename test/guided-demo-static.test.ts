import {describe, expect, it, vi} from 'vitest';
import {EXPORTED_READS, StaticDemoSession, demoReadKey, type StaticDemoNode} from '../scripts/demo/static-contract.js';
import type {DemoSnapshot} from '../scripts/demo/protocol.js';

function fixture() {
  const nodes = Object.fromEntries(['start', 'idea', 'plan', 'alternative'].map((id, revision): [string, StaticDemoNode] => [id, {
    snapshot: {stage: id, revision} as unknown as DemoSnapshot,
    trail: id === 'start' ? [] : id === 'plan' ? ['idea', 'plan'] : [id],
    reads: {'/api/issue?ref=APP-1': id},
    next: id === 'start' ? {ideas: 'idea', markdown: 'alternative'} : id === 'idea' ? {brainstorm: 'plan'} : {},
  }]));
  return {nodes, create: () => new StaticDemoSession(async id => nodes[id]!)};
}

/** The page's own read, by a path the Node-side compiler leaves alone: the module is the page's. */
const API: string = '../src/ui/app/src/lib/api.js';

describe('static site walkthrough navigation', () => {
  it('restores the conversation position and complete Back history', async () => {
    const visitor = fixture().create();
    expect((await visitor.start('plan')).stage).toBe('plan');
    expect(visitor.snapshot().canGoBack).toBe(true);
    expect((await visitor.move('/demo/back', {revision: 0})).stage).toBe('idea');
    expect((await visitor.move('/demo/back', {revision: 1})).stage).toBe('start');
    expect(visitor.snapshot().canGoBack).toBe(false);
  });
  it('rewinds, changes paths and resets without restoring stale revisions', async () => {
    const {create} = fixture(); const visitor = create();
    await visitor.start();
    await visitor.move('/demo/action', {id: 'ideas', revision: 0});
    await visitor.move('/demo/action', {id: 'brainstorm', revision: 1});
    expect(visitor.position).toBe('plan');
    expect((await visitor.move('/demo/back', {revision: 2})).stage).toBe('idea');
    expect(visitor.position).toBe('idea');
    expect((await visitor.move('/demo/back', {revision: 3})).canGoBack).toBe(false);
    expect((await visitor.move('/demo/action', {id: 'markdown', revision: 4})).stage).toBe('alternative');
    await expect(visitor.move('/demo/reset', {revision: 1})).rejects.toThrow('advanced');
    expect((await visitor.move('/demo/reset', {revision: 5})).revision).toBe(6);
    expect(visitor.position).toBe('start');
    expect(visitor.read('/api/issue?ws=launchpad&ref=APP-1')).toBe('start');
  });

  it('does not share progress between visitors', async () => {
    const {create} = fixture(); const first = create(); const second = create();
    await first.start(); await second.start();
    await first.move('/demo/action', {id: 'ideas', revision: 0});
    expect(second.snapshot().revision).toBe(0);
    expect(second.snapshot().stage).toBe('start');
    expect(second.read('/api/issue?ref=APP-1')).toBe('start');
  });

  it('keeps the current step when loading the next asset fails', async () => {
    const {nodes} = fixture();
    const visitor = new StaticDemoSession(async id => { if (id !== 'start') throw new Error('offline'); return nodes.start!; });
    await visitor.start();
    await expect(visitor.move('/demo/action', {id: 'ideas', revision: 0})).rejects.toThrow('offline');
    expect(visitor.snapshot().revision).toBe(0);
    expect(visitor.snapshot().canGoBack).toBe(false);
  });

  it('distinguishes resource selectors and fixture integration commands', () => {
    expect(demoReadKey('/api/document?key=worklog&ws=launchpad&ref=APP-1')).toBe('/api/document?key=worklog&ref=APP-1');
    expect(demoReadKey('/api/timing/quality?parent=APP-1')).not.toBe(demoReadKey('/api/timing/quality?parent=APP-2'));
    expect(demoReadKey('/api/events?issue=APP-1')).not.toBe(demoReadKey('/api/events?issue=APP-2'));
    expect(demoReadKey('/api/document?ref=APP-1&key=plan&revision=1')).not.toBe(demoReadKey('/api/document?ref=APP-1&key=plan&revision=2'));
    expect(demoReadKey('/api/integrations/read', {action: 'list', ref: 'APP-1'})).toBe('/api/integrations/read?action=list&ref=APP-1');
    expect(demoReadKey('/api/analytics?from=2026-11-02&to=2026-12-01')).toBe('/api/analytics?period=30');
    expect(demoReadKey('/api/analytics?from=2026-09-03&to=2026-12-01')).toBe('/api/analytics?period=90');
  });

  it('separates source comparisons, selections, folded files and gate checks', () => {
    const change = '/api/sources/change?source=APP-1';
    const selections = ['', '&for=APP-2', '&for=APP-3', '&for=APP-2&for=APP-3', '&from=r1', '&to=r2', '&all=1'];
    expect(new Set(selections.map(query => demoReadKey(change + query))).size).toBe(selections.length);
    expect(demoReadKey(change + '&for=APP-2&for=APP-3')).toBe(demoReadKey(change + '&for=APP-2,APP-3'));
    expect(demoReadKey('/api/flow-gates/check?ref=APP-2&blocks=checkpoints-met')).not.toBe(demoReadKey('/api/flow-gates/check?ref=APP-2'));
  });

  it('exports the queue’s numbers the navigation asks for, apart from the queue itself', async () => {
    const {getQueueSummary} = await import(API) as {getQueueSummary: (params: {ws?: string}) => Promise<unknown>};
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (path: string) => { asked.push(path); return new Response('{}', {status: 200, headers: {'content-type': 'application/json'}}); });
    try { await getQueueSummary({ws: 'launchpad'}); } finally { vi.unstubAllGlobals(); }
    expect(asked).toHaveLength(1);
    expect(new Set(EXPORTED_READS.map(path => demoReadKey(path)))).toContain(demoReadKey(asked[0]!));
    expect(demoReadKey(asked[0]!)).not.toBe(demoReadKey('/api/queues?ws=launchpad&all=1&pickup=1'));
  });

  it('keeps the unified workflow’s plan and graph answers apart', () => {
    // The plan answers per workspace, for every workspace, and as the rail's started features.
    const plans = ['/api/plan?ws=launchpad', '/api/plan?scope=all', '/api/plan?ws=launchpad&summary=started', '/api/plan?scope=all&summary=started'].map(path => demoReadKey(path));
    expect(new Set(plans).size).toBe(4);
    expect(plans[0]).toBe('/api/plan');
    // One record's graph, apart from the workspace's.
    expect(demoReadKey('/api/graph?root=APP-6&ws=launchpad')).toBe('/api/graph?root=APP-6');
    expect(demoReadKey('/api/graph?root=APP-6')).not.toBe(demoReadKey('/api/graph?root=APP-14'));
    expect(demoReadKey('/api/graph')).toBe('/api/graph');
    // `scope` names a plan answer only: Analytics' own scope stays a presentation filter.
    expect(demoReadKey('/api/analytics?scope=launchpad&tz=UTC')).toBe('/api/analytics?period=all');
    // Wrapped years takes no period selector; Wrapped reports key by year and edition.
    expect(demoReadKey('/api/analytics/wrapped/years?scope=hub&tz=America/New_York')).toBe('/api/analytics/wrapped/years');
    expect(demoReadKey('/api/analytics/wrapped?scope=hub&year=2026&edition=ai&tz=UTC')).toBe('/api/analytics/wrapped?edition=ai&year=2026');
  });
});
