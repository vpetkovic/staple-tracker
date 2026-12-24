import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {devNull} from 'node:os';
import {join} from 'node:path';
import {readConfig, updateConfig} from '../../src/config/file.js';
import {reconcileSourceReviewTasks} from '../../src/core/coordination/review-tasks.js';
import {answerSource, bulkAnswerSource, checkpointRevisions} from '../../src/core/coordination/verify.js';
import {readStoredRepositoryId, writeStoredRepositoryId} from '../../src/core/repo-identity.js';
import {recordVerdict} from '../../src/core/source-verdicts.js';
import {editSource} from '../../src/core/sources.js';
import type {WorkspaceStore} from '../../src/core/store.js';
import type {TourRefs} from './tour.js';

export const billingSource = {
  name: 'Billing schema', kind: 'paths' as const, repository: 'github.com/demo-launchpad/billing', paths: ['schema'],
};
let history: {home: string; first: string} | undefined;

// Visitors share only immutable, fictional Git objects. Their tickets, answers and marks
// live in separate databases. Never run Git in the checkout or fetch a real repository.
function billingHistory() {
  const home = process.env.STAPLE_HOME;
  if (!home) throw new Error('The billing demo requires a scratch STAPLE_HOME.');
  if (history?.home === home) return history.first;
  mkdirSync(home, {recursive: true});
  const cwd = mkdtempSync(join(home, 'billing-'));
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd, encoding: 'utf8', env: {PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull},
  }).trim();
  git('init', '-q', '-b', 'main');
  mkdirSync(join(cwd, 'schema'));
  const write = (key: string, fields: string[]) => writeFileSync(join(cwd, 'schema', key + '.json'), JSON.stringify(fields) + '\n');
  const commit = (subject: string) => {
    git('add', 'schema');
    git('-c', 'user.name=Launchpad', '-c', 'user.email=demo@example.org', 'commit', '-qm', subject);
  };
  write('usage', ['seats', 'projects']);
  write('invoice', ['id', 'total']);
  commit('Agree the billing schema');
  const first = git('rev-parse', 'HEAD');
  write('invoice', ['id', 'total', 'currency']);
  commit('Include invoice currency');
  write('receipt', ['invoiceId', 'currency']);
  commit('Include currency on receipts');
  updateConfig(home, {sources: {repositories: {...readConfig(home).config.sources.repositories, [billingSource.repository]: cwd}}});
  history = {home, first};
  return first;
}

export interface BillingReview {
  source: string;
  invoice: string;
  page: string;
  email: string;
  meter: string;
  followUp?: string;
}

/** Replay the checks made at r1, then let the real resolver compare them with main at r3. */
export async function seedBillingReview(store: WorkspaceStore, refs: TourRefs): Promise<BillingReview> {
  const first = billingHistory();
  const review = store.journaled(() => {
    if (!readStoredRepositoryId(store.db)) writeStoredRepositoryId(store.db, randomUUID());
    store.setSetting('labs.coordination', true, 'you', {via: 'settings'});
    const producer = store.createIssue({title: 'Publish the billing schema', paths: ['src/billing.ts']});
    store.checkoutIssue(producer.id, 'sam');
    const source = {repositoryId: readStoredRepositoryId(store.db)!, issueId: producer.id, identifier: producer.identifier};
    editSource(store, producer.id, {action: 'agree', definition: billingSource}, 'you');
    const ms = store.milestones();
    ms.addMember(refs.milestone, producer.id, {}, 'you');
    const tasks = store.listIssues({parent: refs.feature, includeResolved: true});
    const byTitle = (title: string) => tasks.find(task => task.title === title)!.identifier;
    const invoice = store.getIssue(refs.task).identifier;
    const page = byTitle('Show usage on the billing page');
    const email = byTitle('Email the invoice to team owners');
    const meter = byTitle('Record seat and project usage');
    store.updateIssue(page, {status: 'done'}, 'you');
    store.updateIssue(invoice, {paths: ['src/billing.ts']}, 'claude');
    for (const [consumer, type, path] of [
      [invoice, 'contract', 'invoice'], [page, 'contract', 'receipt'],
      [email, 'may-affect', 'invoice'], [meter, 'contract', 'usage'],
    ] as const) {
      ms.addMember(refs.milestone, consumer, {}, 'you');
      store.relation('set', {producer: producer.identifier, consumer, type, scope: ['schema/' + path + '.json']}, 'you');
      recordVerdict(store, {source, consumer, kind: 'verify', number: 1, commit: first, evidence: ['Billing examples passed at r1']}, 'claude');
    }
    ms.editCheckpoint(refs.milestone, {action: 'add', checkpoint: 1, ticket: invoice}, 'you');
    ms.markCriterion(refs.milestone, 1, {verdict: 'met', evidence: ['Sample invoice matched seat usage at r1'], revisions: [{
      sourceRepositoryId: source.repositoryId, sourceIssueId: producer.id, sourceIdentifier: producer.identifier,
      number: 1, commit: first, digest: null, tag: null,
    }]}, 'you');
    return {source: producer.identifier, invoice, page, email, meter};
  });
  await reconcileSourceReviewTasks(store, {actor: 'claude'});
  return review;
}

export async function answerBillingReview(store: WorkspaceStore, review: BillingReview) {
  const {results} = await bulkAnswerSource(store, {source: review.source, expectedFrom: 'r1', expected: 'r3', answers: [
    {consumer: review.invoice, kind: 'verify', evidence: ['USD and EUR invoice totals passed']},
    {consumer: review.page, kind: 'follow_up', title: 'Show the receipt currency on the billing page'},
    {consumer: review.email, kind: 'not_affected', reason: 'Email links use only the unchanged invoice ID.'},
  ]}, 'claude');
  const refused = results.find(result => result.status === 'refused');
  const followUp = results.find(result => result.issue)?.issue;
  if (refused || !followUp) throw new Error(refused?.error?.message ?? 'Expected a receipt follow-up.');
  return {...review, followUp: followUp.identifier};
}

export async function finishBillingReview(store: WorkspaceStore, milestone: string, review: BillingReview) {
  const consumer = review.followUp!;
  await answerSource(store, {source: review.source, consumer, expected: 'r3', kind: 'verify', evidence: ['Receipt shows EUR']}, 'claude');
  store.updateIssue(consumer, {status: 'done'}, 'claude');
  const snapshot = await checkpointRevisions(store, milestone, 1);
  store.milestones().markCriterion(milestone, 1, {...snapshot, verdict: 'met', evidence: [consumer, 'Invoice and receipt agree at r3']}, 'you');
}
