import { readFileSync, writeFileSync } from "node:fs";

// Release tags own published versions; never commit these workspace-only edits.
const tag = process.env.RELEASE_TAG ?? "";
if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)) {
  throw new Error("Expected RELEASE_TAG to be a stable version such as v0.3.0");
}

const version = tag.slice(1);
const source = JSON.parse(readFileSync("package.json", "utf8"));
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
source.version = version;
lock.version = version;
lock.packages[""].version = version;
writeFileSync("package.json", `${JSON.stringify(source, null, 2)}\n`);
writeFileSync("package-lock.json", `${JSON.stringify(lock, null, 2)}\n`);
console.log(`Prepared staple-cli ${version} from ${tag}`);
