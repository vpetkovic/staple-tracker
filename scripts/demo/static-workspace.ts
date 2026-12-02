/// <reference lib="dom" />
import {demoReadKey, type StaticDemoNode} from './static-contract.js';
import {staticReader} from './static-reader.js';

// A workspace can be restored or opened independently of its conversation frame.
// Its URL selects an immutable fictional snapshot; no parent window is required.
const base = new URL('./', (document.currentScript as HTMLScriptElement).src);
const params = new URLSearchParams(location.search);
const selected = params.get('demo-node') ?? 'start';
const id = /^(?:start|[a-f0-9]{20})$/.test(selected) ? selected : 'start';
// An orphan workspace is not a standalone demo: recover the conversation,
// its Back history and a visible exit instead of stranding the visitor here.
if (parent === window || !parent.stapleDemo) {
  const walkthrough = new URL('../demo', base);
  params.delete('token');
  params.set('demo-node', id);
  params.set('demo-agent', 'collapsed');
  walkthrough.search = params.toString();
  location.replace(walkthrough.href);
}
const nativeFetch = window.fetch.bind(window);
let node: Promise<StaticDemoNode> | undefined;
const read = staticReader(base, async (path, body) => {
  node ??= nativeFetch(new URL(`nodes/${id}.json`, base), {cache: 'no-store'}).then(response => {
    if (!response.ok) throw new Error('Could not load this demo workspace. Reload to retry.');
    return response.json() as Promise<StaticDemoNode>;
  });
  return (await node).reads[demoReadKey(path, body)] ?? null;
});
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  return url.origin === location.origin && url.pathname.startsWith('/api/') ? read(url.href, init) : nativeFetch(input, init);
};
// The app's boot gate needs only a public marker, including after a restored URL
// has had its original marker removed. It never authenticates a real API request.
params.set('token', 'static-demo');
history.replaceState(history.state, '', `${location.pathname}?${params}${location.hash}`);
