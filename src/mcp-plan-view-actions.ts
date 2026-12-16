/**
 * Planning a PERSON does by clicking in the In this thread card: capture an idea, ask a question
 * on one, and answer an open question.
 *
 * Like the gate decisions in `mcp-view-actions.ts`, these are APP-ONLY tools (MCP Apps
 * `_meta.ui.visibility: ["app"]`): a host offers them to the view and never to the model. They
 * take no `actor`. A write is recorded under this machine's person, `humanName`
 * (`staple config set humanName "<name>"`), as the CLI's `--person` is, and refused with that
 * command while it is unset: there is no gate owner to fall back on, and the agent's name would
 * put the person's answer under the agent. An agent plans with capture_idea and update_idea.
 *
 * Each write is safe to repeat. A capture carries a key the card made for that draft, so a retry
 * answers the idea the first one made. A question already open on the idea is not asked twice.
 * An answer names the question it answers by position and text, so a question answered, moved or
 * reworded since the card read it is refused and nothing is written; the answer is one write (the
 * decision it records and the question resolved), refused whole.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { assertNotReservedActor } from "./core/milestones.js";
import { IDEA_KIND } from "./core/plan.js";
import type { WorkspaceStore } from "./core/store.js";
import { StapleError } from "./core/types.js";
import { assertThreadInput, threadInputSchema, trackWrite, type ThreadInput } from "./mcp-threads.js";
import { configuredHumanName } from "./mcp-view-actions.js";

type Result = { content: Array<{ type: "text"; text: string }> } & Record<string, unknown>;
type Run = (fn: () => unknown) => Result;
type RunTracked = (fn: () => { thread?: ReturnType<typeof trackWrite> } & object) => Result;

/** The view these are clicked in: its id on an event, and as a sentence names it. */
export const PLAN_VIEW = "thread_card";
export const PLAN_VIEW_PHRASE = "the thread card";

const CAPTURE_KEY_PREFIX = "view-capture:";
const appOnly = { ui: { visibility: ["app"] } };

/** The person a card's plan write is recorded under, refused when this machine names nobody. */
export function planPerson(configured: string | null = configuredHumanName()): string {
  if (!configured) {
    throw new StapleError(
      "validation",
      'A plan write from the card is recorded under your name, and this machine has none: run `staple config set humanName "Your Name"`, then try again.',
    );
  }
  assertNotReservedActor(configured);
  return configured;
}

/** The decision an answer records: who answered, from where, the question and the answer. */
export function answerDecision(name: string, question: string, answer: string): string {
  return `Answered by ${name} from ${PLAN_VIEW_PHRASE}: “${question}” ${answer.replace(/\s+/g, " ").trim()}`;
}

const sameText = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

export function captureIdeaFromView(
  store: WorkspaceStore,
  input: { title: string; brief?: string; thread?: ThreadInput; key: string },
  person: string,
) {
  assertThreadInput(input.thread);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(input.key)) throw new StapleError("validation", "key is the card's own random key for this draft: 16 to 80 letters, digits, - or _.");
  const plan = store.plan();
  const key = `${CAPTURE_KEY_PREFIX}${input.key}`;
  // An idea the same draft already made (promoted since, it is still that record).
  const earlier = store.db.prepare("SELECT id, kind, plan_idea_number FROM issues WHERE idempotency_key = ?").get(key) as
    | { id: string; kind: string; plan_idea_number: string | null }
    | undefined;
  if (earlier && earlier.kind !== IDEA_KIND && earlier.plan_idea_number === null) {
    throw new StapleError("conflict", "That key was already used for something else; capture with a new one.");
  }
  const captured = earlier ? null : plan.capture({ title: input.title, brief: input.brief?.trim() ? input.brief : null, idempotencyKey: key, via: PLAN_VIEW }, person);
  const id = earlier?.id ?? captured!.id;
  const detail = plan.detail(id);
  const thread = trackWrite(store, input.thread, { id, identifier: detail.idea.number ?? id }, "created");
  return { ...detail, captured: captured !== null, by: person, ...(thread ? { thread } : {}) };
}

export function askQuestionFromView(store: WorkspaceStore, input: { ref: string; question: string }, person: string) {
  const plan = store.plan();
  const text = input.question.replace(/\s+/g, " ").trim();
  if (!text) throw new StapleError("validation", "Write the question first.");
  const open = plan.detail(input.ref).questions.find((q) => !q.resolved && sameText(q.text, text));
  const detail = open ? plan.detail(input.ref) : plan.addQuestion(input.ref, text, person, PLAN_VIEW_PHRASE);
  return { ...detail, asked: open === undefined, by: person };
}

export function answerQuestionFromView(
  store: WorkspaceStore,
  input: { ref: string; position: number; question: string; answer: string },
  person: string,
) {
  const plan = store.plan();
  const answer = input.answer.replace(/\s+/g, " ").trim();
  if (!answer) throw new StapleError("validation", "Write the answer first.");
  const questions = plan.detail(input.ref).questions;
  const asked = questions[input.position - 1];
  if (!asked || !sameText(asked.text, input.question)) {
    throw new StapleError("conflict", "That question moved or changed since the card read it; nothing was recorded. Refresh the idea and answer it again.");
  }
  const decision = answerDecision(person, asked.text, answer);
  if (asked.resolved) {
    // A retry of this very answer (its first response lost): it is recorded, and nothing more is.
    const detail = plan.detail(input.ref);
    if (detail.decisions.some((line) => line.endsWith(`: ${decision}`))) return { ...detail, answered: { position: input.position, question: asked.text, already: true }, by: person };
    throw new StapleError("conflict", "That question is already answered; nothing was recorded.");
  }
  store.journaled(() => {
    plan.addDecision(input.ref, decision, person);
    plan.resolveQuestion(input.ref, input.position, person, true, PLAN_VIEW_PHRASE);
  });
  return { ...plan.detail(input.ref), answered: { position: input.position, question: asked.text, already: false }, by: person };
}

export function registerPlanViewActions(
  server: McpServer,
  helpers: { storeFor: (ws?: string) => WorkspaceStore; wsSchema: z.ZodTypeAny; refSchema: z.ZodTypeAny; run: Run; runTracked: RunTracked },
): void {
  const { storeFor, wsSchema, refSchema, run, runTracked } = helpers;
  const annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  server.registerTool(
    "capture_idea_from_view",
    {
      description:
        "App-only: New idea in the In this thread card. Captures a raw idea under the person on this machine (config humanName; refused while unset), never the agent, and follows it in the card's conversation. key is the card's random key for the draft: the same key again answers the idea it made (captured: false). Hosts hide it from the model; an agent captures with capture_idea.",
      inputSchema: {
        title: z.string(),
        brief: z.string().optional(),
        thread: threadInputSchema.optional().describe("The conversation to follow the new idea in: exactly one of binding or collection."),
        key: z.string().describe("The card's own random key for this draft, so a retry adds nothing"),
        ws: wsSchema,
      },
      annotations: { title: "Capture idea (from a view)", ...annotations, idempotentHint: true },
      _meta: appOnly,
    },
    ({ title, brief, thread, key, ws }: { title: string; brief?: string; thread?: ThreadInput; key: string; ws?: string }) =>
      runTracked(() => captureIdeaFromView(storeFor(ws), { title, brief, thread, key }, planPerson())),
  );

  server.registerTool(
    "ask_question_from_view",
    {
      description:
        "App-only: Ask a question on an idea from the In this thread card, recorded under the person on this machine (config humanName; refused while unset), never the agent. The same question already open adds nothing (asked: false). Hosts hide it from the model; an agent asks with update_idea add_question.",
      inputSchema: { ref: refSchema, question: z.string(), ws: wsSchema },
      annotations: { title: "Ask a question (from a view)", ...annotations, idempotentHint: true },
      _meta: appOnly,
    },
    ({ ref, question, ws }: { ref: string; question: string; ws?: string }) => run(() => askQuestionFromView(storeFor(ws), { ref, question }, planPerson())),
  );

  server.registerTool(
    "answer_question_from_view",
    {
      description:
        "App-only: Answer an idea's open question from the In this thread card. One write, recorded under the person on this machine (config humanName; refused while unset), never the agent: a decision naming the person, the card, the question and the answer, and the question resolved. position (1-based) and question are the ones the card showed; a question answered, moved or reworded since is refused and nothing is written. Hosts hide it from the model; an agent answers with update_idea (add_decision, resolve_question).",
      inputSchema: {
        ref: refSchema,
        position: z.number().int().min(1),
        question: z.string().describe("The question's text as the card showed it"),
        answer: z.string(),
        ws: wsSchema,
      },
      annotations: { title: "Answer a question (from a view)", ...annotations, idempotentHint: false },
      _meta: appOnly,
    },
    ({ ref, position, question, answer, ws }: { ref: string; position: number; question: string; answer: string; ws?: string }) =>
      run(() => answerQuestionFromView(storeFor(ws), { ref, position, question, answer }, planPerson())),
  );
}
