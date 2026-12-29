import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { StapleError } from "../core/types.js";

/** Verify opaque data too, including snapshots from a newer Staple. A link
 * could still target the retained home after the locator changes. */
export function verifyPluginHomeMove(from: string, to: string) {
  const failure = new StapleError("conflict", "Cannot verify the plugin files. Check permissions and links in the old home and retry.");
  function compare(source: string, copy: string) {
    const a = lstatSync(source);
    const b = lstatSync(copy);
    if ((a.mode & 0o777) !== (b.mode & 0o777)) throw failure;
    if (a.isDirectory() && b.isDirectory()) {
      const names = readdirSync(source);
      if (names.length !== readdirSync(copy).length) throw failure;
      for (const name of names) compare(join(source, name), join(copy, name));
    } else if (!a.isFile() || !b.isFile() || a.size !== b.size || !readFileSync(source).equals(readFileSync(copy))) {
      throw failure;
    }
  }
  try {
    const source = join(from, "plugins");
    const copy = join(to, "plugins");
    if (lstatSync(source, { throwIfNoEntry: false }) || lstatSync(copy, { throwIfNoEntry: false })) compare(source, copy);
  } catch { throw failure; }
}
