/**
 * SETTINGS → SYNC & SHARING → YOUR COMPUTERS: one update policy, and every computer that signs in to
 * the person's sync service with the version it runs.
 *
 * The service only ever carries a wish. Each computer that follows finds the version on its own
 * registry, checks it itself, and refuses to go backwards. One that does not follow shares no version,
 * and the page says that rather than guessing.
 *
 * Opening the page asks nobody: it shows the last answer. Saving the policy, "Ask again" and the two
 * update buttons are the presses that reach the service.
 */
import { TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BUTTON, CopyBlock, FIELD_TEXT, Segmented, WindowFields } from "@/components/update/parts";
import { ApiError, getCloudWorkspaces, getComputers, refreshComputers, saveComputerPolicy, triggerComputerUpdate } from "@/lib/api";
import { count } from "@/lib/plain-language";
import { describeRefusal } from "@/lib/refusal";
import { useUpdateState } from "@/lib/update";
import type { BuildIdentity, ComputerPolicyAnswer, ComputersRefusal, ComputersSnapshot, UpdateChannel } from "@/lib/update-types";
import { cn } from "@/lib/utils";
import {
  askedText, behindCount, computerRows, draftOf, draftProblem, pausedText, policyInput, policySentence, refusalText, samePolicy, withVersion, VERSION_EXAMPLE,
  type ComputerRow, type PolicyDraft,
} from "./computers-settings";
import { EmptyState, Notice, PageGroup, Rows, StateChip } from "./page/blocks";

/** The command that brings a computer too old to follow, or one without a managed copy, up to date. */
export const bootstrapCommand = (channel: UpdateChannel): string => `npx -y staple-cli@${channel === "nightly" ? "nightly" : "latest"} install --yes`;

export type ComputersBusy = "refresh" | "policy" | "all" | string | null;

// ---------------------------------------------------------------- the policy bar

export function PolicyBar({
  draft,
  dirty,
  busy,
  problem,
  disabled = false,
  onDraft,
  onSave,
  onDiscard,
}: {
  draft: PolicyDraft;
  dirty: boolean;
  busy: boolean;
  problem: string | null;
  disabled?: boolean;
  onDraft: (draft: PolicyDraft) => void;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const invalid = draftProblem(draft);
  const locked = disabled || busy;
  const nightly = draft.channel === "nightly";
  const label = "text-label text-text-tertiary";
  return (
    <PageGroup title="Update policy">
      <div className="@container rounded-lg border bg-surface-raised px-4 py-3" data-policy-bar="">
        <div className="flex flex-col gap-3 @min-[44rem]:flex-row @min-[44rem]:flex-wrap @min-[44rem]:gap-x-8">
          <div className="flex min-w-0 flex-col gap-1">
            <span className={label}>Policy</span>
            <span className="flex min-h-8 min-w-0 items-center">
              <Segmented
                label="Policy"
                hook="policy"
                wide
                value={draft.mode}
                disabled={locked}
                options={[{ value: "off", label: "Off" }, { value: "notify", label: "Notify" }, { value: "auto", label: "Auto" }]}
                onChange={(mode) => onDraft({ ...draft, mode })}
              />
            </span>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className={label}>Channel</span>
            <span className="flex min-h-8 min-w-0 items-center">
              <Segmented
                label="Channel"
                hook="channel"
                wide
                value={draft.channel}
                disabled={locked}
                options={[{ value: "stable", label: "Stable" }, { value: "nightly", label: "Nightly" }]}
                onChange={(channel) => onDraft({ ...draft, channel })}
              />
            </span>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className={label}>Version</span>
            <span className="flex min-h-8 min-w-0 flex-wrap items-center gap-2">
              <Segmented
                label="Version"
                hook="version"
                wide
                value={draft.pinned ? "pin" : "latest"}
                disabled={locked}
                options={[{ value: "latest", label: "Latest" }, { value: "pin", label: "Pin" }]}
                onChange={(next) => onDraft({ ...draft, pinned: next === "pin" })}
              />
              {draft.pinned ? (
                <Input
                  aria-label="Pinned version"
                  data-policy-version=""
                  placeholder={VERSION_EXAMPLE[draft.channel]}
                  // A number pad has no letters, and a nightly's version needs them.
                  inputMode={nightly ? "text" : "decimal"}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={64}
                  value={draft.version}
                  disabled={locked}
                  onChange={(event) => onDraft(withVersion(draft, event.target.value))}
                  className={cn(FIELD_TEXT, "shrink-0", nightly ? "w-full md:w-52" : "w-32")}
                />
              ) : null}
            </span>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className={label}>Install window, each computer&apos;s own time</span>
            <WindowFields label="Install window" value={draft.window} onChange={(window) => onDraft({ ...draft, window })} disabled={locked} />
          </div>
        </div>
        <p className="mt-3 mb-0 max-w-readable text-body text-text-secondary tabular-nums" aria-live="polite" data-policy-sentence="">
          {policySentence(draft)}
        </p>
        {dirty ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
            <span className="min-w-40 flex-1 text-label text-text-tertiary">{invalid ?? "Not saved yet. Saving sends it to your sync service."}</span>
            <Button variant="ghost" className={BUTTON} disabled={busy} data-policy-discard="" onClick={onDiscard}>Discard</Button>
            <Button className={BUTTON} disabled={locked || invalid !== null} data-policy-save="" onClick={onSave}>{busy ? "Saving…" : "Save policy"}</Button>
          </div>
        ) : null}
        {problem ? <p role="alert" className="mt-2 mb-0 text-label text-destructive">{problem}</p> : null}
      </div>
    </PageGroup>
  );
}

// ---------------------------------------------------------------- the list

/** One computer: a row on a desk, the same facts on two lines on a phone. */
export function ComputerItem({ row, busy, onFirst }: { row: ComputerRow; busy: boolean; onFirst: () => void }) {
  return (
    <li data-computer={row.group} data-device={row.deviceId} className="px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div className="min-w-48 flex-1">
          <p className="m-0 flex min-w-0 items-baseline gap-2 text-body font-medium">
            <span className="truncate">{row.name}</span>
            {row.self && row.name !== "This computer" ? <span className="shrink-0 text-label font-normal text-text-tertiary">This computer</span> : null}
          </p>
          <p className="m-0 text-label text-text-tertiary tabular-nums wrap-anywhere">{row.facts}</p>
        </div>
        <span className="flex shrink-0 items-center gap-2.5">
          {row.version ? <span className="text-body tabular-nums" data-computer-version="">{row.version}</span> : null}
          <StateChip tone={row.tone}>{row.chip}</StateChip>
        </span>
      </div>
      {row.paused.length > 0 ? (
        <Notice
          tone="warn"
          icon={TriangleAlert}
          className="mt-2"
          data-schema-ahead=""
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="min-w-48 flex-1 wrap-anywhere">
              {pausedText(row)}
              {row.canGoFirst || row.self ? null : " Set the policy to Auto to update it from here, or update it on that computer."}
            </span>
            {row.canGoFirst ? (
              <Button variant="outline" className={cn(BUTTON, "bg-card text-foreground")} disabled={busy} data-update-first="" onClick={onFirst}>
                {busy ? "Asking…" : "Update this one first"}
              </Button>
            ) : null}
          </div>
        </Notice>
      ) : null}
    </li>
  );
}

export interface ComputersViewProps {
  snapshot: ComputersSnapshot | null;
  /** Why the last question got no list; from the press, or from what this computer knows without asking. */
  refusal: ComputersRefusal["reason"] | null;
  running: BuildIdentity | null;
  now: number;
  busy: ComputersBusy;
  problem: { where: "policy" | "list"; message: string } | null;
  /** What the last press did, when the list alone does not show it. */
  said: string | null;
  draft: PolicyDraft;
  /** This computer's own channel, which the bar starts on before there is a policy. */
  localChannel: UpdateChannel;
  onDraft: (draft: PolicyDraft) => void;
  onSave: () => void;
  onDiscard: () => void;
  onRefresh: () => void;
  onAll: () => void;
  onFirst: (deviceId: string) => void;
}

/** The page, from what it is given. */
export function ComputersView(props: ComputersViewProps) {
  const { snapshot, refusal, running, now, busy, problem, said, draft, localChannel } = props;
  const policy = snapshot?.policy ?? null;
  // With no list at all there is nothing to manage: what is missing, and the one press that may help.
  const blocked = refusal === "disconnected" || refusal === "worker_lacks_fleet" || (refusal !== null && !snapshot?.devices.length);
  if (blocked || !snapshot) {
    const words = refusal ? refusalText(refusal) : null;
    return (
      <div data-computers-section="" className="space-y-4">
        {problem ? <Notice tone="danger">{problem.message}</Notice> : null}
        <div data-computers-refusal={refusal ?? "unasked"}>
          <EmptyState
            title={words?.title ?? "Not asked yet"}
            action={<Button variant={words ? "outline" : "default"} className={BUTTON} disabled={busy !== null} data-computers-ask="" onClick={props.onRefresh}>{busy === "refresh" ? "Asking…" : words ? "Ask again" : "Ask your sync service"}</Button>}
          >
            {words?.text ?? "Your sync service knows which computers are signed in. This page asks it only when you press the button."}
          </EmptyState>
        </div>
      </div>
    );
  }
  const rows = computerRows(snapshot.devices, { selfDeviceId: snapshot.selfDeviceId, running, policy, now });
  const silent = rows.filter((row) => row.group === "silent").length;
  const auto = policy?.mode === "auto";
  return (
    <div data-computers-section="" className="space-y-6">
      {refusal ? <Notice tone="warn" icon={TriangleAlert} data-computers-stale=""><span className="font-medium">{refusalText(refusal).title}.</span> {refusalText(refusal).text}</Notice> : null}
      <PolicyBar
        draft={draft}
        dirty={!samePolicy(draft, policy, localChannel)}
        busy={busy === "policy"}
        problem={problem?.where === "policy" ? problem.message : null}
        onDraft={props.onDraft}
        onSave={props.onSave}
        onDiscard={props.onDiscard}
      />
      <PageGroup
        title="Computers"
        hint={askedText(rows.length, snapshot.fetchedAt, now)}
        action={
          <>
            <Button variant="ghost" className={BUTTON} disabled={busy !== null} data-computers-ask="" onClick={props.onRefresh}>{busy === "refresh" ? "Asking…" : "Ask again"}</Button>
            <Button
              variant="outline"
              className={BUTTON}
              // It hurries the saved policy along, so without an Auto one there is nothing to hurry.
              disabled={busy !== null || !auto}
              title={auto ? undefined : "Needs the policy to be Auto"}
              data-computers-all=""
              onClick={props.onAll}
            >
              {busy === "all" ? "Asking…" : "Update all now"}
            </Button>
          </>
        }
      >
        {problem?.where === "list" ? <Notice tone="danger" className="mb-2">{problem.message}</Notice> : null}
        {said ? <Notice className="mb-2">{said}</Notice> : null}
        <Rows data-computers="">
          {rows.map((row) => <ComputerItem key={row.deviceId} row={row} busy={busy === row.deviceId} onFirst={() => props.onFirst(row.deviceId)} />)}
        </Rows>
      </PageGroup>
      {silent > 0 ? (
        <div data-computers-bootstrap="" className="flex flex-col gap-2 rounded-lg border bg-surface-sunken px-4 py-3">
          <p className="m-0 text-body text-text-secondary">
            {count(silent, "computer")} {silent === 1 ? "shares" : "share"} no version. To follow the policy, turn on Follow my update policy there, in Settings under Updates. A Staple too old to have that setting has to be updated once by hand:
          </p>
          <CopyBlock text={bootstrapCommand(policy?.channel ?? localChannel)} />
        </div>
      ) : null}
    </div>
  );
}

export function ComputersSection({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const { status } = useUpdateState();
  const [snapshot, setSnapshot] = useState<ComputersSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [refusal, setRefusal] = useState<ComputersRefusal["reason"] | null>(null);
  const [busy, setBusy] = useState<ComputersBusy>(null);
  const [problem, setProblem] = useState<ComputersViewProps["problem"]>(null);
  const [said, setSaid] = useState<string | null>(null);
  /** Null until the bar is touched: the draft is then the saved policy. */
  const [edited, setEdited] = useState<PolicyDraft | null>(null);

  const take = useCallback((next: ComputersSnapshot | null) => {
    setSnapshot(next);
    setEdited(null);
    setRefusal(next && next.status !== "ok" ? next.status : null);
  }, []);

  useEffect(() => {
    let live = true;
    // Two local reads: the last answer, and whether there is a sync service to ask at all.
    void Promise.all([getComputers().catch(() => null), getCloudWorkspaces().then((report) => report.self.registry.connected, () => true)]).then(([held, connected]) => {
      if (!live) return;
      take(held);
      if (!held && !connected) setRefusal("disconnected");
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [take]);

  const policy = snapshot?.policy ?? null;
  const localChannel: UpdateChannel = status?.config.channel ?? "stable";
  const draft = edited ?? draftOf(policy, localChannel);
  const dirty = snapshot !== null && !samePolicy(draft, policy, localChannel);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const ask = async () => {
    const answer = await refreshComputers();
    if (answer.supported) return take(answer);
    // Out of reach: the last list is still worth showing, with what is wrong above it.
    setRefusal(answer.reason);
  };

  const press = (what: NonNullable<ComputersBusy>, where: "policy" | "list", act: () => Promise<unknown>) => {
    if (busy !== null) return;
    setBusy(what);
    setProblem(null);
    setSaid(null);
    act()
      .catch((error: unknown) => setProblem({ where, message: describeRefusal(error).message }))
      .finally(() => setBusy(null));
  };

  /** The policy as the service now holds it. */
  const kept = (answer: ComputerPolicyAnswer): boolean => {
    if (!answer.supported) {
      setRefusal(answer.reason);
      return false;
    }
    setSnapshot((held) => held && { ...held, policy: answer.policy });
    return true;
  };

  if (!loaded) return <p role="status" className="m-0 text-body text-text-secondary">Reading the last list…</p>;
  return (
    <ComputersView
      snapshot={snapshot}
      refusal={refusal}
      running={status?.running ?? null}
      now={Date.now()}
      busy={busy}
      problem={problem}
      said={said}
      draft={draft}
      localChannel={localChannel}
      onDraft={setEdited}
      onDiscard={() => setEdited(null)}
      onSave={() =>
        press("policy", "policy", async () => {
          try {
            const answer = await saveComputerPolicy(policyInput(draft, policy), policy?.revision ?? 0);
            if (kept(answer)) setEdited(null);
          } catch (error) {
            if (!(error instanceof ApiError) || error.detail?.["currentRevision"] === undefined) throw error;
            // Another computer saved one first. Show that one; this edit has to be made on top of it.
            await ask();
            throw new Error("Your policy was changed on another computer, so this one was not saved. The bar shows the current one.");
          }
        })
      }
      onRefresh={() => press("refresh", "list", ask)}
      onAll={() =>
        press("all", "list", async () => {
          if (!kept(await triggerComputerUpdate({ action: "all" }))) return;
          const behind = snapshot ? behindCount(snapshot.devices, policy) : 0;
          setSaid(`Asked. ${behind > 0 ? `${count(behind, "computer")} ${behind === 1 ? "is" : "are"} behind and ${behind === 1 ? "installs" : "install"}` : "A computer that is behind installs"} as soon as nothing is running there.`);
        })
      }
      onFirst={(deviceId) =>
        press(deviceId, "list", async () => {
          if (kept(await triggerComputerUpdate({ action: "prioritize", deviceId }))) setSaid("Asked. It installs the next time it checks in, as soon as nothing is running there.");
        })
      }
    />
  );
}
