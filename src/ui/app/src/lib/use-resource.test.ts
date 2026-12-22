/**
 * What `useResource` itself holds across a change of scope, a failed read and a signed-out
 * read. The suite has no DOM, so React's four hooks the read uses are replaced by a small
 * runtime: one render is one call of the hook, and the effects it scheduled run after it,
 * as React runs them. Everything else is the real `useResource` and the real `readFor`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "./api";
import { useResource } from "./useStaple";

const runtime = vi.hoisted(() => {
  let slots = new Map<number, unknown>();
  let cursor = 0;
  let pending: Array<() => void> = [];
  type Effect = { deps: readonly unknown[]; cleanup: (() => void) | void };
  const slot = <T>(make: () => T): [number, T] => {
    const i = cursor++;
    if (!slots.has(i)) slots.set(i, make());
    return [i, slots.get(i) as T];
  };
  const hooks = {
    useState<T>(init: T | (() => T)) {
      const [i, value] = slot(() => (typeof init === "function" ? (init as () => T)() : init));
      const set = (next: T | ((prev: T) => T)) => {
        const prev = slots.get(i) as T;
        slots.set(i, typeof next === "function" ? (next as (prev: T) => T)(prev) : next);
      };
      return [value, set] as const;
    },
    useRef<T>(init: T) {
      return slot(() => ({ current: init }))[1];
    },
    useContext<T>(ctx: { _currentValue?: T }) {
      return ctx._currentValue as T;
    },
    useCallback<T>(fn: T) {
      return slot(() => fn)[1];
    },
    useMemo<T>(make: () => T, deps: readonly unknown[]) {
      const i = cursor++;
      const prev = slots.get(i) as { deps: readonly unknown[]; value: T } | undefined;
      if (prev && deps.length === prev.deps.length && deps.every((dep, k) => Object.is(dep, prev.deps[k]))) return prev.value;
      const value = make();
      slots.set(i, { deps, value });
      return value;
    },
    useEffect(effect: () => (() => void) | void, deps: readonly unknown[]) {
      const i = cursor++;
      const prev = slots.get(i) as Effect | undefined;
      if (prev && deps.length === prev.deps.length && deps.every((dep, k) => Object.is(dep, prev.deps[k]))) return;
      pending.push(() => {
        if (prev?.cleanup) prev.cleanup();
        slots.set(i, { deps, cleanup: effect() });
      });
    },
  };
  return {
    hooks,
    render<T>(hook: () => T): T {
      cursor = 0;
      pending = [];
      const out = hook();
      for (const run of pending) run();
      return out;
    },
    reset() {
      slots = new Map();
    },
  };
});

vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), ...runtime.hooks }));

const failure = new Error("database is locked");
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Stands in for the poll's data version: every `show` is a fresh read. */
let version = 0;

/** The page on `scope`, reading with `load`: the read as the page sees it once it has answered. */
async function show<T>(scope: string | undefined, load: () => Promise<T>, onAuthError: (error: AuthError) => void = () => {}) {
  version += 1;
  const deps = [scope, version];
  const read = () => runtime.render(() => useResource(load, deps, onAuthError, scope));
  const asked = read();
  await settle();
  return { asked, answered: read() };
}

afterEach(() => runtime.reset());

describe("useResource across a change of scope", () => {
  it("never shows the previous scope's rows when the next scope's read fails", async () => {
    expect((await show("app", async () => ["APP-1"])).answered.data).toEqual(["APP-1"]);

    const { asked, answered } = await show("web", async () => Promise.reject(failure));
    expect(asked).toMatchObject({ data: undefined, error: undefined, loading: true });
    expect(answered).toMatchObject({ data: undefined, error: failure, loading: false });
  });

  it("keeps the rows when a refetch in the same scope fails, with the failure beside them", async () => {
    await show("app", async () => ["APP-1"]);
    const { answered } = await show("app", async () => Promise.reject(failure));
    expect(answered).toMatchObject({ data: ["APP-1"], error: failure, loading: false });
  });

  it("clears an earlier failure when the next read answers", async () => {
    await show("app", async () => ["APP-1"]);
    await show("app", async () => Promise.reject(failure));
    const { answered } = await show("web", async () => ["WEB-1"]);
    expect(answered).toMatchObject({ data: ["WEB-1"], error: undefined, loading: false });
  });

  it("keeps the rows when a refetch fails for a read with no scope", async () => {
    let fail = false;
    const load = async () => (fail ? Promise.reject(failure) : ["APP-1"]);
    const read = (version: number) => runtime.render(() => useResource(load, [version], () => {}));
    read(1);
    await settle();
    fail = true;
    read(2);
    await settle();
    expect(read(2)).toMatchObject({ data: ["APP-1"], error: failure, loading: false });
  });

  it("hands a signed-out read to the shell and answers nothing for the new scope", async () => {
    await show("app", async () => ["APP-1"]);
    const signedOut = new AuthError(401, "unauthorized", "sign in again");
    const onAuthError = vi.fn();
    const { answered } = await show("web", async () => Promise.reject(signedOut), onAuthError);
    expect(onAuthError).toHaveBeenCalledWith(signedOut);
    expect(answered).toMatchObject({ data: undefined, error: undefined, loading: true });
  });

  it("aborts an in-flight read when deps change and ignores AbortError", async () => {
    const signals: AbortSignal[] = [];
    const load = (signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      return new Promise<string[]>((resolve, reject) => {
        if (signals.length === 1) {
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          return;
        }
        resolve(["SECOND"]);
      });
    };
    const read = (ver: number) => runtime.render(() => useResource(load, [ver], () => {}));
    read(1);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);
    read(2);
    expect(signals[0]!.aborted).toBe(true);
    await settle();
    expect(read(2)).toMatchObject({ data: ["SECOND"], error: undefined, loading: false });
  });
});

describe("useResource identity", () => {
  it("hands back the same object while nothing about the read changed", async () => {
    const rows = ["A"];
    const read = (ver: number) => runtime.render(() => useResource(() => Promise.resolve(rows), [ver], () => {}, "ws"));
    read(1);
    await settle();
    const first = read(1);
    expect(first).toMatchObject({ data: rows, loading: false });
    expect(read(1)).toBe(first);
  });

  it("treats the same answer to a refetch as no change", async () => {
    const constant = { q: "", ids: [] as string[] };
    const read = (ver: number) => runtime.render(() => useResource(() => Promise.resolve(constant), [ver], () => {}, "ws"));
    read(1);
    await settle();
    const first = read(1);
    read(2);
    await settle();
    expect(read(2)).toBe(first);
  });
});
