import type {ExternalItem} from '../../src/core/integrations/contracts.js';

export const DEMO_ISSUE_URL = 'https://github.com/demo-launchpad/app/issues/42';
export const SKILL_COMMAND = 'npx skills add vpetkovic/staple-tracker --skill staple --agent claude-code';
export const DEMO_ISSUE: ExternalItem = {
  ref: {providerId: 'github', host: 'github.com', scopeId: 'demo-launchpad', containerId: 'demo-launchpad/app', id: '42', kind: 'issue'},
  key: '#42', url: DEMO_ISSUE_URL, title: 'Team owners need invitation links',
  body: 'Fictional demo issue. Invite one teammate with a copyable, expiring, single-use link. Email delivery is out of scope.',
  status: {id: 'open', name: 'Open'}, fetchedAt: new Date().toISOString(),
};
// Transport fixtures only. Never save machine configuration or invoke an adapter.
export const DEMO_GITHUB_CONNECTION = {
  id: 'demo-github', providerId: 'github', mode: 'cli', host: 'github.com', account: 'launchpad-demo',
  health: {connectionId: 'demo-github', state: 'ready', message: null, action: null, identity: {login: 'launchpad-demo'}, checkedAt: new Date().toISOString(), retryAfterSeconds: null},
} as const;
