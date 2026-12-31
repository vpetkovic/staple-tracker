# Contributing to staple

This guide is for people hacking on staple itself. If you just want to *use*
staple, you never need any of this — the entire install is
`npx staple-cli` (see the [README](README.md)).

The user guides and reference live in [docs/](docs/), which the site renders.
The design documents behind the code — the store's semantics, the cloud sync
protocol, timing and telemetry, architecture, migration and packaging — live in
[design/](design/README.md), which the site does not render.

## Prerequisites

- Node.js 22.16+ on 22.x or Node.js 24+ for the CLI. Use the latest Node 22 or 24 for build tools.
- git

## Setup

```bash
git clone https://github.com/vpetkovic/staple-tracker
cd staple-tracker
npm install
npm run build:ui   # once — the web UI is served from a built bundle
```

The UI bundle is **not** committed (`src/ui/app/dist/` is gitignored — it is
generated, and several people editing the app at once would conflict on it
every merge). If you skip the build, the UI server says so and exits rather
than serving a blank page.

## Running from the checkout

The source tree runs through `tsx`; no build step for the CLI or MCP server:

```bash
npx tsx src/cli.ts --help        # the CLI
npx tsx src/mcp.ts               # the MCP stdio server
npm run dev:all                  # API on :4400 + hot-reloading UI on :4401
npm run dev                      # build the UI + serve http://localhost:4400 (--hub)
```

Use the installed `staple` for real data. A scratch `STAPLE_HOME` alone
still lets source builds find a workspace above the current directory or
in a linked worktree’s main checkout. Point `--db` (or `STAPLE_DB` for MCP)
at a disposable SQLite backup. Source and local package builds refuse
schema upgrades by default. For a preview that needs to upgrade the copy,
allow only its absolute path for that command.

```bash
STAPLE_HOME=/tmp/staple-preview STAPLE_ALLOW_SCHEMA_UPGRADE=/tmp/staple-preview/copy.db \
  npx tsx src/cli.ts ls --db /tmp/staple-preview/copy.db
```

To point a harness at your checkout instead of the published package:

```bash
claude mcp add staple-dev -e STAPLE_AGENT=claude -- npx tsx <checkout>/src/mcp.ts
```

Pushing or merging source changes does not update npm's `latest` release.
Stable releases (`@latest`) are cut by CI when a GitHub Release (`vX.Y.Z`) is
published, and nightly builds (`@nightly`) publish from `master` on a daily
schedule (or manual dispatch) without touching `latest`; see
[RELEASING.md](RELEASING.md). When preparing a stable release, update the
changelog and verify the packaged skill alongside the runtime before publishing
the GitHub Release on the approved `master` commit.

## Seeded demo

Play with staple's own build plan (two workspaces, a cross-link) without
touching your real home:

```bash
export STAPLE_HOME=/tmp/staple-demo
npm run seed-demo
npx tsx src/cli.ts inbox --ws staple
npm run dev
```

Pages served to loopback carry their own token, so the browser never sees a
token screen. The token (for curl/agents/remote) lives in
`$STAPLE_HOME/ui-token` (0600) and survives restarts; delete it to rotate.
`/api/*` always requires it; writes are Origin-checked.

## Gates

Run all of these before sending a change; CI runs the same set:

```bash
npm test                # vitest — semantics, CLI JSON, UI auth, takeover drill, tarball acceptance
npm run typecheck       # tsc over the server code and the UI app
npm run smoke:mcp       # full MCP JSON-RPC workflow over stdio
npm run validate:timing # controlled timing runs (design/timing-semantics.md), also part of npm test
```

## Working on the web UI

```bash
npm run dev:all  # the pair: API on :4400 + hot-reloading app on :4401
```

That is the loop you want while editing the app — open http://localhost:4401/
and edits under `src/ui/app/` hot-reload. Ctrl-C stops both halves.

The two halves also run separately, which is only worth doing if you want the
server under a debugger or on a different home:

```bash
npx tsx src/cli.ts open --hub    # the API, on :4400
npm run dev:ui                   # Vite on :4401, proxying /api to it
```

`dev:ui` starts no server of its own — on its own it renders `HTTP 500` over a
wall of ECONNREFUSED, because its proxy target is empty. Start the server first.

Neither dev path touches the static bundle. `npm run build:ui` is what refreshes
the bundle the real `:4400` page serves, and `npm run dev` rebuilds it and
serves it — that is the "what ships" check, not the edit loop.

Adding a setting to *Work Workspace Settings* needs no change to the app: the
navigation, the control and the validation all come from the registry entry.
The checklist — definition fields, choosing the scope, when a workspace
migration is required, which pinned inventories move, which tests to add — is
[design/configuration.md → Adding a setting](design/configuration.md#adding-a-setting).

## Building and drilling the package

```bash
npm run build:package   # -> dist-package/, a complete, publishable npm package
npm run pack:package    # the same, plus `npm pack` -> dist-package/staple-cli-<version>.tgz
npm run drill:npx       # clean-machine drill: pack, install into an empty prefix, exercise the bin
```

`scripts/build-package.ts` bundles `src/package/staple.ts` with esbuild into
one ESM file; the generated `dist-package/package.json` is the published
metadata (name `staple-cli`, bin `staple`, `dependencies: {}`). The drill is
the npx contract: it must pass with nothing but Node — no checkout, no `tsx`,
no build tools — available to the installed binary.

`npm test` does not need `dist-package/`. The suites that install or pack the
real artifact get a payload the test run builds for itself, from the current
source, before any test file loads (`test/setup/package-payload.ts`).

Outside CI a run sizes its worker pool from the cores and memory that are free when it
starts, so several checkouts can test on one machine (`test/setup/pool-size.ts`).
`--maxWorkers=N` or `STAPLE_TEST_WORKERS=N` overrides that. For a change that touches a
few files, run their tests locally and let the pull request's CI run the whole suite: it
uses seven runners and takes about eight minutes.

`npm test` is safe to start from an agent shell. The run removes every inherited
`STAPLE_*` variable (`STAPLE_DB`, `STAPLE_WS`, `STAPLE_AGENT`, `STAPLE_RUN*`,
integration tokens) before any test loads, and gives itself a private `HOME` and
`STAPLE_HOME`, so no test can reach your tracker. It keeps only `STAPLE_TEST_*` and
the documented opt-ins `STAPLE_LIVE_SYNC`, `STAPLE_LIVE_ENDPOINT` and
`STAPLE_WRITE_EMITTED_PAYLOADS` (`test/setup/scrub-env.ts`).

The working directory cannot reach your tracker either. A test that runs the CLI
from inside a checkout (this repository's linked worktree, say) without `--db`
would otherwise walk up to the main checkout's `.staple/staple.db`. The run sets
`STAPLE_TEST_SANDBOX` to its scratch root, every worker and child inherits it, and
while it is set staple refuses, with a `forbidden` error naming the path, to
resolve or open any database outside that root or the temp directory
(`src/core/test-sandbox.ts`). A test that needs a workspace makes it under the
temp directory and passes `--db` or `--ws`. Outside the suite the variable is
unset and nothing changes.

To try the packaged binary directly:

```bash
node dist-package/staple.mjs --help
```

## The website

`site/` is a Docusaurus site and its own npm package, with its own
`package-lock.json`, so the published `staple-cli` package and its dependency
tree never see it. The root scripts delegate to it:

```bash
npm run site:install  # npm ci inside site/ (once, and after its lockfile changes)
npm run site          # dev server with live reload
npm run site:build    # static build into site/build
```

The landing's “Try Staple” links open `/demo` on this same site. The build also
generates the walkthrough's fictional workspaces and copies the real Staple UI
into static assets. It needs the root dependencies installed (`npm ci`) as well
as the site dependencies. Run a site build before trying the demo in the dev
server. Visitors need no local Staple server, account or separate demo host;
their choices, Back and reset stay in the page, and reload starts a fresh tour.

The docs pages are `docs/*.md`, rendered in place (the docs plugin reads
`../docs`); never copy them into `site/`. Contributor material (protocols, schemas,
storage, internal modules) goes in `design/`, never in `docs/`. The build fails on a broken link or a
broken Markdown link. A Markdown link from `docs/` to a `.md` file git tracks
outside `docs/`, such as `../CONTRIBUTING.md`, becomes a link to that file on
GitHub; link any other repository file by its full GitHub URL, since Docusaurus
publishes a relative link to a non-Markdown file as a site asset. The site's origin
comes from the `SITE_URL` environment variable and its base path from `BASE_URL`
(both at the top of `site/docusaurus.config.ts`); the deploy sets them (see below),
and a local build uses a placeholder origin at the root. To check a build under a
subpath, as GitHub Pages serves it without a custom domain, build with
`BASE_URL=/staple-tracker/`.

### Choosing the landing page

The landing page is `site/src/components/landing/Blend.tsx`: serif headlines on a
dashed drafting grid, three steps, then the features one at a time beside a feature
index that stays in view. `Bento.tsx` is kept in reserve: the same serif and grid,
with every feature in a grid of cells, each showing it with an animated scene. The
pieces both use are in `site/src/components/landing/parts/`. Neither has an
address of its own; the `LANDING_VARIANT` environment variable decides which one
`/` serves: `blend` (the default when it is unset) or `bento`. Any other value
fails the build.

```bash
npm run site:build                        # / serves the blend page
LANDING_VARIANT=bento npm run site:build  # / serves the bento page
```

To switch the deployed site, set the repository variable `LANDING_VARIANT`
(Settings, Secrets and variables, Actions) to `blend` or `bento` and run the Site
workflow again. The workflow passes it to the build; no code change is needed.

### Deploying the website

`.github/workflows/site.yml` runs build and walkthrough checks on every pull
request and push to `master` that touches `site/`, `docs/`, the walkthrough
exporter, application sources, dependency files, a Markdown file at the
repository root or the workflow itself. It never deploys from a pull request or
a plain push to `master`, so unpolished changes merged for `@nightly` do not
change the public site early. Publishing a stable GitHub Release deploys the
site to GitHub Pages, at `https://usestaple.app/` (and to
Cloudflare when that deploy is switched on), and manual `workflow_dispatch` on `master`
deploys on demand when Pages settings or repository variables change. The sync
Worker in `worker/` is separate.

GitHub Pages is on with GitHub Actions as its source (Settings, Pages, Build and
deployment). The Pages job reads the address from those settings, so the build
gets the right origin and base path without a variable. The custom domain
`usestaple.app` is set under Settings, Pages, Custom domain. In its DNS, the bare
domain and `www` are CNAME records to `vpetkovic.github.io`, not proxied, so GitHub
can issue the certificate. GitHub redirects `www.usestaple.app` and the old
`https://vpetkovic.github.io/staple-tracker/` links to it. Changing the domain
needs a new deploy, because the site is built for the address it is served from.

#### The dormant Cloudflare deploy

The `Deploy to Cloudflare` job deploys the same site as the `staple-site` Worker,
which serves `site/build` as static assets (`site/wrangler.jsonc`), at the root of
its own address.

The job is off: it is skipped unless the repository variable
`DEPLOY_SITE_TO_CLOUDFLARE` is `true`. The Cloudflare secrets alone do not switch it
on, because the sync Worker's release deploy uses them too. To turn it on:

1. Create a Cloudflare API token from the "Edit Cloudflare Workers" template,
   for the account and all zones (it includes Workers Scripts: Edit, which the
   deploy and the workers.dev subdomain lookup use).
2. Add two repository secrets (Settings, Secrets and variables, Actions):
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. Set the repository variable `DEPLOY_SITE_TO_CLOUDFLARE` to `true`.
4. Deploy: publish a stable GitHub Release, or run the Site workflow on
   `master` from the Actions tab (Run workflow). The first deploy creates the
   Worker at `https://staple-site.<account subdomain>.workers.dev`; the workflow
   looks the subdomain up and builds the site with that URL.

To serve the site on a custom domain:

1. In the Cloudflare dashboard, open the `staple-site` Worker, then Settings,
   Domains and Routes, and add the domain as a Custom Domain (its zone must be on
   the same account). `site/wrangler.jsonc` declares no routes, so later
   deploys leave the domain in place.
2. Set the repository variable `SITE_URL` to `https://<the domain>` (scheme and
   host, no path). This is the one value that moves the site: canonical links,
   the sitemap and social cards use it from the next deploy. Run the workflow
   again to rebuild.
3. The workers.dev address keeps serving the site. To turn it off, set
   `workers_dev` to `false` in `site/wrangler.jsonc`.

Nothing account-specific (account id, zone id, domain) belongs in the repository.
