import {afterEach, describe, expect, it, vi} from 'vitest';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createConnection} from 'node:net';
import {demoReadAllowed, startDemoGateway} from '../scripts/demo/gateway.js';
import {enableDemoLabs} from '../scripts/demo/labs.js';
import {computerFlagReader} from '../src/config/labs.js';
import {unifiedWorkflowOn} from '../src/core/unified-workflow.js';
import type {DemoSnapshot} from '../scripts/demo/protocol.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'staple-demo-test-'));
  cleanups.push(() => rmSync(root, {recursive: true, force: true}));
  const gateway = startDemoGateway({root, assets: root, port: 0, host: '127.0.0.1'});
  cleanups.push(() => gateway.close());
  await once(gateway.server, 'listening');
  const address = gateway.server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const base = `http://127.0.0.1:${address.port}`;
  const first = await fetch(`${base}/demo/state`);
  const cookie = first.headers.get('set-cookie')!.split(';')[0]!;
  const call = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, {...init, headers: {cookie, ...init.headers}});
  const state = () => call('/demo/state').then(response => response.json() as Promise<DemoSnapshot>);
  const post = (path: string, body: unknown) => call(path, {method: 'POST', headers: {'x-demo-action': '1', 'content-type': 'application/json'}, body: JSON.stringify(body)});
  const act = async (id: string) => {
    const response = await post('/demo/action', {id, revision: (await state()).revision});
    expect(response.status).toBe(200);
    return response.json() as Promise<DemoSnapshot>;
  };
  const back = async () => {
    const response = await post('/demo/back', {revision: (await state()).revision});
    expect(response.status).toBe(200);
    return response.json() as Promise<DemoSnapshot>;
  };
  const integration = (body: unknown) => call('/api/integrations/read', {method: 'POST', body: JSON.stringify(body)});
  return {base, call, state, post, act, back, integration};
}
const markdownFlow = ['markdown', 'brainstorm', 'everyone', 'day', 'resume', 'source', 'skill', 'import'];
const execution = ['shape', 'scaffold', 'github', 'link', 'estimate', 'queue', 'continue', 'inbox', 'approve-inbox', 'milestone', 'autopilot', 'finish-run', 'close', 'analytics', 'history', 'analytics-return'];

describe('demo-only gateway', () => {
  it('turns the unified workflow on in the demo’s scratch home only, and lets Labs be read, not switched', () => {
    const home = mkdtempSync(join(tmpdir(), 'staple-demo-labs-'));
    cleanups.push(() => rmSync(home, {recursive: true, force: true}));
    expect(unifiedWorkflowOn({computer: computerFlagReader(home), env: new Map()})).toBe(false);
    enableDemoLabs(home);
    expect(unifiedWorkflowOn({computer: computerFlagReader(home), env: new Map()})).toBe(true);
    expect(() => enableDemoLabs('')).toThrow('STAPLE_HOME');
    expect(demoReadAllowed('GET', '/api/labs')).toBe(true);
    expect(demoReadAllowed('POST', '/api/labs')).toBe(false);
  });

  it('does not consume visitor sessions for unrelated requests', async () => {
    const {base} = await fixture();
    for (let index = 0; index < 25; index++) {
      const response = await fetch(`${base}/favicon.ico`);
      expect(response.status).toBe(404);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    expect((await fetch(`${base}/demo/state`)).status).toBe(200);
  });

  it('denies mutations, provider execution and asset-path bypasses; mocks GitHub only within this visitor', async () => {
    const {base, call, act, integration} = await fixture();
    expect((await call('/api/plan/capture', {method: 'POST'})).status).toBe(409);
    expect((await call('/api/integrations')).status).toBe(409);
    expect((await call('/app/api/integrations')).status).toBe(404);
    expect((await call('/app/api/plan/capture', {method: 'POST'})).status).toBe(404);
    expect((await integration({action: 'search', text: 'anything'})).status).toBe(409);
    expect(await integration({action: 'connections'}).then(r => r.json())).toMatchObject({connections: [], detected: [], execution: 'local'});
    for (const id of ['ideas', 'brainstorm', 'owners', 'week', 'skill', 'shape', 'scaffold', 'github', 'link']) await act(id);
    const connections = await integration({action: 'connections'}).then(r => r.json());
    expect(connections.connections).toHaveLength(1);
    const mapping = await integration({action: 'mapping'}).then(r => r.json());
    expect(mapping.workspaces).toMatchObject([{workspace: 'launchpad', targets: [{providerId: 'github', containerId: '4242', name: 'demo-launchpad/app', connectionId: 'demo-github'}]}]);
    expect(connections.connections[0]).toMatchObject({providerId: 'github', account: 'launchpad-demo', health: {state: 'ready'}});
    expect((await integration({action: 'health'}).then(r => r.json())).health[0].state).toBe('ready');
    const ref = (await call('/demo/state').then(r => r.json())).idea;
    expect((await integration({action: 'list', ref}).then(r => r.json()))[0].resource.key).toBe('#42');
    expect((await call('/api/integrations/write', {method: 'POST', body: JSON.stringify({action: 'refresh'})})).status).toBe(409);
    const visitor = await fetch(`${base}/demo/state`);
    const cookie = visitor.headers.get('set-cookie')!.split(';')[0]!;
    const otherConnections = await fetch(`${base}/api/integrations/read`, {method: 'POST', headers: {cookie}, body: JSON.stringify({action: 'connections'})}).then(r => r.json());
    expect(otherConnections.connections).toEqual([]);
  });

  it('rewinds the actual workspace, allows changed answers and rejects stale Back or action requests', async () => {
    const {act, back, state, call, post} = await fixture();
    expect((await post('/demo/back', {revision: 0})).status).toBe(409);
    await act('ideas'); await act('brainstorm');
    const before = await act('owners');
    const previous = await back();
    expect(previous.revision).toBeGreaterThan(before.revision);
    expect(previous.stage).toBe('permissions');
    expect(previous.messages.some(message => message.role === 'you' && message.text.includes('Only team owners'))).toBe(false);
    expect((await post('/demo/back', {revision: before.revision})).status).toBe(409);
    expect((await post('/demo/action', {id: 'everyone', revision: before.revision})).status).toBe(409);
    await act('everyone'); const plan = await act('day');
    const detail = await call(`/api/plan-idea?ref=${plan.idea}`).then(r => r.json());
    expect(detail.decisions.join(' ')).toContain('Any team member');
    expect(detail.decisions.join(' ')).not.toContain('Only team owners');
    const latest = await state();
    expect((await post('/demo/reset', {revision: latest.revision})).status).toBe(200);
    const reset = await state();
    expect(reset.canGoBack).toBe(false);
    expect(reset.revision).toBeGreaterThan(latest.revision);
    expect((await call('/api/plan').then(r => r.json())).ideas).toHaveLength(0);
  });

  it('can return from final Analytics through every prior step and replay forward without duplicates', async () => {
    const {act, back, state, call, integration} = await fixture();
    const steps = [...markdownFlow, ...execution];
    for (const id of steps) await act(id);
    expect((await state()).stage).toBe('analytics-return');
    const from = new Date(Date.now() - 89 * 86_400_000).toISOString().slice(0, 10);
    const to = new Date().toISOString().slice(0, 10);
    const query = `scope=launchpad&from=${from}&to=${to}&tz=UTC`;
    const analytics = await call(`/api/analytics?${query}`).then(r => r.json());
    expect(analytics.headline.done).toBe(70);
    expect(analytics.headline.agentHours).toBeGreaterThan(50);
    const roi = await call(`/api/analytics/roi?${query}`).then(r => r.json());
    expect(roi.measured.byRole).toHaveLength(3);
    expect(roi.measured.returnOnTotalCost).toBeGreaterThan(0);
    expect(roi.measured.director.hourlyRate).toBe(100);
    expect(roi.measured.aiCost).toBeGreaterThan(0);
    let previousRevision = (await state()).revision;
    for (let index = steps.length - 1; index >= 0; index--) {
      const restored = await back();
      expect(restored.revision).toBeGreaterThan(previousRevision);
      previousRevision = restored.revision;
      if (restored.stage === 'scaffolded') {
        expect(await integration({action: 'connections'}).then(r => r.json())).toMatchObject({connections: []});
        expect(await integration({action: 'list', ref: restored.idea}).then(r => r.json())).toEqual([]);
      }
      if (restored.stage === 'source') {
        expect(restored.skillInstalled).toBe(false);
        expect(restored.files).toHaveLength(1);
      }
    }
    expect((await state()).stage).toBe('welcome');
    expect((await state()).canGoBack).toBe(false);
    expect((await call('/api/plan').then(r => r.json())).ideas).toEqual([]);
    for (const id of ['ideas', 'brainstorm', 'owners', 'week', 'skill', 'shape', 'scaffold']) await act(id);
    expect((await call('/api/plan').then(r => r.json())).ideas).toHaveLength(2);
    // The replayed branch has one epic and three tasks, not duplicates from the prior route.
    const issues = await call('/api/issues').then(r => r.json());
    expect(JSON.stringify(issues).match(/Model invitation tokens and expiry/g)).toHaveLength(1);
  });

  it('replays the Git-backed review on Back and refuses direct answers', async () => {
    const home = mkdtempSync(join(tmpdir(), 'staple-demo-billing-'));
    vi.stubEnv('STAPLE_HOME', home);
    cleanups.push(() => { vi.unstubAllEnvs(); rmSync(home, {recursive: true, force: true}); });
    const {act, back, call, post} = await fixture();
    for (const id of ['tour', 'tour-roadmap', 'tour-feature', 'tour-work', 'tour-tasks', 'tour-graph', 'tour-milestones']) await act(id);
    const review = await act('tour-review');
    const {source, invoice, page} = review.coordination!;
    const change = () => call(`/api/sources/change?source=${source}&for=${invoice}`).then(response => response.json());
    expect(await change()).toMatchObject({fromLabel: 'r1', toLabel: 'r3', matchedCount: 1, sparedCount: 1});
    expect((await post('/api/sources/answer', {source, consumer: page, kind: 'follow_up'})).status).toBe(409);
    await act('tour-answers');
    expect(await change()).toMatchObject({fromLabel: 'r3', totalFiles: 0});
    expect((await back()).stage).toBe('tour-review');
    expect(await change()).toMatchObject({fromLabel: 'r1', toLabel: 'r3', matchedCount: 1});
    await act('tour-answers');
    await act('tour-milestone');
    expect(await call(`/api/flow-gates/check?ref=${page}&blocks=verified-current`).then(response => response.json())).toMatchObject({passed: true});
  });

  it('serves only the owning visitor’s original single plan', async () => {
    const {base, act, call} = await fixture();
    let snapshot!: DemoSnapshot;
    for (const id of markdownFlow) snapshot = await act(id);
    const detail = await call(`/api/issue?ref=${snapshot.idea}`).then(r => r.json());
    expect(detail.attachments).toHaveLength(1);
    const attached = detail.attachments[0];
    const response = await call(`/api/file?id=${attached.id}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(snapshot.files[0]!.content);
    expect(response.headers.get('content-security-policy')).toContain('sandbox');
    const visitor = await fetch(`${base}/demo/state`);
    const cookie = visitor.headers.get('set-cookie')!.split(';')[0]!;
    expect((await fetch(`${base}/api/file?id=${attached.id}`, {headers: {cookie}})).status).toBe(404);
    expect((await call('/demo/back', {method: 'POST', body: '{}'})).status).toBe(403);
  });

  it('returns 400 for a malformed request target and keeps serving', async () => {
    const {base, call} = await fixture();
    const socket = createConnection({host: '127.0.0.1', port: Number(new URL(base).port)});
    await once(socket, 'connect');
    let response = ''; socket.on('data', data => { response += String(data); });
    socket.end('GET http://[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
    await once(socket, 'close');
    expect(response).toContain('400');
    expect((await call('/demo/state')).status).toBe(200);
  });
});
