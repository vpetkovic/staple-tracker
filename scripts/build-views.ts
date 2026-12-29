/**
 * Build staple's MCP Apps views: one self-contained HTML file per view.
 *
 *   npm run build:views            -> src/views/dist/<name>.html
 *
 * Each `src/views/<name>/index.html` is a Vite entry. A host renders a view in a sandboxed
 * frame whose content security policy allows inline script and style and no network at all,
 * so the build inlines the script and the stylesheet into the page and inlines every asset
 * as a data URL. The result is checked: a view that still references a file is an error here,
 * not a blank frame in someone's thread.
 *
 * `src/mcp-views.ts` names the views the server serves; every one of them must be built.
 * `scripts/build-package.ts` copies the output into the package as `views/`.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build, type Plugin } from "vite";
import { VIEWS } from "../src/mcp-views.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const VIEWS_SOURCE_DIR = join(repoRoot, "src", "views");
export const VIEWS_DIST_DIR = join(VIEWS_SOURCE_DIR, "dist");

/** A host refuses a view resource larger than this (the MCP Apps reference hosts use 5 MB). */
const MAX_VIEW_BYTES = 5 * 1024 * 1024;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Inline the entry chunk and its stylesheet into the page, then drop them from the output.
 * `</script` inside the code is escaped so the inline script cannot end early. `<!--` cannot
 * be escaped the same way (`\!` is a syntax error in a unicode regex), and with a `<script`
 * after it the HTML parser would swallow the rest of the page, so code holding it fails the
 * build instead.
 */
function singleFile(packages: Set<string>): Plugin {
  return {
    name: "staple-single-file-view",
    enforce: "post",
    generateBundle(_options, bundle) {
      const page = Object.values(bundle).find((item) => item.type === "asset" && item.fileName.endsWith(".html"));
      if (!page || page.type !== "asset") throw new Error("the view build produced no HTML page");
      let html = String(page.source);
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item === page) continue;
        const pattern = escapeRegExp(fileName);
        if (item.type === "chunk") {
          for (const id of Object.keys(item.modules)) {
            const name = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1];
            if (name) packages.add(name);
          }
          const tag = new RegExp(`<script\\b[^>]*\\bsrc="(?:\\./|/)?${pattern}"[^>]*></script>`);
          if (!tag.test(html)) throw new Error(`the view build emitted a script the page does not load: ${fileName}`);
          if (item.code.includes("<!--")) {
            throw new Error(`${fileName} contains "<!--", which an inline script cannot hold safely`);
          }
          const code = item.code.replace(/<\/script/gi, "<\\/script");
          html = html.replace(tag, () => `<script type="module">${code}</script>`);
        } else if (fileName.endsWith(".css")) {
          const tag = new RegExp(`<link\\b[^>]*\\bhref="(?:\\./|/)?${pattern}"[^>]*>`);
          if (!tag.test(html)) throw new Error(`the view build emitted a stylesheet the page does not load: ${fileName}`);
          const css = String(item.source).replace(/<\/style/gi, "<\\/style");
          html = html.replace(tag, () => `<style>${css}</style>`);
        } else {
          throw new Error(`the view build emitted a separate file, which a sandboxed host cannot load: ${fileName}`);
        }
        delete bundle[fileName];
      }
      page.source = html;
    },
  };
}

/** The checks that make "one self-contained file" true rather than hoped for. */
function verifySelfContained(name: string, html: string): void {
  // The markup and the stylesheets, without the script's own text (its strings are not tags).
  const markup = html.replace(/<script type="module">[\s\S]*?<\/script>/g, '<script type="module"></script>');
  if (markup === html) throw new Error(`view "${name}" has no inline script`);
  // Any attribute that loads something, quoted either way or not at all, unless it is a data: URL.
  const external =
    /<[a-z][^>]*?\s(?:src|href|srcset|poster|data|action)\s*=\s*(?:"(?!data:|#)[^"]+"|'(?!data:|#)[^']+'|(?!["'])(?!data:|#)[^\s>]+)/i.exec(markup);
  if (external) throw new Error(`view "${name}" still references a file: ${external[0]}`);
  const styles = [...markup.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join("\n");
  const cssUrl = /url\(\s*['"]?(?!data:|#)[^'")\s]+/i.exec(styles);
  if (cssUrl) throw new Error(`view "${name}" still references a file from CSS: ${cssUrl[0]}`);
  const bytes = Buffer.byteLength(html);
  if (bytes > MAX_VIEW_BYTES) throw new Error(`view "${name}" is ${bytes} bytes, over the ${MAX_VIEW_BYTES}-byte limit hosts apply`);
}

async function buildView(name: string, outDir: string, packages: Set<string>): Promise<string> {
  const scratch = mkdtempSync(join(tmpdir(), `staple-view-${name}-`));
  try {
    await build({
      configFile: false,
      root: join(VIEWS_SOURCE_DIR, name),
      base: "./",
      logLevel: "warn",
      plugins: [singleFile(packages)],
      build: {
        outDir: scratch,
        emptyOutDir: true,
        target: "es2022",
        // Every asset becomes a data URL: the frame has no origin to fetch from.
        assetsInlineLimit: () => true,
        cssCodeSplit: false,
        modulePreload: false,
        reportCompressedSize: false,
        rollupOptions: { output: { inlineDynamicImports: true } },
      },
    });
    const html = readFileSync(join(scratch, "index.html"), "utf8");
    verifySelfContained(name, html);
    const file = join(outDir, `${name}.html`);
    writeReplacing(file, html);
    return file;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Written beside the target and renamed over it, so a reader never sees half a file. The
 * suite reruns this build while other workers read the output. The temporary name carries
 * the pid, so two builds running at once do not write into the same temporary file.
 */
function writeReplacing(file: string, text: string): void {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, file);
}

/** Beside the views: the npm packages compiled into them, for the package's notices. */
export const VIEW_PACKAGES_FILE = "packages.json";
const VIEW_STAMP_FILE = ".build-stamp";

function collectSourceFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "dist" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectSourceFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
}

export function computeViewsFingerprint(): string {
  const files: string[] = [
    join(repoRoot, "src", "mcp-views.ts"),
    join(repoRoot, "scripts", "build-views.ts"),
    join(repoRoot, "package-lock.json"),
  ];
  collectSourceFiles(VIEWS_SOURCE_DIR, files);
  const hash = createHash("sha256");
  for (const file of files.sort()) {
    hash.update(relative(repoRoot, file));
    hash.update("\0");
    if (existsSync(file)) hash.update(readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function readCachedViews(outDir: string, fingerprint: string): { files: string[]; packages: string[] } | null {
  const stampPath = join(outDir, VIEW_STAMP_FILE);
  const packagesPath = join(outDir, VIEW_PACKAGES_FILE);
  if (!existsSync(stampPath) || !existsSync(packagesPath)) return null;
  try {
    if (readFileSync(stampPath, "utf8").trim() !== fingerprint) return null;
    const files = VIEWS.map((view) => join(outDir, `${view.name}.html`));
    if (files.some((file) => !existsSync(file))) return null;
    const packages = JSON.parse(readFileSync(packagesPath, "utf8")) as string[];
    if (!Array.isArray(packages)) return null;
    return { files, packages };
  } catch {
    return null;
  }
}

/**
 * Build every view `src/mcp-views.ts` names into `outDir` (default `src/views/dist/`), and
 * record the npm packages compiled into them in `packages.json` beside them.
 */
export async function buildViews(
  options: { outDir?: string; force?: boolean } = {},
): Promise<{ files: string[]; packages: string[]; cached?: boolean }> {
  const outDir = resolve(options.outDir ?? VIEWS_DIST_DIR);
  mkdirSync(outDir, { recursive: true });
  const fingerprint = computeViewsFingerprint();
  if (!options.force) {
    const cached = readCachedViews(outDir, fingerprint);
    if (cached) return { ...cached, cached: true };
  }
  const packages = new Set<string>();
  // The views share nothing but the package list, so they build at once; `files` keeps their order.
  const files = await Promise.all(VIEWS.map((view) => buildView(view.name, outDir, packages)));
  const sorted = [...packages].sort();
  writeReplacing(join(outDir, VIEW_PACKAGES_FILE), `${JSON.stringify(sorted, null, 2)}\n`);
  writeReplacing(join(outDir, VIEW_STAMP_FILE), `${fingerprint}\n`);
  return { files, packages: sorted, cached: false };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: "string" }, force: { type: "boolean" } } });
  const { files, packages, cached } = await buildViews({
    ...(values.out === undefined ? {} : { outDir: values.out }),
    ...(values.force ? { force: true } : {}),
  });
  console.log(`bundled ${packages.length} packages${cached ? " (cached)" : ""}: ${packages.join(", ")}`);
  for (const file of files) {
    console.log(`built ${relative(repoRoot, file)} (${Math.round(Buffer.byteLength(readFileSync(file)) / 1024)} KB)`);
  }
}
