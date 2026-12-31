import type {WorkspaceStore} from '../../src/core/store.js';
import type {Message, Reply, TourStage} from './protocol.js';

const PERSON = {person: {via: 'plan_view'}} as const;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** What the tour's missions open: refs the scenario puts in the workspace's address. */
export interface TourRefs {
  /** The started feature: a scaffolded epic with live tasks and one planned sub-feature. */
  feature: string;
  /** One of its tasks, waiting on another: the Graph lens shows the edge. */
  task: string;
  /** The release milestone, with work from two features. */
  milestone: string;
}

/**
 * The tour's sample workspace, written through the real core store: features in every state
 * (a raw idea, a shaped one on Next, a started one on Now with a planned sub-feature, one
 * created without a plan, a shipped one), tasks with dependencies, and a release milestone that
 * gathers work from two of them. Fictional data only.
 */
export function seedTour(store: WorkspaceStore): TourRefs {
  const plan = store.plan();
  // Every workspace starts with the Now and Next horizons.
  const horizon = (name: string) => plan.view().horizons.find(item => item.name === name)!;
  const now = plan.updateHorizon(horizon('Now').id, {date: day(14)}, 'you', PERSON);
  const next = plan.updateHorizon(horizon('Next').id, {date: day(45)}, 'you', PERSON);

  // Shipped: an earlier feature, scaffolded and finished.
  const sso = plan.capture({title: 'Single sign-on', brief: 'Sign in to Launchpad with the company identity provider.'}, 'claude');
  plan.update(sso.id, {plan: {
    goal: 'People sign in with their company account.',
    breakdown: [
      {key: 'saml', title: 'Accept SAML assertions', estimate: '2h'},
      {key: 'login', title: 'Add the company sign-in button', estimate: '1h', dependsOn: ['saml']},
    ],
    acceptance: ['A person with a company account signs in without a password.'],
  }}, 'claude');
  plan.update(sso.id, {maturity: 'shaped'}, 'you', PERSON);
  plan.update(sso.id, {horizon: now.id}, 'you', PERSON);
  plan.scaffold(sso.id, plan.scaffoldPreview(sso.id).fingerprint, 'claude');
  for (const task of store.listIssues({parent: sso.id})) store.updateIssue(task.id, {status: 'done'}, 'you');
  store.updateIssue(sso.id, {status: 'done'}, 'you');

  // Started: scaffolded, its first task done, the next in progress, and a planned sub-feature.
  const billing = plan.capture({title: 'Usage-based billing', brief: 'Bill each team for the seats and projects it uses.'}, 'claude');
  plan.update(billing.id, {plan: {
    goal: 'Each team pays for what it uses, every month.',
    breakdown: [
      {key: 'meter', title: 'Record seat and project usage', estimate: '2h'},
      {key: 'invoice', title: 'Generate the monthly invoice', estimate: '3h', dependsOn: ['meter']},
      {key: 'page', title: 'Show usage on the billing page', estimate: '2h', dependsOn: ['meter']},
      {key: 'email', title: 'Email the invoice to team owners', estimate: '1h', dependsOn: ['invoice']},
    ],
    acceptance: ['A team sees this month’s usage and receives an invoice for it.'],
  }}, 'claude');
  plan.addDecision(billing.id, 'Usage is counted once a day; invoices close on the first of the month.', 'claude');
  plan.update(billing.id, {maturity: 'shaped'}, 'you', PERSON);
  plan.update(billing.id, {horizon: now.id}, 'you', PERSON);
  plan.scaffold(billing.id, plan.scaffoldPreview(billing.id).fingerprint, 'claude');
  const tasks = store.listIssues({parent: billing.id});
  const byTitle = (title: string) => tasks.find(task => task.title === title)!;
  store.updateIssue(byTitle('Record seat and project usage').id, {status: 'done'}, 'you');
  const invoice = store.checkoutIssue(byTitle('Generate the monthly invoice').identifier, 'claude');
  store.putDocument(invoice.id, 'worklog', '## Done\n- Drafted the invoice totals from the usage records. Simulated: no code ran.\n\n## Next\n- Round totals per currency.\n\n## Files touched\n- None. Demo only.', {author: 'claude'});
  const tax = plan.capture({title: 'Sales tax on invoices', brief: 'Add the tax a team’s country requires to its invoice.'}, 'claude');
  plan.update(tax.id, {parent: billing.id}, 'you', PERSON);

  // Shaped, on Next: planned, not tickets yet.
  const audit = plan.capture({title: 'Audit log', brief: 'Record who changed what in a team, and let owners export it.'}, 'claude');
  plan.update(audit.id, {plan: {
    goal: 'Team owners can see and export every change made in their team.',
    breakdown: [
      {key: 'events', title: 'Record team changes as events', estimate: '2h'},
      {key: 'view', title: 'List events for team owners', estimate: '2h', dependsOn: ['events']},
      {key: 'export', title: 'Export events as CSV', estimate: '1h', dependsOn: ['view']},
    ],
    acceptance: ['An owner exports every change made in the last 90 days.'],
  }}, 'claude');
  plan.update(audit.id, {maturity: 'shaped'}, 'you', PERSON);
  plan.update(audit.id, {horizon: next.id}, 'you', PERSON);

  // A feature created without a plan: an epic of its own, read as No plan.
  const onboarding = store.createIssue({title: 'Onboarding checklist', kind: 'epic', description: 'Guide a new team through its first project.'});
  const checklist = store.createChild(onboarding.id, {title: 'Show the first-run checklist'});
  store.createChild(onboarding.id, {title: 'Mark steps done as the team completes them'});

  // The release milestone gathers work from two features without moving it.
  const created = store.milestones().create({title: 'Spring release', targetDate: day(21), acceptanceCriteria: ['Teams are billed for their usage.', 'A new team is guided through its first project.']}, 'you');
  if (created.preview) throw new Error('Expected a saved milestone');
  const milestone = created.milestone.id;
  store.milestones().addMember(milestone, billing.id, {}, 'you');
  store.milestones().addMember(milestone, checklist.id, {}, 'you');
  return {feature: billing.id, task: invoice.id, milestone};
}

/** What the visitor can say at each mission, as the conversation offers it. */
export const TOUR_REPLIES: Record<TourStage, Reply[]> = {
  'tour-idea': [{id: 'tour-roadmap', text: 'Show me every feature on the roadmap.'}],
  'tour-roadmap': [{id: 'tour-feature', text: 'Open the feature that is in progress.'}],
  'tour-feature': [{id: 'tour-work', text: 'Show the work behind this feature.'}],
  'tour-work': [{id: 'tour-tasks', text: 'Show every task in Tasks.'}],
  'tour-tasks': [{id: 'tour-graph', text: 'Switch Tasks to the Graph lens.'}],
  'tour-graph': [{id: 'tour-milestones', text: 'What ships together in the next release?'}],
  'tour-milestones': [{id: 'tour-review', text: 'Open the Spring release and see what changed in billing.'}],
  'tour-review': [{id: 'tour-answers', text: 'Verify invoices, file a receipt follow-up and explain why email is unaffected.'}],
  'tour-answers': [{id: 'tour-milestone', text: 'Finish the follow-up and re-verify the billing checkpoint.'}],
  'tour-milestone': [{id: 'tour-milestone-map', text: 'Show how the release’s work connects.'}],
  'tour-milestone-map': [],
};
export const TOUR_STEPS = 12;

/** The mission a stage belongs to, as the conversation's step counter names it. */
export function tourProgress(stage: TourStage): string {
  if (stage === 'tour-milestone-map') return 'Tour complete';
  const mission = stage === 'tour-idea' ? 1 : ['tour-roadmap', 'tour-feature', 'tour-work'].includes(stage) ? 2 : ['tour-tasks', 'tour-graph'].includes(stage) ? 3 : 4;
  return `Mission ${mission} of 4 · ${['Capture an idea', 'Features', 'Tasks: List and Graph', 'Milestones'][mission - 1]}`;
}

/** The address each mission opens: the unified workflow's pages, by their view ids. */
export function tourLocation(stage: TourStage, refs: TourRefs & {idea: string}, store: WorkspaceStore): URLSearchParams {
  const id = (ref: string) => store.getIssue(ref).identifier;
  // A feature's page keeps Roadmap behind it, so its Features crumb returns where the tour came from.
  const page = (view: string, ref: string, tab: string) => new URLSearchParams({view, ...(view === 'plan' ? {'plan-lens': 'horizons'} : {}), issue: id(ref), page: 'full', tab});
  switch (stage) {
    case 'tour-idea': return new URLSearchParams({view: 'plan', 'plan-lens': 'ideas', issue: refs.idea});
    case 'tour-roadmap': return new URLSearchParams({view: 'plan', 'plan-lens': 'horizons'});
    case 'tour-feature': return page('plan', refs.feature, 'overview');
    case 'tour-work': return page('plan', refs.feature, 'work');
    case 'tour-tasks': return new URLSearchParams({view: 'tasks'});
    case 'tour-graph': return new URLSearchParams({view: 'tasks', lens: 'graph'});
    case 'tour-milestones': return new URLSearchParams({view: 'milestones'});
    case 'tour-review':
    case 'tour-answers': return page('milestones', refs.milestone, 'readiness');
    case 'tour-milestone': return page('milestones', refs.milestone, 'overview');
    case 'tour-milestone-map': return page('milestones', refs.milestone, 'map');
  }
}

type TourResult = {stage: TourStage; changed: string; messages: Message[]; tour?: TourRefs & {idea: string}};

/** One mission step. The scenario handles the Git-backed review before opening each release page. */
export function tourStep(id: string, store: WorkspaceStore, refs: (TourRefs & {idea: string}) | null): TourResult {
  if (id === 'tour') {
    const seeded = seedTour(store);
    const idea = store.plan().capture({title: 'Weekly team digest', brief: 'Email each team a summary of the week’s changes. Raw: nothing is decided yet.'}, 'claude');
    return {stage: 'tour-idea', tour: {...seeded, idea: idea.id}, changed: 'A sample workspace with five features, their tasks and a release milestone. The new idea is open in Features.', messages: [
      {role: 'terminal', text: 'SAMPLE WORKSPACE · launchpad\n5 features · 8 tasks · horizons Now and Next · 1 release milestone\nLabs → Unified workflow: on\nFictional data. No repository or account is touched.'},
      {role: 'staple', text: `capture_idea → ${idea.number} · Weekly team digest`},
      {role: 'agent', text: 'The web app now shows three kinds of work: Tasks, Features and Milestones. Mission 1: every feature starts as an idea. I captured one, and it is open in Features under Ideas. It stays raw until you shape it: an agent never shapes, schedules or starts it on its own.'},
    ]};
  }
  const feature = store.getIssue(refs!.feature);
  const milestone = store.getIssue(refs!.milestone);
  const steps: Record<string, TourResult> = {
    'tour-roadmap': {stage: 'tour-roadmap', changed: 'Features › Roadmap shows the features by horizon: when they are planned.', messages: [
      {role: 'agent', text: 'Mission 2: Features. Roadmap places each feature on a horizon, Now or Next, which says when. Each feature leads with a five-step track from idea to shipped: Usage-based billing is started, with a planned sub-feature under it, and Audit log is shaped and waiting on Next. Single sign-on has shipped and is folded away. Open Not scheduled at the end to find Onboarding checklist, an epic created without a plan: it reads No plan.'},
    ]},
    'tour-feature': {stage: 'tour-feature', changed: `${feature.identifier} opens as a page: its state, figures and Overview.`, messages: [
      {role: 'staple', text: `open → ${feature.identifier} · ${feature.title}\npage → Overview`},
      {role: 'agent', text: 'A feature has one page from idea to shipped, and it always opens on Overview. The track shows where it is, the figures count its tasks, and the plan, decisions and next step are a tab away. In the app, a row opens the drawer first; Open full view, or ⌘/Ctrl+Enter, opens this page.'},
    ]},
    'tour-work': {stage: 'tour-work', changed: 'Work lists the feature’s live tasks and the planned sub-feature that is not tickets yet.', messages: [
      {role: 'agent', text: 'Work lists the live tasks, done, in progress and waiting, and below them the planned work that is not tickets yet: Sales tax on invoices is a sub-feature in the plan. When you shape it, Scaffold turns it into tasks under this feature.'},
    ]},
    'tour-tasks': {stage: 'tour-tasks', changed: 'Tasks lists every task. Rows show their horizon and milestone as two separate cues.', messages: [
      {role: 'agent', text: 'Mission 3: Tasks. The open tasks are here, with the filters, grouping and sorting you know. A row can be on a horizon and in a milestone at once: the ◇ cue says when it is planned (point at it to read Now), and the signpost chip names the release it ships in.'},
    ]},
    'tour-graph': {stage: 'tour-graph', changed: 'The Graph lens draws the same tasks with what each one waits on.', messages: [
      {role: 'agent', text: 'Graph is a lens of Tasks, not a page of its own: the same filters and selection, with the tasks that wait on each other drawn as a graph. The invoice email waits on the invoice, and finished work is hidden until you show it. List and Graph switch in place beside the page name.'},
    ]},
    'tour-milestones': {stage: 'tour-milestones', changed: 'Milestones lists the release milestones. Horizons stay on Features › Roadmap.', messages: [
      {role: 'agent', text: 'Mission 4: Milestones. A milestone is a promise: a date, work from anywhere and what must be true. The Spring release gathers work from two features without moving it. Horizons are not listed here; they say when, on the roadmap.'},
    ]},
    'tour-review': {stage: 'tour-review', changed: `${milestone.title} · Billing schema moved from r1 to r3. Three tickets are Behind. The usage meter stays Current.`, messages: [
      {role: 'staple', text: 'See what changed · Billing schema · r1 → r3\nschema/invoice.json + currency\nschema/receipt.json + currency'},
      {role: 'agent', text: 'In Relate, we chose Contract for invoices and May affect for email. Both watch invoice.json. The meter watches usage.json, so it needs no review. Two revisions became one review. The invoice agent gets a Behind notice at handoff. The other two checks go to Queue. The billing checkpoint now says To re-verify.'},
    ]},
    'tour-answers': {stage: 'tour-answers', changed: 'The review tasks closed. A follow-up tracks the receipt change while the billing page stays done.', messages: [
      {role: 'staple', text: 'Verify at r3 · USD and EUR totals passed\nFile follow-up · Show receipt currency\nNot affected · Email uses only the invoice ID'},
      {role: 'agent', text: 'The invoice totals passed, and the email link still uses the same ID. The billing page needs a change. I filed it separately so the shipped ticket stays done. The checkpoint still needs fresh evidence.'},
    ]},
    'tour-milestone': {stage: 'tour-milestone', changed: 'The follow-up passed. Overview shows the billing checkpoint met again at r3.', messages: [
      {role: 'staple', text: 'Receipt currency verified at r3 · follow-up done\nBilling checkpoint · met again at r3'},
      {role: 'agent', text: 'The completed follow-up supplies verification for the billing page. We checked invoice and receipt totals together and marked the checkpoint met again. It now records r3. The separate onboarding checkpoint is still open.'},
    ]},
    'tour-milestone-map': {stage: 'tour-milestone-map', changed: 'Map draws the release’s work from both features and what it waits on.', messages: [
      {role: 'agent', text: 'Follow the Contract from the billing schema to invoices. The agreement lets invoice work start while the producer is still open. This is speculative work. Both agents plan to edit src/billing.ts. Open Inbox to inspect the Overlap before either changes the file. Inspect anything behind me, or start over to try another path.'},
    ]},
  };
  const step = steps[id];
  if (!step) throw new Error(`Unknown tour step: ${id}`);
  return step;
}
