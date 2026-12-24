import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { readConfig, updateConfig } from "../config/file.js";
import {
  fleetDeviceId, fleetSettings, prioritizeFleetDevice, readCachedFleet, setFleetPolicy, syncFleet,
  triggerFleetUpdateAllNow, withdrawFleetReport,
} from "../core/cloud/fleet.js";
import { StapleError } from "../core/types.js";
import type { BuildIdentity } from "../core/updates/compare.js";
import { UpdateConsentStore, updatePreview } from "../core/updates/consent.js";
import { acquireUpdateLock } from "../core/updates/lock.js";
import { cancelUpdate, progressPath, readProgress, writeProgress } from "../core/updates/progress.js";
import { assertReleaseVersion, checkForUpdates } from "../core/updates/registry.js";
import { pruneWithLock } from "../core/updates/retention.js";
import { diffSkill, discoverSkills, SKILL_FILENAME } from "../core/updates/skills.js";
import { readUpdateState, setSkippedVersion, snoozeUpdate, writeUpdateState } from "../core/updates/state.js";
import { buildUpdateStatus } from "../core/updates/status.js";

const routes = new Map<string, string>();
for (const suffix of ["", "/progress", "/skills", "/skills/diff", "/fleet"]) routes.set("/api/update" + suffix, "GET");
for (const verb of ["check", "consent", "config", "preview", "apply", "cancel", "skip", "snooze", "dismiss-notice",
  "rollback/preview", "rollback/apply", "prune", "skills/scan", "fleet/refresh", "fleet/trigger"]) {
  routes.set("/api/update/" + verb, "POST");
}
routes.set("/api/update/fleet/policy", "PUT");
export const updateMethod = (path: string) => routes.get(path);

const check = z.object({ check: z.boolean() }).strict();
const config = check.extend({
  channel: z.enum(["stable", "nightly"]), mode: z.enum(["notify", "download_then_ask", "auto_idle"]),
  idleWindow: z.object({ start: z.string(), end: z.string() }).strict().nullable(),
  followHub: z.boolean(), retainVersions: z.number().int(),
}).partial();
const confirmation = z.object({
  ticket: z.union([z.string().min(1), z.object({ id: z.string().min(1), digest: z.string().min(1), expiresAt: z.string() }).strict()]),
  digest: z.string().min(1).optional(),
}).strict();
const apply = confirmation.extend({
  when: z.enum(["now", "idle"]).optional(),
  skillChoices: z.object({ replaceModified: z.union([z.boolean(), z.array(z.string())]).optional() }).strict().optional(),
});
const dismiss = z.object({
  version: z.string().optional(), clearUpdated: z.boolean().optional(), clearRollback: z.boolean().optional(),
}).strict();

function launch(home: string, plan: ReturnType<typeof updatePreview>,
  request: Pick<z.infer<typeof apply>, "when" | "skillChoices">, digest: string) {
  const { targetVersion, operation, blockers } = plan;
  if (!targetVersion || blockers.length) throw new StapleError("conflict", blockers.join("\n") || "No target version.");
  const jobId = randomUUID();
  const args = [process.argv[1]!, "update"];
  let replaceModified: string[] = [];
  if (operation === "rollback") args.push("rollback");
  else {
    args.push("--to", targetVersion, "--channel", plan.release.channel, "--trigger", "settings");
    if (request.when === "idle") args.push("--when-idle");
    const choices = request.skillChoices?.replaceModified;
    const modified = plan.skillPlan?.items.filter(item => item.classification === "modified").map(item => item.path) ?? [];
    replaceModified = choices === true ? modified : choices || [];
    if (replaceModified.some(path => !modified.includes(path))) {
      throw new StapleError("validation", "Select only modified skills shown in the preview.");
    }
  }
  args.push("--yes", "--json", "--progress-file", progressPath(home));
  const lock = acquireUpdateLock(home, { operation: "launch:" + jobId, targetVersion });
  const initial = { id: jobId, targetVersion, phase: "preflight", state: "running" } as const;
  function failed() {
    try {
      const job = readProgress(home);
      if (job?.id === jobId && job.state === "running") {
        writeProgress(home, { ...job, state: "failed", error: "The update process exited unexpectedly. Preview again." });
      }
    } catch {
      // Losing access to the home during a detached job must not take down the UI.
    } finally { lock.release(); }
  }
  try {
    writeProgress(home, initial);
    const child = spawn(process.execPath, args, {
      detached: true, stdio: "ignore",
      env: { ...process.env, STAPLE_HOME: home, STAPLE_UPDATE_JOB: jobId, STAPLE_UPDATE_DIGEST: digest,
        STAPLE_UPDATE_SKILLS: JSON.stringify(replaceModified) },
    });
    child.once("error", failed);
    child.once("exit", code => { if (code !== 0 || lock.ownsLock()) failed(); });
    child.unref();
    return { started: true, jobId, targetVersion };
  } catch (error) {
    failed();
    throw error;
  }
}

function skillDiff(path: string | null) {
  const found = discoverSkills();
  const skill = found.skills.find(skill => skill.path === path || join(skill.path, SKILL_FILENAME) === path);
  if (!skill) throw new StapleError("validation", "Select a discovered Staple skill.");
  const file = join(skill.path, SKILL_FILENAME);
  if (realpathSync(file) !== join(realpathSync(dirname(skill.path)), basename(skill.path), SKILL_FILENAME) ||
      found.roots.some(root => root.harness === skill.harness && root.state === "linked")) {
    throw new StapleError("validation", "Cannot show a linked skill.");
  }
  return diffSkill(file, readFileSync(found.bundled.path, "utf8"));
}

/** Called only after the server's method, token and Origin checks. One ticket store per server. */
export function updateRoutes(current: BuildIdentity) {
  const tickets = new UpdateConsentStore();
  return async (home: string, url: URL, raw: unknown, ifMatch?: string) => {
    try {
      const path = url.pathname;
      const body = z.record(z.unknown()).parse(raw);
      switch (path) {
        case "/api/update": return buildUpdateStatus(home, current);
        case "/api/update/progress": return readProgress(home);
        case "/api/update/check": {
          const { channel } = config.pick({ channel: true }).parse(body);
          const allowChannelSwitch = channel !== undefined || Object.hasOwn(readConfig(home).updatesRaw, "channel");
          return await checkForUpdates({ home, current, channel, manual: true, allowChannelSwitch });
        }
        case "/api/update/consent":
        case "/api/update/config": {
          const updates = path.endsWith("/consent") ? check.parse(body) : config.parse(body);
          if (!Object.keys(updates).length) throw new StapleError("validation", "Provide an update setting.");
          const withdraw = "followHub" in updates && updates.followHub === false && readConfig(home).config.updates.followHub;
          const saved = updateConfig(home, { updates }).updates;
          if (withdraw) await withdrawFleetReport({ home }).catch(() => {});
          return saved;
        }
        case "/api/update/preview":
        case "/api/update/rollback/preview": {
          z.object({}).strict().parse(body);
          const plan = updatePreview(home, current, path.includes("/rollback/") ? "rollback" : "install");
          return { plan, ticket: tickets.mint(plan) };
        }
        case "/api/update/apply":
        case "/api/update/rollback/apply": {
          const rollback = path.includes("/rollback/");
          const { ticket, digest: echo, ...choices } = (rollback ? confirmation : apply).parse(body);
          const { id, digest } = typeof ticket === "string" ? { id: ticket, digest: echo } : ticket;
          if (!digest) throw new StapleError("validation", "Provide the preview digest with the ticket id.");
          if (echo !== undefined && echo !== digest) throw new StapleError("validation", "The ticket and confirmation digests differ.");
          const plan = tickets.redeem(id, digest, () => updatePreview(home, current, rollback ? "rollback" : "install"));
          return launch(home, plan, choices, digest);
        }
        case "/api/update/cancel": return cancelUpdate(home);
        case "/api/update/prune": return pruneWithLock(home);
        case "/api/update/skip": {
          const { version } = z.object({ version: z.string().nullable() }).strict().parse(body);
          if (version !== null) assertReleaseVersion(version, version.includes("-nightly.") ? "nightly" : "stable");
          return setSkippedVersion(home, version);
        }
        case "/api/update/snooze": {
          const { hours } = z.object({ hours: z.number().positive().max(8760).nullable().default(24) }).strict().parse(body);
          return snoozeUpdate(home, hours);
        }
        case "/api/update/dismiss-notice": {
          const choice = dismiss.parse(body);
          const saved = readUpdateState(home);
          if (choice.version) saved.seenReleaseVersion = choice.version;
          if (choice.clearUpdated) saved.updatedBannerUntil = null;
          if (choice.clearRollback) saved.lastRollback = null;
          writeUpdateState(home, saved);
          return { dismissedNoticeVersion: saved.seenReleaseVersion, updatedBannerUntil: saved.updatedBannerUntil ?? null,
            lastRollback: saved.lastRollback };
        }
        case "/api/update/skills":
        case "/api/update/skills/scan": return discoverSkills();
        case "/api/update/skills/diff": return skillDiff(url.searchParams.get("path"));
        case "/api/update/fleet": {
          const fleet = readCachedFleet(home);
          return fleet && { ...fleet, selfDeviceId: fleetDeviceId(home) };
        }
        case "/api/update/fleet/refresh": {
          const answer = await syncFleet({ home, current });
          return answer.supported ? { ...answer, selfDeviceId: fleetDeviceId(home) } : answer;
        }
        case "/api/update/fleet/policy": {
          const match = /^(?:"(\d+)"|(\d+))$/.exec(ifMatch ?? "");
          const expectedRevision = Number(match?.[1] ?? match?.[2]);
          if (!Number.isSafeInteger(expectedRevision)) throw new StapleError("validation", "Provide the policy revision in If-Match.");
          return await setFleetPolicy(home, fleetSettings.strict().parse(body), { expectedRevision });
        }
        case "/api/update/fleet/trigger": {
          const trigger = z.discriminatedUnion("action", [
            z.object({ action: z.literal("all") }).strict(),
            z.object({ action: z.literal("prioritize"), deviceId: z.string().min(1).max(200) }).strict(),
          ]).parse(body);
          return await (trigger.action === "all" ? triggerFleetUpdateAllNow(home) : prioritizeFleetDevice(home, trigger.deviceId));
        }
        default: throw new StapleError("not_found", "Unknown update route.");
      }
    } catch (error) {
      if (error instanceof z.ZodError) throw new StapleError("validation", error.message);
      throw error;
    }
  };
}
