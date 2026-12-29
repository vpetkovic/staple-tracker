import { lstatSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../config/atomic.js";
import { pluginPaths } from "../core/plugins/paths.js";
import { movedSnapshots } from "../core/plugins/snapshot.js";
import { assertWorkspaceKey, databaseKeyHash } from "../core/plugins/workspace-key.js";
import { StapleError } from "../core/types.js";

// Only a deliberate home move transfers approval. Pair each regular file with
// its own copy by relative path. Never follow links to external databases.
function movedKeys(from: string, to: string) {
  const suffixes = new Map<string, string>();
  function visit(source: string, copy: string) {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const old = join(source, entry.name), next = join(copy, entry.name);
      if (entry.isDirectory()) visit(old, next);
      else if (entry.isFile() && lstatSync(next).isFile()) suffixes.set(databaseKeyHash(old), databaseKeyHash(next));
    }
  }
  visit(from, to);
  return (key: string) => {
    const hash = suffixes.get(key.slice(-12));
    if (!hash || !/^(slug|repo)-/.test(key)) return key;
    assertWorkspaceKey(key);
    return key.slice(0, -12) + hash;
  };
}

/** Check the unmodified copy first, including opaque records and links.
 * Only the destination is re-keyed. Verify again with the exact expected
 * names and contents before allowing the locator to change. */
export function verifyPluginHomeMove(from: string, to: string) {
  const failure = new StapleError("conflict", "Cannot verify the plugin files. Check permissions and links in the old home and retry.");
  const renames = new Map<string, string>();
  const changes = new Map<string, string>();
  function compare(source: string, copy: string) {
    const a = lstatSync(source);
    const b = lstatSync(copy);
    if ((a.mode & 0o777) !== (b.mode & 0o777)) throw failure;
    if (a.isDirectory() && b.isDirectory()) {
      const names = readdirSync(source);
      if (names.length !== readdirSync(copy).length) throw failure;
      for (const name of names) {
        const target = join(copy, name);
        compare(join(source, name), renames.get(target) ?? target);
      }
    } else {
      if (!a.isFile() || !b.isFile()) throw failure;
      const expected = changes.get(copy);
      if (!(expected === undefined ? readFileSync(source) : Buffer.from(expected)).equals(readFileSync(copy))) throw failure;
    }
  }
  function rename(path: string, next: string) {
    if (path === next) return;
    if (lstatSync(next, { throwIfNoEntry: false })) throw failure;
    renameSync(path, next);
    renames.set(path, next);
  }
  try {
    const source = pluginPaths(from);
    const copy = pluginPaths(to);
    if (!lstatSync(source.root, { throwIfNoEntry: false }) && !lstatSync(copy.root, { throwIfNoEntry: false })) return;
    compare(source.root, copy.root);
    const keyFor = movedKeys(from, to);
    for (const root of [copy.workspaces, copy.state, copy.cursors]) {
      if (!lstatSync(root, { throwIfNoEntry: false })) continue;
      for (const key of readdirSync(root)) rename(join(root, key), join(root, keyFor(key)));
    }
    for (const { path, name, text } of movedSnapshots(copy, keyFor)) {
      const target = join(dirname(path), name);
      rename(path, target);
      writeFileAtomic(target, text, { mode: lstatSync(target).mode & 0o777 });
      changes.set(target, text);
    }
    if (renames.size || changes.size) compare(source.root, copy.root);
  } catch { throw failure; }
}
