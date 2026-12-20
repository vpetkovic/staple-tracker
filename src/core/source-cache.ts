import { execFile } from "node:child_process";
import { promisify } from "node:util";

// All source reads share these slots, including picker, detect and background reads.
// Hand the slot directly to a waiter so a new arrival cannot jump the queue.
const execute = promisify(execFile);
const waiting: Array<() => void> = [];
let active = 0;
export async function sourceGit(dir: string, args: string[]): Promise<string> {
  if (active < 4) active++;
  else await new Promise<void>(resolve => waiting.push(resolve));
  try {
    const { stdout } = await execute("git", args, {
      cwd: dir, timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
      // A partial clone must not lazily contact a promisor remote.
      env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined,
        GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_OPTIONAL_LOCKS: "0" },
    });
    return stdout;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

// Coalesce in-flight reads too. Mutable inputs (refs, shallow boundary, config)
// include their file fingerprints in the key. Failed reads are retryable.
export function sourceCache<T>(limit = 256) {
  const entries = new Map<string, Promise<T>>();
  return (key: unknown[], read: () => Promise<T>): Promise<T> => {
    const id = JSON.stringify(key);
    let value = entries.get(id);
    if (value) entries.delete(id);
    else {
      value = read();
      value.catch(() => { if (entries.get(id) === value) entries.delete(id); });
    }
    entries.set(id, value);
    if (entries.size > limit) entries.delete(entries.keys().next().value!);
    return value;
  };
}
