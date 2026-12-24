export interface BuildIdentity {
  channel: "stable" | "nightly" | "dev";
  version: string;
  commit?: string | null;
  workspaceSchema?: number;
  hubSchema?: number;
}

export interface BuildComparison {
  relation: "upgrade" | "downgrade" | "same" | "channel_mismatch" | "invalid";
  isUpdate: boolean;
  channelSwitch: boolean;
  schemaAheadWarning: boolean;
}

const SHA = /^[a-f0-9]{40}$/i;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/;

function parse({ version, channel }: BuildIdentity) {
  if (typeof version !== "string") return null;
  const match = VERSION.exec(version);
  if (!match) return null;
  const prerelease = match[4]?.split(".") ?? [];
  if (prerelease.some(part => /^0\d+$/.test(part))) return null;
  if (channel === "nightly") {
    const [name, date = "", sequence = ""] = prerelease;
    if (name !== "nightly" || prerelease.length !== 3 || !/^\d{8}$/.test(date) || !/^\d+$/.test(sequence)) return null;
    const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
    const day = new Date(iso);
    if (isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== iso) return null;
  } else if (channel === "stable") {
    if (prerelease.length) return null;
  } else if (channel !== "dev") return null;
  return { core: match.slice(1, 4), prerelease };
}

// No Number coercion: two long numeric identifiers can differ below its precision.
function compareParts(left: string[], right: string[]): number {
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const a = left[i]!;
    const b = right[i]!;
    if (a === b) continue;
    const numericA = /^\d+$/.test(a);
    const numericB = /^\d+$/.test(b);
    if (numericA !== numericB) return numericA ? -1 : 1;
    if (numericA && a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : 1;
  }
  return left.length - right.length;
}

function comparePrereleases(candidate: string[], current: string[]): number {
  // A final release outranks every prerelease of that version.
  if (!candidate.length) return current.length ? 1 : 0;
  if (!current.length) return -1;
  return compareParts(candidate, current);
}

/**
 * A matching full SHA is authoritative even when labels differ. A missing SHA
 * permits version comparison, while a supplied but malformed SHA fails closed.
 * Unknown schema levels warrant the same caution as a known regression.
 */
export function compareBuilds(
  current: BuildIdentity,
  candidate: BuildIdentity,
  options: { allowChannelSwitch?: boolean } = {},
): BuildComparison {
  const channelSwitch = current.channel !== candidate.channel && options.allowChannelSwitch === true;
  const result = { isUpdate: false, channelSwitch, schemaAheadWarning: false };
  if (typeof current.commit === "string" && SHA.test(current.commit) &&
      typeof candidate.commit === "string" && current.commit.toLowerCase() === candidate.commit.toLowerCase()) {
    return { ...result, relation: "same" };
  }
  if (current.channel !== candidate.channel && !channelSwitch) return { ...result, relation: "channel_mismatch" };
  const from = parse(current);
  const to = parse(candidate);
  if (!from || !to || [current.commit, candidate.commit].some(c => c != null && (typeof c !== "string" || !SHA.test(c)))) {
    return { ...result, relation: "invalid" };
  }

  const order = compareParts(to.core, from.core) || comparePrereleases(to.prerelease, from.prerelease);
  const schemaAheadWarning = current.channel === "nightly" && candidate.channel === "stable" &&
    (["workspaceSchema", "hubSchema"] as const).some(key =>
      current[key] === undefined || candidate[key] === undefined || current[key] > candidate[key]);
  return {
    relation: order > 0 ? "upgrade" : order < 0 ? "downgrade" : "same",
    isUpdate: order > 0,
    channelSwitch,
    schemaAheadWarning,
  };
}
