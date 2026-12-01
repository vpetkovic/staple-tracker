export type Stage = 'welcome' | 'md-brief' | 'md-files' | 'md-resume' | 'captured' | 'permissions' | 'expiry' | 'plan' | 'shaped' | 'scaffolded' | 'estimated' | 'queued' | 'working' | 'source' | 'github-ready' | 'linked' | 'skilled' | 'inbox-approved' | 'inbox' | 'milestone' | 'autopilot' | 'epic-review' | 'closed' | 'analytics' | 'analytics-history' | 'analytics-return';
export type DemoPath = 'markdown' | 'ideas';
export type DemoFile = {name: string; content: string};
export type DemoEstimate = {totalSeconds: number | null; items: Array<{ref: string; title: string; seconds: number | null}>};
export type Message = {role: 'you' | 'agent' | 'staple' | 'files' | 'terminal'; text: string};
export type Reply = {id: string; text: string};
export interface DemoSnapshot {
  revision: number;
  canGoBack: boolean;
  skillInstalled: boolean;
  path: DemoPath | null;
  files: DemoFile[];
  progress: string;
  stepNumber: number;
  totalSteps: number | null;
  estimate: DemoEstimate | null;
  stage: Stage;
  messages: Message[];
  replies: Reply[];
  idea: string | null;
  task: string | null;
  location: string;
  tab: string | null;
  activeFile: string | null;
  changed: string;
}
