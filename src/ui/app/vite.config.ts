import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolveHome } from "../../config/home.js";

/**
 * Collect the exact lucide-react icon files imported by app source code (excluding the
 * lazy `icon-previews.generated.ts` catalog of 1,792 icons). Grouping these ~200 shared
 * UI icons into one small `chunk-icons` bundle collapses dozens of <2 KB micro-chunks
 * without pulling the 493 KB preview catalog out of its own lazy chunk.
 */
function collectAppLucideIconFiles(appRoot: string): Set<string> {
  const iconNames = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        /\.(ts|tsx)$/.test(entry.name) &&
        !entry.name.endsWith(".test.ts") &&
        !entry.name.endsWith(".test.tsx") &&
        entry.name !== "icon-previews.generated.ts"
      ) {
        const text = readFileSync(full, "utf8");
        for (const match of text.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']lucide-react["']/g)) {
          for (const part of match[1]!.split(",")) {
            const name = part.replace(/\btype\b/g, "").trim().split(/\s+as\s+/)[0]?.trim();
            if (name) iconNames.add(name);
          }
        }
      }
    }
  };
  try {
    walk(join(appRoot, "src"));
    const barrel = readFileSync(
      join(appRoot, "../../../node_modules/lucide-react/dist/esm/lucide-react.mjs"),
      "utf8",
    );
    const files = new Set<string>();
    for (const match of barrel.matchAll(/export\s*\{([^}]+)\}\s*from\s*['"]\.\/icons\/([^'"]+)['"]/g)) {
      const exportsList = match[1]!;
      const file = match[2]!;
      for (const alias of exportsList.matchAll(/\bas\s+(\w+)/g)) {
        if (iconNames.has(alias[1]!)) {
          files.add(file);
          break;
        }
      }
    }
    return files;
  } catch {
    return new Set();
  }
}

const APP_ROOT = fileURLToPath(new URL(".", import.meta.url));
const APP_LUCIDE_ICON_FILES = collectAppLucideIconFiles(APP_ROOT);

/**
 * Dev-only mirror of the loopback courtesy `src/ui/server.ts` extends to its own
 * page: a tokenless visit to the dev server redirects to `/?token=…` using the
 * CLI's persistent `<staple home>/ui-token`, so plain http://localhost:4401 just
 * works. The home comes from `resolveHome()` — the one sanctioned resolver — so a
 * relocated or STAPLE_HOME-overridden home is honoured. The token is read per
 * request (rotation needs no vite restart) and the plugin never runs at build
 * time, so nothing token-shaped can reach the bundle.
 */
function seedUiToken(): Plugin {
  return {
    name: "staple-seed-ui-token",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname !== "/" || url.searchParams.has("token")) return next();
        let token: string;
        try {
          token = readFileSync(join(resolveHome().path, "ui-token"), "utf8").trim();
        } catch {
          return next(); // no token file: fall through to the app's token screen
        }
        url.searchParams.set("token", token);
        res.writeHead(302, { Location: url.pathname + url.search });
        res.end();
      });
    },
  };
}

/**
 * The app builds to `src/ui/app/dist/`, which `src/ui/server.ts` serves off disk.
 * Nothing here runs at `staple ui` time — the bundle is a static artifact, which is
 * why every package this config touches is a devDependency.
 *
 * `base: "./"` keeps asset URLs relative so the page does not care what path it is
 * mounted at, and the dev server proxies /api to a `staple ui` you started yourself
 * (the token still comes from that process's printed URL).
 */
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [react(), tailwindcss(), seedUiToken()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        /*
         * THE FIRST BUNDLE IS `index-<hash>`, AND ONLY IT. The page opens on Tasks; every
         * other view, the drawer and the dialogs load as `chunk-<name>-<hash>` files the
         * first time they are shown. Without the prefix a lazy chunk cut from a module named
         * `index` would be named like the entry, and nothing reading the output (the package
         * check, a size budget) could tell them apart.
         */
        chunkFileNames: "assets/chunk-[name]-[hash].js",
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css")) && !asset.names.includes("index.css")
            ? "assets/chunk-[name]-[hash][extname]"
            : "assets/[name]-[hash][extname]",
        // Collapse dozens of tiny (<2 KB) shared icon/helper micro-chunks into larger chunks
        // without pulling lazy views, dialogs, or icon-previews.generated into the initial bundle.
        experimentalMinChunkSize: 10_000,
        manualChunks(id) {
          const marker = "/node_modules/lucide-react/dist/esm/icons/";
          const idx = id.indexOf(marker);
          if (idx !== -1) {
            const file = id.slice(idx + marker.length);
            if (APP_LUCIDE_ICON_FILES.has(file)) return "icons";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 4401,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4400",
        // The staple server Origin-checks writes against its own bound port; the
        // browser sends Origin: :4401, so the proxy must present the target's.
        configure: (proxy) =>
          proxy.on("proxyReq", (proxyReq) => proxyReq.setHeader("origin", "http://127.0.0.1:4400")),
      },
    },
  },
});
