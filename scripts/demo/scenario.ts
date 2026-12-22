import {answerBillingReview, finishBillingReview, seedBillingReview, type BillingReview} from './coordination.js';
import {tx} from '../../src/core/db.js';
import type {WorkspaceStore} from '../../src/core/store.js';
import {seedDemoHistory} from './history.js';
import {writeMapping} from '../../src/core/integrations/mapping.js';
import {DEMO_GITHUB_TARGET} from './fixtures.js';
import {ExternalLinkStore} from '../../src/core/integrations/link-store.js';
import {StapleError} from '../../src/core/types.js';
import type {DemoSnapshot, DemoPath, DemoEstimate, Message, Reply, Stage, TourStage} from './protocol.js';

import {invitationPlan, invitationFiles} from './invitation.js';
import {TOUR_REPLIES, TOUR_STEPS, tourLocation, tourProgress, tourStep, type TourRefs} from './tour.js';

import {DEMO_ISSUE, DEMO_ISSUE_URL, SKILL_COMMAND} from './fixtures.js';

const PERSON = {person: {via: 'plan_view'}} as const;
const REPLIES: Record<Stage, Reply[]> = {
  welcome: [{id: 'markdown', text: 'I already plan with my agent in Markdown.'}, {id: 'ideas', text: 'I have two ideas to capture in Staple.'}, {id: 'tour', text: 'Tour Tasks, Features and Milestones in a sample workspace.'}],
  'md-brief': [{id: 'brainstorm', text: "Let's brainstorm the scope first."}],
  'md-files': [{id: 'resume', text: 'Start a fresh agent session. Continue from this plan.'}],
  'md-resume': [{id: 'source', text: 'Add the GitHub issue URL to this plan.'}],
  source: [{id: 'skill', text: 'Install the Staple skill with npx.'}],
  'github-ready': [{id: 'link', text: 'Link the GitHub issue to this epic.'}],
  linked: [{id: 'estimate', text: 'Calculate the estimates before we start.'}],
  skilled: [{id: 'import', text: 'Bring this plan into Staple.'}],
  captured: [{id: 'brainstorm', text: "Let's brainstorm the scope first."}],
  permissions: [{id: 'owners', text: 'Only team owners can invite people.'}, {id: 'everyone', text: 'Any team member can invite people.'}],
  expiry: [{id: 'day', text: 'Invitations expire after 24 hours.'}, {id: 'week', text: 'Give people 7 days to accept.'}],
  plan: [{id: 'shape', text: 'I approve this plan. Mark the idea shaped.'}],
  shaped: [{id: 'scaffold', text: 'Create the implementation tickets.'}],
  scaffolded: [{id: 'github', text: 'Connect GitHub so we can link the customer issue.'}],
  estimated: [{id: 'queue', text: 'Put this plan in Queue. Show what starts first.'}],
  queued: [{id: 'continue', text: 'Continue. Start the first ready task.'}],
  working: [{id: 'inbox', text: 'Show me what needs my attention in Inbox.'}],
  'inbox-approved': [{id: 'milestone', text: 'Track this epic against a release milestone.'}],
  inbox: [{id: 'approve-inbox', text: 'Approve the simulated task from Inbox.'}],
  milestone: [{id: 'autopilot', text: 'Work through this epic with autopilot.'}],
  autopilot: [{id: 'finish-run', text: 'Simulate the remaining tasks through review and completion.'}],
  'epic-review': [{id: 'close', text: 'Accept the outcome and close the epic and milestone.'}],
  closed: [{id: 'analytics', text: 'Show the results in Analytics.'}],
  analytics: [{id: 'history', text: 'Simulate three months of work to explore Analytics.'}],
  'analytics-history': [{id: 'analytics-return', text: 'Show how the Return table explains the value and costs.'}],
  'analytics-return': [],
  ...TOUR_REPLIES,
};
const isTour = (stage: Stage): stage is TourStage => stage.startsWith('tour-');

/** Bounded simulation of the agent; every consequence uses the real core store. */
export class DemoScenario {
  private stage: Stage = 'welcome';
  private steps = 0;
  private skillInstalled = false;
  private sourceUrl: string | undefined;
  private githubConnected = false;
  private path: DemoPath | null = null;
  private expiry = '7 days';
  private estimate: DemoEstimate | null = null;
  private idea: string | null = null;
  private task: string | null = null;
  private milestone: string | null = null;
  private run: string | null = null;
  private coordination?: BillingReview;
  private tour: (TourRefs & {idea: string}) | null = null;
  private permissions = 'Only team owners';
  private changed = 'A fresh workspace, ready for your idea.';
  private messages: Message[] = [{role: 'agent', text: "How do you start work with your agent? Continue a team-invitations plan in one Markdown file, or capture two ideas directly in Staple. Both paths take an agreed plan through execution, review and epic completion. Or take a short tour of Tasks, Features and Milestones in a sample workspace."}];

  constructor(readonly store: WorkspaceStore, private revision = 0) { store.plan().upgradeRecords(); }

  get mockGitHubConnected(): boolean { return this.githubConnected; }

  snapshot(): DemoSnapshot {
    if (isTour(this.stage)) return this.tourSnapshot(this.stage);
    const markdown = this.path === 'markdown' && !this.idea;
    const complete = !['welcome', 'md-brief', 'permissions', 'expiry'].includes(this.stage);
    const permissions = ['md-brief', 'permissions'].includes(this.stage) ? null : this.permissions;
    const files = this.path === 'markdown' ? invitationFiles(permissions, this.expiry, complete, this.sourceUrl) : [];
    const progress = this.stage === 'analytics-return' ? 'Walkthrough complete' : this.stage === 'skilled' ? 'Agent skill installed' : markdown ? 'Plan in one file' : ['inbox', 'inbox-approved', 'milestone', 'autopilot', 'epic-review', 'closed'].includes(this.stage) ? 'Deliver the epic' : this.stage === 'welcome' ? 'Choose a starting point' : 'Plan and start work';
    const views: Partial<Record<Stage, string>> = {queued: 'queue', working: 'tasks', scaffolded: 'tasks', 'github-ready': 'tasks', linked: 'tasks', estimated: 'tasks', inbox: 'inbox', 'inbox-approved': 'inbox', milestone: 'milestones', autopilot: 'autopilot', 'epic-review': 'tasks', closed: 'milestones', analytics: 'analytics', 'analytics-history': 'analytics', 'analytics-return': 'analytics'};
    const view = views[this.stage] ?? 'plan';
    const params = new URLSearchParams({view});
    // The unified workflow opens a milestone on its own page; `focus` keeps the index's row in view behind it.
    if (['milestone', 'closed'].includes(this.stage) && this.milestone) {
      const identifier = this.store.getIssue(this.milestone).identifier;
      params.set('focus', identifier);
      params.set('issue', identifier); params.set('page', 'full'); params.set('tab', 'overview');
    }
    if (this.stage === 'autopilot' && this.run) params.set('run', this.run);
    const ref = ['working'].includes(this.stage) ? this.task : this.idea;
    if (ref && ['plan', 'tasks'].includes(view)) params.set('issue', ref);
    if (this.stage === 'github-ready') { params.set('settings', 'integrations'); params.set('settings-ws', 'launchpad'); params.delete('issue'); }
    if (view === 'analytics') { params.set('lens', this.stage === 'analytics-return' ? 'return' : 'overview'); params.set('period', this.stage === 'analytics' ? '30d' : '90d'); }
    if (['epic-review', 'closed'].includes(this.stage)) params.set('done', '1');
    const tab = this.stage === 'estimated' ? 'analytics' : this.stage === 'working' ? 'documents' : ['scaffolded', 'linked'].includes(this.stage) ? 'external-links' : this.stage === 'epic-review' ? 'overview' : null;
    return {estimate: this.estimate, path: this.path, files, progress, stepNumber: this.steps + 1, totalSteps: this.path === null ? null : this.path === 'markdown' ? 25 : 22, revision: this.revision, stage: this.stage, messages: this.messages.map(item => ({...item})), replies: (this.stage === 'plan' && !this.skillInstalled ? [{id: 'skill', text: 'Install the Staple skill with npx before we continue.'}] : this.stage === 'skilled' && this.path === 'ideas' ? REPLIES.plan : REPLIES[this.stage]).map(item => ({...item})), idea: this.idea, task: this.task, location: `/app/?${params}`, tab, activeFile: markdown ? 'plan.md' : null, canGoBack: this.steps > 0, skillInstalled: this.skillInstalled, changed: this.changed};
  }

  /** The tour's position: its mission, the page it opened, and no files, estimates or tabs. */
  private tourSnapshot(stage: TourStage): DemoSnapshot {
    const params = tourLocation(stage, this.tour!, this.store);
    return {coordination: this.coordination, estimate: null, path: 'tour', files: [], progress: tourProgress(stage), stepNumber: this.steps + 1, totalSteps: TOUR_STEPS, revision: this.revision, stage, messages: this.messages.map(item => ({...item})), replies: REPLIES[stage].map(item => ({...item})), idea: this.tour!.idea, task: this.tour!.task, location: `/app/?${params}`, tab: null, activeFile: null, canGoBack: this.steps > 0, skillInstalled: this.skillInstalled, changed: this.changed};
  }

  async act(id: string, revision: number): Promise<DemoSnapshot> {
    if (revision !== this.revision) throw new StapleError('conflict', 'This conversation has advanced. Reload its latest state.');
    const reply = this.snapshot().replies.find(item => item.id === id);
    if (!reply) throw new StapleError('validation', 'Choose a suggested reply for the current conversation step.');
    const plan = this.store.plan();
    // Git reads must finish outside the synchronous journal. The review uses the same
    // per-consumer writes as the app. Advance the conversation only once they finish.
    if (id === 'tour-review') this.coordination = await seedBillingReview(this.store, this.tour!);
    if (id === 'tour-answers') this.coordination = await answerBillingReview(this.store, this.coordination!);
    if (id === 'tour-milestone') await finishBillingReview(this.store, this.tour!.milestone, this.coordination!);
    const execute = (): {stage: Stage; changed: string; messages: Message[]; tour?: TourRefs & {idea: string}; idea?: string; task?: string; path?: DemoPath; expiry?: string; estimate?: DemoEstimate; milestone?: string; run?: string; sourceUrl?: string; skillInstalled?: boolean; githubConnected?: boolean} => {
      if (id === 'tour' || isTour(this.stage)) return {...tourStep(id, this.store, this.tour), ...(id === 'tour' ? {path: 'tour' as const} : {})};
      if (id === 'markdown') {
        return {stage: 'md-brief', path: 'markdown', changed: 'One draft plan.md is open with context and two unresolved questions.', messages: [
          {role: 'files', text: 'read → plan.md'},
          {role: 'agent', text: "Your plan already has the context and goal. Before filling in its implementation steps, let’s answer the two open questions in this same document."},
        ]};
      }
      if (id === 'ideas') {
        const idea = plan.capture({title: 'Team invitations', brief: 'Let people invite teammates to Launchpad. Clarify permissions and expiry before implementation.'}, 'claude');
        const other = plan.capture({title: 'Workspace activity digest', brief: 'Summarize team activity weekly. Keep this idea for later.'}, 'claude');
        return {stage: 'captured', path: 'ideas', idea: idea.id, changed: 'Two raw ideas are saved directly in Features. No Markdown files are created.', messages: [
          {role: 'staple', text: `capture_idea → ${idea.number} · Team invitations\ncapture_idea → ${other.number} · Workspace activity digest`},
          {role: 'agent', text: 'Both ideas are in Features, under Ideas. Team invitations is open; the activity digest stays raw for later. Let’s explore invitations and save your answers directly on the idea.'},
        ]};
      }
      if (id === 'source') return {stage: 'source', sourceUrl: DEMO_ISSUE_URL, changed: 'The GitHub URL is now inline in plan.md. No separate issue file is created.', messages: [
        {role: 'files', text: `edit plan.md → Source: [GitHub issue #42](${DEMO_ISSUE_URL})`},
        {role: 'agent', text: 'The source link is in the plan. To bring this into Staple and continue without spelling out every tracker command, install the Staple skill first.'},
      ]};
      if (id === 'skill') return {stage: 'skilled', skillInstalled: true, changed: 'The simulated npx install downloaded the Staple skill. The new agent session now follows its workflow.', messages: [
        {role: 'terminal', text: `$ ${SKILL_COMMAND}\nResolving vpetkovic/staple-tracker…\nDownloading skills/staple/SKILL.md…\nInstalling → .claude/skills/staple/SKILL.md\n✓ Staple skill installed\nStarting a new agent session…\nLoaded skill: staple\nSIMULATION ONLY · no package downloaded or installed on your machine.`},
        {role: 'agent', text: this.path === 'markdown' ? 'I’ve loaded the Staple skill. “Bring this plan into Staple” is enough now: I’ll preserve your original, map the steps and decisions, and ask for your approval before shaping it.' : 'I’ve loaded the Staple skill. I can now follow the saved Plan, choose ready work, save progress and hand it off for review. You still approve shaping and completion. Approve this plan when you’re ready.'},
      ]};
      if (id === 'github') {
        writeMapping(this.store, [DEMO_GITHUB_TARGET], 'demo-person');
        return {stage: 'github-ready', githubConnected: true, changed: 'Settings → Integrations shows the simulated GitHub account and launchpad → demo-launchpad/app mapping.', messages: [
          {role: 'terminal', text: '$ gh auth status\ngithub.com · launchpad-demo · authenticated\nStaple GitHub connection → Connected\nWorkspace launchpad → github.com/demo-launchpad/app\nMOCK INTEGRATION · fixture responses only, no GitHub requests.'},
          {role: 'agent', text: 'Settings → Integrations is open. The connection identifies the GitHub account on this computer. The workspace mapping below it selects demo-launchpad/app for launchpad to search and link. Both are simulated here. Next, link the customer issue and I’ll return to the epic’s External links tab.'},
        ]};
      }
      if (id === 'link') {
        new ExternalLinkStore(this.store).link(this.idea!, DEMO_ISSUE, 'claude');
        return {stage: 'linked', changed: 'GitHub issue #42 is linked to the epic. External links shows the mocked issue metadata.', messages: [
          {role: 'staple', text: `resolve → ${DEMO_ISSUE_URL}\nlink → #42 · ${DEMO_ISSUE.title}`},
          {role: 'agent', text: 'The issue title, status and source URL are visible in External links. The customer issue remains in GitHub; Staple connects it to the plan and implementation work. Next, calculate the task estimates.'},
        ]};
      }
      if (id === 'resume') {
        return {stage: 'md-resume', changed: 'A fresh agent reads plan.md to reconstruct the next step.', messages: [
          {role: 'files', text: 'NEW AGENT SESSION\nread → plan.md · context, decisions, implementation steps, checklist, handoff\nreconstruct → model ready; API waits for model; screens wait for API'},
          {role: 'agent', text: "This plan gives me the scope and order. Every checkbox is still open, so the token model comes first. To keep this current across sessions, I need to maintain progress, ownership and handoff notes in this plan file. Staple can track those alongside the plan. Shall I bring it in?"},
        ]};
      }
      if (id === 'import') {
        const files = invitationFiles(this.permissions, this.expiry, true, this.sourceUrl);
        const imported = plan.importPlan({name: 'plan.md', content: files.find(file => file.name === 'plan.md')!.content}, {}, 'claude');
        const ref = imported.idea.idea.id;
        plan.update(ref, {plan: invitationPlan(this.permissions, this.expiry)}, 'claude');
        plan.addDecision(ref, `${this.permissions} can send invitations.`, 'claude');
        plan.addDecision(ref, `Invitations expire after ${this.expiry}. Copyable links only; email and bulk invites are out of scope.`, 'claude');
        return {stage: 'plan', idea: ref, changed: 'The Markdown plan is now an exploring idea. The original plan.md is retained under Files.', messages: [
          {role: 'staple', text: `import plan.md → ${imported.idea.idea.number}\nretain → plan.md, including its inline GitHub URL\nmap → scope, estimates, dependencies, acceptance and decisions`},
          {role: 'agent', text: "The plan is in Staple, with the original plan attached. Review the breakdown and acceptance criteria behind me. You decide when it is shaped; then I can create tasks and track execution."},
        ]};
      }
      const ref = this.idea!;
      if (id === 'brainstorm') {
        if (this.path === 'ideas') plan.addQuestion(ref, 'Who is allowed to invite a teammate?', 'claude');
        return {stage: 'permissions', changed: this.path === 'markdown' ? 'The plan has an open permissions question.' : 'The idea is now exploring, with its first open question.', messages: [
          this.path === 'markdown' ? {role: 'files', text: 'plan.md → clarify invitation permissions'} : {role: 'staple', text: 'add_question → Who is allowed to invite a teammate?\nidea → exploring'},
          {role: 'agent', text: 'Who should be allowed to invite a teammate: only owners, or any team member?'},
        ]};
      }
      if (id === 'owners' || id === 'everyone') {
        const permissions = id === 'owners' ? 'Only team owners' : 'Any team member';
        if (this.path === 'ideas') {
          plan.addDecision(ref, `${permissions} can send invitations.`, 'claude');
          plan.resolveQuestion(ref, 1, 'claude');
          plan.addQuestion(ref, 'How long should an invitation remain valid?', 'claude');
        }
        // Applied after DB success below.
        return {stage: 'expiry', changed: 'Your permissions decision is saved. The expiry question is open.', messages: [
          this.path === 'markdown' ? {role: 'files', text: `plan.md → ${permissions} can invite`} : {role: 'staple', text: `record_decision → ${permissions} can invite\nresolve_question → 1\nadd_question → Invitation expiry`},
          {role: 'agent', text: 'And how long should an invitation stay valid? We can keep this first version small: one invitation at a time, with a copyable link.'},
        ]};
      }
      if (id === 'day' || id === 'week') {
        const expiry = id === 'day' ? '24 hours' : '7 days';
        if (this.path === 'markdown') {
          return {stage: 'md-files', expiry, changed: 'The agent filled in implementation steps, checklist, acceptance and handoff in the same plan.md.', messages: [
            {role: 'files', text: 'update plan.md → implementation steps · checklist · verification · handoff\nmodel → API → screens'},
            {role: 'agent', text: `The single plan now contains the implementation steps. ${this.permissions} can invite; links last ${expiry}. Inspect the scope, dependencies and checklist in plan.md. Next, try continuing from it in a fresh agent session.`},
          ]};
        }
        plan.addDecision(ref, `Invitations expire after ${expiry}. Use copyable links; email delivery and bulk invites are out of scope.`, 'claude');
        plan.resolveQuestion(ref, 2, 'claude');
        plan.update(ref, {plan: invitationPlan(this.permissions, expiry)}, 'claude');
        return {stage: 'plan', expiry, changed: 'Both questions are answered. The implementation plan reflects your choices.', messages: [
          {role: 'staple', text: 'record_decision → Expiry policy\nresolve_question → 2\nupdate_idea → goal, scope, 3 steps, estimates, dependencies, acceptance'},
          {role: 'agent', text: `Here's the plan: token model → API → screens. ${this.permissions} can invite; links last ${expiry}. Email delivery stays out of scope. Open the plan behind me to inspect it. You decide whether it is ready to be shaped.`},
        ]};
      }
      if (id === 'shape') {
        plan.update(ref, {maturity: 'shaped'}, 'you', PERSON);
        return {stage: 'shaped', changed: 'Your approval marked the idea shaped. Tickets have not been created yet.', messages: [
          {role: 'staple', text: 'person action → Mark shaped\nidea → shaped'},
          {role: 'agent', text: 'The idea is shaped. Shall I scaffold the epic and its three dependent tasks from this plan?'},
        ]};
      }
      if (id === 'scaffold') {
        const preview = plan.scaffoldPreview(ref);
        plan.scaffold(ref, preview.fingerprint, 'claude');
        return {stage: 'scaffolded', changed: 'The shaped idea became an epic with three dependency-linked tasks.', messages: [
          {role: 'staple', text: 'scaffold_idea → preview + confirm\n1 epic · 3 tasks · plan and context documents retained'},
          {role: 'agent', text: "The epic and dependent tasks are saved. External links is open so we can connect the customer’s GitHub issue before execution. First, connect the mocked GitHub account; then I’ll link its issue URL."},
        ]};
      }
      if (id === 'estimate') {
        const report = this.store.forecast({ref});
        const estimate = {totalSeconds: report.completion.plan.seconds, items: report.completion.units.items.map(unit => ({ref: unit.ref, title: unit.title, seconds: unit.estimateSeconds}))};
        return {stage: 'estimated', estimate, changed: 'Estimates are calculated from the saved task estimates. Review them before queueing the work.', messages: [
          {role: 'staple', text: 'forecast → saved task estimates + plan total\nNo completed-task history yet for a calibrated completion forecast.'},
          {role: 'agent', text: 'The Time tab is open with the estimate breakdown. These are the sample plan estimates, not a promised finish time. The tasks form a sequence: token model, then API, then screens. If this scope looks right, put the epic in Queue and inspect what is ready.'},
        ]};
      }
      if (id === 'queue') {
        this.store.queue().enqueue(ref, {}, 'you');
        const next = this.store.queue().effectiveQueue().next;
        if (!next) throw new StapleError('conflict', 'There is no eligible first task. Reset the demo.');
        return {stage: 'queued', changed: 'Queue is open. The token model is next; API and screens are waiting on their dependencies.', messages: [
          {role: 'staple', text: `enqueue_task → ${this.store.getIssue(ref).identifier}\nnext_task → ${next.identifier} · ${next.title}`},
          {role: 'agent', text: `Queue shows ${next.identifier}, ${next.title}, as the first ready task. The API waits for the model; the screens wait for the API. I haven't claimed anything. Say continue when you're ready for me to start.`},
        ]};
      }
      if (id === 'approve-inbox') {
        const task = this.store.updateIssue(this.task!, {status: 'done'}, 'you');
        return {stage: 'inbox-approved', changed: `${task.identifier} is done. Inbox is clear and the API task is now ready.`, messages: [
          {role: 'staple', text: `person approval → ${task.identifier} done`},
          {role: 'agent', text: 'The review is cleared from Inbox. The API task is now ready because the token model is done. Next, put the epic under a release milestone and let autopilot carry the remaining work through.'},
        ]};
      }
      if (id === 'milestone') {
        const milestone = this.store.milestones().create({title: 'Team invitations release', fromEpic: ref, targetDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10), acceptanceCriteria: ['The invitation epic is complete with a saved review for each simulated task.']}, 'you');
        if (milestone.preview) throw new Error('Expected a saved milestone');
        return {stage: 'milestone', milestone: milestone.milestone.id, changed: 'The release milestone contains the epic. Progress rolls up from its three tasks.', messages: [
          {role: 'staple', text: 'create_milestone → Team invitations release\nmember → Team invitations epic · target in 7 days'},
          {role: 'agent', text: 'The milestone gives this work a delivery target and an acceptance criterion. It contains the epic without changing task hierarchy. Watch its progress rise as the actual demo tasks finish.'},
        ]};
      }
      if (id === 'autopilot') {
        const run = this.store.runs().start({scope: ref, actor: 'claude'});
        const answer = this.store.runs().continue({run: run.id, actor: 'claude'});
        if (answer.action !== 'take') throw new Error('Expected autopilot to resume the current task');
        return {stage: 'autopilot', run: run.id, task: answer.issueId, changed: 'Autopilot is open on a real stored run scoped to this epic. Coding remains simulated.', messages: [
          {role: 'staple', text: `start_run → epic scope\ncontinue_run → take ${answer.ref}`},
          {role: 'agent', text: 'Autopilot has claimed the next ready task, the invitation API. It decides what comes next from the saved dependencies and stops when the scope is complete. You have already reviewed the first task. The next step summarizes the same work/review cycle for the remaining two tasks, without asking you to repeat it. No background agent or code execution is launched.'},
        ]};
      }
      if (id === 'inbox') {
        const task = this.store.getIssue(this.task!);
        this.store.putDocument(task.id, 'worklog', `## Done\n- Simulated implementation of ${task.title}.\n- Walked through the saved acceptance criteria in this scripted demo. No code or tests executed.\n\n## Next\n- Person reviews this simulated outcome before closure.\n\n## Files touched\n- None. Demo only.`, {author: 'claude'});
        this.store.addComment(task.id, 'review: Simulated acceptance review recorded. No real implementation or test run is claimed. Demo outcome ready for person approval.', 'claude', 'agent');
        this.store.updateIssue(task.id, {status: 'in_review'}, 'claude');
        return {stage: 'inbox', changed: `${task.identifier} is in review. Its handoff and review are saved.`, messages: [
          {role: 'staple', text: `handoff → ${task.identifier}\nreview: simulated acceptance check\nstatus → in_review`},
          {role: 'agent', text: `${task.title} is ready for your simulated review. ${id === 'inbox' ? 'Inbox is open with this review waiting for you. Active claims stay in Tasks and Queue; Inbox surfaces what needs a person.' : 'Activity is open so you can see the handoff.'} The dependency stays unresolved until you accept this task.`},
        ]};
      }
      if (id === 'finish-run') {
        const completed: string[] = [];
        let taskId = this.task!;
        // The person has seen one full review. Summarize the remaining bounded run.
        for (let index = 0; index < 2; index++) {
          const task = this.store.getIssue(taskId);
          this.store.putDocument(task.id, 'worklog', '## Done\n- Simulated implementation and acceptance review. No code or tests executed.\n\n## Next\n- Included in the demo release acceptance.\n\n## Files touched\n- None. Demo only.', {author: 'claude'});
          this.store.addComment(task.id, 'review: Scripted demo acceptance review and approval, summarized after the first interactive task review. No real implementation.', 'claude', 'agent');
          this.store.updateIssue(task.id, {status: 'in_review'}, 'claude');
          this.store.updateIssue(task.id, {status: 'done'}, 'demo-person');
          completed.push(`${task.identifier} · ${task.title}: in progress → review → done`);
          const answer = this.store.runs().continue({run: this.run!, actor: 'claude'});
          if (index === 0 && answer.action === 'take') taskId = answer.issueId;
          else if (index !== 1 || answer.action !== 'stop' || answer.reason !== 'scope_empty') throw new Error('Expected two remaining tasks and a completed epic run');
        }
        this.store.updateIssue(ref, {status: 'in_review'}, 'claude');
        this.store.addComment(ref, 'review: All three demo tasks completed with saved simulated acceptance reviews. No production implementation was executed.', 'claude', 'agent');
        return {stage: 'epic-review', changed: 'The two remaining tasks completed their simulated work and review cycles. All three are done.', messages: [
          {role: 'staple', text: `${completed.join('\n')}\ncontinue_run → stop · scope_empty\nepic → ready for release acceptance`},
          {role: 'agent', text: 'We skipped repeating the review interaction. The remaining tasks each have their own saved worklog and simulated review, and every dependency is resolved. Autopilot stopped because the scope is complete. Accept the release outcome to close the epic and milestone.'},
        ]};
      }
      if (id === 'close') {
        this.store.updateIssue(ref, {status: 'done'}, 'you');
        this.store.milestones().markCriterion(this.milestone!, 1, {verdict: 'met', evidence: [ref], note: 'Simulated demo acceptance only. All three tasks have recorded reviews; no actual code or tests executed.'}, 'you');
        this.store.updateIssue(this.milestone!, {status: 'done'}, 'you');
        return {stage: 'closed', changed: 'Epic and milestone are done. All three tasks are complete.', messages: [
          {role: 'staple', text: 'person acceptance → epic done\nmilestone criterion → met with demo evidence\nmilestone → done'},
          {role: 'agent', text: 'The release milestone now shows the completed outcome. The source issue, plan, decisions, task handoffs and reviews are retained. Finally, let’s look at the measurements.'},
        ]};
      }
      if (id === 'analytics') return {stage: 'analytics', changed: 'Analytics is open on the just-completed walkthrough.', messages: [
        {role: 'agent', text: 'This is the small release you just completed. Its timings reflect walkthrough clicks, not development effort. To see how Analytics helps over time, the next step adds a separate, clearly labelled three-month sample history to this disposable workspace.'},
      ]};
      if (id === 'history') {
        const count = seedDemoHistory(this.store);
        return {stage: 'analytics-history', changed: `${count} fictional completed tickets and their sessions added across the last 90 days.`, messages: [
          {role: 'terminal', text: `SIMULATED HISTORY · ${count} sample tasks · 6 sample releases · 90 days\nGenerated estimates, agent sessions, worklogs and reviews.\nSample costs: 0.5 h/day directing, $100/h lead, $200/month AI subscription.\nNo production activity, model usage or spend was imported.`},
          {role: 'agent', text: 'Overview now covers the last 90 days. Read the delivery trend to see whether work keeps shipping, then compare effort and cycle time: active agent work and time waiting for review answer different questions. The mix of engineering, design, documentation and research shows where the work went. Every “Sample:” ticket is fictional. Next, open Return to inspect how estimates, time and cost assumptions become a value comparison.'},
        ]};
      }
      if (id === 'analytics-return') return {stage: 'analytics-return', changed: 'Return is open on the 90-day sample, with its value and cost breakdown.', messages: [
        {role: 'agent', text: 'In Return, compare the estimated human work with recorded agent effort, then inspect the role rows and ticket breakdown to understand what drives the totals. The estimated comparison and measured effort are different bases; neither is guaranteed savings. The fictional profile assumes 0.5 hours directing per active day at $100/hour and a $200/month AI subscription. Role rates retain the app’s labelled defaults. Change assumptions in a real workspace to match your team. These generated sessions and estimates illustrate the calculation, not measured productivity, bills or ROI. You can now inspect the sample or go Back to compare with the small release.'},
      ]};
      const next = this.store.queue().effectiveQueue().next;
      if (!next) throw new StapleError('conflict', 'The scenario has no ready implementation task. Reset the demo.');
      const task = this.store.checkoutIssue(next.identifier, 'claude');
      this.store.putDocument(task.id, 'worklog', '## Done\n- Claimed the token-model task and read its inherited plan and acceptance criteria.\n- Simulated implementation: sketched the token model. No code was executed or changed.\n\n## Next\n- Implement expiry validation and single-use token tests on the demo branch.\n\n## Files touched\n- None. Demo branch: feature/team-invitations.', {author: 'claude'});
      this.store.addComment(task.id, 'Branch pointer: feature/team-invitations. Simulated coding session; no real repository changes.', 'claude', 'agent');
      return {stage: 'working', task: task.id, changed: `${task.identifier} is claimed by Claude and has a saved handoff. Dependent work remains blocked.`, messages: [
        {role: 'staple', text: `next_task → ${task.identifier}\ncheckout_task → claude\nhandoff → Done, Next, Files touched`},
        {role: 'agent', text: `I've claimed ${task.identifier} and saved where the next session should continue. The coding is simulated; the claim, dependency rules and worklog you see in Staple are real demo records. You can inspect this ticket, its documents and the plan. Next, let’s see Inbox and track the rest of this epic through delivery.`},
      ]};
    };
    // Historical mutations need their own journal instants while the whole seed
    // remains atomic. Other conversation steps share one journal mutation.
    const result = id === 'history' ? tx(this.store.db, execute) : this.store.journaled(execute);
    if (id === 'owners' || id === 'everyone') this.permissions = id === 'owners' ? 'Only team owners' : 'Any team member';
    this.skillInstalled = result.skillInstalled ?? this.skillInstalled;
    this.sourceUrl = result.sourceUrl ?? this.sourceUrl;
    this.githubConnected = result.githubConnected ?? this.githubConnected;
    this.steps += 1;
    this.milestone = result.milestone ?? this.milestone;
    this.run = result.run ?? this.run;
    this.tour = result.tour ?? this.tour;
    this.estimate = result.estimate ?? this.estimate;
    this.path = result.path ?? this.path;
    this.expiry = result.expiry ?? this.expiry;
    this.stage = result.stage;
    this.idea = result.idea ?? this.idea;
    this.task = result.task ?? this.task;
    this.changed = result.changed;
    this.messages.push({role: 'you', text: reply.text}, ...result.messages);
    this.revision += 1;
    return this.snapshot();
  }
}
