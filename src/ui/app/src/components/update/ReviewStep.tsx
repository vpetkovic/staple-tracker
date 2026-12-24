/**
 * STEP 2, REVIEW: exactly what pressing the button will do, made by the server a moment ago and held
 * with the one-use ticket that starts it. Nothing here has been downloaded or changed.
 *
 * The page never says which version to install. It hands the ticket back, and the server refuses it
 * when anything it described has moved; the review is then made again and says so.
 */
import { ShieldCheck, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { count } from "@/lib/plain-language";
import { HARNESS_NAME, SKILL_CHIP, blockerText, homePath, listText, otherWarnings, registryHost, risingWorkspaces, sizeText, skillOutcome, versionText, workerSentence } from "@/lib/update-text";
import type { SkillPlanItem, UpdatePlan, UpdateTicket } from "@/lib/update-types";
import { Details, Notice, PageGroup, Rows, Row, StateChip } from "@/settings/page/blocks";
import { Segmented, TEXT_BUTTON } from "./parts";

export type ReviewState =
  | { kind: "loading" }
  | { kind: "problem"; message: string }
  | { kind: "ready"; plan: UpdatePlan; ticket: UpdateTicket; /** Made again, because something moved under the last one. */ remade?: boolean; starting?: boolean; refusal?: string };

/** What an update waits for before the switch: live runs, and only when a schema rises. */
export const waitsForRuns = (plan: Pick<UpdatePlan, "schemaRises" | "liveRuns">): boolean => plan.schemaRises && plan.liveRuns.length > 0;

/** The sentence beside the buttons: what "Update now" means here. */
export function reviewFootnote(plan: UpdatePlan, primary: string): string {
  if (plan.blockers.length > 0) return "Nothing was changed. The update can start once this is fixed.";
  const live = plan.liveRuns.length;
  if (waitsForRuns(plan)) {
    return `${count(live, "run")} ${live === 1 ? "is" : "are"} live. ${primary} downloads and checks everything, then installs when ${live === 1 ? "it finishes" : live === 2 ? "both finish" : "all finish"}. Nothing is interrupted.`;
  }
  return "Until the switch you can cancel, and this computer stays as it is.";
}

const Mono = ({ children }: { children: ReactNode }) => <span className="font-mono wrap-anywhere">{children}</span>;

function verificationChips(plan: UpdatePlan): { label: string; what: string }[] {
  const { dist } = plan.release;
  // The public registry signs everything it serves, so there the server insists; a private one may not.
  const required = plan.config.requireSignatures || registryHost(plan.config.registry) === "registry.npmjs.org";
  return [
    { label: "sha512", what: "Every byte matches the digest the registry published." },
    ...(required || dist.signatures?.length ? [{ label: "npm signature", what: "The registry signed that digest with its own key." }] : []),
    ...(required || dist.attestations ? [{ label: "SLSA provenance", what: "It was built from Staple's own source by its release workflow." }] : []),
  ];
}

export function ReviewStep({
  review,
  replace,
  downloaded,
  address,
  onReplace,
  onDiff,
}: {
  review: ReviewState;
  replace: ReadonlySet<string>;
  /** This version is already on disk and checked. */
  downloaded: boolean;
  /** Where the page's own server answers, "127.0.0.1:4440". */
  address: string;
  onReplace: (path: string, replace: boolean) => void;
  onDiff: (item: SkillPlanItem) => void;
}) {
  if (review.kind === "loading") return <p role="status" data-update-step="review" className="m-0 text-body text-text-secondary">Looking at this computer…</p>;
  if (review.kind === "problem") {
    return (
      <div data-update-step="review">
        <Notice tone="danger" icon={TriangleAlert}>{review.message}</Notice>
      </div>
    );
  }
  const { plan } = review;
  const target = versionText(plan.targetVersion);
  const from = versionText(plan.current.version);
  const rising = risingWorkspaces(plan.databases);
  const list = plan.databases.find((entry) => entry.kind === "hub" && entry.toSchema > entry.fromSchema);
  const skills = plan.skillPlan?.items ?? [];
  const chips = verificationChips(plan);
  const worker = workerSentence(plan.workers);
  const warnings = otherWarnings(plan.warnings, plan.workers);
  return (
    <div data-update-step="review" className="space-y-5">
      {plan.blockers.length > 0 ? (
        <Notice tone="danger" icon={TriangleAlert} data-update-blockers="">
          <p className="m-0 font-medium">This update cannot start yet.</p>
          <ul className="m-0 list-none p-0">
            {plan.blockers.map((blocker) => <li key={blocker} className="wrap-anywhere">{blockerText(blocker)}</li>)}
          </ul>
        </Notice>
      ) : null}
      {review.remade ? (
        <Notice data-update-remade="">Something on this computer changed, so this review was made again. Read it before you continue.</Notice>
      ) : null}
      {review.refusal ? <Notice tone="danger" icon={TriangleAlert}>{review.refusal}</Notice> : null}
      <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">
        <div className="min-w-0 space-y-5">
          <PageGroup title="Download">
            <Rows>
              <Row
                title={<><Mono>staple-cli</Mono> <span className="tabular-nums">{target}</span></>}
                secondary={
                  downloaded
                    ? "Downloaded and verified; nothing is installed until you choose Restart to update."
                    : <>From <Mono>{registryHost(plan.config.registry)}</Mono>{plan.release.dist.unpackedSize ? `, ${sizeText(plan.release.dist.unpackedSize)} unpacked` : ""}. Checked after the download, before anything is installed.</>
                }
                below={
                  <>
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {chips.map((chip) => (
                        <span key={chip.label} data-verification={chip.label} className="inline-flex h-5 items-center gap-1 rounded-full border bg-surface-sunken px-2 text-label text-text-secondary">
                          <ShieldCheck aria-hidden className="size-3 text-text-tertiary" />
                          {chip.label}
                        </span>
                      ))}
                    </div>
                    <Details summary="Verification details" className="mt-2">
                      <ul className="m-0 list-none space-y-1 p-0 text-label text-text-secondary">
                        {chips.map((chip) => <li key={chip.label}><span className="font-medium text-foreground">{chip.label}.</span> {chip.what}</li>)}
                        <li>If any check fails, the download is deleted and nothing is installed.</li>
                      </ul>
                    </Details>
                  </>
                }
              />
            </Rows>
          </PageGroup>
          <PageGroup title="Agent skills" hint={skills.length > 0 ? `${skills.length} found` : undefined}>
            <Rows>
              {skills.length === 0 ? <Row title="No Staple skill found" secondary="Agents on this computer have none to update." /> : null}
              {skills.map((item) => {
                const chip = SKILL_CHIP[item.classification ?? "adoptable"];
                const chosen = replace.has(item.path);
                return (
                  <Row
                    key={item.path}
                    data-skill={item.classification ?? "none"}
                    title={HARNESS_NAME[item.harness]}
                    trailing={<StateChip tone={chip.tone}>{chip.label}</StateChip>}
                    secondary={<Mono>{homePath(item.path)}</Mono>}
                    below={
                      <div className="flex flex-col items-start gap-2 text-label text-text-secondary">
                        <p className="m-0 wrap-anywhere">
                          {skillOutcome(item, plan.targetVersion, chosen)}{" "}
                          {item.classification === "modified" ? <button type="button" data-skill-diff-open="" className={TEXT_BUTTON} onClick={() => onDiff(item)}>View diff</button> : null}
                        </p>
                        {item.classification === "modified" ? (
                          // Only a changed skill offers a choice, and "Keep mine" is where it starts.
                          <Segmented
                            label={`Your changes in ${HARNESS_NAME[item.harness]}`}
                            hook="skill-choice"
                            value={chosen ? "replace" : "keep"}
                            options={[
                              { value: "keep", label: "Keep mine" },
                              { value: "replace", label: "Replace and keep a backup" },
                            ]}
                            onChange={(next) => onReplace(item.path, next === "replace")}
                          />
                        ) : null}
                      </div>
                    }
                  />
                );
              })}
            </Rows>
          </PageGroup>
        </div>
        <div className="min-w-0 space-y-5">
          <PageGroup title="Workspaces">
            <Rows>
              {rising.length > 0 ? (
                <Row
                  title={<span className="tabular-nums">Schema {Math.min(...rising.map((entry) => entry.fromSchema))} → {rising[0]!.toSchema}</span>}
                  aside={count(rising.length, "workspace")}
                  secondary="Rehearsed on a copy of each first. A snapshot of each is kept."
                  below={<p className="m-0 text-label text-text-secondary wrap-anywhere">{listText(rising.map((entry) => entry.slug))}</p>}
                />
              ) : (
                <Row title="No workspace changes" secondary="They are already on the schema this version uses." />
              )}
              {list ? <Row title={<span className="tabular-nums">Your list of workspaces, schema {list.fromSchema} → {list.toSchema}</span>} secondary="Rehearsed on a copy first. A snapshot is kept." /> : null}
              {worker ? <Row title="Sync service" secondary={worker} trailing={<StateChip tone="warn">Check first</StateChip>} /> : null}
            </Rows>
          </PageGroup>
          <PageGroup title="Running now">
            <Rows>
              {plan.servers.length > 0 ? (
                plan.servers.map((server) => (
                  <Row
                    key={server.pid}
                    data-running="server"
                    title="Staple server"
                    aside={<Mono>127.0.0.1:{server.port}</Mono>}
                    secondary={address.endsWith(`:${server.port}`) || plan.servers.length === 1 ? "Restarts on the same port. This page reloads by itself." : "Restarts on the same port. Its pages reload by themselves."}
                  />
                ))
              ) : (
                <Row title="Staple server" aside={<Mono>{address}</Mono>} secondary="Restarts on the same port. This page reloads by itself." />
              )}
              {plan.liveRuns.length > 0 ? (
                <Row
                  data-running="autopilot"
                  title="Autopilot"
                  aside={`${count(plan.liveRuns.length, "run")} live`}
                  secondary={listText(plan.liveRuns.map((run) => (run.ticket ? `${run.ticket} in ${run.workspace}` : run.workspace)))}
                  trailing={waitsForRuns(plan) ? <StateChip tone="warn">Install waits</StateChip> : <StateChip>Keeps going</StateChip>}
                />
              ) : null}
              <Row data-running="sessions" title="Agent sessions" secondary={`Open ones stay on ${from} until they are restarted. Each one is told.`} />
            </Rows>
          </PageGroup>
          {warnings.length > 0 ? (
            <Notice tone="warn" icon={TriangleAlert}>
              <ul className="m-0 list-none p-0">{warnings.map((text) => <li key={text} className="wrap-anywhere">{text}</li>)}</ul>
            </Notice>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The person's choices for changed skills. */
export function useSkillChoices() {
  const [replace, setReplace] = useState<ReadonlySet<string>>(new Set());
  return {
    replace,
    choose: (path: string, on: boolean) =>
      setReplace((held) => {
        const next = new Set(held);
        if (on) next.add(path);
        else next.delete(path);
        return next;
      }),
  };
}
