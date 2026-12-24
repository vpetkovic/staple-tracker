/**
 * SETTINGS → THIS COMPUTER → UPDATES: the version here, how it stays current, the agent skills it
 * manages, the versions it can go back to, and what happened before.
 *
 * Everything on it is read from local files. Only two presses ask the registry, once each: "Check now",
 * and choosing another channel while daily checks are on. Each setting applies when it is changed.
 */
import { RefreshCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { BUTTON, CopyBlock, Segmented, SkillDiffDialog, TEXT_BUTTON, WindowFields, type TimeWindow } from "@/components/update/parts";
import { applyRollback, previewRollback, pruneVersions, saveUpdateConfig, scanSkills } from "@/lib/api";
import { count } from "@/lib/plain-language";
import { describeRefusal } from "@/lib/refusal";
import { openSettings, openUpdate } from "@/lib/shell-events";
import { andReload, answerConsent, checkNow, switchChannel, useUpdateState, type UpdateView } from "@/lib/update";
import {
  CHANNEL_NAME, HARNESS_NAME, HISTORY_CHIP, MODE_TEXT, SKILL_CHIP, autoInstallLine, blockerText, historyLine, homePath, registryHost, releaseDate, sizeText, versionText,
} from "@/lib/update-text";
import type { RollbackPlan, SkillLocation, UpdateConfig, UpdateConfigPatch, UpdateMode, UpdateStatus, UpdateTicket } from "@/lib/update-types";
import { cn } from "@/lib/utils";
import { Details, FieldRow, Notice, PageGroup, Row, Rows, StateChip, Switch } from "./page/blocks";
import { bandState, dayText, keptVersions, lastCheckText, stampText } from "./updates-settings";

/** One setting's write under way, or why it was refused. */
export interface ConfigWrite {
  busy: string | null;
  problem: { field: string; message: string } | null;
  save: (field: string, write: () => Promise<unknown>) => void;
}

function useConfigWrite(): ConfigWrite {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<ConfigWrite["problem"]>(null);
  const save = useCallback((field: string, write: () => Promise<unknown>) => {
    setBusy(field);
    setProblem(null);
    write()
      .catch((error: unknown) => setProblem({ field, message: describeRefusal(error).message }))
      .finally(() => setBusy(null));
  }, []);
  return { busy, problem, save };
}

const savePatch = (patch: UpdateConfigPatch) => andReload(saveUpdateConfig(patch));

// ---------------------------------------------------------------- the band

function BandCell({ label, figure, children, className }: { label: ReactNode; figure: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5 px-4 py-3", className)}>
      <dt className="text-label text-text-tertiary">{label}</dt>
      <dd className="m-0 flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-title font-semibold tabular-nums">{figure}</span>
        {children}
      </dd>
    </div>
  );
}

const CAPTION = "text-label text-text-tertiary tabular-nums wrap-anywhere";

/** Installed, latest, last check: the page's figures. */
export function StatusBand({ view, now = new Date(), onCheck }: { view: UpdateView; now?: Date; onCheck: () => void }) {
  const status = view.status!;
  const { running, latest, config } = status;
  const band = bandState(view);
  const last = lastCheckText(status.lastCheckedAt, now);
  const newest = status.releases.find((release) => release.version === latest?.version);
  return (
    <div className="@container" data-updates-band={view.state ?? status.state}>
      <dl className="m-0 grid divide-y rounded-lg border bg-surface-raised @min-[40rem]:grid-cols-3 @min-[40rem]:divide-x @min-[40rem]:divide-y-0">
        <BandCell label="Installed" figure={versionText(running.version)}>
          <span className={CAPTION}>
            {CHANNEL_NAME[running.channel]}
            {running.commit ? <> · commit <span className="font-mono">{running.commit.slice(0, 7)}</span></> : null}
          </span>
          <span className={CAPTION}>{status.installMode === "managed" ? "Managed install" : status.installMode === "npx" ? "Run with npx" : "Run from source"} · Node {status.nodeVersion}</span>
        </BandCell>
        <BandCell
          label={`Latest on ${CHANNEL_NAME[config.channel]}`}
          figure={
            <>
              {latest ? versionText(latest.version) : "Unknown"}
              <StateChip tone={band.tone} className="font-normal">{band.chip}</StateChip>
            </>
          }
        >
          {newest ? <span className={CAPTION}>Released {releaseDate(newest.date)}</span> : null}
          {status.releases.length > 0 ? <span className={CAPTION}>{count(status.releases.length, "release")} since yours</span> : null}
          {band.reason ? <span className="text-label text-text-secondary wrap-anywhere" data-updates-reason="">{band.reason}</span> : null}
          <span className="mt-auto flex flex-wrap gap-2 pt-2">
            <Button variant="outline" className={BUTTON} data-updates-whats-new="" onClick={() => openUpdate("whats-new")}>What&apos;s new</Button>
            {band.action ? <Button className={BUTTON} data-updates-act="" onClick={() => openUpdate(band.action!.step)}>{band.action.label}</Button> : null}
          </span>
        </BandCell>
        <BandCell label="Last check" figure={last.figure}>
          <span className={CAPTION}>{[last.day, config.check ? "once a day" : "only when you ask"].filter(Boolean).join(" · ")}</span>
          <span className={cn(CAPTION, "font-mono")}>{registryHost(config.registry)}</span>
          {view.checkProblem ? <span role="alert" className="text-label text-destructive wrap-anywhere">{view.checkProblem}</span> : null}
          <span className="mt-auto pt-2">
            <Button variant="outline" className={BUTTON} aria-disabled={view.checking || undefined} data-updates-check="" onClick={onCheck}>
              <RefreshCw aria-hidden className={cn(view.checking && "motion-safe:animate-spin")} />
              {view.checking ? "Checking…" : view.state === "check_failed" ? "Retry" : "Check now"}
            </Button>
          </span>
        </BandCell>
      </dl>
    </div>
  );
}

// ---------------------------------------------------------------- the settings

function ModeChoices({ config, busy, onChange }: { config: UpdateConfig; busy: boolean; onChange: (mode: UpdateMode) => void }) {
  const active = autoInstallLine(config);
  return (
    <div role="radiogroup" aria-label="When an update is found" aria-busy={busy || undefined} className="flex w-full flex-col gap-1">
      {(Object.keys(MODE_TEXT) as UpdateMode[]).map((mode) => (
        <label key={mode} className="relative flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-surface-hover has-[:checked]:bg-surface-selected pointer-coarse:min-h-11">
          <input
            type="radio"
            name="update-mode"
            value={mode}
            checked={mode === config.mode}
            // Not `disabled` while it is saved: that would drop the focus the choice was made with.
            onChange={() => !busy && onChange(mode)}
            className="mt-[3px] size-3.5 shrink-0 accent-[var(--primary)] focus-ring"
          />
          <span className="min-w-0">
            <span className="block text-body font-medium">{MODE_TEXT[mode].label}</span>
            <span className="block text-label text-text-secondary">{MODE_TEXT[mode].what}</span>
            {mode === "auto_idle" && active ? (
              <span data-auto-install={config.check ? "on" : "off"} className="mt-1 flex items-baseline gap-1.5 text-label font-medium tabular-nums">
                <span aria-hidden className={cn("size-1.5 shrink-0 -translate-y-px rounded-full forced-color-adjust-none", config.check ? "bg-[var(--plain-ok-fg)]" : "bg-[var(--plain-tight-fg)]")} />
                {active}
              </span>
            ) : null}
          </span>
        </label>
      ))}
    </div>
  );
}

const NO_WINDOW: TimeWindow = { start: "", end: "" };

function IdleWindow({ config, write }: { config: UpdateConfig; write: ConfigWrite }) {
  const saved = config.idleWindow ?? NO_WINDOW;
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(config.idleWindow ?? NO_WINDOW), [config.idleWindow?.start, config.idleWindow?.end]); // eslint-disable-line react-hooks/exhaustive-deps
  const keep = (next: TimeWindow) => {
    if (!next.start || !next.end || (next.start === saved.start && next.end === saved.end)) return;
    write.save("idleWindow", () => savePatch({ idleWindow: next }));
  };
  const half = !!draft.start !== !!draft.end;
  const used = config.mode === "auto_idle";
  return (
    <FieldRow
      data-idle-window={used ? "used" : "unused"}
      label={<span className={cn(!used && "text-text-tertiary")}>Idle window</span>}
      description={
        used
          ? "Install when idle keeps to these hours. Leave them empty for any time of day."
          : `Only for Install when idle, which is not chosen above.${config.followHub ? " Updates your policy starts wait for it too." : ""}`
      }
      control={<WindowFields label="Idle window" value={draft} onChange={setDraft} onDone={keep} disabled={write.busy === "idleWindow"} />}
      note={
        half ? "Set both times." : config.idleWindow ? (
          <button type="button" className={TEXT_BUTTON} data-window-clear="" onClick={() => write.save("idleWindow", () => savePatch({ idleWindow: null }))}>Any time instead</button>
        ) : "Any time of day."
      }
      error={write.problem?.field === "idleWindow" ? write.problem.message : undefined}
    />
  );
}

export function UpdateControls({ status, write }: { status: UpdateStatus; write: ConfigWrite }) {
  const { config } = status;
  const problem = (field: string) => (write.problem?.field === field ? write.problem.message : undefined);
  return (
    <>
      <PageGroup title="Checking">
        <Rows>
          <FieldRow
            label="Check for updates"
            htmlFor="updates-check"
            description={<>Once a day, Staple asks <span className="font-mono">{registryHost(config.registry)}</span> for the newest version number. It sends no identifiers and nothing about your work.</>}
            control={<Switch id="updates-check" checked={config.check} busy={write.busy === "check"} onCheckedChange={(check) => write.save("check", () => answerConsent(check))} />}
            note={config.check && config.checkConsentedAt ? `On since ${dayText(config.checkConsentedAt)}.` : undefined}
            error={problem("check")}
          />
          <FieldRow
            label="Channel"
            description={`Stable gets finished releases. Nightly gets them every day and can be rough.${config.check ? " Switching checks the new channel once." : ""}`}
            control={
              <Segmented
                label="Channel"
                hook="channel"
                value={config.channel}
                disabled={write.busy === "channel"}
                options={[{ value: "stable", label: "Stable" }, { value: "nightly", label: "Nightly" }]}
                onChange={(channel) => write.save("channel", () => switchChannel(channel, config.check))}
              />
            }
            note={config.check || status.latest ? undefined : `Choose Check now to look for a ${CHANNEL_NAME[config.channel]} release.`}
            error={problem("channel")}
          />
        </Rows>
      </PageGroup>
      <PageGroup title="Installing">
        <Rows>
          <FieldRow
            stacked
            label="When an update is found"
            control={<ModeChoices config={config} busy={write.busy === "mode"} onChange={(mode) => write.save("mode", () => savePatch({ mode }))} />}
            error={problem("mode")}
          />
          <IdleWindow config={config} write={write} />
          <FieldRow
            label="Follow my update policy"
            htmlFor="updates-follow"
            description="Let the policy on Your computers decide when this computer updates. It then shares its version with your other computers."
            control={<Switch id="updates-follow" checked={config.followHub} busy={write.busy === "follow"} onCheckedChange={(followHub) => write.save("follow", () => savePatch({ followHub }))} />}
            note={<button type="button" className={TEXT_BUTTON} data-open-computers="" onClick={() => openSettings({ section: "computers" })}>Open Your computers</button>}
            error={problem("follow")}
          />
        </Rows>
      </PageGroup>
    </>
  );
}

// ---------------------------------------------------------------- skills

/** What Staple does with one skill, now that nothing is being installed. */
function skillLine(skill: SkillLocation): string {
  switch (skill.classification) {
    case "managed":
      return `${versionText(skill.version ?? "")}, updates with Staple.`;
    case "modified":
      return `${skill.version ? versionText(skill.version) : "Staple's skill"}, changed by you. Updates leave it alone unless you choose otherwise.`;
    case "adoptable":
      return "An unchanged copy of Staple's skill. The next update takes it over.";
    case "foreign":
      return "A link, or a file Staple did not install. Staple never writes to it.";
    case "conflict":
      return `Blocked: ${skill.reason}.`;
  }
}

export function SkillsGroup({ status, scanning, onScan, onDiff }: { status: UpdateStatus; scanning: boolean; onScan: () => void; onDiff: (skill: SkillLocation) => void }) {
  const { skills, repoLocal } = status.skills;
  return (
    <PageGroup
      title="Agent skills"
      hint={`${skills.length} found`}
      action={<Button variant="ghost" className={BUTTON} disabled={scanning} data-skills-scan="" onClick={onScan}>{scanning ? "Scanning…" : "Scan again"}</Button>}
    >
      <Rows data-updates-skills="">
        {skills.length === 0 ? <Row title="No Staple skill found" secondary={<>Run <code className="font-mono">staple skill install</code> to give your agents one.</>} /> : null}
        {skills.map((skill) => {
          const chip = SKILL_CHIP[skill.classification];
          return (
            <Row
              key={skill.path}
              data-skill={skill.classification}
              title={HARNESS_NAME[skill.harness]}
              trailing={<StateChip tone={chip.tone}>{chip.label}</StateChip>}
              secondary={<span className="font-mono wrap-anywhere">{homePath(skill.path)}</span>}
              below={
                <p className="m-0 text-label text-text-secondary">
                  {skillLine(skill)}{" "}
                  {skill.classification === "modified" ? <button type="button" className={TEXT_BUTTON} data-skill-diff-open="" onClick={() => onDiff(skill)}>View diff</button> : null}
                </p>
              }
            />
          );
        })}
      </Rows>
      {repoLocal.length > 0 ? (
        <Details summary={`${count(repoLocal.length, "skill")} in repositories`} className="mt-2">
          <p className="mt-0 mb-2 text-label text-text-tertiary">Committed with their repository. Staple lists them and never writes to them.</p>
          <Rows data-updates-repo-skills="">
            {repoLocal.map((skill) => (
              <Row key={skill.path} title={skill.workspace} aside={HARNESS_NAME[skill.harness]} secondary={<span className="font-mono wrap-anywhere">{homePath(skill.path)}</span>} trailing={<StateChip>{skill.current ? "Current" : "Different"}</StateChip>} />
            ))}
          </Rows>
        </Details>
      ) : null}
    </PageGroup>
  );
}

// ---------------------------------------------------------------- versions

export function VersionsGroup({ status, pruning, onRollBack, onPrune }: { status: UpdateStatus; pruning: boolean; onRollBack: () => void; onPrune: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const { running, previous, older, removable } = keptVersions(status.installedVersions, status.config.retainVersions);
  const total = status.installedVersions.reduce((bytes, entry) => bytes + entry.sizeBytes, 0);
  const row = (entry: NonNullable<typeof running>, trailing: ReactNode, hook: string) => (
    <Row
      data-version={hook}
      title={<span className="tabular-nums">{versionText(entry.version)}</span>}
      aside={entry.commit ? <span className="font-mono">{entry.commit.slice(0, 7)}</span> : undefined}
      secondary={`Installed ${dayText(entry.installedAt)}${entry.schema === null ? "" : ` · understands schema ${entry.schema}`}`}
      trailing={trailing}
    />
  );
  return (
    <PageGroup title="Versions on this computer" hint={`${status.installedVersions.length} kept · ${sizeText(total)}`}>
      <Rows data-updates-versions="">
        {running ? row(running, <StateChip tone="ok">Running</StateChip>, "running") : null}
        {previous ? row(previous, <Button variant="outline" className={BUTTON} data-roll-back="" onClick={onRollBack}>Roll back…</Button>, "previous") : null}
        {older.length > 0 ? (
          <Row
            data-version="older"
            title={count(older.length, "older version")}
            secondary={`${sizeText(older.reduce((bytes, entry) => bytes + entry.sizeBytes, 0))}, ${older.map((entry) => versionText(entry.version)).join(", ")}`}
            trailing={
              removable > 0 && !confirming ? (
                <Button variant="outline" className={BUTTON} disabled={pruning} data-prune="" onClick={() => setConfirming(true)}>{pruning ? "Removing…" : "Remove…"}</Button>
              ) : undefined
            }
            below={
              confirming ? (
                <div className="flex flex-wrap items-center gap-2 text-label text-text-secondary">
                  <span className="min-w-48 flex-1">
                    Removes the {removable === 1 ? "oldest one" : `${removable} oldest`} and keeps the {status.config.retainVersions} newest. Snapshots of your workspaces stay.
                  </span>
                  <Button variant="ghost" className={BUTTON} onClick={() => setConfirming(false)}>Keep them</Button>
                  <Button variant="outline" className={BUTTON} data-prune-confirm="" onClick={() => { setConfirming(false); onPrune(); }}>Remove {removable}</Button>
                </div>
              ) : undefined
            }
          />
        ) : null}
      </Rows>
      <p className="mt-2 mb-0 max-w-readable px-0.5 text-label text-text-tertiary">
        Rolling back changes the program only. It does not undo database migrations, so a workspace already on a newer schema stays closed on the older version until its snapshot is restored.
      </p>
    </PageGroup>
  );
}

export type RollbackReview = { kind: "loading" } | { kind: "problem"; message: string } | { kind: "ready"; plan: RollbackPlan; ticket: UpdateTicket };

/** What going back does, from the server's own preview. Pure. */
export function RollbackReviewView({ review }: { review: RollbackReview }) {
  if (review.kind === "loading") return <p role="status" className="m-0 text-body text-text-secondary">Looking at this computer…</p>;
  if (review.kind === "problem") return <Notice tone="danger" icon={TriangleAlert}>{review.message}</Notice>;
  const { plan } = review;
  const target = plan.targetVersion ?? "";
  // The preview compares every database with the older version: a lower ceiling is one it cannot open.
  const closed = (plan.databases ?? []).filter((entry) => entry.kind === "workspace" && entry.fromSchema > entry.toSchema);
  const live = plan.liveRuns?.length ?? 0;
  return (
    <div className="flex flex-col gap-3 text-body text-text-secondary" data-rollback-review="">
      {plan.blockers.length > 0 ? <Notice tone="danger" icon={TriangleAlert}>{plan.blockers.map(blockerText).join(" ")}</Notice> : null}
      <p className="m-0">The Staple server restarts on {versionText(target)}, on the same port, and this page reloads by itself. Agent skills stay as they are.</p>
      {closed.length > 0 ? (
        <Notice tone="warn" icon={TriangleAlert} data-rollback-closed="">
          Database migrations are not undone. {versionText(target)} cannot open {closed.map((entry) => entry.slug).join(", ")} until you update again or restore {closed.length === 1 ? "its snapshot" : "their snapshots"}.
        </Notice>
      ) : (
        <p className="m-0">
          Database migrations are not undone.{" "}
          {plan.previous?.workspaceSchema === undefined ? `${versionText(target)} does not say which schema it understands, so a newer workspace may stay closed on it.` : `Every workspace here opens on ${versionText(target)}.`}
        </p>
      )}
      {live > 0 ? <p className="m-0">{count(live, "Autopilot run")} {live === 1 ? "is" : "are"} live and {live === 1 ? "keeps" : "keep"} going.</p> : null}
    </div>
  );
}

function RollbackDialog({ onClose }: { onClose: () => void }) {
  const [review, setReview] = useState<RollbackReview>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const preview = useCallback(() => {
    previewRollback().then(
      (answer) => setReview({ kind: "ready", ...answer }),
      (error: unknown) => setReview({ kind: "problem", message: describeRefusal(error).message }),
    );
  }, []);
  useEffect(preview, [preview]);
  const ready = review.kind === "ready" && review.plan.blockers.length === 0;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent data-rollback-dialog="" className="max-w-[calc(100vw-2rem)]">
        <DialogTitle className="tabular-nums">
          {review.kind === "ready" && review.plan.targetVersion ? `Roll back to ${versionText(review.plan.targetVersion)}?` : "Roll back"}
        </DialogTitle>
        <DialogDescription className="sr-only">What going back to the version before this one does on this computer.</DialogDescription>
        <RollbackReviewView review={review} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" className={BUTTON} onClick={onClose}>Cancel</Button>
          <Button
            className={BUTTON}
            disabled={!ready || busy}
            data-rollback-confirm=""
            onClick={() => {
              if (review.kind !== "ready") return;
              setBusy(true);
              // The server restarts next, and the Updating overlay takes the page from here.
              andReload(applyRollback(review.ticket)).then(onClose, (error: unknown) => {
                setBusy(false);
                setReview({ kind: "problem", message: describeRefusal(error).message });
              });
            }}
          >
            {busy ? "Starting…" : "Roll back"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- history

const RECENT = 4;

export function HistoryGroup({ status, initiallyAll = false }: { status: UpdateStatus; initiallyAll?: boolean }) {
  const [all, setAll] = useState(initiallyAll);
  const { history } = status;
  return (
    <PageGroup
      title="History"
      action={history.length > RECENT ? <Button variant="ghost" className={BUTTON} aria-expanded={all} data-history-all="" onClick={() => setAll(!all)}>{all ? "Show fewer" : "Show all"}</Button> : undefined}
    >
      <Rows data-updates-history="">
        {history.length === 0 ? <Row title="No updates yet" secondary="Each one is written down here, whether it worked or not." /> : null}
        {(all ? history : history.slice(0, RECENT)).map((entry) => {
          const chip = HISTORY_CHIP[entry.outcome];
          return (
            <Row
              key={`${entry.id}/${entry.at}`}
              data-history={entry.outcome}
              title={<span className="tabular-nums">{versionText(entry.fromVersion)} → {versionText(entry.toVersion)}</span>}
              aside={stampText(entry.at)}
              secondary={<span className="wrap-anywhere">{historyLine(entry)}</span>}
              trailing={<StateChip tone={chip.tone}>{chip.label}</StateChip>}
            />
          );
        })}
      </Rows>
    </PageGroup>
  );
}

// ---------------------------------------------------------------- the page

/** An install that cannot update itself: the exact command that makes one that can. */
export function UnmanagedNotice({ status }: { status: UpdateStatus }) {
  if (!status.manualCommand) return null;
  return (
    <div data-updates-unmanaged={status.installMode} className="flex flex-col gap-2 rounded-lg border bg-surface-sunken px-4 py-3">
      <p className="m-0 text-body">
        This copy of Staple runs {status.installMode === "npx" ? "from npx" : "from its source"}, so it does not update itself. Run this in a terminal to install a copy that does.
      </p>
      <CopyBlock text={status.manualCommand} />
    </div>
  );
}

export function UpdatesSection() {
  const view = useUpdateState();
  const write = useConfigWrite();
  const [diff, setDiff] = useState<SkillLocation | null>(null);
  const [rolling, setRolling] = useState(false);
  const { status } = view;
  if (!status) return <p role="status" className="m-0 text-body text-text-secondary">Reading this computer&apos;s versions…</p>;
  const managed = status.canSelfUpdate;
  const problem = write.problem && ["skills", "prune"].includes(write.problem.field) ? write.problem.message : null;
  return (
    <div className="@container space-y-6" data-updates-section="">
      <StatusBand view={view} onCheck={() => void checkNow()} />
      <UnmanagedNotice status={status} />
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      <div className="grid gap-x-8 gap-y-6 @min-[60rem]:grid-cols-2">
        {managed ? <div className="min-w-0 space-y-6"><UpdateControls status={status} write={write} /></div> : null}
        <div className="min-w-0 space-y-6">
          <SkillsGroup status={status} scanning={write.busy === "skills"} onScan={() => write.save("skills", () => andReload(scanSkills()))} onDiff={setDiff} />
          {managed ? <VersionsGroup status={status} pruning={write.busy === "prune"} onRollBack={() => setRolling(true)} onPrune={() => write.save("prune", () => andReload(pruneVersions()))} /> : null}
          {managed ? <HistoryGroup status={status} /> : null}
        </div>
      </div>
      {diff ? <SkillDiffDialog skill={diff} version={status.running.version} onClose={() => setDiff(null)} /> : null}
      {rolling ? <RollbackDialog onClose={() => setRolling(false)} /> : null}
    </div>
  );
}
