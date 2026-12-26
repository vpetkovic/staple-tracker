/**
 * The `record_flow_evidence` tool: a review, a check or the answer to a finding, through the same
 * writes as `staple flow review|evidence|finding` (`src/commands/flow-records.ts`).
 */
import { z } from "zod";
import { recordEvidence, recordFinding, recordReview, type Recorded } from "./core/flow-evidence-store.js";
import type { TicketRecord } from "./core/flow-evidence.js";
import { FINDING_DISPOSITIONS, REVIEW_VERDICTS } from "./core/flow-records.js";
import type { WorkspaceStore } from "./core/store.js";
import { StapleError } from "./core/types.js";

export const recordFlowEvidenceInput = {
  type: z.enum(["review", "evidence", "finding"]).describe("review: a verdict on the work. evidence: a command that was run and what it returned. finding: how one finding of a recorded review was answered."),
  verdict: z.enum(REVIEW_VERDICTS).optional().describe("review, required."),
  reviewer: z.string().optional().describe("review, required: who judged the work, when it is not the actor recording it too."),
  findings: z.number().int().nonnegative().optional().describe("review, required: how many findings it raised."),
  command: z.string().optional().describe("evidence, required: the command as it was run."),
  exit_code: z.number().int().optional().describe("evidence, required."),
  summary: z.string().optional().describe("evidence, required: what it returned, in a line or two (counts, the failing test)."),
  review: z.string().optional().describe("finding, required: the id record_flow_evidence returned for the review, or its first 8 characters."),
  number: z.number().int().positive().optional().describe("finding, required: which of that review's findings, from 1."),
  disposition: z.enum(FINDING_DISPOSITIONS).optional().describe("finding, required."),
  ticket: z.string().optional().describe("finding: the ticket it was filed as, for blocker, follow-up or independent."),
  note: z.string().optional().describe("review or finding: what was found, or where it was fixed."),
};

type Input = z.infer<z.ZodObject<typeof recordFlowEvidenceInput>>;
type Field = Exclude<keyof Input, "type">;

const FIELDS: Readonly<Record<Input["type"], { readonly required: readonly Field[]; readonly optional: readonly Field[] }>> = {
  review: { required: ["verdict", "reviewer", "findings"], optional: ["note"] },
  evidence: { required: ["command", "exit_code", "summary"], optional: [] },
  finding: { required: ["review", "number", "disposition"], optional: ["ticket", "note"] },
};

export function recordFlowEvidence(store: WorkspaceStore, ref: string, { type, ...fields }: Input, actor: string, clientName?: string): Recorded<TicketRecord> {
  const { required, optional } = FIELDS[type];
  const missing = required.filter((name) => fields[name] === undefined);
  if (missing.length) throw new StapleError("validation", `type ${type} needs ${missing.join(", ")}.`);
  const { type: _, ...known } = recordFlowEvidenceInput;
  const stray = (Object.keys(known) as Field[]).filter((name) => fields[name] !== undefined && !required.includes(name) && !optional.includes(name));
  if (stray.length) throw new StapleError("validation", `type ${type} does not take ${stray.join(", ")}.`);
  const source = { clientName };
  return type === "review" ? recordReview(store, ref, { verdict: fields.verdict!, reviewer: fields.reviewer!, findings: fields.findings!, note: fields.note }, actor, source)
    : type === "evidence" ? recordEvidence(store, ref, { command: fields.command!, exitCode: fields.exit_code!, summary: fields.summary! }, actor, source)
    : recordFinding(store, ref, { review: fields.review!, number: fields.number!, disposition: fields.disposition!, ticket: fields.ticket, note: fields.note }, actor, source);
}

const written = {
  id: z.string(),
  source: z.enum(["record", "comment"]),
  actor: z.string(),
  at: z.string(),
  session: z.string().nullable().describe("The harness session it was written in, as its environment reports it, hashed; null when none is known"),
  sharedSession: z.boolean().describe("The harness gives this session to every sub-agent under one root, so another session is another agent"),
  process: z.string().nullable().describe("The agent program it was written under, hashed; null when none was found"),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  flowId: z.string().nullable(),
  versionId: z.string().nullable(),
  stage: z.string().nullable(),
  round: z.number().nullable(),
};

/** `flowRecords` on `get_task`: absent on a ticket with no record. */
export const flowRecordsField = {
  flowRecords: z
    .object({
      reviews: z.array(z.object({ ...written, reviewer: z.string(), verdict: z.enum(REVIEW_VERDICTS).nullable(), findings: z.number().nullable(), note: z.string().nullable() })),
      evidence: z.array(z.object({ ...written, command: z.string(), exitCode: z.number(), summary: z.string().nullable() })),
      findings: z.array(z.object({
        ...written, reviewId: z.string().nullable(), number: z.number().nullable(), disposition: z.enum(FINDING_DISPOSITIONS).nullable(), ticket: z.string().nullable(), note: z.string().nullable(),
      })),
      page: z.object({ total: z.number(), before: z.number() }).optional().describe("There when older records exist: how many in all, and the records_before that reads the page before this one"),
    })
    .optional()
    .describe("The newest 20 reviews, checks and answers to findings recorded with record_flow_evidence, oldest first. Absent while there are none"),
};
