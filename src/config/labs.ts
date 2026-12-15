/**
 * This computer's experiments, as the Labs evaluator reads them (`FlagSources.computer`).
 *
 * A gate asks on hot paths (a command, an MCP call, a page poll), so the parsed `labs` map is
 * kept per `config.json` and reused while the file is unchanged (`configFileFingerprint`): one
 * `stat` per reader, no read or parse. A config that cannot be read is not an error here, it is
 * a store that cannot be read: every computer flag answers `unreadable` with the file's own
 * refusal, and so reads as off. `staple config` and every write still refuse the file outright.
 */
import { flagRecordReader, type FlagStoreReader, type StoredFlagRead } from "../core/labs-registry.js";
import { configFileFingerprint, configPath, readConfig } from "./file.js";

type Parsed = { readonly labs: Readonly<Record<string, unknown>> } | { readonly refusal: string };

const cache = new Map<string, { fingerprint: string; parsed: Parsed }>();

function parse(home: string): Parsed {
  const path = configPath(home);
  let fingerprint: string;
  try {
    fingerprint = configFileFingerprint(path);
  } catch (error) {
    cache.delete(path);
    return { refusal: error instanceof Error ? error.message : String(error) };
  }
  const hit = cache.get(path);
  if (hit && hit.fingerprint === fingerprint) return hit.parsed;
  let parsed: Parsed;
  try {
    parsed = { labs: readConfig(home).labsRaw };
  } catch (error) {
    parsed = { refusal: error instanceof Error ? error.message : String(error) };
  }
  // Stamped with the fingerprint taken BEFORE the read: a write that lands in between leaves a
  // newer file than this stamp, so the next reader reads it again rather than keeping this one.
  cache.set(path, { fingerprint, parsed });
  return parsed;
}

/**
 * A reader over `<home>/config.json`'s `labs`, as it stands now. Read once per request or
 * command and hand it to every flag evaluated there, as a store's settings snapshot is.
 */
export function computerFlagReader(home: string): FlagStoreReader {
  const parsed = parse(home);
  if ("refusal" in parsed) {
    const read: StoredFlagRead = { state: "unreadable", reason: parsed.refusal };
    return { read: () => read };
  }
  return flagRecordReader(parsed.labs);
}

/** Tests only: forget every parsed `config.json`. */
export function resetComputerFlagCache(): void {
  cache.clear();
}
