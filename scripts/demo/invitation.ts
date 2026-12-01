import type {DemoFile} from './protocol.js';

export function invitationPlan(permissions: string, expiry: string) {
  return {
    goal: 'Let teammates join Launchpad through a secure invitation link.',
    context: `${permissions} can invite people. Invitations expire after ${expiry}. This is a demo implementation plan; no source code will actually be changed.`,
    breakdown: [
      {key: 'model', title: 'Model invitation tokens and expiry', estimate: '45m', dependsOn: [], acceptance: `Tokens are single-use and expire after ${expiry}.`},
      {key: 'api', title: 'Add invitation creation and acceptance', estimate: permissions === 'Only team owners' ? '1h' : '45m', dependsOn: ['model'], acceptance: `${permissions} can create an invitation; expired and reused tokens are refused.`},
      {key: 'ui', title: 'Build the invite and join screens', estimate: '1h', dependsOn: ['api'], acceptance: 'An allowed member can copy an invitation link and a new teammate can accept it.'},
    ],
    acceptance: [`${permissions} can send invitations.`, `Invitation links expire after ${expiry} and can be used once.`, 'A valid link adds the teammate to the intended team.'],
    outOfScope: 'Email delivery, bulk invitations, automatic retries and billing.',
    risks: 'Check token handling, permissions and concurrent acceptance in implementation review.',
  };
}

/** One authored plan, following the context/steps/verification layout of the project Plans examples. */
export function invitationFiles(permissions: string | null, expiry: string, complete: boolean, sourceUrl?: string): DemoFile[] {
  const plan = invitationPlan(permissions ?? 'Only team owners', expiry);
  const steps = plan.breakdown.map((row, index) => `### Step ${index + 1}: ${row.title}\n\n- [ ] ${row.acceptance}\n- Estimate: ${row.estimate}. Depends on: ${row.dependsOn.join(', ') || 'nothing'}.\n- ${index === 0 ? 'Store a token hash, expiry and accepted-at state. Refuse expired or reused tokens.' : index === 1 ? 'Add create and accept endpoints. Check permission, token validity and team membership.' : 'Let a member copy the link and let a new teammate accept it. Show expired-link and permission errors.'}`).join('\n\n');
  const content = `# Plan: Team invitations

## Context

Launchpad has teams and membership, but teammates cannot invite someone with a link yet.
Current state: membership exists; invitation model, API and screens are not implemented.
${sourceUrl ? `\nSource: [GitHub issue #42](${sourceUrl})\n` : ''}
## Goal

${plan.goal}

## Decisions from discussion

- ${permissions ? `${permissions} can send invitations.` : 'Who may invite is still open.'}
- ${complete ? `Invitation links expire after ${expiry}.` : 'Invitation expiry is still open.'}
- Copyable links only. Email delivery and bulk invitations are out of scope.

${complete ? `## Implementation steps\n\n${steps}\n\n## Acceptance criteria\n\n${plan.acceptance.map(item => `- ${item}`).join('\n')}\n\n## Verification\n\n- Test expired and reused links, permissions and concurrent acceptance.\n- Check a successful invitation adds the intended teammate once.\n\n## Handoff\n\nNo implementation has started. No task has an owner yet. Start with the token model, then API, then screens. Update the checklist and leave a checkpoint when pausing.\n\n## Risks\n\n${plan.risks}` : '## Open questions\n\n- Who can invite teammates?\n- How long should a link remain valid?'}

Demo plan only. No source code has been changed.
`;
  return [{name: 'plan.md', content}];
}
