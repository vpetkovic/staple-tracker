import type {ComponentType} from 'react';
import type {SceneOptions} from './Scene';
import PlanToTickets from './PlanToTickets';
import QueuePickup from './QueuePickup';
import TicketContext from './TicketContext';
import Handoff from './Handoff';
import ApprovalGate from './ApprovalGate';
import AutopilotRun from './AutopilotRun';
import MilestoneGoal from './MilestoneGoal';
import IdeaToShipped from './IdeaToShipped';
import TrackerSync from './TrackerSync';
import PluginAccess from './PluginAccess';
import Budget from './Budget';
import Analytics from './Analytics';
import ReturnOnSpend from './ReturnOnSpend';
import OneStore from './OneStore';
import UnifiedWork from './UnifiedWork';

export type SceneEntry = {
  /** The component's name, and the anchor on the review page. */
  name: string;
  /** The feature it belongs to. */
  feature: string;
  /** What happens in it, in one sentence. */
  story: string;
  Component: ComponentType<SceneOptions>;
};

// Every scene, in the order a landing page would tell the story. The review page
// (ScenesReview.tsx) lists them from here, so a new scene shows up there once it is added.
export const SCENES: SceneEntry[] = [
  {name: 'PlanToTickets', feature: 'Plan to tickets', story: 'A Markdown plan becomes an epic, its tickets and the dependencies between them.', Component: PlanToTickets},
  {name: 'QueuePickup', feature: 'Queue pickup', story: 'An agent starts speculative work and the queue holds a ticket that overlaps on tenant.ts.', Component: QueuePickup},
  {name: 'TicketContext', feature: 'Ticket context', story: 'Done-when criteria are ticked and the worklog document moves to a new version.', Component: TicketContext},
  {name: 'UnifiedWork', feature: 'Tasks, Features, Milestones', story: 'The rail’s three kinds of work: Tasks switch from List to Graph, a feature is started on its track, and a milestone gathers work from anywhere.', Component: UnifiedWork},
  {name: 'Handoff', feature: 'Handoff', story: 'A session goes silent; another agent takes the claim over and reads the worklog.', Component: Handoff},
  {name: 'ApprovalGate', feature: 'Approval gate', story: 'An epic waits on a person. Approve all is pressed and the tickets under it become ready.', Component: ApprovalGate},
  {name: 'AutopilotRun', feature: 'Autopilot run', story: 'Two workspaces run one milestone and the owner waits for the SDK team.', Component: AutopilotRun},
  {name: 'MilestoneGoal', feature: 'Milestone goal', story: 'A change to a watched path prompts a source review and a separate checkpoint decision.', Component: MilestoneGoal},
  {name: 'IdeaToShipped', feature: 'Planning', story: 'An idea is shaped, scheduled on a horizon, scaffolded into an epic and its tasks, and ships.', Component: IdeaToShipped},
  {name: 'TrackerSync', feature: 'Tracker links', story: 'staple beside GitHub, Linear, Azure DevOps, ClickUp, monday.com and Jira, which it reads, with writing back marked planned.', Component: TrackerSync},
  {name: 'PluginAccess', feature: 'Plugins', story: 'You read why the release notes plugin needs to list tasks and grant it access in one workspace.', Component: PluginAccess},
  {name: 'Budget', feature: 'Budget', story: 'Provider limits as gauges with the reserve, and an estimate against what the work took.', Component: Budget},
  {name: 'Analytics', feature: 'Analytics', story: 'Agent capacity, features shipped and time to done arrive, then agent time per day stacks up by workspace.', Component: Analytics},
  {name: 'ReturnOnSpend', feature: 'Analytics: return', story: 'The people the tickets would have needed, what hiring them costs against the AI instead, and the return on total cost.', Component: ReturnOnSpend},
  {name: 'OneStore', feature: 'One store', story: 'A command in the terminal changes the same ticket in the web UI and over MCP.', Component: OneStore},
];
