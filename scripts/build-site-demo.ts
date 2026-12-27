// Export only fictional scratch data. This is a site build step, never a live runtime.
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {demoReadKey, type DemoRead, type StaticDemoNode} from './demo/static-contract.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(repo, 'site/static/demo-assets');
const scratch = mkdtempSync(join(tmpdir(), 'staple-site-demo-'));
for (const key of Object.keys(process.env)) if (key.startsWith('STAPLE_')) delete process.env[key];
process.env.STAPLE_HOME = join(scratch, 'home');
// The demo shows the unified workflow: its Labs flag is on in this scratch home only.
(await import('./demo/labs.js')).enableDemoLabs();
const {billingSource} = await import('./demo/coordination.js');
const {createSession, dispose} = await import('./demo/gateway.js');
const {DEMO_GITHUB_CONNECTION, DEMO_GITHUB_TARGET} = await import('./demo/fixtures.js');
const {ExternalLinkStore} = await import('../src/core/integrations/link-store.js');
const nodeId = (actions: string[]) => actions.length ? createHash('sha256').update(actions.join('/')).digest('hex').slice(0, 20) : 'start';
const written = new Set<string>();
function data(value: DemoRead): string {
  const body = JSON.stringify(value);
  const hash = createHash('sha256').update(body).digest('hex').slice(0, 24);
  if (!written.has(hash)) { writeFileSync(join(output, 'data', `${hash}.json`), body); written.add(hash); }
  return hash;
}
const finished = new Set<string>();
const tour = ['tour-roadmap', 'tour-feature', 'tour-work', 'tour-tasks', 'tour-graph', 'tour-milestones', 'tour-review', 'tour-answers', 'tour-milestone', 'tour-milestone-map'];
const suffix = ['shape', 'scaffold', 'github', 'link', 'estimate', 'queue', 'continue', 'inbox', 'approve-inbox', 'milestone', 'autopilot', 'finish-run', 'close', 'analytics', 'history', 'analytics-return'];
try {
  execFileSync(process.execPath, [join(repo, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'src/ui/app/vite.config.ts'], {cwd: repo, stdio: 'inherit'});
  rmSync(output, {recursive: true, force: true});
  for (const directory of ['nodes', 'data', 'app']) mkdirSync(join(output, directory), {recursive: true});
  cpSync(join(repo, 'src/ui/app/dist'), join(output, 'app'), {recursive: true});
  const bridge = '<script src="../static-workspace.js"></script>';
  const app = readFileSync(join(output, 'app/index.html'), 'utf8');
  // Clean-URL redirects for .html can discard the query that selects a view
  // and admits the app. .htm is served as HTML without that redirect.
  rmSync(join(output, 'app/index.html'));
  writeFileSync(join(output, 'app/workspace.htm'), app.replace('<head>', `<head>${bridge}`));
  await build({entryPoints: [join(repo, 'scripts/demo/static-client.ts')], outdir: output, bundle: true, format: 'esm', target: 'es2022'});
  await build({entryPoints: [join(repo, 'scripts/demo/static-workspace.ts')], outdir: output, bundle: true, format: 'iife', target: 'es2022'});
  const styles = [...app.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)].map(match => match[0].replaceAll('./assets/', './app/assets/')).join('');
  writeFileSync(join(output, 'shell.htm'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Try Staple</title>${styles}<link rel="stylesheet" href="./static-client.css"></head><body><div id="demo-root"></div><script type="module" src="./static-client.js"></script></body></html>`);

  const flows: string[][] = [['tour', ...tour]];
  for (const path of ['markdown', 'ideas']) for (const permission of ['owners', 'everyone']) for (const expiry of ['day', 'week']) {
    flows.push(path === 'markdown'
      ? ['markdown', 'brainstorm', permission, expiry, 'resume', 'source', 'skill', 'import', ...suffix]
      : ['ideas', 'brainstorm', permission, expiry, 'skill', ...suffix]);
  }
  for (const flow of flows) {
    const session = await createSession(scratch);
    const prefix: string[] = [];
    try {
      for (const action of [...flow, null]) {
        const id = nodeId(prefix);
        if (!finished.has(id)) {
          const snapshot = session.scenario.snapshot();
          const node: StaticDemoNode = {snapshot, trail: prefix.map((_, index) => nodeId(prefix.slice(0, index + 1))), reads: {}, next: Object.fromEntries(snapshot.replies.map(reply => [reply.id, nodeId([...prefix, reply.id])]))};
          const capture = async (path: string) => {
            const response = await fetch(`http://127.0.0.1:${session.port}${path}`, {headers: {'x-staple-token': session.ui.token}});
            const body: unknown = await response.json();
            node.reads[demoReadKey(path)] = data({status: response.status, body});
            return body;
          };
          for (const route of ['/api/bootstrap', '/api/poll', '/api/settings', '/api/issues', '/api/graph', '/api/projects', '/api/plan', '/api/plan-files', '/api/attention', '/api/inbox', '/api/queues', '/api/queues?summary=1', '/api/queue', '/api/milestones?all=1', '/api/runs', '/api/overlaps', '/api/calibration', '/api/cloud/status', '/api/cloud/shared-workspaces', '/api/members-cache', '/api/labs', '/api/plan?summary=started', '/api/plan?scope=all', '/api/plan?scope=all&summary=started', '/api/flows/waiting', '/api/flows', '/api/flow?flow=staple-default', '/api/flow/versions?flow=staple-default', '/api/flow/editor', '/api/flow/tickets?flow=staple-default']) await capture(route);
          if (snapshot.coordination) {
            await capture('/api/source-repositories');
            await capture('/api/retractable');
            const {source, invoice, page, email, meter, followUp} = snapshot.coordination;
            const producer = session.store.getIssue(source);
            const detect = new URLSearchParams({ref: producer.id, type: billingSource.kind, repo: billingSource.repository});
            for (const path of billingSource.paths) detect.append('path', path);
            await capture(`/api/sources/detect?${detect}`);
            // Every selection in the small review, with and without folded files.
            const selections: string[][] = [[]];
            for (const ref of [invoice, page, email, meter, ...(followUp ? [followUp] : [])]) {
              selections.push(...selections.map(group => [...group, ref]));
            }
            for (const group of selections) for (const all of ['', '&all=1']) {
              const path = `/api/sources/change?source=${source}${group.length ? '&for=' + group.join(',') : ''}${all}`;
              const change = await capture(path) as {state: string; fromLabel: string; toLabel: string};
              if (change.state !== 'ready') throw new Error(`Billing comparison unavailable for ${path}`);
              // The dialog can name the same range explicitly when it reopens a review.
              const hash = node.reads[demoReadKey(path)]!;
              for (const suffix of [`&from=${change.fromLabel}`, `&to=${change.toLabel}`, `&from=${change.fromLabel}&to=${change.toLabel}`]) {
                node.reads[demoReadKey(path + suffix)] = hash;
              }
            }
          }
          await capture('/api/flow-settings');
          // Include every fictional record, including the rows opened from Analytics.
          const records = session.store.listIssues({includeResolved: true});
          const refs = new Set(records.flatMap(issue => [issue.id, ...(issue.identifier ? [issue.identifier] : [])]));
          // Ideas are opened by id and by number (a Roadmap row, a Map node).
          for (const idea of session.store.plan().view().ideas) { refs.add(idea.id); if (idea.number) refs.add(idea.number); }
          if (snapshot.idea) refs.add(snapshot.idea);
          for (const ref of refs) {
            const query = `ref=${encodeURIComponent(ref)}`;
            await capture(`/api/issue?${query}`);
            await capture(`/api/plan-idea?${query}`);
            await capture(`/api/forecast?${query}`);
            await capture(`/api/timing/quality?parent=${encodeURIComponent(ref)}&limit=1`);
            await capture(`/api/agent-context?${query}`);
            await capture(`/api/agent-context?${query}&documents=1`);
            await capture(`/api/events?issue=${encodeURIComponent(ref)}`);
            await capture(`/api/graph?root=${encodeURIComponent(ref)}`);
            for (const doc of session.store.listDocuments(ref)) {
              await capture(`/api/document?${query}&key=${encodeURIComponent(doc.key)}`);
              await capture(`/api/revisions?${query}&key=${encodeURIComponent(doc.key)}`);
              for (const revision of session.store.listDocumentRevisions(ref, doc.key)) await capture(`/api/document?${query}&key=${encodeURIComponent(doc.key)}&revision=${revision.revision}`);
            }
            if (!session.store.listDocuments(ref).some(doc => doc.key === 'worklog')) await capture(`/api/document?${query}&key=worklog`);
            for (const file of session.store.listFiles(ref)) {
              const response = await fetch(`http://127.0.0.1:${session.port}/api/file?id=${file.id}`, {headers: {'x-staple-token': session.ui.token}});
              node.reads[demoReadKey(`/api/file?id=${file.id}`)] = data({status: response.status, body: Buffer.from(await response.arrayBuffer()).toString('base64'), encoding: 'base64', contentType: response.headers.get('content-type') ?? 'application/octet-stream'});
            }
            if (snapshot.coordination && session.store.getIssue(ref).kind !== 'idea') {
              for (const blocks of ['', 'sources-current', 'verified-current', 'checkpoints-met', 'sources-current,verified-current,checkpoints-met']) {
                await capture(`/api/flow-gates/check?${query}${blocks ? '&blocks=' + blocks : ''}`);
              }
            }
            if (session.store.getIssue(ref).kind === 'milestone') await capture(`/api/milestone?${query}`);
            node.reads[demoReadKey('/api/integrations/read', {action: 'list', ref})] = data({status: 200, body: new ExternalLinkStore(session.store).list(ref)});
          }
          const run = new URL(snapshot.location, 'http://demo.invalid').searchParams.get('run');
          if (run) await capture(`/api/run?id=${encodeURIComponent(run)}`);
          await capture('/api/analytics/cost-model');
          const wrappedYears = await capture('/api/analytics/wrapped/years?scope=launchpad&tz=UTC') as {years?: Array<{year: number}>};
          const now = new Date();
          const today = now.toISOString().slice(0, 10); // Exported reports use tz=UTC.
          const currentYear = Number(today.slice(0, 4));
          const exportYears = new Set<number>([currentYear, ...(wrappedYears?.years ?? []).map(row => row.year)]);
          for (const year of exportYears) {
            for (const edition of ['overall', 'workspace', 'ai'] as const) {
              await capture(`/api/analytics/wrapped?scope=launchpad&year=${year}&edition=${edition}&tz=UTC`);
            }
          }
          const periods = ['', ...[7, 30, 90].map(days => `&from=${new Date(Date.parse(today) - (days - 1) * 86_400_000).toISOString().slice(0, 10)}&to=${today}`), `&from=${today.slice(0, 4)}-01-01&to=${today}`];
          for (const period of periods) {
            for (const route of ['/api/analytics', '/api/analytics/flows', '/api/analytics/roi']) await capture(`${route}?scope=launchpad&tz=UTC${period}`);
            for (const roleId of ['software-engineer', 'design-engineer', 'technical-writer']) await capture(`/api/analytics/roi/tickets?scope=launchpad&roleId=${roleId}&tz=UTC${period}`);
          }
          const connected = session.scenario.mockGitHubConnected;
          for (const [action, body] of Object.entries({
            connections: {connections: connected ? [DEMO_GITHUB_CONNECTION] : [], detected: [], counts: {}, execution: 'local', pollIntervalSeconds: 60},
            mapping: {workspaces: [{workspace: 'launchpad', targets: connected ? [{...DEMO_GITHUB_TARGET, key: 'github.com/4242', connectionId: 'demo-github'}] : []}]},
            health: {health: connected ? [DEMO_GITHUB_CONNECTION.health] : [], pollIntervalSeconds: 60}, counts: {},
          })) node.reads[demoReadKey('/api/integrations/read', {action})] = data({status: 200, body});
          node.reads['/api/cloud/workspace/join/offer'] = data({status: 200, body: {slug: 'launchpad', repositoryId: null, endpoint: null, connected: false, removedBy: null}});
          node.reads['/api/update'] = data({status: 200, body: {
            state: 'unmanaged', running: {version: '0.6.0', commit: null, channel: 'stable'}, selected: null, externalSwap: null,
            installMode: 'source', canSelfUpdate: false, manualCommand: 'npx -y staple-cli@latest install --yes', hostName: 'demo',
            nodeVersion: '22.0.0', config: {check: false, checkAnsweredAt: null, checkConsentedAt: null, channel: 'stable', mode: 'ask', idleWindow: null, followHub: false, retainVersions: 5, registry: 'https://registry.npmjs.org', requireSignatures: true},
            consent: 'unanswered', latest: null, releases: [], installedReleases: [], docsOrigin: 'https://staple.build', available: false,
            progress: null, lock: null, lastRollback: null, skippedVersion: null, snoozedUntil: null, dismissedNoticeVersion: null,
            updatedBannerUntil: null, downloadedRelease: null, lastCheckedAt: null, checkFailed: false, preflightSummary: null,
            blockers: [], warnings: [], skills: {bundled: {version: '0.6.0'}, skills: [], repoLocal: []}, installedVersions: [], history: [],
          }});
          node.reads['/api/update/fleet'] = data({status: 200, body: null});
          writeFileSync(join(output, 'nodes', `${id}.json`), JSON.stringify(node));
          finished.add(id);
        }
        if (action) { await session.scenario.act(action, session.scenario.snapshot().revision); prefix.push(action); }
      }
    } finally { dispose(session); }
  }
  // Every advertised reply must have a generated destination, including all answers.
  for (const id of finished) {
    const node = JSON.parse(readFileSync(join(output, 'nodes', `${id}.json`), 'utf8')) as StaticDemoNode;
    for (const target of Object.values(node.next)) if (!finished.has(target)) throw new Error(`Missing walkthrough destination: ${target}`);
  }
  console.log(`Exported ${finished.size} guided steps and ${written.size} deduplicated fictional responses.`);
} finally { rmSync(scratch, {recursive: true, force: true}); }
