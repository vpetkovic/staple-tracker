/**
 * Usage & budget after its first read: a failed re-read is said, not swallowed.
 *
 * The section draws `loadError` only before anything loaded. After that the panel stays on the
 * last status, and a failed Refresh (or the re-read every action ends with) used to stop the
 * spinner and say nothing, sometimes under the previous action's "done" notice.
 */
import { describe, expect, it } from "vitest";
import type { TelemetryApi } from "./telemetry-controller";
import { createTelemetryController } from "./telemetry-controller";

function api(status: () => Promise<unknown>): TelemetryApi {
  const never = () => Promise.reject(new Error("not used"));
  return {
    status,
    plan: never,
    apply: never,
    collect: never,
    capture: never,
    live: never,
    bind: never,
    unbind: never,
    writeOrigins: async () => undefined,
  } as unknown as TelemetryApi;
}

describe("Usage & budget re-reads", () => {
  it("keeps the last status and says the re-read failed", async () => {
    let fail = false;
    const loaded = { budgetCapture: false, bindings: [] };
    const controller = createTelemetryController(
      api(async () => {
        if (fail) throw new Error("The server did not answer.");
        return loaded;
      }),
      { remote: false },
    );
    await controller.reload();
    expect(controller.get().status).toBe(loaded);

    fail = true;
    await controller.reload();
    const state = controller.get();
    expect(state.status).toBe(loaded);
    expect(state.notice?.tone).toBe("error");
    expect(state.notice?.text).toContain("Couldn't read Usage again");
    expect(state.notice?.text).toContain("The server did not answer.");

    // The next good read takes the warning down: fresh figures under "may be out of date" would lie.
    fail = false;
    await controller.reload();
    expect(controller.get().notice).toBeNull();
    expect(controller.get().loadError).toBeNull();
  });

  it("before the first read, the failure is the section's load error and no notice", async () => {
    const controller = createTelemetryController(api(() => Promise.reject(new Error("down"))), { remote: false });
    await controller.reload();
    expect(controller.get().status).toBeNull();
    expect(controller.get().loadError).toContain("down");
    expect(controller.get().notice).toBeNull();
  });
});
