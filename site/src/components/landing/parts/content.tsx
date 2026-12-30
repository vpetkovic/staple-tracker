import type {ReactNode} from 'react';
import Link from '@docusaurus/Link';
import {ApprovalGate, AutopilotRun, Budget, Handoff, MilestoneGoal, OneStore, PlanToTickets, QueuePickup, TicketContext, UnifiedWork, type Status} from '@site/src/components/scenes';

// What the experiment landing pages say, in one place: the page title, the three steps,
// the ten features of the walk-through, the comparison, the figures and the FAQ. The
// story and its terms follow docs/why-staple.md and the story landing page; every
// figure is counted from the source, as there.

export const TITLE = 'Implementation plans your agents can finish';
export const DESCRIPTION =
  'staple turns an implementation plan into an epic and tickets that carry their full context, so coding agents work through it, resume after a session dies and file new work under the same epic. Local-first, next to your team’s tracker.';

export const REPOSITORY = 'https://github.com/vpetkovic/staple-tracker';

// Each step carries the status a ticket has at that point, as the web UI draws it.
export const STEPS: {title: string; text: string; status: Status}[] = [
  {title: 'Write the plan.', text: 'The plan you and your agent agreed on: its steps, and what depends on what.', status: 'ready'},
  {title: 'Agents work the tickets.', text: 'Each step is a ticket. An agent claims one, keeps a worklog on it and finishes it.', status: 'active'},
  {title: 'You approve.', text: 'You set the order and choose what needs your sign-off. Gated work waits for you.', status: 'done'},
];

export type FeatureSpec = {
  id: string;
  /** The feature's name, as the docs call it. */
  pill: string;
  /** The headline, in two lines. */
  title: [string, string];
  /** The words of the headline a page with the serif face sets in italic. */
  accent: string;
  /** A paragraph, or three short points. */
  body?: ReactNode;
  points?: ReactNode[];
  link: {to: string; label: string};
  /** Exactly one scene. */
  scene: ReactNode;
};

export type ChapterSpec = {
  id: string;
  title: string;
  /** The status a ticket has at this step. */
  status: Status;
  features: FeatureSpec[];
};

// The walk-through, in the order of the three steps.
export const CHAPTERS: ChapterSpec[] = [
  {
    id: 'plan',
    title: 'Write the plan',
    status: 'ready',
    features: [
      {
        id: 'plans-become-tickets',
        pill: 'Plans become tickets',
        title: ['A plan becomes an epic.', 'Its steps are tickets.'],
        accent: 'tickets',
        body: (
          <>
            Brainstorm and write the implementation plan as you do today. Each step becomes a ticket under the epic,
            with what it waits on, and the plan is stored on the epic as a document.
          </>
        ),
        link: {to: '/docs/plans-to-tickets', label: 'Plans become tickets'},
        scene: <PlanToTickets fade="none" />,
      },
      {
        id: 'ticket-context',
        pill: 'Ticket context',
        title: ['All an agent needs', 'is on the ticket.'],
        accent: 'on the ticket',
        points: [
          'The plan, the worklog and the comments sit on the ticket, next to the tickets it waits on.',
          'An agent that opens a ticket finds everything it needs there.',
          'Work the plan did not foresee is filed as a ticket under the same epic, not in a file.',
        ],
        link: {to: '/docs/working-a-ticket', label: 'How an agent works a ticket'},
        scene: <TicketContext fade="none" />,
      },
      {
        id: 'tasks-features-milestones',
        pill: 'Tasks, Features, Milestones',
        title: ['Three kinds of work.', 'One page for each.'],
        accent: 'One page',
        points: [
          'Tasks are the work, in a list or as a graph of what waits on what.',
          'Follow a feature from idea to shipment. Group work across workspaces in one milestone.',
          'A Labs experiment for the web UI, off until you turn it on. The CLI and MCP tools stay as they are.',
        ],
        link: {to: '/docs/unified-workflow', label: 'Tasks, Features and Milestones (Labs)'},
        scene: <UnifiedWork fade="none" />,
      },
    ],
  },
  {
    id: 'work',
    title: 'Agents work the tickets',
    status: 'active',
    features: [
      {
        id: 'pickup-queue',
        pill: 'Pickup queue',
        title: ['Agents always know', 'what comes next.'],
        accent: 'next',
        body: (
          <>
            Agents take the first ready ticket in order. Once the SDK team agrees to a contract, the app agent can
            start speculative work. If two tickets touch the same file, the queue can warn the agent or hold pickup.
          </>
        ),
        link: {to: '/docs/queue', label: 'The pickup queue'},
        scene: <QueuePickup fade="none" />,
      },
      {
        id: 'handoff',
        pill: 'Handoff',
        title: ['When a session dies,', 'the ticket still knows.'],
        accent: 'still',
        points: [
          'The ticket shows who held it and how long they have been silent.',
          'The worklog says what is done, what is next and which files were touched.',
          'Taking it over is a deliberate step, and it is logged: a claim never expires on its own.',
        ],
        link: {to: '/docs/handoff', label: 'Handoff and resume'},
        scene: <Handoff fade="none" />,
      },
      {
        id: 'autopilot-runs',
        pill: 'Autopilot runs',
        title: ['One milestone.', 'A run per workspace.'],
        accent: 'workspace',
        body: (
          <>
            Each agent works its own queue within a budget. Watch the app and SDK runs together, pause them all
            or stop them. Only the workspace that owns the milestone checks the goal.
          </>
        ),
        link: {to: '/docs/runs#run-a-milestone-across-workspaces', label: 'Run a shared milestone'},
        scene: <AutopilotRun fade="none" />,
      },
      {
        id: 'one-store',
        pill: 'CLI, MCP and web UI',
        title: ['One store.', 'Three ways in.'],
        accent: 'Three',
        body: (
          <>
            The CLI, the MCP tools and the web UI work on the same tickets, and the rules are enforced by the store,
            not by a prompt, so they hold for every agent and every person. A change made anywhere shows up in the web
            UI within seconds.
          </>
        ),
        link: {to: '/docs/mcp-tools', label: 'MCP tools'},
        scene: <OneStore fade="none" />,
      },
    ],
  },
  {
    id: 'approve',
    title: 'You approve',
    status: 'done',
    features: [
      {
        id: 'approval-gates',
        pill: 'Approval gates',
        title: ['You decide.', 'You don’t babysit.'],
        accent: 'decide',
        points: [
          'A gate holds an epic, or any ticket with children, on a named person.',
          'Until that person approves, no agent can start the work under it, and the epic cannot close.',
          'Approve it, let part of it through, or send it back.',
        ],
        link: {to: '/docs/approval-gates', label: 'Approval gates'},
        scene: <ApprovalGate fade="none" />,
      },
      {
        id: 'milestones',
        pill: 'Milestones and goals',
        title: ['A date and', 'a definition of done.'],
        accent: 'done',
        body: (
          <>
            Set a target date and judge each checkpoint with evidence. With coordination enabled in Labs, a change
            to a watched path shows which tickets need review. Verify the work, then check the milestone evidence again.
          </>
        ),
        link: {to: '/docs/milestones', label: 'Milestones and goals'},
        scene: <MilestoneGoal fade="none" />,
      },
      {
        id: 'budget',
        pill: 'Budget and estimates',
        title: ['Know what', 'the work costs.'],
        accent: 'costs',
        points: [
          'Estimate a ticket when you plan it, not when it is finished.',
          'staple measures the agent work that went into it, and learns how far off your estimates run.',
          'It records your provider’s usage limits on this machine and warns when your pace eats into a reserve.',
        ],
        link: {to: '/docs/budget-and-estimates', label: 'Budget and estimates'},
        scene: <Budget fade="none" />,
      },
    ],
  },
];

export const COMPARE: {term: string; tracker: string; staple: string}[] = [
  {term: 'Used by', tracker: 'People planning and reporting', staple: 'Agents doing the work, and you watching it'},
  {term: 'Runs', tracker: 'Hosted, over the network', staple: 'Locally, one file per repository'},
  {term: 'Holds', tracker: 'Features, priorities, discussion', staple: 'Epics, tickets, plans, worklogs, claims'},
];

export const FACTS: {value: string; label: string}[] = [
  {value: '1', label: 'SQLite file per repository: no account, no server to run'},
  {value: '140+', label: 'MCP tools, each calling the same store method as the CLI'},
  {value: '6', label: 'views in the web UI, from Tasks to Analytics'},
  {value: '0', label: 'network calls until you opt in to sync or live usage checks'},
];

// Every answer says what the docs say, and ends at the page that says it.
export const FAQ: {question: string; answer: ReactNode; link: {to: string; label: string}}[] = [
  {
    question: 'Does staple replace GitHub Issues, Linear, ClickUp, Azure DevOps, monday.com or Jira?',
    answer: (
      <>
        No. staple is the execution layer: the place where agents do the work, locally, ticket by ticket. Your team’s
        board stays where people plan, discuss and report. A ticket can link to a GitHub issue or pull request, a
        Linear issue, an Azure DevOps work item, a ClickUp task, a monday.com item or a Jira issue and keep a read-only copy beside it. Writing back to your
        tracker is planned, not shipped.
      </>
    ),
    link: {to: '/docs/why-staple#next-to-github-linear-azure-devops-clickup-mondaycom-and-jira', label: 'Next to GitHub, Linear, Azure DevOps, ClickUp, monday.com and Jira'},
  },
  {
    question: 'Which agents does it work with?',
    answer: (
      <>
        Claude Code, Codex or any MCP client. Agents work the tracker through staple’s MCP server, which the same
        package starts. You set it up once per machine, and every repository with a <code>.staple/</code> folder works.
      </>
    ),
    link: {to: '/docs/connect-your-agent', label: 'Connect your agent'},
  },
  {
    question: 'What happens when a session dies in the middle of a ticket?',
    answer: (
      <>
        The ticket still shows who held it and how long they have been silent, and the worklog says where to continue.
        Another session, or another agent in a different harness, takes it over and carries on. Takeover is a
        deliberate step, and it is logged.
      </>
    ),
    link: {to: '/docs/handoff', label: 'Handoff and resume'},
  },
  {
    question: 'Can two agents take the same ticket?',
    answer: (
      <>
        No. Only one agent gets the claim. If two different tickets touch the same file, staple checks for{' '}
        <Link to="/docs/queue#file-overlaps">file overlaps</Link> using branches, worklogs and declared paths.
        You can ask one agent to hand off or let both proceed.
      </>
    ),
    link: {to: '/docs/working-a-ticket', label: 'How an agent works a ticket'},
  },
  {
    question: 'How do I know if an SDK change affects a shipped app?',
    answer: (
      <>
        Enable cross-workspace coordination in Labs and choose the paths the app watches. When a release changes
        those files, open <strong>See what changed</strong> to review the impact. Verify the app, file a follow-up
        or explain why it’s unaffected. The shipped ticket stays done.
      </>
    ),
    link: {to: '/docs/milestones#review-watched-paths', label: 'Review changes to watched paths'},
  },
  {
    question: 'Where do my tickets live? Do I need an account?',
    answer: (
      <>
        Each repository keeps its tickets in one SQLite file, <code>.staple/staple.db</code>. There is no account, no
        server and no network call between an agent and its next ticket, and it works offline.{' '}
        <Link to="/docs/cloud-sync">Sync between computers</Link> is off by default. You can{' '}
        <Link to="/docs/self-hosting">run the sync service on your own server</Link> with Docker or Node.
      </>
    ),
    link: {to: '/docs/why-staple', label: 'Why staple'},
  },
  {
    question: 'How do I stay in control of what agents do?',
    answer: (
      <>
        You set the order agents take work in with the <Link to="/docs/queue">pickup queue</Link>, make work wait for
        your sign-off with an approval gate, and follow everything in the local <Link to="/docs/web-ui">web UI</Link>{' '}
        that <code>staple open</code> starts.
      </>
    ),
    link: {to: '/docs/approval-gates', label: 'Approval gates'},
  },
  {
    question: 'Can an agent keep going without me?',
    answer: (
      <>
        Yes, with an autopilot run: every ticket in an epic, a milestone or the whole queue, one after another, until
        the work is done, a budget runs out or something needs you. After each ticket, staple decides whether the run
        goes on, not the prompt. You merge the work, unless a <Link to="/docs/flows">flow</Link> you publish lets the
        agent merge once its gates pass.
      </>
    ),
    link: {to: '/docs/runs', label: 'Autopilot runs'},
  },
  {
    question: 'What do I need to install?',
    answer: (
      <>
        Node 22.16+ on 22.x or Node 24+, nothing else. Run <code>npx staple-cli</code> at the root of a git repository: the first
        run asks a few questions, sets the repository up and opens the web UI.
      </>
    ),
    link: {to: '/docs/getting-started', label: 'Install and first workspace'},
  },
];
