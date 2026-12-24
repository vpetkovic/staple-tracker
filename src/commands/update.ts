import { parseArgs, stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { readConfig, resolveHome } from "../config/index.js";
import { fleetSettings, patchFleetPolicy, readCachedFleet, syncFleet } from "../core/cloud/fleet.js";
import { StapleError } from "../core/types.js";
import { runAutomaticLocalUpdate } from "../core/updates/auto.js";
import { cachedRelease, updateDigest, updatePreview } from "../core/updates/consent.js";
import { computeUpdatePreflight, isHostIdle, runLocalUpdate } from "../core/updates/engine.js";
import { readUpdateHistory } from "../core/updates/history.js";
import { runtimeInstallMode } from "../core/updates/preflight.js";
import { cancelUpdate } from "../core/updates/progress.js";
import { assertReleaseVersion, checkForUpdates, lookupRelease } from "../core/updates/registry.js";
import { pruneRetainedVersions, pruneWithLock } from "../core/updates/retention.js";
import { previewRollback, runRollback } from "../core/updates/rollback.js";
import { setSkippedVersion, snoozeUpdate } from "../core/updates/state.js";
import { buildUpdateStatus, manualCommand } from "../core/updates/status.js";
import { runningBuild } from "../package/version.js";

function invalid(message: string): never {
  throw new StapleError("validation", message);
}

function preview(plan: object, json: boolean): never {
  const text = json ? "" : "\n" + stripVTControlCharacters(JSON.stringify(plan, null, 2));
  throw new StapleError("validation", "Preview only. Re-run with --yes to apply." + text, { plan });
}

const allowed: Record<string, string[]> = {
  status: [], history: ["limit"], check: ["channel"], cancel: [], skip: [], snooze: ["for"],
  prune: ["yes"], rollback: ["no-restart", "yes", "progress-file"],
  "fleet status": ["refresh"], "fleet policy set": ["mode", "channel", "target", "window", "priority", "trigger-all"],
  "": ["to", "channel", "no-restart", "no-skills", "when-idle", "replace-modified", "yes", "trigger", "progress-file"],
};

export async function runUpdateCommand(argv: string[]) {
  const string = { type: "string" } as const, bool = { type: "boolean" } as const;
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    json: bool, yes: bool, channel: string, to: string, "no-restart": bool, "no-skills": bool, "when-idle": bool,
    "replace-modified": bool, "progress-file": string, trigger: string, limit: string, for: string,
    refresh: bool, mode: string, target: string, window: string, priority: string, "trigger-all": bool,
  } });
  const sub = positionals[0] === "skip" && positionals.length === 2 ? "skip" : positionals.join(" ");
  if (!Object.hasOwn(allowed, sub) || (sub === "skip" && positionals.length !== 2)) {
    invalid("See staple update --help for supported update commands.");
  }
  for (const key of Object.keys(values)) {
    if (key !== "json" && !allowed[sub]!.includes(key)) invalid("Unexpected --" + key + ". See staple update --help.");
  }
  const home = resolveHome().path;
  const current = runningBuild();
  const json = !!values.json;
  const print = (value: unknown) => console.log(JSON.stringify(value, null, json ? undefined : 2));
  const loaded = readConfig(home);
  const channel = values.channel ?? loaded.config.updates.channel;
  const allowChannelSwitch = values.channel !== undefined || Object.hasOwn(loaded.updatesRaw, "channel");
  if (channel !== "stable" && channel !== "nightly") invalid("Choose --channel stable or nightly.");

  switch (sub) {
    case "status": {
      const report = buildUpdateStatus(home, current);
      if (json) return print(report);
      console.log(stripVTControlCharacters([report.hostName + " · " + current.version + " · " + report.state,
        report.latest && report.config.channel + " release " + report.latest.version,
        report.manualCommand, ...report.blockers, ...report.warnings].filter(Boolean).join("\n")));
      return;
    }
    case "check":
      return print(await checkForUpdates({ home, current, channel, manual: true, allowChannelSwitch }));
    case "history": {
      const limit = values.limit === undefined ? undefined : Number(values.limit);
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) invalid("Use a positive --limit.");
      return print(readUpdateHistory(home, { limit }));
    }
    case "skip": {
      const version = positionals[1]!;
      if (version !== "clear") assertReleaseVersion(version, version.includes("-nightly.") ? "nightly" : "stable");
      return print(setSkippedVersion(home, version === "clear" ? null : version));
    }
    case "snooze":
      if (values.for !== undefined && !["1d", "clear"].includes(values.for)) invalid("Use --for 1d or clear.");
      return print(snoozeUpdate(home, values.for === "clear" ? null : 24));
    case "cancel": return print(cancelUpdate(home));
    case "prune":
      if (!values.yes) preview(pruneRetainedVersions(home, { preview: true }), json);
      return print(pruneWithLock(home));
    case "fleet status": return print(values.refresh ? await syncFleet({ home, current }) : readCachedFleet(home));
    case "fleet policy set": {
      const patch: Record<string, unknown> = {};
      for (const key of ["mode", "channel", "target"] as const) if (values[key] !== undefined) patch[key] = values[key];
      if (values.window !== undefined) {
        const [start, end, ...extra] = values.window.split("-");
        if (extra.length) invalid("Use --window HH:MM-HH:MM or none.");
        patch.installWindow = values.window === "none" ? null : { start, end };
      }
      if (values.priority !== undefined) patch.priorityDeviceId = values.priority === "none" ? null : values.priority;
      const parsed = fleetSettings.partial().safeParse(patch);
      if (!parsed.success) invalid(parsed.error.message);
      if (!Object.keys(patch).length && !values["trigger-all"]) invalid("Provide an update policy setting.");
      return print(await patchFleetPolicy(home, parsed.data, !!values["trigger-all"]));
    }
  }

  if (runtimeInstallMode(home, current) !== "managed") invalid("Run " + manualCommand(channel));
  // The server hands off cutover so its own restart cannot interrupt health checks or rollback.
  if (values.trigger === "auto") {
    if (!values.yes || Object.keys(values).some(key => !["trigger", "yes", "json"].includes(key))) {
      invalid("Automatic updates use the saved settings and require --yes.");
    }
    return print(await runAutomaticLocalUpdate({ home, current }));
  }
  const jobId = process.env.STAPLE_UPDATE_JOB;
  const job = { jobId, reservation: jobId, progressFile: values["progress-file"], restart: !values["no-restart"] };
  if (jobId) {
    const plan = updatePreview(home, current, sub === "rollback" ? "rollback" : "install");
    if (process.env.STAPLE_UPDATE_DIGEST !== updateDigest(plan)) {
      throw new StapleError("conflict", "Update plan changed before the job started. Preview again.");
    }
  }
  if (sub === "rollback") {
    const plan = previewRollback(home, current);
    if (!values.yes) preview(plan, json);
    if (!plan.targetVersion) invalid(plan.blockers.join("\n"));
    const rollback = await runRollback(home, current, { ...job, targetVersion: plan.targetVersion });
    if (rollback.outcome === "rolled_back") process.exitCode = 1;
    return print(rollback);
  }
  const trigger = z.enum(["settings", "rail", "cli", "policy"]).safeParse(values.trigger ?? "cli");
  if (!trigger.success) invalid("Choose --trigger settings, rail, cli or policy.");
  const release = cachedRelease(home, channel, values.to) ??
    (jobId ? undefined : await lookupRelease({ home, current }, channel, values.to));
  if (!release || release.channel !== channel) invalid("No matching " + channel + " release. Run staple update check.");
  const choices = jobId ? z.array(z.string()).parse(JSON.parse(process.env.STAPLE_UPDATE_SKILLS ?? "[]"))
    : !!values["replace-modified"];
  const options = { home, current, release, allowChannelSwitch,
    skillOptions: values["no-skills"] ? false as const : { replaceModified: choices } };
  if (!values.yes) preview(computeUpdatePreflight(options), json);
  const outcome = await runLocalUpdate({ ...options, ...job, trigger: trigger.data,
    waitForIdle: !!jobId || values["when-idle"],
    canInstall: values["when-idle"] ? local => isHostIdle({ ...local, idleWindow: readConfig(home).config.updates.idleWindow }) : undefined });
  print(outcome);
  if (outcome.outcome === "rolled_back") process.exitCode = 1;
}
