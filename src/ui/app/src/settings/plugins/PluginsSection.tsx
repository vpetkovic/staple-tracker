import { useEffect, useState } from "react";
import { ChevronRight, Puzzle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FixCommand } from "@/integrations/FixCommand";
import { apiRequest } from "@/lib/api";
import { openSettings } from "@/lib/shell-events";
import { LoadingState } from "@/views/ViewChrome";
import { pluginTrust } from "../../../../../core/plugins/trust";
import type { PluginRow, PluginScope, PluginStatus } from "../../../../plugin-settings-types";
import { ConfirmDialog } from "../form/ConfirmDialog";
import { Details, EmptyState, Notice, PageGroup, ROW_BUTTON, Rows, StateChip } from "../page/blocks";
import { accessCommand, accessLabel, installationCommands, overallStatus } from "./model";

const link = "rounded text-label underline underline-offset-2 hover:text-foreground focus-ring";
const add = (
  <div className="space-y-1 text-label text-muted-foreground">
    <p>Replace the folder with a plugin you trust. Review it in your terminal before you turn it on.</p>
    <FixCommand command="staple plugins add ./my-plugin" />
    <a className={link} href="https://github.com/vpetkovic/staple-tracker/blob/master/docs/plugins.md" target="_blank" rel="noreferrer">Read the plugin guide</a>
  </div>
);

function Status({ state }: { state: PluginStatus }) {
  const tone = state === "on" || state === "limited access" ? "ok" : state === "off" ? "neutral" : state === "damaged" ? "danger" : "warn";
  return <StateChip tone={tone}>{state[0]!.toUpperCase() + state.slice(1)}</StateChip>;
}

function Access({ plugin, scope, turnOff }: { plugin: PluginRow; scope: PluginScope; turnOff: () => void }) {
  const { ws, state } = scope;
  const target = plugin.id + (ws ? " --ws " + ws : "");
  const enable = state === "off" || state === "changed since approval" || scope.pending.length > 0;
  const required = ws && plugin.required.length > 0;
  return (
    <section className="space-y-1.5 border-t py-2.5" aria-label={ws ?? "This computer"}>
      <div className="flex flex-wrap items-center gap-2">
        <h5 className="font-medium">{ws ?? "This computer"}</h5>
        <Status state={state} />
        {state !== "off" && <Button size="sm" variant="outline" className={ROW_BUTTON + " ml-auto"} onClick={turnOff}>Turn off</Button>}
      </div>
      {!ws && !enable && !plugin.failure && (
        <button type="button" className={link} onClick={() => openSettings({ section: "integrations" })}>Manage connections in Integrations</button>
      )}
      {state === "needs setup" && scope.variables.some(v => !v.set) && <p>Set the missing variables in the environment that runs Staple.</p>}
      {state === "damaged" && <p>Couldn’t read the saved settings or event history. Check the plugin in your terminal.</p>}
      {scope.variables.map(v => <p key={v.name}>{v.name} · {v.set ? "set" : "not set"}</p>)}
      {scope.paused.map(name => (
        <div key={name}>
          <p>{name} paused after failures. Fix the cause before retrying.</p>
          <FixCommand command={`staple plugins subscriptions retry ${plugin.id}/${name} --ws ${ws}`} />
        </div>
      ))}
      {scope.pending.length > 0 && <p>Waiting for approval to watch {scope.pending.join(", ")}.</p>}
      {ws && plugin.requests.map(({ name, reason }) => {
        const allowed = scope.access.includes(name);
        return (
          <div key={name}>
            <p title={name}>{accessLabel(name)} · {allowed ? "Allowed" : "Not allowed"}</p>
            <p className="text-muted-foreground">Why it asks: {reason}</p>
            {!enable && !plugin.failure && (
              <Details summary={allowed ? "Command to remove access" : "Command to allow access"} className="pt-1">
                <FixCommand command={accessCommand(plugin.id, ws, name, allowed)} />
              </Details>
            )}
          </div>
        );
      })}
      {enable && !plugin.failure && (
        <div>
          <p>{state === "off" ? "Turn on" : "Review access again"}{required && ` with a JSON file containing ${plugin.required.join(", ")}`}</p>
          <FixCommand command={"staple plugins enable " + target + (required ? " --config ./config.json" : "")} />
        </div>
      )}
    </section>
  );
}

function PluginDetail({ plugin, choose }: { plugin: PluginRow; choose: (scope: PluginScope) => void }) {
  return (
    <div className="px-3 pt-1 pb-3 text-label wrap-anywhere @min-[30rem]:pl-[2.125rem]">
      {plugin.problem && <Notice tone="warn" className="mb-2">{plugin.problem}</Notice>}
      <div className="space-y-1 pb-2">
        {plugin.commands.map(c => <p key={c.name}>Command · {c.title} ({c.name})</p>)}
        {plugin.subscriptions.map(s => <p key={s.name}>Watches · {s.events.join(", ")} ({s.name})</p>)}
        {plugin.services.map((service, index) => <p key={index}>Issue service · {service}</p>)}
      </div>
      {plugin.scopes.map(scope => (
        <Access key={scope.ws ?? ""} plugin={plugin} scope={scope} turnOff={() => choose(scope)} />
      ))}
      <div className="space-y-2 border-t pt-2">
        <p className="text-muted-foreground">{plugin.previous ? `You can restore version ${plugin.previous}.` : "No previous version to restore."}</p>
        {plugin.validId ? (
          <Details summary="Terminal commands" defaultOpen={!!plugin.problem}>
            <div className="space-y-2">
              {installationCommands(plugin.id, !plugin.failure, !!plugin.previous).map(([label, command]) => (
                <div key={label}>
                  <p>{label}{label === "Update" && plugin.source?.startsWith("GitHub") && " · Append --to and a new tag to change releases."}</p>
                  <FixCommand command={command} />
                </div>
              ))}
            </div>
          </Details>
        ) : <FixCommand command="staple plugins doctor" />}
      </div>
    </div>
  );
}

export function PluginsSection() {
  const [plugins, setPlugins] = useState<PluginRow[]>();
  const [expanded, setExpanded] = useState<string>();
  const [choice, setChoice] = useState<{ plugin: PluginRow; scope: PluginScope }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    setBusy(true);
    apiRequest<PluginRow[]>("/api/plugins", { signal: controller.signal })
      .then(rows => setPlugins(rows))
      .catch(() => { if (!controller.signal.aborted) setError("Couldn’t read plugins. Check this computer’s plugin folder and try again."); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [revision]);

  async function turnOff() {
    if (!choice || busy) return;
    setBusy(true);
    try {
      await apiRequest("/api/plugins/disable", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: choice.plugin.id, ws: choice.scope.ws }),
      });
      setPlugins(undefined);
      refresh();
    } catch {
      setError("Couldn’t turn off the plugin. Refresh the list and try again.");
      setBusy(false);
    } finally { setChoice(undefined); }
  }

  return (
    <div className="space-y-6">
      <PageGroup title="Installed plugins" hint={plugins?.length || undefined} action={
        <Button size="sm" variant="outline" className={ROW_BUTTON} disabled={busy} onClick={refresh}>
          <RefreshCw aria-hidden className="size-3.5" /> Refresh
        </Button>
      }>
        {error && <Notice tone="danger" className="mb-2">{error}</Notice>}
        {!plugins && !error && <LoadingState rows={3} />}
        {plugins?.length === 0 && (
          <EmptyState title="No plugins installed" icon={Puzzle} action={add}>
            Plugins can add commands, watch for task changes or connect an issue service.
          </EmptyState>
        )}
        {!!plugins?.length && (
          <Rows className="@container">
            {plugins.map(plugin => {
              const open = plugin.id === expanded;
              const status = plugin.failure ?? overallStatus(plugin.scopes.map(s => s.state));
              return (
                <li key={plugin.id}>
                  <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? undefined : plugin.id)}
                    className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-surface-active focus-ring focus-visible:-outline-offset-2">
                    <ChevronRight aria-hidden className={"size-3.5 shrink-0 text-text-tertiary" + (open ? " rotate-90" : "")} />
                    <span className="flex min-w-0 flex-1 flex-col items-start gap-1 @min-[30rem]:flex-row @min-[30rem]:items-center @min-[30rem]:gap-3">
                      <span className="min-w-0 wrap-anywhere @min-[30rem]:flex-1">
                        <span className="block text-body font-medium">{plugin.name}</span>
                        <span className="block text-label text-text-tertiary">
                          {[plugin.name !== plugin.id && plugin.id, plugin.version, plugin.source ?? "Unknown source"].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <Status state={status} />
                    </span>
                  </button>
                  {open && <PluginDetail plugin={plugin} choose={scope => setChoice({ plugin, scope })} />}
                </li>
              );
            })}
          </Rows>
        )}
      </PageGroup>
      {!!plugins?.length && <PageGroup title="Add a plugin">{add}</PageGroup>}
      <p className="max-w-readable text-label text-pretty text-text-tertiary">{pluginTrust}</p>
      {choice && (
        <ConfirmDialog open title={`Turn off ${choice.plugin.name} ${choice.scope.ws ? "in " + choice.scope.ws : "on this computer"}?`}
          description={choice.scope.ws
            ? "It stops running commands and watching events in this workspace. To turn it on again, approve its access in your terminal and enter its settings again."
            : "Searching and refreshing its issues stops in every workspace on this computer. Linked issues stay readable, and its connections are kept."}
          confirmLabel="Turn off" busy={busy} onConfirm={() => void turnOff()} onCancel={() => setChoice(undefined)} />
      )}
    </div>
  );
}
