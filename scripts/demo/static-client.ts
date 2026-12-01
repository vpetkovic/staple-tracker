/// <reference lib="dom" />
import {StaticDemoSession, type DemoRead, type StaticDemoNode} from './static-contract.js';

const base = new URL('./', import.meta.url);
const session = new StaticDemoSession(async id => {
  const response = await fetch(new URL(`nodes/${id}.json`, base));
  if (!response.ok) throw new Error('Could not load this walkthrough step. Try again.');
  return response.json() as Promise<StaticDemoNode>;
});
await session.start();
window.stapleDemo = {
  home: new URL('../', base).href,
  location: path => {
    const query = new URL(path, base).searchParams;
    // The real app's initial token screen needs a token-shaped marker. The
    // transport never authenticates or sends this public demo marker anywhere.
    query.set('token', 'static-demo');
    return new URL(`app/workspace.html?${query}`, base).href;
  },
  async request(path, body) { return path === '/demo/state' ? session.snapshot() : session.move(path, body ?? {}); },
  async read(path, init) {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as {action?: unknown; ref?: unknown} : undefined;
    const allowed = method === 'GET' || (method === 'POST' && new URL(path, base).pathname === '/api/integrations/read');
    const hash = allowed ? session.read(path, body) : null;
    if (!hash) return new Response(JSON.stringify({code: 'demo_read_only', message: 'Use the guided conversation to change the demo workspace.'}), {status: 409, headers: {'content-type': 'application/json'}});
    const response = await fetch(new URL(`data/${hash}.json`, base));
    if (!response.ok) throw new Error('Could not load demo data. Reload to retry.');
    const read = await response.json() as DemoRead;
    if (read.encoding === 'base64') return new Response(Uint8Array.from(atob(String(read.body)), value => value.charCodeAt(0)), {status: read.status, headers: {'content-type': read.contentType ?? 'application/octet-stream'}});
    return new Response(JSON.stringify(read.body), {status: read.status, headers: {'content-type': 'application/json'}});
  },
};
await import('./client.js');
