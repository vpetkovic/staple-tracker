/// <reference lib="dom" />
import {StaticDemoSession, type StaticDemoNode} from './static-contract.js';
import {staticReader} from './static-reader.js';

const base = new URL('./', import.meta.url);
const session = new StaticDemoSession(async id => {
  const response = await fetch(new URL(`nodes/${id}.json`, base), {cache: 'no-store'});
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
    query.set('demo-node', session.position);
    return new URL(`app/workspace.htm?${query}`, base).href;
  },
  async request(path, body) { return path === '/demo/state' ? session.snapshot() : session.move(path, body ?? {}); },
  read: staticReader(base, (path, body) => session.read(path, body)),
};
await import('./client.js');
