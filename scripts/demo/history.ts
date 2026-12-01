import type {WorkspaceStore} from '../../src/core/store.js';
import {COST_MODEL_KEYS, DEFAULT_SOLO} from '../../src/core/analytics/cost-model.js';
import {setClock} from '../../src/core/types.js';

const DAY = 86_400_000;
const WORK = [
  {title: 'Workspace search', label: 'engineering', kind: 'task', agent: 'demo-engineer', harness: 'codex', model: 'gpt-6.1-sol'},
  {title: 'Navigation design', label: 'design', kind: 'task', agent: 'demo-designer', harness: 'claude_code', model: 'claude-fable-5-2'},
  {title: 'API documentation', label: 'docs', kind: 'chore', agent: 'demo-docs', harness: 'codex', model: 'gpt-6.1-sol'},
  {title: 'Permission validation', label: 'engineering', kind: 'bug', agent: 'demo-engineer', harness: 'claude_code', model: 'claude-opus-5-5'},
  {title: 'Import research', label: 'research', kind: 'spike', agent: 'demo-research', harness: 'codex', model: 'gpt-6.1-sol'},
] as const;

/** Synchronous, scoped to this visitor's disposable store. No imported production records. */
export function seedDemoHistory(store: WorkspaceStore, now = Date.now()): number {
  // Replaying a step rebuilds the workspace, but keep the fixture idempotent too.
  if (store.listIssues({includeResolved: true}).some(issue => issue.labels.includes('demo-history'))) return 60;
  const today = new Date(now); today.setUTCHours(9, 0, 0, 0);
  let at = now;
  let release: string | null = null;
  try {
    setClock(() => at);
    for (let index = 0; index < 60; index++) {
      const work = WORK[index % WORK.length]!;
      at = today.getTime() - (88 - Math.floor(index * 86 / 59)) * DAY;
      if (index % 10 === 0) release = store.createIssue({
        title: `Sample: Launchpad release ${Math.floor(index / 10) + 1}`, kind: 'epic', labels: ['demo-history'],
        description: 'Fictional release grouping for the Analytics walkthrough.', createdBy: 'demo-seeder',
      }).id;
      const issue = store.createIssue({
        parent: release!,
        title: `Sample: ${work.title} · iteration ${Math.floor(index / WORK.length) + 1}`,
        description: 'Fictional historical work for the guided demo. Dates, estimates and sessions are generated, not measured development.',
        kind: work.kind, labels: ['demo-history', work.label],
        priority: index % 4 === 0 ? 'high' : 'medium', estimatedSeconds: (2 + index % 6) * 3600,
        createdBy: 'demo-seeder',
      });
      at += 20 * 60_000;
      store.checkoutIssue(issue.id, work.agent, undefined, {attempt: {harness: work.harness, model: work.model}});
      at += (25 + index % 7 * 15) * 60_000;
      store.putDocument(issue.id, 'worklog', '## Done\n- Fictional sample implementation and checks.\n\n## Next\n- Sample review.\n\n## Files touched\n- None. Generated history.', {author: work.agent});
      store.addComment(issue.id, 'review: Generated sample acceptance review. No actual code or tests executed.', work.agent, 'agent');
      store.updateIssue(issue.id, {status: 'in_review'}, work.agent);
      at += (15 + index % 5 * 10) * 60_000;
      store.updateIssue(issue.id, {status: 'done'}, 'demo-person');
      if (index % 10 === 9) store.updateIssue(release!, {status: 'done'}, 'demo-person');
    }
    at = now;
    // Fictional, explicit assumptions in this visitor's workspace, never machine config.
    store.setSetting(COST_MODEL_KEYS.solo, {
      ...DEFAULT_SOLO,
      director: {...DEFAULT_SOLO.director, title: 'Sample team lead', hoursPerActiveDay: 0.5},
      entries: DEFAULT_SOLO.entries.map(entry => ({...entry, label: 'Sample AI subscription'})),
      savedAt: new Date(now).toISOString(),
    }, 'demo-seeder');
    return 60;
  } finally { setClock(null); }
}
