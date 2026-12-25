/**
 * `flow_read` and `flow_write`: the flows of a workspace over MCP, through the service the CLI and
 * the web UI call (`core/flow-actions.ts`). No call here carries a person's decision, so the
 * actions that need one are always refused, and say what a person runs instead.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { FLOW_READ_ACTIONS, FLOW_WRITE_ACTIONS, flowCommandSchema, readFlows, writeFlows } from "./core/flow-actions.js";
import type { WorkspaceStore } from "./core/store.js";

interface Tools {
  storeFor(ws?: string): WorkspaceStore;
  requireActor(actor?: string): string;
  run(fn: () => unknown): CallToolResult;
  wsSchema: z.ZodTypeAny;
  actorSchema: z.ZodTypeAny;
}

export function registerFlowTools(server: McpServer, { storeFor, requireActor, run, wsSchema, actorSchema }: Tools): void {
  const { flow, ref, all, version, from, to, stored, baseRevision, baseVersion, proposal, note, name, scope, replace, moves, tickets, since } = flowCommandSchema.shape;

  server.registerTool("flow_read", {
    description:
      "Read the flows of a workspace: the process agents follow on a ticket. list: every flow with where it applies, its published version, its draft and its waiting proposals. show: one flow with its stored form, its draft and proposals and what keeps each from being published. resolve: the flow a ticket follows, where it comes from, the flows a nearer one hides and, once it is claimed, its stage, round and history. versions and version: what was published, by whom and why. compare: two texts of a flow, for a line diff. moves: the active tickets publishing the draft or a proposal could move to it, each with the stage it would keep. test: what the draft would have done with finished tickets, from what was recorded of them: which would take a different route, which a gate would have refused, which cannot be told and why, and which go the same way. It writes nothing. Only a published version is ever followed.",
    inputSchema: { action: z.enum(FLOW_READ_ACTIONS), flow, ref, all, version, from, to, proposal, scope, tickets, since, ws: wsSchema },
    annotations: { title: "Read flows", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  }, ({ ws, ...command }) => run(() => readFlows(storeFor(ws as string | undefined), command)));

  server.registerTool("flow_write", {
    description:
      "Change a flow without changing what anyone follows. propose: suggest a version, with a note saying why; it waits for a person beside any draft. duplicate: copy a flow, Staple's own (staple-default) included, into a new draft. draft and discard: save or drop a draft nobody else holds, from the baseRevision you read; a stale one is refused with revision_conflict. publish, restore, adopt, dismiss, scope, remove and move are a person's and are always refused here: tell the person, who does it with staple flow <action> --person.",
    inputSchema: { action: z.enum(FLOW_WRITE_ACTIONS), flow, version, stored, baseRevision, baseVersion, proposal, note, name, scope, replace, moves, actor: actorSchema, ws: wsSchema },
    annotations: { title: "Change flows", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, ({ ws, actor, acknowledgeRenumber: _, ...command }: Record<string, unknown>) =>
    run(() => writeFlows(storeFor(ws as string | undefined), command, { actor: requireActor(actor as string | undefined) })));
}
