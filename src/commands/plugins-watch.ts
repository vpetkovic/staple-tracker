import { pluginIdSchema } from "../core/plugins/ids.js";
import { changeSubscription, subscriptionStatus, watchPlugins, type WatchNotice } from "../core/plugins/watch.js";
import { readWithRetry } from "../core/poll.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";

const duplicate = "An event may be delivered twice.";
const usage = "Use staple plugins watch --ws <slug> [--plugin <id>] or staple plugins subscriptions --ws <slug>.";
function approval(subscription: string, events: string[], command: string) {
  return "Not approved for " + subscription + ": " + events.join(", ") + ". Review with " + command + ".";
}

function describe(ws: string, notice: WatchNotice) {
  const { type, subscription, seq, event, identifier, failures } = notice;
  const item = [subscription, event, identifier, "at", seq].filter(part => part !== undefined).join(" ");
  switch (type) {
    case "held": return subscription + " is held by PID " + notice.pid + " on " + notice.host + ". Waiting for it to finish.";
    case "unapproved": return approval(subscription!, notice.unapproved!, notice.command!);
    case "started": return "Watching " + ws + ". Press Ctrl-C to stop.";
    case "stopped": return "Stopped watching " + ws + ".";
    case "active": return "Active " + item + ".";
    case "inactive": return "Inactive " + subscription + ".";
    case "replay": return "Replaying " + subscription + " from " + seq + ". " + duplicate;
    case "delivered": return "Delivered " + item + ".";
    case "failed": return "Failed " + item + " (attempt " + failures + "). Retry at " + new Date(notice.nextAttempt!).toISOString() + ".";
    case "paused": return "Paused " + item + " after " + failures + " failures. Run staple plugins subscriptions retry " +
      subscription + " --ws " + ws + " or staple plugins subscriptions skip " + subscription + " --ws " + ws + ".";
  }
}

export async function runPluginWatch(positionals: string[], values: {
  db?: string; ws?: string; json?: boolean; plugin?: string; subscription?: string; "replay-from"?: string;
}) {
  const [action, verb, target] = positionals;
  const { db, ws, json, plugin, subscription, "replay-from": replay, ...unexpected } = values;
  if (!ws || Object.keys(unexpected).length || (plugin !== undefined && !pluginIdSchema.safeParse(plugin).success) ||
    (subscription !== undefined && (!subscription || plugin)) || (action === "watch" && positionals.length !== 1) ||
    (action === "subscriptions" && (plugin || subscription || replay !== undefined)))
    throw new StapleError("validation", usage);
  if (replay !== undefined && (!subscription || !/^\d+$/.test(replay) || !Number.isSafeInteger(Number(replay))))
    throw new StapleError("validation", "Use --subscription <plugin-id>/<name> --replay-from <sequence>.");
  const { store } = readWithRetry(() => resolveWorkspace({ db, ws }), 500);
  const controller = new AbortController();
  const stop = () => controller.abort();
  try {
    if (store.slug !== ws && store.prefix !== ws.toUpperCase())
      throw new StapleError("validation", "The workspace does not match --ws. Check the workspace slug.");
    if (action === "subscriptions") {
      if (positionals.length === 1) {
        const rows = subscriptionStatus(store);
        console.log(json ? JSON.stringify(rows) : rows.map(row =>
          row.subscription + "  " + row.state + "  position " + row.position + (row.after ? " after " + row.after : "") +
          "  lag " + row.lag + "  failures " + row.failures + (row.reason ? "  " + row.reason : "") +
          (row.lock ? "  " + (row.lock.stale ? "stale lock from PID " : "held by PID ") + row.lock.pid + " on " + row.lock.host : "") +
          (row.command ? "  " + approval(row.subscription, row.unapproved, row.command) : "")).join("\n") || "No subscriptions.");
        return;
      }
      if (!target || positionals.length !== 3 || (verb !== "retry" && verb !== "skip" && verb !== "reset"))
        throw new StapleError("validation", "Use staple plugins subscriptions retry|skip|reset <plugin-id>/<name> --ws <slug>.");
      const position = changeSubscription(store, target, verb);
      const message = (verb === "retry" ? "Retry scheduled for " : verb === "skip" ? "Skipped one event for " : "Reset ") +
        target + " at " + position + "." + (verb === "reset" ? " " + duplicate : "");
      console.log(json ? JSON.stringify({ action: verb, subscription: target, position, message }) : message);
      return;
    }
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    await watchPlugins(store, { plugin, subscription, replayFrom: replay === undefined ? undefined : Number(replay),
      signal: controller.signal, outputBlocked: () => process.stdout.writableNeedDrain, report(notice) {
        const message = describe(store.slug, notice);
        console.log(json ? JSON.stringify({ ...notice, message }) : message);
      } });
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    store.db.close();
  }
}
