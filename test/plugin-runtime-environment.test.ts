import { expect, it } from "vitest";
import { pluginEnvironment, redactStream } from "../src/core/plugins/environment.js";

it("passes OS essentials and configured names only, refusing reserved and unset variables", () => {
  const source = { PYTHONDONTWRITEBYTECODE: "other", HOME: "/demo", LANG: "C", PATH: "/bin", OTHER: "unused", TEST_KEY: "dummy", STAPLE_AGENT: "agent",
    GITHUB_TOKEN: "dummy", GH_TOKEN: "dummy", SSH_AUTH_SOCK: "socket", NODE_OPTIONS: "unsafe", HTTPS_PROXY: "proxy" };
  expect(pluginEnvironment("demo.tools", ["TEST_KEY"], source).env).toEqual({
    PYTHONDONTWRITEBYTECODE: "1", HOME: "/demo", LANG: "C", PATH: "/bin", TEST_KEY: "dummy",
  });
  expect(() => pluginEnvironment("demo.tools", ["MISSING_VAR"], source)).toThrow(/demo.tools.*MISSING_VAR/);
  for (const name of ["PYTHONDONTWRITEBYTECODE", "STAPLE_AGENT", "GITHUB_TOKEN", "GH_TOKEN", "SSH_AUTH_SOCK", "NODE_OPTIONS"])
    expect(() => pluginEnvironment("demo.tools", [name], source)).toThrow(/demo.tools/);
});
it("redacts multiple configured values across every chunk boundary, including split Unicode", () => {
  const data = Buffer.from("prefix abcdef abc ☃️ end");
  for (let i = 0; i < data.length; i++) {
    const redact = redactStream(["abc", "abcdef", "☃️"]);
    expect(redact(data.subarray(0, i)) + redact(data.subarray(i)) + redact()).toBe("prefix [redacted] [redacted] [redacted] end");
  }
});
