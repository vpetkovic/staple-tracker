import { cp, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const worker = resolve(import.meta.dirname, "..");
const output = resolve(process.argv[2] ?? join(worker, "dist"));
await mkdir(output, { recursive: true });
await build({
  entryPoints: [join(worker, "src/node.ts")],
  outfile: join(output, "server.mjs"),
  bundle: true,
  platform: "node",
  target: "node22.16",
  format: "esm",
});
await cp(join(worker, "migrations"), join(output, "migrations"), { recursive: true });
