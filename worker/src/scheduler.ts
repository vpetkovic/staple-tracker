import { CATCH_UP_MINUTES } from "./catch-up.js";

/** The scheduled handler already logs failures. Skip a tick while its predecessor is running. */
export function schedule(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (running) return;
    running = run().finally(() => { running = undefined; });
  }, CATCH_UP_MINUTES * 60_000);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
