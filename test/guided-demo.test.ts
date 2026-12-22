import {afterEach, describe, expect, it, vi, onTestFinished} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {listWorkspaceOverlaps} from '../src/core/coordination/overlap.js';
import {readSourceChange} from '../src/core/coordination/source-change.js';
import {heldMarks} from '../src/core/milestone-marks.js';
import {openDb} from '../src/core/db.js';
import {migrateWorkspace} from '../src/core/schema.js';
import {WorkspaceStore} from '../src/core/store.js';
import {ExternalLinkStore} from '../src/core/integrations/link-store.js';
import {seedDemoHistory} from '../scripts/demo/history.js';
import {readWorkspaceRows} from '../src/core/analytics/rows.js';
import {analyticsReport} from '../src/core/analytics/metrics.js';
import {nowMs} from '../src/core/types.js';
import {DemoScenario} from '../scripts/demo/scenario.js';
import {DEMO_ISSUE_URL, SKILL_COMMAND} from '../scripts/demo/fixtures.js';
import {TOUR_STEPS} from '../scripts/demo/tour.js';

const stores: WorkspaceStore[] = [];
function fixture() {
  const db = openDb(':memory:');
  migrateWorkspace(db);
  const store = new WorkspaceStore(db, 'launchpad', 'APP');
  stores.push(store);
  return {store, demo: new DemoScenario(store)};
}
afterEach(() => { for (const store of stores.splice(0)) store.db.close(); });
function act(demo: DemoScenario, id: string) { return demo.act(id, demo.snapshot().revision); }
async function actions(demo: DemoScenario, ids: string[]) { for (const id of ids) await act(demo, id); return demo.snapshot(); }
function brainstorm(demo: DemoScenario, permission = 'owners', expiry = 'week') {
  return actions(demo, ['ideas', 'brainstorm', permission, expiry]);
}
const markdownFlow = ['markdown', 'brainstorm', 'everyone', 'day', 'resume', 'source', 'skill', 'import'];
const execution = ['shape', 'scaffold', 'github', 'link', 'estimate', 'queue', 'continue'];

describe('conversation-driven real workspace demo', () => {
  it('generates three months of believable, isolated analytics and restores the write clock', () => {
    const {store} = fixture();
    const other = fixture();
    const realNow = Date.now();
    expect(seedDemoHistory(store, Date.parse('2026-12-01T12:00:00Z'))).toBe(60);
    const rows = readWorkspaceRows(store.db, {slug: 'launchpad', prefix: 'APP'});
    const report = analyticsReport([rows], {kind: 'workspace', workspaces: [{slug: 'launchpad', prefix: 'APP', available: true}]}, {from: '2026-09-03', to: '2026-12-01', now: '2026-12-01T12:00:00Z', tz: 'UTC'});
    expect(report.headline.done).toBe(66);
    expect(report.headline.agentHours).toBeGreaterThan(50);
    expect(report.headline.plannedHours).toBeGreaterThan(report.headline.agentHours);
    expect(report.agentTypes.length).toBeGreaterThanOrEqual(4);
    expect(new Set(rows.attempts.map(attempt => attempt.model)).size).toBeGreaterThanOrEqual(2);
    expect(nowMs()).toBeGreaterThanOrEqual(realNow);
    seedDemoHistory(store);
    expect(store.listIssues({includeResolved: true}).filter(issue => issue.labels.includes('demo-history') && issue.kind !== 'epic')).toHaveLength(60);
    expect(other.store.listIssues({includeResolved: true}).filter(issue => issue.labels.includes('demo-history'))).toHaveLength(0);
  });
  it('captures two ideas directly in Plan and never opens a Markdown surface on that path', async () => {
    const {store, demo} = fixture();
    const captured = await act(demo, 'ideas');
    expect(store.plan().view().ideas).toHaveLength(2);
    expect(store.plan().detail(captured.idea!).idea.maturity).toBe('raw');
    for (const id of ['brainstorm', 'everyone', 'day', 'skill', ...execution]) {
      const snapshot = await act(demo, id);
      expect(snapshot.files).toEqual([]);
      expect(snapshot.activeFile).toBeNull();
    }
    const detail = store.plan().detail(captured.idea!);
    expect(detail.questions.every(question => question.resolved)).toBe(true);
    expect(detail.decisions.join('\n')).toContain('Any team member');
    expect(detail.plan.acceptance.join('\n')).toContain('24 hours');
    const other = store.plan().view().ideas.find(idea => idea.title === 'Workspace activity digest')!;
    expect(store.plan().detail(other.id).idea.maturity).toBe('raw');
    expect(store.inbox().ready.some(issue => issue.id === other.id)).toBe(false);
    expect(store.listFiles(captured.idea!)).toEqual([]);
  });

  it('uses one realistic plan and adds the GitHub URL inline, retaining exactly that file on import', async () => {
    const {store, demo} = fixture();
    expect(demo.snapshot().replies.map(reply => reply.id)).toEqual(['markdown', 'ideas', 'tour']);
    const draft = await act(demo, 'markdown');
    expect(draft.files.map(file => file.name)).toEqual(['plan.md']);
    expect(draft.files[0]!.content).toContain('Who may invite is still open');
    const complete = await actions(demo, ['brainstorm', 'everyone', 'day']);
    expect(complete.files[0]!.content).toContain('## Implementation steps');
    expect(complete.files[0]!.content).toContain('## Verification');
    expect(complete.files[0]!.content).toContain('24 hours');
    expect(complete.files[0]!.content).toContain('- [ ]');
    expect(complete.messages.map(message => message.text).join(' ')).not.toContain('tasks.md');
    expect(store.plan().view().ideas).toHaveLength(0);
    expect((await act(demo, 'resume')).messages.at(-1)?.text).toContain('token model comes first');
    const sourced = await act(demo, 'source');
    expect(sourced.files.map(file => file.name)).toEqual(['plan.md']);
    expect(sourced.files[0]!.content).toContain(`[GitHub issue #42](${DEMO_ISSUE_URL})`);
    await expect(act(demo, 'import')).rejects.toThrow();
    const skilled = await act(demo, 'skill');
    expect(skilled.skillInstalled).toBe(true);
    expect(skilled.files).toEqual(sourced.files);
    expect(skilled.messages.find(message => message.role === 'terminal')?.text).toContain(SKILL_COMMAND);
    const imported = await act(demo, 'import');
    const detail = store.plan().detail(imported.idea!);
    expect(detail.plan.breakdown[1]?.dependsOn).toEqual(['model']);
    expect(detail.plan.breakdown[1]?.estimate).toBe('45m');
    expect(detail.missingForShaped).toEqual([]);
    const originals = store.listFiles(imported.idea!);
    expect(originals).toHaveLength(1);
    expect(store.readFile(originals[0]!.id).bytes.toString()).toBe(sourced.files[0]!.content);
    expect(new ExternalLinkStore(store).list(imported.idea!)).toEqual([]);
  });

  it('mock-connects GitHub after scaffold, then opens External links with the actual persisted association', async () => {
    const {store, demo} = fixture();
    await brainstorm(demo);
    await expect(act(demo, 'shape')).rejects.toThrow();
    const installed = await act(demo, 'skill');
    expect(installed.activeFile).toBeNull();
    expect(installed.messages.at(-1)?.text).toContain('follow the saved Plan');
    await act(demo, 'shape');
    const scaffolded = await act(demo, 'scaffold');
    expect(scaffolded.tab).toBe('external-links');
    expect(demo.mockGitHubConnected).toBe(false);
    expect(new ExternalLinkStore(store).list(scaffolded.idea!)).toEqual([]);
    await expect(act(demo, 'link')).rejects.toThrow();
    const connected = await act(demo, 'github');
    expect(demo.mockGitHubConnected).toBe(true);
    expect(connected.location).toContain('settings=integrations');
    expect(connected.tab).toBeNull();
    const linked = await act(demo, 'link');
    expect(linked.tab).toBe('external-links');
    expect(linked.location).toContain('view=tasks');
    const links = new ExternalLinkStore(store).list(linked.idea!);
    expect(links).toHaveLength(1);
    expect(links[0]?.resource.url).toBe(DEMO_ISSUE_URL);
    expect(links[0]?.resource.title).toBe('Team owners need invitation links');
    await expect(act(demo, 'continue')).rejects.toThrow();
    const estimated = await act(demo, 'estimate');
    expect(estimated.estimate?.totalSeconds).toBe(9900);
    expect(estimated.tab).toBe('analytics');
    expect(store.listIssues({parent: linked.idea!}).every(issue => issue.checkoutAgent === null)).toBe(true);
    expect((await act(demo, 'queue')).location).toBe('/app/?view=queue');
    expect(store.queue().effectiveQueue().next?.title).toBe('Model invitation tokens and expiry');
  });

  it('rejects stale submissions and keeps visitors isolated', async () => {
    const a = fixture(); const b = fixture();
    const first = await a.demo.act('ideas', 0);
    await expect(a.demo.act('ideas', 0)).rejects.toThrow();
    expect(a.store.plan().view().ideas).toHaveLength(2);
    expect(b.store.plan().view().ideas).toHaveLength(0);
    expect(first.messages.filter(message => message.role === 'you')).toHaveLength(1);
    expect(first.canGoBack).toBe(true);
    expect(b.demo.snapshot().canGoBack).toBe(false);
  });

  it.each(['ideas', 'markdown'] as const)('finishes the %s path through dependency handoffs, reviews and closure', async (path) => {
    const {store, demo} = fixture();
    if (path === 'ideas') { await brainstorm(demo); await act(demo, 'skill'); }
    else await actions(demo, markdownFlow);
    await actions(demo, execution);
    const epic = demo.snapshot().idea!;
    const first = demo.snapshot().task!;
    expect(store.getIssue(first).status).toBe('in_progress');
    expect(store.getDocument(first, 'worklog').body).toContain('## Next');
    expect((await act(demo, 'inbox')).location).toContain('view=inbox');
    expect(store.getIssue(first).status).toBe('in_review');
    await act(demo, 'approve-inbox');
    expect(store.getIssue(first).status).toBe('done');
    const milestone = await act(demo, 'milestone');
    const milestoneId = new URL(milestone.location, 'http://demo').searchParams.get('focus')!;
    expect(store.milestones().get(milestoneId).members).toHaveLength(1);
    const run = await act(demo, 'autopilot');
    const runId = new URL(run.location, 'http://demo').searchParams.get('run')!;
    const remaining = demo.snapshot().task!;
    expect(store.getIssue(remaining).status).toBe('in_progress');
    expect(run.replies.map(reply => reply.id)).toEqual(['finish-run']);
    const finished = await act(demo, 'finish-run');
    expect(finished.stage).toBe('epic-review');
    const children = store.listIssues({parent: epic, includeResolved: true});
    expect(children).toHaveLength(3);
    expect(children.every(task => task.status === 'done')).toBe(true);
    expect(finished.messages.filter(message => message.role === 'you' && /Approve/.test(message.text))).toHaveLength(1);
    expect(store.getIssue(epic).status).toBe('in_review');
    expect(store.runs().status(runId).run.state).toBe('completed');
    await act(demo, 'close');
    expect(store.getIssue(epic).status).toBe('done');
    expect(store.getIssue(milestoneId).status).toBe('done');
    const final = await act(demo, 'analytics');
    expect(final.location).toContain('view=analytics');
    expect(final.replies.map(reply => reply.id)).toEqual(['history']);
    const history = await act(demo, 'history');
    expect(history.location).toContain('period=90d');
    const samples = store.listIssues({includeResolved: true}).filter(issue => issue.labels.includes('demo-history'));
    expect(samples.length).toBeGreaterThanOrEqual(50);
    expect(samples.every(issue => issue.status === 'done')).toBe(true);
    expect(new Set(samples.map(issue => issue.completedAt!.slice(0, 7))).size).toBeGreaterThanOrEqual(3);
    const returned = await act(demo, 'analytics-return');
    expect(returned.location).toContain('lens=return');
    expect(returned.replies).toEqual([]);
    expect(returned.stepNumber).toBe(returned.totalSteps);
    expect(final.canGoBack).toBe(true);
  });

  it('tours an idea, a feature page, Tasks in List and Graph and a milestone on seeded real records', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tour-'));
    vi.stubEnv('STAPLE_HOME', home);
    onTestFinished(() => { vi.unstubAllEnvs(); rmSync(home, {recursive: true, force: true}); });
    const {store, demo} = fixture();
    const started = await act(demo, 'tour');
    expect(started).toMatchObject({path: 'tour', stage: 'tour-idea', totalSteps: TOUR_STEPS, files: [], tab: null, activeFile: null});
    const plan = store.plan();
    const idea = plan.detail(started.idea!).idea;
    expect(idea).toMatchObject({title: 'Weekly team digest', maturity: 'raw'});
    expect(new URL(started.location, 'http://demo').searchParams.get('issue')).toBe(started.idea);
    // Every feature state: shipped, started, shaped on Next, a planned sub-feature, raw, and an epic with no plan.
    const features = plan.view().ideas.map(item => plan.detail(item.id).idea);
    expect(features.map(feature => feature.maturity).sort()).toEqual(['raw', 'raw', 'shaped', 'shaped', 'shaped']);
    expect(plan.plainEpics().map(epic => epic.title)).toEqual(['Onboarding checklist']);
    const issues = store.listIssues({includeResolved: true});
    const byTitle = (title: string) => issues.find(issue => issue.title === title)!;
    expect(byTitle('Single sign-on').status).toBe('done');
    expect(byTitle('Usage-based billing').status).toBe('in_progress');
    expect(byTitle('Generate the monthly invoice')).toMatchObject({status: 'in_progress', checkoutAgent: 'claude'});
    expect(issues.filter(issue => issue.kind === 'task')).toHaveLength(8);
    expect(plan.view().horizons.filter(horizon => horizon.date !== null).map(horizon => horizon.name)).toEqual(['Now', 'Next']);
    // The milestone gathers work from two features without moving it.
    const milestone = store.milestones().get(byTitle('Spring release').id);
    expect(milestone.members.map(member => member.identifier)).toEqual([byTitle('Usage-based billing').identifier, byTitle('Show the first-run checklist').identifier]);
    expect(byTitle('Show the first-run checklist').parentId).toBe(byTitle('Onboarding checklist').id);
    const written = store.listEvents(0, 10_000).length;
    const addresses: Record<string, Record<string, string>> = {
      'tour-roadmap': {view: 'plan', 'plan-lens': 'horizons'},
      'tour-feature': {view: 'plan', 'plan-lens': 'horizons', issue: byTitle('Usage-based billing').identifier, page: 'full', tab: 'overview'},
      'tour-work': {view: 'plan', 'plan-lens': 'horizons', issue: byTitle('Usage-based billing').identifier, page: 'full', tab: 'work'},
      'tour-tasks': {view: 'tasks'},
      'tour-graph': {view: 'tasks', lens: 'graph'},
      'tour-milestones': {view: 'milestones'},
      'tour-review': {view: 'milestones', issue: byTitle('Spring release').identifier, page: 'full', tab: 'readiness'},
      'tour-answers': {view: 'milestones', issue: byTitle('Spring release').identifier, page: 'full', tab: 'readiness'},
      'tour-milestone': {view: 'milestones', issue: byTitle('Spring release').identifier, page: 'full', tab: 'overview'},
      'tour-milestone-map': {view: 'milestones', issue: byTitle('Spring release').identifier, page: 'full', tab: 'map'},
    };
    const progress: string[] = [started.progress];
    for (const [id, address] of Object.entries(addresses)) {
      const before = demo.snapshot();
      expect(before.replies.map(reply => reply.id)).toEqual([id]);
      const step = await act(demo, id);
      const reviews = store.listIssues({includeResolved: true}).filter(issue => issue.originKind === 'source_review');
      if (id === 'tour-milestones') expect(store.listEvents(0, 10_000)).toHaveLength(written);
      if (id === 'tour-review') {
        const change = await readSourceChange(store, {source: step.coordination!.source, forConsumers: [started.task!]});
        expect(change).toMatchObject({fromLabel: 'r1', toLabel: 'r3', matchedCount: 1, totalFiles: 2, sparedCount: 1});
        expect(change.consumers.filter(row => row.state === 'behind')).toHaveLength(3);
        expect(change.consumers.find(row => row.spared)).toMatchObject({state: 'current', watches: ['schema/usage.json']});
        expect(reviews).toHaveLength(2);
        expect(listWorkspaceOverlaps(store).overlaps).toMatchObject([{files: ['src/billing.ts']}]);
        expect(store.milestones().criteriaCheck(milestone.milestone.id).criteria[0]).toMatchObject({toReverify: true});
      }
      if (id === 'tour-answers') {
        expect(reviews.map(row => row.status)).toEqual(['done', 'done']);
        expect(store.getIssue(byTitle('Show usage on the billing page').id).status).toBe('done');
        expect(store.getIssue(step.coordination!.followUp!).status).not.toBe('done');
      }
      if (id === 'tour-milestone') {
        expect(store.getIssue(step.coordination!.followUp!).status).toBe('done');
        expect(heldMarks(store.db, milestone.milestone.id).get(1)?.revisions).toMatchObject([{number: 3}]);
      }
      expect(step.stage).toBe(id);
      expect(Object.fromEntries(new URL(step.location, 'http://demo').searchParams)).toEqual(address);
      progress.push(step.progress);
    }
    expect(progress).toEqual(['Mission 1 of 4 · Capture an idea', 'Mission 2 of 4 · Features', 'Mission 2 of 4 · Features', 'Mission 2 of 4 · Features', 'Mission 3 of 4 · Tasks: List and Graph', 'Mission 3 of 4 · Tasks: List and Graph', 'Mission 4 of 4 · Milestones', 'Mission 4 of 4 · Milestones', 'Mission 4 of 4 · Milestones', 'Mission 4 of 4 · Milestones', 'Tour complete']);
    const final = demo.snapshot();
    expect(final.replies).toEqual([]);
    expect(final.stepNumber).toBe(final.totalSteps);
    expect(final.canGoBack).toBe(true);
    await expect(act(demo, 'analytics')).rejects.toThrow();
  });
});
