import { createHash } from "node:crypto";
import { isPlanKind } from "../plan.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError, type Issue } from "../types.js";
import type { Capability } from "./compatibility.js";
import { invocationGuard, type Authority } from "./grants.js";
import { pluginDocumentKey, pluginIdSchema } from "./ids.js";
import { PLUGIN_LIMITS, pluginTitle } from "./limits.js";
import { requestSchemas, resultSchemas, type RpcParams, type RpcResult } from "./protocol.js";
import type { HostHandlers } from "./rpc.js";
import { putPluginState, readPluginState } from "./state.js";
import { workspaceKey } from "./workspace-key.js";

export interface HostContext extends Authority {
  id: string;
  store: WorkspaceStore;
  home?: string;
  secrets?: readonly string[];
}

export function createHostHandlers(context: HostContext): Required<HostHandlers> {
  const { id, store, home, invocation } = context;
  if (!pluginIdSchema.safeParse(id).success) throw new StapleError("validation", "Choose a valid plugin id.");
  const actor = "plugin:" + id;
  const guard = invocationGuard(context);
  let commentIndex = 0;

  // Keep verbatim credentials out of local state and the synced write journal,
  // including JSON keys and strings containing quotes or newlines.
  function checkWrite(value: unknown): void {
    if (!context.secrets?.length) return;
    if (typeof value === "string" && context.secrets.some(secret => value.includes(secret)))
      throw new StapleError("forbidden", "Remove credentials before writing plugin data.");
    if (value && typeof value === "object") {
      for (const [key, field] of Object.entries(value)) {
        checkWrite(key);
        checkWrite(field);
      }
    }
  }

  function method<M extends Capability>(name: M,
    run: (params: RpcParams<M>, signal: AbortSignal) => RpcResult<M> | Promise<RpcResult<M>>) {
    return async (input: RpcParams<M>, signal: AbortSignal): Promise<RpcResult<M>> => {
      const parsed = requestSchemas[name].safeParse(input);
      if (!parsed.success) throw new StapleError("validation", "Check parameters for " + name + ".");
      guard(name, parsed.data.invocationId, signal);
      const result = await run(parsed.data as RpcParams<M>, signal);
      if (!resultSchemas[name].safeParse(result).success)
        throw new StapleError("payload_too_large", "The requested record exceeds plugin limits.");
      return result;
    };
  }
  function ordinary(ref: string, document = false) {
    const issue = store.getIssue(ref);
    if (isPlanKind(issue.kind) || store.isHorizon(issue.id) || issue.voided || (document && issue.ideaNumber))
      throw new StapleError("forbidden", "Choose an ordinary ticket outside the plan.");
    return issue;
  }
  function summary({ id, identifier, kind, title, status }: Issue) {
    const category = store.categoryOf(status);
    if (!category) throw new StapleError("validation", "Check the ticket status.");
    return { id, identifier, kind, title: pluginTitle(title), status, category };
  }

  const handlers: Required<HostHandlers> = {
    "task.read": method("task.read", ({ ref }) => {
      const issue = ordinary(ref);
      return { ...summary(issue), description: issue.description };
    }),
    "task.list": method("task.list", ({ limit = PLUGIN_LIMITS.page, cursor = "0", categories }) => {
      if (!/^(0|[1-9]\d{0,8})$/.test(cursor)) throw new StapleError("cursor_invalid", "Start again at the first page.");
      const offset = Number(cursor);
      // Status names belong to the workspace. A plugin asks by category, which every workspace shares.
      const status = categories && store.getStatuses().filter(s => categories.includes(s.category)).map(s => s.id);
      if (status && !status.length) return { items: [], nextCursor: null };
      const { items, hasMore } = store.listIssuesPage({ excludeHorizons: true, status }, { limit, offset });
      return { items: items.map(summary), nextCursor: hasMore ? String(offset + items.length) : null };
    }),
    "document.read": method("document.read", ({ ref, key }) => {
      const doc = store.getDocument(ordinary(ref, true).id, key);
      return { key: doc.key, revision: doc.revision, body: doc.body };
    }),
    "comment.add": method("comment.add", ({ ref, body, idempotencyKey }) => store.journaled(() => {
      checkWrite(body);
      const target = ordinary(ref);
      const source = idempotencyKey !== undefined ? ["explicit", idempotencyKey]
        : invocation.type === "event" ? ["event", invocation.subscription, invocation.deliveryKey, commentIndex++] : null;
      const key = source && actor + ":" + createHash("sha256").update(JSON.stringify(source)).digest("hex");
      const { comment } = store.addCommentResult(target.id, body, actor, "system", { idempotencyKey: key });
      return { commentId: comment.id };
    })),
    "document.put": method("document.put", ({ ref, name, body, baseRevision }) => store.journaled(() => {
      checkWrite(body);
      checkWrite(name);
      if (invocation.type === "command") checkWrite(invocation.caller);
      const target = ordinary(ref, true);
      if (name.startsWith("plugin.") || actor.length + name.length + 1 > PLUGIN_LIMITS.documentKey)
        throw new StapleError("validation", "Supply a short document suffix without the plugin namespace.");
      const key = pluginDocumentKey(id, name);
      if (store.listDocuments(target.id).some(doc => doc.key === key && doc.instructions))
        throw new StapleError("forbidden", "Plugins cannot replace instructions. Choose another document.");
      const { revision } = store.putDocument(target.id, key, body, {
        baseRevision, author: actor, instructions: false,
        changeSummary: invocation.type === "command" && invocation.caller ? "Requested by " + invocation.caller : null,
      });
      return { revision };
    })),
    "state.get": method("state.get", () => readPluginState(id, workspaceKey(store, home), home)),
    "state.put": method("state.put", ({ baseRevision, value }, signal) => {
      checkWrite(value);
      return putPluginState(id, workspaceKey(store, home), baseRevision, value, home, () => !signal.aborted && context.isActive());
    }),
  };
  return Object.freeze(Object.setPrototypeOf(handlers, null));
}
