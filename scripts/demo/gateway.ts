import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {openDb} from '../../src/core/db.js';
import {migrateWorkspace} from '../../src/core/schema.js';
import {WorkspaceStore} from '../../src/core/store.js';
import {writeMetaPairs} from '../../src/core/open.js';
import {startUiServer, UI_DIST_DIR, type UiHandle} from '../../src/ui/server.js';
import {ExternalLinkStore} from '../../src/core/integrations/link-store.js';
import {DEMO_GITHUB_CONNECTION, DEMO_GITHUB_TARGET} from './fixtures.js';
import {DemoScenario} from './scenario.js';

const READS = new Set(['/api/bootstrap', '/api/poll', '/api/settings', '/api/issues', '/api/issue', '/api/search', '/api/inbox', '/api/plan', '/api/plan-idea', '/api/plan-files', '/api/projects', '/api/milestones', '/api/milestone', '/api/attention', '/api/runs', '/api/run', '/api/queues', '/api/graph', '/api/document', '/api/file', '/api/revisions', '/api/events', '/api/agent-context', '/api/members-cache', '/api/forecast', '/api/calibration', '/api/timing/quality']);
export function demoReadAllowed(method: string, path: string): boolean { return method === 'GET' && READS.has(path); }
export function demoAssetAllowed(path: string): boolean { return path === '/app/' || path.startsWith('/app/assets/'); }
// Both are local, network-free reads under the demo's private Staple home.
READS.add('/api/cloud/status');
READS.add('/api/cloud/shared-workspaces');
READS.add('/api/queue');
READS.add('/api/flow-settings');
// Settings → Labs shows the unified workflow this demo turns on; switching it stays a write, refused.
READS.add('/api/labs');
for (const path of ['/api/overlaps', '/api/sources/detect', '/api/sources/change', '/api/source-repositories', '/api/flow-gates/check', '/api/retractable', '/api/flows', '/api/flows/waiting', '/api/flow', '/api/flow/editor', '/api/flow/versions', '/api/flow/tickets', '/api/flow/trail', '/api/flow/tests']) READS.add(path);
for (const path of ['/api/analytics', '/api/analytics/flows', '/api/analytics/roi', '/api/analytics/roi/tickets', '/api/analytics/cost-model', '/api/analytics/wrapped/years', '/api/analytics/wrapped']) READS.add(path);

interface Session {scenario: DemoScenario; store: WorkspaceStore; ui: UiHandle; port: number; dir: string; seen: number; busy: boolean; actions: string[]}
export async function createSession(root: string, revision = 0): Promise<Session> {
  const dir = join(root, randomUUID());
  mkdirSync(join(dir, '.staple'), {recursive: true});
  const dbPath = join(dir, '.staple', 'staple.db');
  const db = openDb(dbPath);
  migrateWorkspace(db);
  const store = new WorkspaceStore(db, 'launchpad', 'APP');
  writeMetaPairs(store, [['slug', 'launchpad'], ['prefix', 'APP']]);
  const scenario = new DemoScenario(store, revision);
  const ui = startUiServer({port: 0, hub: false, db: dbPath, discoverPullRequests: false});
  try {
    await once(ui.server, 'listening');
    const address = ui.server.address();
    if (!address || typeof address === 'string') throw new Error('Demo UI did not bind a TCP port.');
    return {scenario, store, ui, port: address.port, dir, seen: Date.now(), busy: false, actions: []};
  } catch (error) { ui.close(); store.db.close(); rmSync(dir, {recursive: true, force: true}); throw error; }
}
export function dispose(session: Session): void { session.ui.close(); session.store.db.close(); rmSync(session.dir, {recursive: true, force: true}); }
function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'});
  res.end(JSON.stringify(value));
}
async function bodyOf(req: IncomingMessage): Promise<{id?: unknown; revision?: unknown}> {
  let body = '';
  for await (const chunk of req) { body += String(chunk); if (body.length > 2048) throw new Error('Demo request is too large.'); }
  return JSON.parse(body) as {id?: unknown; revision?: unknown};
}

/** A POC gateway, never the installed runtime. All workspaces live under root. */
export function startDemoGateway(options: {root: string; assets: string; port: number; host: string}) {
  const sessions = new Map<string, Session>();
  let closing = false;
  let pending = 0;
  const styles = [...readFileSync(join(UI_DIST_DIR, 'index.html'), 'utf8').matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)].map(match => match[0].replaceAll('./assets/', '/app/assets/')).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Try Staple · live workspace demo</title>${styles}<link rel="stylesheet" href="/demo-assets/client.css"></head><body><div id="demo-root"></div><script type="module" src="/demo-assets/client.js"></script></body></html>`;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://demo.local');
      if (url.pathname === '/demo-assets/client.js' || url.pathname === '/demo-assets/client.css') {
        const css = url.pathname.endsWith('.css');
        res.writeHead(200, {'content-type': css ? 'text/css' : 'text/javascript', 'cache-control': 'no-store'});
        res.end(readFileSync(join(options.assets, css ? 'client.css' : 'client.js'))); return;
      }
      // Reject unrelated traffic before allocating a workspace and UI server.
      const demoRoute = ['/', '/demo', '/demo/state', '/demo/action', '/demo/reset', '/demo/back'].includes(url.pathname);
      if (!demoRoute && !demoAssetAllowed(url.pathname) && !url.pathname.startsWith('/api/')) {
        json(res, 404, {message: 'Not part of the demo.'}); return;
      }
      let sid = /(?:^|;\s*)staple-demo=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
      let session = sid ? sessions.get(sid) : undefined;
      if (!session) {
        if (sessions.size + pending >= 24 || closing) { json(res, 503, {message: 'Demo is busy. Try again shortly.'}); return; }
        pending += 1;
        try { session = await createSession(options.root); } finally { pending -= 1; }
        if (closing) { dispose(session); json(res, 503, {message: 'Demo is stopping.'}); return; }
        sid = randomUUID(); sessions.set(sid, session);
        res.setHeader('set-cookie', `staple-demo=${sid}; Path=/; HttpOnly; SameSite=Strict`);
      }
      session.seen = Date.now();
      if (url.pathname === '/demo' || url.pathname === '/') {
        res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'}); res.end(html); return;
      }
      if (url.pathname === '/demo/state' && req.method === 'GET') { json(res, 200, session.scenario.snapshot()); return; }
      // The scratch workspace is not a member of a shared repository. The
      // empty-state helper must not search this machine's registered projects.
      if (url.pathname === '/api/cloud/workspace/join/offer' && req.method === 'GET') {
        json(res, 200, {slug: 'launchpad', repositoryId: null, endpoint: null, connected: false, removedBy: null}); return;
      }
      // All integration responses are fixtures. Never inspect local CLIs or call GitHub.
      if (url.pathname === '/api/integrations/read' && req.method === 'POST') {
        const body = await bodyOf(req) as {action?: unknown; ref?: unknown};
        const connections = session.scenario.mockGitHubConnected ? [DEMO_GITHUB_CONNECTION] : [];
        if (body.action === 'connections') { json(res, 200, {connections, detected: [], counts: {}, execution: 'local', pollIntervalSeconds: 60}); return; }
        if (body.action === 'mapping') { json(res, 200, {workspaces: [{workspace: 'launchpad', targets: session.scenario.mockGitHubConnected ? [{...DEMO_GITHUB_TARGET, key: 'github.com/4242', connectionId: 'demo-github'}] : []}]}); return; }
        if (body.action === 'health') { json(res, 200, {health: connections.map(connection => connection.health), pollIntervalSeconds: 60}); return; }
        if (body.action === 'counts') { json(res, 200, {}); return; }
        if (body.action === 'list' && typeof body.ref === 'string') { json(res, 200, new ExternalLinkStore(session.store).list(body.ref)); return; }
        json(res, 409, {code: 'demo_read_only', message: 'External providers are not connected in this starting demo.'}); return;
      }
      if (url.pathname === '/demo/action' || url.pathname === '/demo/reset' || url.pathname === '/demo/back') {
        const origin = req.headers.origin;
        if (req.method !== 'POST' || req.headers['x-demo-action'] !== '1' || (origin && new URL(origin).host !== req.headers.host)) { json(res, 403, {message: 'Use the demo conversation on this page.'}); return; }
        if (session.busy) { json(res, 409, {message: 'Demo is resetting. Try again.'}); return; }
        if (url.pathname === '/demo/reset' || url.pathname === '/demo/back') {
          const body = await bodyOf(req);
          if (session.busy || sessions.get(sid!) !== session) { json(res, 409, {message: 'The demo is changing. Reload its latest state.'}); return; }
          const revision = session.scenario.snapshot().revision;
          if (body.revision !== revision) { json(res, 409, {message: 'The conversation has advanced. Reload its latest state.'}); return; }
          const actions = url.pathname === '/demo/back' ? session.actions.slice(0, -1) : [];
          if (url.pathname === '/demo/back' && session.actions.length === 0) { json(res, 409, {message: 'Already at the first step.'}); return; }
          session.busy = true;
          let fresh: Session | undefined;
          try {
            // Rebuild only this visitor’s scratch workspace to the prior step.
            // Keep revisions increasing so stale tabs and lost responses reconcile.
            fresh = await createSession(options.root, revision + 1 - actions.length);
            for (const id of actions) await fresh.scenario.act(id, fresh.scenario.snapshot().revision);
            fresh.actions = actions;
            sessions.set(sid!, fresh);
            dispose(session);
            json(res, 200, fresh.scenario.snapshot());
          } catch (error) { if (fresh) dispose(fresh); session.busy = false; throw error; }
          return;
        }
        const body = await bodyOf(req);
        if (session.busy || sessions.get(sid!) !== session) { json(res, 409, {message: 'The demo is changing. Reload its latest state.'}); return; }
        if (typeof body.id !== 'string' || !Number.isInteger(body.revision)) { json(res, 400, {message: 'A reply and conversation revision are required.'}); return; }
        if (session.busy || sessions.get(sid!) !== session) { json(res, 409, {message: 'The demo is changing. Reload its latest state.'}); return; }
        session.busy = true;
        try {
          const snapshot = await session.scenario.act(body.id, body.revision as number);
          session.actions.push(body.id);
          json(res, 200, snapshot); return;
        } finally { session.busy = false; }
      }
      if (url.pathname.startsWith('/api/') && !demoReadAllowed(req.method ?? '', url.pathname)) {
        json(res, 409, {code: 'demo_read_only', message: 'This demo is read-only in the app. Use the conversation to advance it, or reset to try other answers.'}); return;
      }
      if (req.method !== 'GET' || !(demoAssetAllowed(url.pathname) || url.pathname.startsWith('/api/'))) { json(res, 404, {message: 'Not part of the demo.'}); return; }
      const path = url.pathname.startsWith('/app/') ? url.pathname.slice(4) : url.pathname;
      const upstream = await fetch(`http://127.0.0.1:${session.port}${path}${url.search}`, {headers: {'x-staple-token': session.ui.token}});
      const headers: Record<string, string> = {'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store'};
      for (const name of ['content-disposition', 'x-content-type-options', 'content-security-policy', 'referrer-policy', 'cross-origin-resource-policy']) {
        const value = upstream.headers.get(name);
        if (value) headers[name] = value;
      }
      res.writeHead(upstream.status, headers);
      res.end(Buffer.from(await upstream.arrayBuffer()));
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      json(res, code === 'conflict' ? 409 : 400, {message: error instanceof Error ? error.message : 'Demo request failed.'});
    }
  });
  const sweep = setInterval(() => {
    for (const [id, session] of sessions) if (!session.busy && Date.now() - session.seen > 30 * 60_000) { sessions.delete(id); dispose(session); }
  }, 60_000);
  sweep.unref();
  server.listen(options.port, options.host);
  return {server, close() { closing = true; clearInterval(sweep); server.closeAllConnections(); server.close(); for (const session of sessions.values()) dispose(session); sessions.clear(); }};
}
