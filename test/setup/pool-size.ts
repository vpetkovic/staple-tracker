/**
 * How many vitest workers a run outside CI may use.
 *
 * Vitest opens one worker per core. Here a worker with the CLI and browser processes its
 * tests spawn peaks near 900 MB and keeps more than one core busy, so 16 workers on a
 * 16-core, 28 GB machine that is also running coding agents ran it out of memory: the
 * kernel killed a 3.4 GB worker once, and an unrelated agent's session another time.
 *
 * So a run takes at most half the cores, no more than the cores that are idle now, and one
 * worker per 1.5 GB the system can still give out. It always gets one. `--maxWorkers=N`
 * and `STAPLE_TEST_WORKERS=N` override it.
 */
import { availableParallelism, loadavg } from "node:os";

const BYTES_PER_WORKER = 1.5 * 1024 ** 3;

export interface Machine {
  readonly cores: number;
  /** One-minute load average; 0 where the platform has none (Windows). */
  readonly load: number;
  readonly availableBytes: number;
}

export function localWorkers({ cores, load, availableBytes }: Machine): number {
  const cap = Math.min(cores / 2, cores - load, availableBytes / BYTES_PER_WORKER);
  return Math.max(1, Math.floor(cap));
}

export function thisMachine(): Machine {
  return { cores: availableParallelism(), load: loadavg()[0] ?? 0, availableBytes: process.availableMemory() };
}
