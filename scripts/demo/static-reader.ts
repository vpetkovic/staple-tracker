import type {DemoRead} from './static-contract.js';

/** Shared by the conversation and the independently loaded workspace. */
export function staticReader(base: URL, lookup: (path: string, body?: {action?: unknown; ref?: unknown}) => Promise<string | null> | string | null) {
  return async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as {action?: unknown; ref?: unknown} : undefined;
    const allowed = method === 'GET' || (method === 'POST' && new URL(path, base).pathname === '/api/integrations/read');
    const hash = allowed ? await lookup(path, body) : null;
    // A read the app makes that was not exported: said once, so the site check can fail on it.
    if (!hash && method === 'GET') console.warn(`demo read not exported: ${new URL(path, base).pathname}${new URL(path, base).search}`);
    if (!hash) return new Response(JSON.stringify({code: 'demo_read_only', message: 'Use the guided conversation to change the demo workspace.'}), {status: 409, headers: {'content-type': 'application/json'}});
    const response = await fetch(new URL(`data/${hash}.json`, base));
    if (!response.ok) throw new Error('Could not load demo data. Reload to retry.');
    const read = await response.json() as DemoRead;
    if (read.encoding === 'base64') return new Response(Uint8Array.from(atob(String(read.body)), value => value.charCodeAt(0)), {status: read.status, headers: {'content-type': read.contentType ?? 'application/octet-stream'}});
    return new Response(JSON.stringify(read.body), {status: read.status, headers: {'content-type': 'application/json'}});
  };
}
