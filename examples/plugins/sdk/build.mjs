// Run from the plugin directory with Node 22.13+ and tar. No package install.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const sdk = stripTypeScriptTypes(readFileSync(new URL("./index.ts", import.meta.url), "utf8"));
const plugin = readFileSync("plugin.mjs", "utf8");
mkdirSync("dist", { recursive: true });
for (const file of ["staple-plugin.json", "LICENSE"]) copyFileSync(file, "dist/" + file);
writeFileSync("dist/main.mjs", [sdk, plugin, "register({ serve, PluginError });", ""].join("\n"));
execFileSync(process.execPath, ["--check", "dist/main.mjs"]);
execFileSync("tar", ["-czf", "staple-plugin.tgz", "-C", "dist", "staple-plugin.json", "main.mjs", "LICENSE"]);
