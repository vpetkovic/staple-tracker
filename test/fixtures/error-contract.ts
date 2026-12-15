/**
 * THE canonical error contract (test-only).
 *
 * One logical failure => one {code, retryable, detail} triple, regardless of
 * which surface the caller is on. Every surface suite (MCP, CLI, HTTP) asserts
 * its projection against THIS table rather than against its own copy, which is
 * what makes cross-surface consistency structural instead of aspirational: to
 * break consistency you would have to edit this file, and that breaks all three
 * suites at once.
 */

import { isRetryable, type ErrorCode } from "../../worker/src/errors.js";

export interface ErrorTriple {
  code: string;
  retryable: boolean;
  /** Absent when the core throws without detail — asserted as absent, not ignored. */
  detail?: Record<string, unknown>;
}

/**
 * Every code the deployed sync service can put on the wire, from the Worker's own type.
 *
 * `satisfies Record<ErrorCode, true>` is the parity check with `worker/src/errors.ts`: a
 * code the Worker gains and this list lacks, or a code here the Worker does not have, fails
 * typecheck. So a test that walks this list walks exactly what the service can send.
 */
export const SYNC_WIRE_CODES = Object.keys({
  validation: true,
  auth: true,
  forbidden: true,
  revoked: true,
  not_found: true,
  conflict: true,
  epoch_changed: true,
  cursor_invalid: true,
  payload_too_large: true,
  schema_ahead: true,
  protocol_unsupported: true,
  rate_limited: true,
  unavailable: true,
} satisfies Record<ErrorCode, true>) as ErrorCode[];

/** Whether a sync failure may be retried. The Worker's table decides; `offline` is client-side. */
export function syncRetryable(code: ErrorCode | "offline"): boolean {
  return code === "offline" ? true : isRetryable(code);
}

/**
 * Retryable: `revision_conflict` among the store's codes, and `rate_limited`, `unavailable`
 * and `offline` among the sync codes (core/types.ts RETRYABLE_ERROR_CODES). A checkout
 * conflict tells the caller to pick a different task; looping on it is the exact behaviour
 * the retry bit exists to prevent.
 */
export const ERROR_CONTRACT = {
  /** Claiming an issue another agent already holds. */
  checkoutConflict(holder: string): ErrorTriple {
    return {
      code: "conflict",
      retryable: false,
      detail: { currentStatus: "in_progress", heldBy: holder, blockers: [] },
    };
  },
  /** Claiming an issue whose blockers are unresolved — same code, different detail. */
  checkoutBlocked(currentStatus: string, blockers: string[]): ErrorTriple {
    return {
      code: "conflict",
      retryable: false,
      detail: { currentStatus, heldBy: null, blockers },
    };
  },
  /** Writing a document from a stale base revision. The one retryable store failure. */
  revisionConflict(currentRevision: number): ErrorTriple {
    return { code: "revision_conflict", retryable: true, detail: { currentRevision } };
  },
  /** Creating a second open issue with the same normalized title under the same parent. */
  duplicate(identifier: string): ErrorTriple {
    return { code: "duplicate", retryable: false, detail: { identifier } };
  },
  /** Any ref that resolves to nothing. */
  notFound(): ErrorTriple {
    return { code: "not_found", retryable: false };
  },
  /** A write with no actor and no STAPLE_AGENT (H8). */
  missingActor(): ErrorTriple {
    return { code: "validation", retryable: false };
  },
  /** Replaying a cursor against different arguments than it was issued for (H9). */
  cursorScopeMismatch(): ErrorTriple {
    return { code: "validation", retryable: false };
  },
  /**
   * Claiming an issue queued behind an unresolved review gate (STA-143).
   *
   * Its own code rather than a `conflict`, and the difference is the whole
   * point of the triple: a `conflict` says another agent got there first, so go
   * find other work RIGHT NOW. `gated` says this work is real and unclaimed and
   * simply not released — the queue moves when a PERSON moves it. Non-retryable
   * like everything except revision_conflict: looping on it burns turns while a
   * human is asleep.
   */
  checkoutGated(gate: string, owner: string, currentStatus: string): ErrorTriple {
    return {
      code: "gated",
      retryable: false,
      detail: { currentStatus, queuedBy: { identifier: gate, owner } },
    };
  },
  /**
   * Claiming a row the pickup plan puts LATER than an eligible one, under
   * `queue.policy = strict` (STA-168).
   *
   * The third instruction in the family, and the reason it is not folded into
   * either of the other two: `conflict` says somebody got there first, so find
   * other work RIGHT NOW; `gated` says a person must act; `out_of_order` says
   * the work is real, unclaimed and takeable — just not by you, not yet. That is
   * the only one of the three that names a SPECIFIC next action, which is why
   * `expected` is part of the contract rather than prose in the message.
   * Non-retryable: retrying never clears it, taking `expected[0]` does.
   */
  checkoutOutOfOrder(
    expected: string[],
    position: number,
    expectedPosition: number,
    policy = "strict",
  ): ErrorTriple {
    return {
      code: "out_of_order",
      retryable: false,
      detail: { policy, expected, position, expectedPosition },
    };
  },
  /**
   * A command, tool or route behind a Labs experiment that is off (`core/labs-gates.ts`).
   * Its own code: neither a retry nor another task helps, only a person turning it on, and
   * `enable` is what that person runs. `ws` only for a workspace flag.
   */
  featureOff(flag: string, scope: "workspace" | "computer", stage: string, enable: string, ws?: string): ErrorTriple {
    return {
      code: "feature_off",
      retryable: false,
      detail: { flag, scope, ...(ws === undefined ? {} : { ws }), stage, enable },
    };
  },
  /**
   * A cloud sync failure (STA-251). The code IS the service's code — never a nearby
   * store code — and `retryable` is the protocol's. `detail.cloudCode` and
   * `detail.retryable` repeat both, for `--json` consumers that read them from before the
   * code was true; the rest of `detail` varies by route and is not part of the triple.
   */
  syncFailure(code: ErrorCode | "offline"): { code: string; retryable: boolean; detail: Record<string, unknown> } {
    const retryable = syncRetryable(code);
    return { code, retryable, detail: { cloudCode: code, retryable } };
  },
} as const;

/** Reduce any surface's error body to the triple, so surfaces are comparable. */
export function tripleOf(envelope: Record<string, unknown>): ErrorTriple {
  const triple: ErrorTriple = {
    code: String(envelope.code),
    retryable: envelope.retryable as boolean,
  };
  if (envelope.detail !== undefined) triple.detail = envelope.detail as Record<string, unknown>;
  return triple;
}

/** src/cli.ts EXIT_CODES — pinned so CI can keep branching on the number. */
export const CLI_EXIT_CODES: Record<string, number> = {
  validation: 2,
  not_found: 3,
  conflict: 4,
  duplicate: 5,
  cycle: 6,
  revision_conflict: 7,
  timeout: 8,
  gated: 9,
  out_of_order: 10,
  // The cloud sync taxonomy (STA-251), in design/sync.md's table order. The three
  // retryable codes are adjacent, 19-21, and a shell tests for exactly those three for
  // "try again later".
  auth: 11,
  forbidden: 12,
  revoked: 13,
  epoch_changed: 14,
  cursor_invalid: 15,
  payload_too_large: 16,
  schema_ahead: 17,
  protocol_unsupported: 18,
  rate_limited: 19,
  unavailable: 20,
  offline: 21,
  // A Labs experiment is off: a person turns it on, so it is not with the retryable 19-21.
  feature_off: 22,
};

/** src/ui/server.ts maps StapleError -> 404 for not_found, 409 for everything else. */
export function httpStatusFor(code: string): number {
  return code === "not_found" ? 404 : 409;
}
