import { createHash, randomBytes } from "node:crypto";
import { readConfig } from "../../config/file.js";
import { readCurrent } from "../../install/current.js";
import { CONSENT_TTL_MS, MAX_OUTSTANDING_CONSENTS, type ConsentTicket } from "../cloud/consent.js";
import { StapleError } from "../types.js";
import type { BuildIdentity } from "./compare.js";
import { registryOrigin, type UpdateChannel } from "./config.js";
import { computeUpdatePreflight } from "./preflight.js";
import { assertReleaseVersion } from "./registry.js";
import { previewRollback } from "./rollback.js";
import { readUpdateState, selectedRuntime } from "./state.js";

export function cachedRelease(home: string, channel: UpdateChannel, version?: string) {
  if (version !== undefined) assertReleaseVersion(version, channel);
  const saved = readUpdateState(home);
  if (saved.registry && saved.registry !== registryOrigin(readConfig(home).config.updates.registry)) return;
  const latest = saved.latestByChannel[channel];
  const release = version && latest?.version !== version ? saved.releasesByVersion?.[version] : latest;
  if (!release || release.channel !== channel || (version && release.version !== version)) return;
  assertReleaseVersion(release.version, channel);
  return release;
}

export type UpdateOperation = "install" | "rollback";
export function updatePreview(home: string, current: BuildIdentity, operation: UpdateOperation) {
  const loaded = readConfig(home);
  const config = loaded.config.updates;
  const common = { config, pointer: readCurrent(home), selected: selectedRuntime(home) };
  if (operation === "rollback") return { ...common, operation, ...previewRollback(home, current) };
  const release = cachedRelease(home, config.channel);
  if (!release) throw new StapleError("validation", "Check for updates before previewing a release.");
  const plan = computeUpdatePreflight({ home, current, release, allowChannelSwitch: Object.hasOwn(loaded.updatesRaw, "channel") });
  return { ...common, operation, targetVersion: release.version, ...plan };
}
type Preview = ReturnType<typeof updatePreview>;

export function updateDigest(plan: Preview) {
  // Free space varies on every write (including creating progress.json). Bind the
  // requirement and any space blocker instead. The rest of the plan is server-built.
  return createHash("sha256").update(JSON.stringify(plan, (key, value) =>
    key === "availableBytes" ? undefined : value)).digest("hex");
}

export class UpdateConsentStore {
  private readonly tickets = new Map<string, ConsentTicket>();
  constructor(private readonly now: () => number = Date.now) {}

  get size() {
    const now = this.now();
    for (const [id, ticket] of this.tickets) if (Date.parse(ticket.expiresAt) <= now) this.tickets.delete(id);
    return this.tickets.size;
  }

  mint(plan: Preview): ConsentTicket {
    if (this.size >= MAX_OUTSTANDING_CONSENTS) this.tickets.delete(this.tickets.keys().next().value!);
    const id = randomBytes(32).toString("base64url");
    const ticket = { id, digest: updateDigest(plan), expiresAt: new Date(this.now() + CONSENT_TTL_MS).toISOString() };
    this.tickets.set(id, { ...ticket });
    return ticket;
  }

  redeem(id: string, digest: string, rebuild: () => Preview): Preview {
    const ticket = this.tickets.get(id);
    this.tickets.delete(id);
    if (!ticket || Date.parse(ticket.expiresAt) <= this.now()) {
      throw new StapleError("conflict", "Unknown, expired or used update ticket. Preview again.");
    }
    if (ticket.digest !== digest) throw new StapleError("validation", "Confirmation does not match the preview.");
    const plan = rebuild();
    if (updateDigest(plan) !== digest) throw new StapleError("conflict", "The update plan changed. Preview again.");
    return plan;
  }
}
