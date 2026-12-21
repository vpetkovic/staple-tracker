import type { OverlapPolicy } from "./types";

/**
 * The workspace's `queue.overlapPolicy` in words (DESIGN-SPEC C8): the tag's name, what it means
 * (the Queue strip's popover and the run group's tag), and a short hint. One source, so the
 * Queue and Autopilot never explain the same setting two ways.
 */
export const OVERLAP_POLICY_TEXT: Readonly<Record<OverlapPolicy, { name: string; body: string; hint: string }>> = {
  warn: {
    name: "Overlaps: warn",
    body: "Two claims on one file are allowed. Both agents are told and the Inbox gets a row.",
    hint: "Two claims on one file are allowed; both agents are told",
  },
  hold: {
    name: "Overlaps: hold",
    body: "A ticket that would change a file another live claim is changing is not handed out until that claim ends.",
    hint: "A ticket that would change a file another claim is changing waits",
  },
};
