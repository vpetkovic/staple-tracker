import { afterEach, describe, expect, it, vi } from "vitest";
import { PROPERTIES_KEY, readPropertiesOpen, writePropertiesOpen } from "./properties-pref";

afterEach(() => vi.unstubAllGlobals());

describe("Properties preference", () => {
  it("starts closed and stores both choices independently of the record page", () => {
    const values = new Map([["staple:record-details", "open"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => values.get(k), setItem: (k: string, v: string) => values.set(k, v) } });
    expect(readPropertiesOpen()).toBe(false);
    writePropertiesOpen(true);
    expect(readPropertiesOpen()).toBe(true);
    writePropertiesOpen(false);
    expect(readPropertiesOpen()).toBe(false);
    expect(values.get("staple:record-details")).toBe("open");
    values.set(PROPERTIES_KEY, "unexpected");
    expect(readPropertiesOpen()).toBe(false);
  });

  it("works without a browser or when accessing storage itself throws", () => {
    expect(readPropertiesOpen()).toBe(false);
    vi.stubGlobal("window", { get localStorage() { throw new Error("denied"); } });
    expect(readPropertiesOpen()).toBe(false);
    expect(() => writePropertiesOpen(true)).not.toThrow();
  });
});
