/// <reference lib="dom" />
import {SKILL_COMMAND} from './fixtures.js';
import type {DemoSnapshot} from './protocol.js';
import './client.css';
import type {DemoTracker} from './analytics.js';

declare global {
  interface Window {
    stapleDemo?: {
      track?: DemoTracker;
      home: string;
      location(path: string): string;
      request(path: string, body?: {id?: unknown; revision?: unknown}): Promise<DemoSnapshot>;
      read(path: string, init?: RequestInit): Promise<Response>;
    };
  }
}

const root = document.getElementById('demo-root')!;
root.innerHTML = `<header class="demo-bar"><strong>staple <span> / try it yourself</span></strong><span id="demo-counter" class="demo-counter"></span><span class="demo-disclosure">Real demo workspace · simulated agent and coding</span><button id="demo-back" type="button" disabled>← Back</button><button id="demo-reset" type="button">Start over</button></header>
<iframe id="demo-app" title="Staple demo workspace" class="demo-app"></iframe>
<section id="demo-files" class="demo-file-workspace" aria-label="Demo Markdown plan" hidden><aside><p class="demo-file-kicker">LAUNCHPAD / PLANS</p><h1>Plan with your agent</h1><p>Context, steps and verification in one plan. Your answers update this document.</p><nav id="demo-file-list" aria-label="Plan document"></nav><p class="demo-file-note">Authored demo plan · simulated writes<br>No changes to your repository.</p></aside><main class="demo-file-editor"><header><strong id="demo-file-name"></strong><span>Markdown preview</span></header><pre id="demo-file-body" tabindex="0" aria-label="Markdown file contents"></pre></main></section>
<section class="demo-terminal" aria-label="Simulated agent conversation"><header class="demo-terminal-header"><span class="demo-dot"></span><strong>Agent session</strong><span id="demo-agent-mode" class="demo-simulated">SIMULATED</span><button id="demo-toggle" type="button" aria-controls="demo-content" aria-expanded="true" aria-label="Minimize agent conversation">−</button></header>
<div id="demo-content"><div class="demo-context">Choose what to say next and watch the plan and workspace update.</div><div id="demo-messages" class="demo-messages" tabindex="0" aria-label="Conversation history"></div><div class="demo-compose"><p id="demo-status" role="status"></p><section id="demo-estimate" aria-label="Plan estimates" hidden></section><div id="demo-replies" aria-label="Suggested replies"></div><div class="demo-tools"><button id="demo-inspect" type="button">Inspect in Staple ↗</button><span id="demo-step"></span></div></div></div></section>`;
let frame = document.getElementById('demo-app') as HTMLIFrameElement;
if (window.stapleDemo) {
  const brand = root.querySelector('.demo-bar strong')!;
  const link = document.createElement('a');
  link.href = window.stapleDemo.home; link.target = '_top'; link.textContent = 'staple';
  link.style.cssText = 'color:inherit;text-decoration:none';
  brand.firstChild?.replaceWith(link);
  const exit = document.createElement('a');
  exit.href = window.stapleDemo.home; exit.target = '_top'; exit.textContent = 'Exit demo'; exit.className = 'demo-exit';
  root.querySelector('.demo-bar')!.append(exit);
}
const terminal = root.querySelector<HTMLElement>('.demo-terminal')!;
const messages = document.getElementById('demo-messages')!;
const replies = document.getElementById('demo-replies')!;
const status = document.getElementById('demo-status')!;
const toggle = document.getElementById('demo-toggle') as HTMLButtonElement;
let snapshot: DemoSnapshot | null = null;
let busy = false;
let minimized = false;
let selectedFile = 'plan.md';
const fileSurface = document.getElementById('demo-files')!;
const inspect = document.getElementById('demo-inspect') as HTMLButtonElement;
function showFile(name: string) {
  const file = snapshot?.files.find(item => item.name === name);
  if (!file) return;
  selectedFile = name;
  document.getElementById('demo-file-name')!.textContent = name;
  const body = document.getElementById('demo-file-body')!;
  body.replaceChildren();
  // Render only local demo-file links. All other content stays plain text.
  let cursor = 0;
  for (const match of file.content.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
    body.append(document.createTextNode(file.content.slice(cursor, match.index)));
    const target = match[2]!;
    if (snapshot!.files.some(item => item.name === target)) {
      const link = document.createElement('button'); link.type = 'button'; link.className = 'demo-file-link';
      link.textContent = match[0]; link.onclick = () => { showFile(target); body.focus({preventScroll: true}); }; body.append(link);
    } else body.append(document.createTextNode(match[0]));
    cursor = match.index! + match[0].length;
  }
  body.append(document.createTextNode(file.content.slice(cursor)));
  for (const button of document.querySelectorAll<HTMLButtonElement>('#demo-file-list button')) button.setAttribute('aria-current', String(button.textContent === name));
  body.scrollTop = 0;
}

function minimize(value: boolean) {
  minimized = value;
  document.getElementById('demo-content')!.hidden = value;
  terminal.classList.toggle('demo-minimized', value);
  root.classList.toggle('demo-agent-collapsed', value);
  toggle.textContent = value ? '+' : '−';
  toggle.setAttribute('aria-expanded', String(!value));
  toggle.setAttribute('aria-label', value ? 'Expand agent conversation' : 'Minimize agent conversation');
}
toggle.onclick = () => minimize(!minimized);
if (new URLSearchParams(location.search).get('demo-agent') === 'collapsed') minimize(true);
terminal.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !minimized) { minimize(true); toggle.focus(); }
});
function show(next: DemoSnapshot, navigate: boolean) {
  snapshot = next;
  (document.getElementById('demo-back') as HTMLButtonElement).disabled = busy || !next.canGoBack;
  document.getElementById('demo-agent-mode')!.textContent = next.skillInstalled ? 'SIMULATED · STAPLE SKILL' : 'SIMULATED · NO SKILL';
  messages.replaceChildren(...next.messages.map(message => {
    const item = document.createElement('div'); item.className = `demo-message demo-${message.role === 'terminal' ? 'command' : message.role}`;
    const label = document.createElement('span'); label.textContent = message.role === 'you' ? 'you' : message.role === 'staple' ? 'using staple' : message.role === 'files' ? 'plan.md' : message.role === 'terminal' ? 'simulated terminal' : 'agent';
    const text = document.createElement(message.role === 'staple' || message.role === 'files' || message.role === 'terminal' ? 'pre' : 'p'); text.textContent = message.text;
    item.append(label, text); return item;
  }));
  replies.replaceChildren(...next.replies.map(reply => {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = reply.text;
    button.disabled = busy; button.onclick = () => {
      if (busy || !snapshot) return;
      window.stapleDemo?.track?.({event: 'demo_reply_clicked', reply_id: reply.id}, snapshot);
      void act(reply.id);
    }; return button;
  }));
  status.textContent = next.stage === 'analytics-return' ? 'Walkthrough complete. Inspect the workspace, or start over to try another path.' : 'Your reply';
  const stepLabel = `Step ${next.stepNumber}${next.totalSteps ? ` of ${next.totalSteps}` : ''}`;
  document.getElementById('demo-counter')!.textContent = stepLabel;
  document.getElementById('demo-step')!.textContent = `${stepLabel} · ${next.progress}`;
  const sample = ['analytics-history', 'analytics-return'].includes(next.stage);
  root.classList.toggle('demo-sample-history', sample);
  if (sample) document.getElementById('demo-agent-mode')!.textContent = 'SIMULATED · 90-DAY HISTORY';
  root.querySelector('.demo-disclosure')!.textContent = sample ? 'Fictional 90-day history · assumed costs' : 'Real demo workspace · simulated agent and coding';
  const estimate = document.getElementById('demo-estimate')!;
  estimate.hidden = next.stage !== 'estimated';
  estimate.replaceChildren();
  if (next.stage === 'estimated' && next.estimate) {
    const duration = (seconds: number | null) => seconds === null ? 'Not estimated' : `${Math.floor(seconds / 3600) ? `${Math.floor(seconds / 3600)}h ` : ''}${seconds % 3600 ? `${Math.round(seconds % 3600 / 60)}m` : ''}`.trim() || '0m';
    const table = document.createElement('table');
    const caption = document.createElement('caption'); caption.textContent = 'Sample plan estimates'; table.append(caption);
    for (const item of next.estimate.items) {
      const row = table.insertRow(); const name = document.createElement('th'); name.scope = 'row'; name.textContent = item.title;
      const amount = document.createElement('td'); amount.textContent = duration(item.seconds); row.append(name, amount);
    }
    const total = document.createElement('p'); total.textContent = `Total planned effort: ${duration(next.estimate.totalSeconds)}`;
    estimate.append(table, total);
  }
  const viewingFiles = next.activeFile !== null;
  fileSurface.hidden = !viewingFiles;
  frame.hidden = viewingFiles;
  inspect.textContent = viewingFiles ? 'Inspect the plan ↗' : 'Inspect in Staple ↗';
  document.getElementById('demo-file-list')!.replaceChildren(...next.files.map(file => {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = file.name;
    button.onclick = () => showFile(file.name); return button;
  }));
  if (viewingFiles) {
    showFile(next.files.some(file => file.name === selectedFile) ? selectedFile : next.activeFile!);
  }
  if (navigate && !viewingFiles) {
    cancelArrival();
    themeObserver?.disconnect();
    // Discard the old app before clearing its remembered Plan selection: reset
    // and Back recreate records, so saved IDs belong to the previous workspace.
    const arrival = frame.cloneNode(false) as HTMLIFrameElement;
    arrival.addEventListener('load', onFrameLoad);
    frame.replaceWith(arrival);
    frame = arrival;
    try { localStorage.removeItem('staple:plan:v1:launchpad'); } catch { /* Storage may be blocked. */ }
    frame.src = window.stapleDemo?.location(next.location) ?? next.location;
  }
  requestAnimationFrame(() => { messages.scrollTop = messages.scrollHeight; });
}
// The app owns its tabs. Wait for the requested panel to mount, then make
// one arrival selection. Stop observing so inspection stays under the visitor’s control.
let cancelArrival = () => {};
let themeObserver: MutationObserver | null = null;
function followFrameTheme() {
  themeObserver?.disconnect();
  const page = frame.contentDocument?.documentElement;
  if (!page) return;
  const sync = () => document.documentElement.classList.toggle('dark', page.classList.contains('dark'));
  themeObserver = new MutationObserver(sync);
  themeObserver.observe(page, {attributes: true, attributeFilter: ['class']});
  sync();
}
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
function initialTheme() {
  let choice: string | null = null;
  try { choice = localStorage.getItem('staple:theme:v2'); } catch { /* Follow system. */ }
  document.documentElement.classList.toggle('dark', choice === 'dark' || (choice !== 'light' && systemTheme.matches));
}
initialTheme();
// A different tab may update the persisted choice while the file view is open.
window.addEventListener('storage', event => { if (event.key === 'staple:theme:v2') initialTheme(); });
systemTheme.addEventListener('change', initialTheme);
function onFrameLoad() {
  cancelArrival();
  followFrameTheme();
  const tabId = snapshot?.tab;
  const doc = frame.contentDocument;
  if (!tabId || !doc) return;
  const revision = snapshot?.revision;
  const observer = new MutationObserver(select);
  const timeout = window.setTimeout(() => observer.disconnect(), 15_000);
  cancelArrival = () => { observer.disconnect(); window.clearTimeout(timeout); };
  function select() {
    if (snapshot?.revision !== revision) { cancelArrival(); return; }
    const tab = doc!.querySelector<HTMLButtonElement>(`[role="tab"][id$="-trigger-${tabId}"]`);
    if (!tab) return;
    if (tab.getAttribute('data-state') !== 'active') {
      const win = frame.contentWindow!;
      win.dispatchEvent(new CustomEvent('staple:detail-open-tab', {detail: tabId}));
    }
    const panel = doc!.querySelector<HTMLElement>(`[role="tabpanel"][data-state="active"][id$="-content-${tabId}"]`);
    if (!panel) return;
    if (tabId === 'documents') {
      const worklog = [...panel.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Worklog');
      worklog?.click();
    }
    tab.scrollIntoView({block: 'nearest', inline: 'nearest'});
    panel.style.scrollMarginTop = `${tab.closest('[data-detail-tabs]')?.getBoundingClientRect().height ?? 0}px`;
    panel.scrollIntoView({block: 'start'});
    cancelArrival();
  }
  observer.observe(doc, {childList: true, subtree: true, attributes: true, attributeFilter: ['data-state']});
  select();
}
async function request(path: string, body?: unknown): Promise<DemoSnapshot> {
  if (window.stapleDemo) return window.stapleDemo.request(path, body as {id?: unknown; revision?: unknown} | undefined);
  const response = await fetch(path, body === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json', 'x-demo-action': '1'}, body: JSON.stringify(body)});
  const data = await response.json() as DemoSnapshot & {message?: string};
  if (!response.ok) throw new Error(data.message ?? 'The demo could not continue.');
  return data;
}
function setBusy(value: boolean) {
  busy = value;
  for (const button of root.querySelectorAll<HTMLButtonElement>('#demo-replies button, #demo-reset')) button.disabled = value;
  (document.getElementById('demo-back') as HTMLButtonElement).disabled = value || !snapshot?.canGoBack;
}
function focusReply() { (replies.querySelector<HTMLButtonElement>('button') ?? inspect).focus({preventScroll: true}); }
async function act(id: string, path = '/demo/action') {
  if (!snapshot || busy) return;
  setBusy(true); status.textContent = 'Agent is updating the demo…';
  try {
    if (id === 'skill') {
      const output = document.createElement('pre'); output.className = 'demo-install-output';
      output.textContent = `$ ${SKILL_COMMAND}\nResolving skill package…`;
      replies.replaceChildren(output);
    }
    show(await request(path, {id, revision: snapshot.revision}), true);
    if (id === 'skill') {
      const output = [...messages.querySelectorAll<HTMLElement>('.demo-command pre')].at(-1);
      if (output) {
        const lines = output.textContent!.split('\n');
        output.textContent = lines[0]!;
        // Reveal the simulated install output in order, keeping the next action
        // disabled until the new session has visibly loaded the skill.
        for (let index = 1; index < lines.length; index++) {
          await new Promise(resolve => window.setTimeout(resolve, 140));
          output.textContent += `\n${lines[index]}`;
          messages.scrollTop = messages.scrollHeight;
        }
      }
    }
  } catch (error) {
    // A response can be lost after the store committed. Reconcile before
    // offering the old reply again, rather than trapping the visitor on 409.
    try {
      const latest = await request('/demo/state');
      if (latest.revision !== snapshot.revision) { show(latest, true); return; }
      show(latest, false);
    } catch { if (snapshot) show(snapshot, false); }
    status.textContent = error instanceof Error ? error.message : 'Could not continue. Try again.';
  }
  finally { setBusy(false); focusReply(); }
}
document.getElementById('demo-back')!.onclick = () => void act('back', '/demo/back');
document.getElementById('demo-reset')!.onclick = () => { selectedFile = 'plan.md'; minimize(false); void act('reset', '/demo/reset'); };
inspect.onclick = () => {
  if (snapshot) window.stapleDemo?.track?.({event: 'demo_inspect_clicked', surface: fileSurface.hidden ? 'workspace' : 'plan'}, snapshot);
  minimize(true);
  if (!fileSurface.hidden) document.getElementById('demo-file-body')!.focus({preventScroll: true}); else frame.focus();
};
try {
  show(await request('/demo/state'), true);
  window.stapleDemo?.track?.({event: 'demo_opened'}, snapshot!);
}
catch (error) { status.textContent = `Could not open the demo: ${String(error)}. Reload this page to retry.`; }
