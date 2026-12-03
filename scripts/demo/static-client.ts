/// <reference lib="dom" />
import {StaticDemoSession, type StaticDemoNode} from './static-contract.js';
import {staticReader} from './static-reader.js';
import {createDemoTracker, type DemoAnalyticsConfig} from './analytics.js';

// Replaced by the static exporter. No analytics configuration enters the real app.
declare const DEMO_POSTHOG_KEY: string;
declare const DEMO_POSTHOG_HOST: string;
const analyticsConfig: DemoAnalyticsConfig = {
  key: DEMO_POSTHOG_KEY, host: DEMO_POSTHOG_HOST,
  debug: new URLSearchParams(location.search).get('demo-analytics') === 'debug',
};
const track = createDemoTracker(analyticsConfig, async () => {
  const {initializePostHog} = await import('./posthog.js');
  return initializePostHog(analyticsConfig);
});

const base = new URL('./', import.meta.url);
const restore = new URLSearchParams(location.search);
const position = restore.get('demo-node') ?? 'start';
let initialRoute = restore.has('demo-node') ? restore : null;
const session = new StaticDemoSession(async id => {
  const response = await fetch(new URL(`nodes/${id}.json`, base), {cache: 'no-store'});
  if (!response.ok) throw new Error('Could not load this walkthrough step. Try again.');
  return response.json() as Promise<StaticDemoNode>;
});
await session.start(/^(?:start|[a-f0-9]{20})$/.test(position) ? position : 'start');
window.stapleDemo = {
  track,
  home: new URL('../', base).href,
  location: path => {
    const query = initialRoute ?? new URL(path, base).searchParams;
    initialRoute = null;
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
