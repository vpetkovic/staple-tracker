import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import type { IncomingView } from "../../../../incoming";
import { integrationRead, integrationWrite } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InlineError } from "../form/primitives";
import { ListFrame, ProviderTile, SectionHeading } from "./ConnectionsSection";
import type { WorkspaceMapping } from "./integrations-model";

type Source = IncomingView["sources"][number];
const positions = { first: "First", checks: "After failing checks", last: "Last" };
const modes = { off: "Off", show: "Show in Inbox", auto: "Auto-create matching tasks" };
const routes = { single: "One receiving workspace", independent: "Handle separately", everywhere: "Clear everywhere on link" };
const hint = "text-label leading-relaxed text-text-tertiary";
const field = "flex min-w-0 flex-col gap-1.5 text-label font-medium";
const control = "focus-ring h-9 w-full min-w-0 rounded-md border bg-background px-2 text-body font-normal pointer-coarse:h-11";

export function IncomingSection({ mapping }: { mapping: WorkspaceMapping[] | null }) {
  const targets = mapping?.flatMap(row => row.targets) ?? [];
  const pluginsOnly = targets.length > 0 && targets.every(t => t.providerId.includes("/"));
  const [view, setView] = useState<IncomingView>();
  const [expanded, setExpanded] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let active = true;
    integrationRead<IncomingView>({ action: "incoming" }).then(data => {
      if (active) setView(data);
    }).catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [mapping]);

  async function save(command: Record<string, unknown>, ws?: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await integrationWrite<IncomingView>(command, ws);
      setView(updated);
      setNotice(command.action === "incomingRefresh" ? "Refresh complete" : "Saved");
      if (ws) setExpanded("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return <section aria-labelledby="incoming-title" data-incoming="" className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <SectionHeading id="incoming-title" title="Incoming issues" tag="Inbox" />
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void save({ action: "incomingRefresh" })}>
        <RefreshCw className={busy ? "animate-spin" : ""} />Refresh now
      </Button>
    </div>
    <p className={hint}>Check mapped sources on launch and while Staple is open. Turning a source off keeps search and linking available.</p>
    {view && <>
      <div className="grid gap-3 @sm:grid-cols-2">
        <label className={field}>Position in Inbox
          <select className={control} value={view.position} disabled={busy} onChange={e => void save({ action: "incomingPreferences", preferences: { minutes: view.minutes, position: e.target.value } })}>
            {Object.entries(positions).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select>
        </label>
        <label className={field}>Refresh on this computer
          <select className={control} value={view.minutes} disabled={busy} onChange={e => void save({ action: "incomingPreferences", preferences: { position: view.position, minutes: Number(e.target.value) } })}>
            {[5,10,15,30,60].map(n => <option key={n} value={n}>Every {n} minutes</option>)}
          </select>
        </label>
      </div>
      {view.sources.length ? <ListFrame aria-label="Incoming sources">{view.sources.map(source => {
        const { slug, target, policy, access, status } = source;
        const id = slug + "/" + target.key;
        const open = expanded === id;
        const state = !access.current ? "Check workspace access" : !policy ? "Choose a reader" :
          policy.mode === "off" ? "Off" : !policy.receives ? source.destination ? "Sent to " + source.destination : "Choose a destination" : modes[policy.mode];
        const stale = status && Date.now() - Date.parse(status.at) > view.minutes * 120000;
        const detail = status?.state === "access" ? "Reader needs access" : status?.state === "rate-limited" ? "Rate limited" :
          status?.state === "unavailable" ? "Refresh failed" : stale ? "Reader overdue" : status?.state === "catching-up" ? "Catching up" : "";
        const Arrow = open ? ChevronDown : ChevronRight;
        return <li key={id}>
          <button className="focus-ring-inset flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-surface-hover" aria-expanded={open} onClick={() => { setExpanded(open ? "" : id); setError(""); setNotice(""); }}>
            <ProviderTile providerId={target.providerId} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium">{target.name ?? target.key}</span>
              <span className={hint}>{slug} · {state}{detail && " · " + detail}</span>
            </span>
            <Arrow className="size-4 shrink-0 text-text-tertiary" />
          </button>
          {open && <SourceEditor source={source} busy={busy} save={save} cancel={() => setExpanded("")} />}
          {open && error && <div className="px-3 pb-3"><InlineError>{error}</InlineError></div>}
        </li>;
      })}</ListFrame> : <p className={hint}>{pluginsOnly
        ? "Incoming issues come from built-in providers. Plugin sources are for search and links."
        : "Map a source below to start receiving issues."}</p>}
      {view.activity.length > 0 && <details className="text-body" data-incoming-activity="">
        <summary className="cursor-pointer py-2 font-medium">Recent activity</summary>
        <ListFrame>{view.activity.map(entry => <li key={entry.slug + entry.id + entry.at + entry.reason} className="flex flex-wrap items-center gap-2 p-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{entry.key} · {entry.slug}</p>
            <p className={hint}>{entry.reason} {entry.task} · {new Date(entry.at).toLocaleString()}</p>
          </div>
          {entry.ignored && <Button size="sm" variant="outline" disabled={busy} onClick={() => void save({ action: "incomingUndo", revision: entry.revision, id: entry.id }, entry.slug)}>Undo</Button>}
        </li>)}</ListFrame>
      </details>}
    </>}
    {error && !expanded && <InlineError>{error}</InlineError>}
    {notice && <p className={hint} role="status">{notice}</p>}
  </section>;
}

function SourceEditor({ source, busy, save, cancel }: {
  source: Source; busy: boolean; save: (command: Record<string, unknown>, ws: string) => Promise<void>; cancel: () => void;
}) {
  const { policy, access, destinations, target, slug, status } = source;
  const [mode, setMode] = useState(policy?.mode ?? "show");
  const [route, setRoute] = useState(policy?.route ?? "single");
  const [destination, setDestination] = useState(source.destination ?? (destinations.length === 1 ? slug : ""));
  const [reader, setReader] = useState(policy?.reader ?? access.current ?? "");
  const [numbers, setNumbers] = useState("");
  const [label, setLabel] = useState(policy?.label ?? "");
  const selected = numbers.trim() ? numbers.trim().split(/[,\s]+/).map(n => n.replace(/^#/, "")) : undefined;
  const automatic = mode === "auto";
  const [sample, setSample] = useState<{ label: string; text: string }>();
  async function previewRule() {
    try {
      const { create, remain } = await integrationRead<{ create: number; remain: number }>({ action: "incomingRulePreview", label, key: target.key }, slug);
      setSample({ label, text: `${create} ${create === 1 ? "task" : "tasks"} would be created · ${remain} would stay in Inbox` });
    } catch (e) { setSample({ label, text: e instanceof Error ? e.message : String(e) }); }
  }
  const onSave = () => save({ action: "incomingSource", key: target.key, settings: {
    reader, mode, route, destination: route === "independent" ? undefined : destination || undefined,
    selected: route === "single" && destination !== slug ? undefined : selected, label: automatic ? label.trim() : undefined,
  } }, slug);
  return <div className="space-y-3 px-3 pt-1 pb-4 @sm:pl-13">
    <p className={hint}>{status ? "Last check " + new Date(status.at).toLocaleString() : "Waiting for the first check"}</p>
    {!access.owner ? <p className={hint}>Only a workspace owner can change this source.</p> : <>
      {access.shared && <>
        <label className={field}>Discovery machine
          <select value={reader} className={control} onChange={e => setReader(e.target.value)}>
            {access.devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <p className={hint}>All workspace members will see titles, links and status, including private issues. Credentials and descriptions stay on the reader.</p>
      </>}
      <label className={field}>When a new issue arrives
        <select value={mode} className={control} onChange={e => setMode(e.target.value as typeof mode)}>
          {Object.entries(modes).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
        </select>
      </label>
      {mode !== "off" && destinations.length > 1 && <>
        <label className={field}>When workspaces share this source
          <select value={route} className={control} onChange={e => setRoute(e.target.value as typeof route)}>
            {Object.entries(routes).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select>
        </label>
        {(route === "single" || route === "everywhere" && automatic) &&
          <label className={field}>{route === "single" ? "Receiving workspace" : "Automatic destination"}
            <select className={control} value={destination} onChange={e => setDestination(e.target.value)}>
              <option value="">Choose a workspace</option>
              {destinations.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>}
      </>}
      {automatic && <>
        <label className={field}>Issue has this label or tag<Input value={label} maxLength={128} onChange={e => setLabel(e.target.value)} placeholder="triaged" /></label>
        <div className="space-y-2 rounded-lg bg-surface-sunken p-3">
          <Button size="sm" variant="outline" disabled={!label.trim()} onClick={() => void previewRule()}>Preview rule</Button>
          {sample?.label === label && <p role="status" className="text-body font-medium">{sample.text}</p>}
          <p className={hint}>Sampled from pending issues on this computer. Only future issues can create tasks.</p>
        </div>
        <p className={hint}>Matches copy the title and description to {slug}’s shared backlog. No assignment or pickup. Everything else stays in Inbox.</p>
      </>}
      {mode !== "off" && (route !== "single" || destination === slug) && target.providerId === "github" && !policy?.selected && <details className="text-label">
        <summary className="cursor-pointer py-1">Include specific existing issues once</summary>
        <label className={field}>Up to four issue numbers<Input placeholder="Separate with commas" value={numbers} onChange={e => setNumbers(e.target.value)} /></label>
        <p className={hint}>For manual review only. Closed, ignored or linked issues stay hidden.</p>
      </details>}
      {policy?.selected && <p className={hint}>Selected once for manual review · {policy.selected.map(n => "#" + n).join(", ")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={cancel}>Cancel</Button>
        <Button size="sm" disabled={busy || automatic && !label.trim()} onClick={() => void onSave()}>{access.shared && !policy ? "Share summaries" : "Save source"}</Button>
      </div>
    </>}
  </div>;
}
