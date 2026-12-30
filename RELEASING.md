# Releasing staple-cli

Releases are CI-only. Nothing is ever published from a laptop;
`.github/workflows/release.yml` publishes `dist-package/` to npm with
provenance via trusted publishing (OIDC). There is no npm token in this repo's
secrets, and none should ever be added.

## Release channels (single trunk: `master`)

`master` is the single merge branch for day-to-day development. Merging a PR to
`master` runs CI (`ci.yml`) and website build checks (`site.yml`), and **never**
updates npm's `latest` tag or deploys the public docs site.

| Channel | npm dist-tag | Version format | Trigger | Touches `npx staple-cli` (`latest`)? | Deploys docs & `/demo` site? |
|---|---|---|---|---|---|
| **Stable** | `latest` | `X.Y.Z` (e.g. `0.7.0`) | Publishing a non-draft, non-prerelease GitHub Release with tag `vX.Y.Z` | **Yes** | **Yes** (`site.yml`) |
| **Nightly** | `nightly` | `X.(Y+1).0-nightly.YYYYMMDD.N` (e.g. `0.7.0-nightly.20261218.0`) | Daily at 02:23 UTC from `master` (skipped if no new commits landed) or manual **Run workflow** on `master` | **No** | **No** |

- **Why single trunk works:** `npx staple-cli` (and `npx staple-cli@latest`)
  only resolves npm's `latest` dist-tag. Nightlies publish strictly with
  `--tag nightly`, `release.yml` asserts metadata and dist-tag safety before
  publishing, and `.github/workflows/verify-npm-release.yml` verifies
  asynchronously after publishing that `latest` did not move to a nightly
  version.
- **One workflow for OIDC:** Both stable and nightly runs live in
  `.github/workflows/release.yml` so they share the existing npm Trusted
  Publisher binding without extra npmjs.com setup.
- **No version-bump commits:** Source `package.json` stays `private` and does
  not need a bump commit for releases. `scripts/prepare-release.mjs` stamps the
  release or nightly version into `package.json` and `package-lock.json` inside
  the CI runner before running the gates and building `dist-package/`.

Use `npx -y staple-cli@latest --version` (or `@nightly`) to avoid reusing a
cached `npx` resolution.

## Sync Worker release gate

On both stable and nightly releases, `deploy-worker` runs after the test and
build jobs. The npm OIDC job requires its success and receives no Cloudflare
credentials. Set the repository variable `DEPLOY_SYNC_WORKER=true` to require
all three repository secrets, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
and `STAPLE_SYNC_D1_DATABASE_ID`. Otherwise the job still deploys when all three
are set. An incomplete configuration produces a notice and a successful skip.

Optional variables are `STAPLE_SYNC_WORKER_NAME` (default `staple-tracker-sync`),
`STAPLE_SYNC_D1_DATABASE_NAME` (`staple-sync-dev`), `STAPLE_SYNC_R2_BUCKET`
(`staple-sync-blobs`), `STAPLE_SYNC_PLAN` (`free` or `paid`, default `free`)
and `STAPLE_SYNC_URL` (HTTPS origin, otherwise discovered via the account's
workers.dev subdomain). Provision the database and bucket first.

The job applies remote D1 migrations, deploys the planned commit and polls
`GET /v1/capabilities` without a protocol header. Publication waits for HTTP 200
JSON advertising protocol 1 through at least this release's maximum, members,
fleet and every orphan end reason the client uses. Deployment or verification
failure blocks `npm publish`. See the [compatibility rules](worker/README.md#deploying).

## Self-hosted sync server image

CI and release runs both execute [the Docker smoke test](worker/scripts/smoke-image.sh).
After that test and the Worker gate pass, only the release job `publish-image` has
`packages: write`. It runs in parallel with npm `publish` and pushes Linux amd64 and
arm64 images to `ghcr.io/<owner>/staple-sync-server` with the CLI version and either
`latest` (stable) or `nightly`. Re-run failed jobs if an image upload fails to retry
the same image tags.

## Schema contract — read before tagging or running nightlies

- **This repository is canonical.** It carries the full workspace
  (`src/core/migrations/workspace/`) and hub (`src/core/migrations/hub/`)
  migration lists (currently workspace schema 38 and hub schema 10). The Workshop
  prototype checkout it was extracted from stopped at schema 3 and is retired:
  it refuses the live database (`error(conflict)`, exit 4) and must stay that
  way — never run it against the live workspace, and never re-sync from it.
- **The artifact declares what it understands and where it came from.**
  `npm run build:package` stamps `staple.workspaceSchema`, `staple.hubSchema`,
  `staple.channel` (`stable`, `nightly`, or `dev`), and `staple.commit` (the
  40-character git SHA) into `dist-package/package.json`. The package also carries
  `staple.release` with its date, link, highlights, manual actions, schema changes
  since the previous stable version, skill hashes, Worker requirements and Node
  engine. Run `staple --version --json` for the build identity, schemas and install
  mode. Plain `--version` and `-v` still print only the version.
  `test/package-tarball.test.ts` and `test/package-payload.test.ts` pin those
  fields. A release whose declared schema is lower than the live workspace's
  stamp installs fine but refuses to open it — that is a release that must not
  be tagged for real use.
- **Upgrades snapshot first.** An installed runtime that finds a workspace
  behind its schema takes a `VACUUM INTO` snapshot beside the database before
  migrating it, and retains the prior runtime under `<home>/runtime/versions/`
  for `staple install --rollback --yes`. See `design/migration.md`.
- **Nightly schema caveat:** If a nightly build introduces a newer workspace
  migration than the latest stable release, opening a workspace with that
  nightly migrates the database (after taking its pre-upgrade snapshot).
  Switching back to `@latest` will then refuse to open that workspace until
  stable catches up or you restore the pre-upgrade snapshot.
- **The schema matrix is a release gate.** `test/install-schema-matrix.test.ts`
  drives the packed runtime through the real launcher against the schema-3,
  -5, -6, future-schema and WAL-backed fixtures, an interrupted install, and
  the commands `design/migration.md` prints. It runs in every `npm test` (both
  stable and nightly releases), against a payload the suite builds from the
  checkout's source with the same `buildPackage()` that produces
  `dist-package/`, so it cannot skip and cannot pass against a stale build. On
  its own:

  ```bash
  npx vitest run test/install-schema-matrix.test.ts
  ```

## One-time npm setup (VP only, before the first release)

npm cannot attach a Trusted Publisher to a package that does not exist yet:
the setting lives on the package's own settings page, and there is no
"pending publisher" for a new name (open request:
<https://github.com/npm/cli/issues/8544>). So the first version of
`staple-cli` cannot come from this workflow. The bootstrap below creates the
package with a placeholder, then hands every real release to CI. The
placeholder is the only thing ever published from a laptop.

`staple-cli` was unclaimed on 2026-10-01 (`npm view staple-cli` → 404), and
npm's name-similarity rule does not block it (no `staplecli` exists).

1. Log in to <https://www.npmjs.com> as the account that will own
   `staple-cli`, with two-factor authentication on.
2. Publish a placeholder `0.0.0` from your own machine (no bin, nothing
   runnable):

   ```bash
   d=$(mktemp -d) && cd "$d"
   printf '{"name":"staple-cli","version":"0.0.0","description":"Placeholder. Install the latest version.","license":"MIT","repository":{"type":"git","url":"git+https://github.com/vpetkovic/staple-tracker.git"}}\n' > package.json
   printf '# staple-cli\n\nPlaceholder that claims the name. See https://usestaple.app/\n' > README.md
   npm login && npm publish --access public    # asks for your 2FA code
   ```

   Until the first CI release, `npx staple-cli` resolves to this placeholder
   and fails with "could not determine executable". Tag `v0.1.0` right after
   step 4 to keep that window to minutes.
3. On <https://www.npmjs.com/package/staple-cli/access> → **Trusted
   Publisher** → **GitHub Actions**, enter exactly:
   - **Organization or user:** `vpetkovic`
   - **Repository:** `staple-tracker`
   - **Workflow filename:** `release.yml`
   - **Environment:** leave blank (the workflow does not use one).
   - **Allowed actions:** tick **Allow npm publish**. A publisher created after
     2026-09-03 allows only `npm stage publish` by default, and the workflow's
     `npm publish` then fails with `E403 … OIDC permission denied for this action`
     (<https://docs.npmjs.com/trusted-publishers/>).
4. On the same page, under **Publishing access**, choose **Require two-factor
   authentication and disallow tokens**. OIDC publishing keeps working;
   token publishing stops.
5. After `v0.1.0` is live: `npm deprecate staple-cli@0.0.0 "placeholder; use the latest version"`.

Never create an npm automation token or add one to the repository's secrets.
The workflow authenticates through OIDC (`id-token: write`). Trusted
publishing needs npm >= 11.5.1 on Node >= 22.14, and the workflow installs
npm 11 itself. Provenance is generated automatically and requires the
manifest's `repository.url` to match this repository, which
`npm run build:package` copies from the root `package.json`. References:
<https://docs.npmjs.com/trusted-publishers>,
<https://docs.npmjs.com/generating-provenance-statements>.

## Nightly builds (`@nightly`)

Nightlies ship unpolished work merged to `master` so you and opt-in testers can
dogfood changes without moving `latest` for `npx staple-cli` users.

- **Automatic cadence:** `.github/workflows/release.yml` runs daily at
  `02:23 UTC` on `master`. `scripts/plan-nightly.mjs` checks `master` `HEAD`
  against both the latest published `staple-cli@nightly` (`staple.commit`) and
  the latest stable `vX.Y.Z` tag on `master`. If no new commits landed, the run
  skips cleanly without publishing.
- **Version numbering:** `X.(Y+1).0-nightly.YYYYMMDD.N`, where `X.Y.Z` is the
  latest stable tag reachable on `master` (so after `v0.6.0`, nightlies publish
  as `0.7.0-nightly.20261218.0`, `.1`, …). Because the base is the next minor,
  patch hotfixes like `v0.6.1` stay strictly below active nightlies in semver
  order, and multiple runs on the same UTC date increment `N`.
- **Manual trigger:** Open **Actions → Release → Run workflow** on `master`
  (optionally tick **force** to republish even when `HEAD` was already
  published). Manual dispatch only publishes `@nightly`; it can never publish
  to `@latest` or run from a non-`master` branch.
- **Structured release highlights:** Every nightly generates 1 to 5 validated
  highlights inside the `plan` job (isolated from the OIDC publish job) from
  commits since the previous published nightly or the latest stable tag. When
  `ANTHROPIC_API_KEY` is configured it summarizes the range with Claude and
  validates the output against `parseReleaseNotes`; if the key is absent, the
  API fails, or validation fails, it falls back deterministically to offline
  structured generation so nightly publishing never breaks. The validated notes
  are embedded in `dist-package/package.json` under `staple.release.highlights`.
- **Full gates (or verified CI reuse):** Every nightly checks out the exact
  planned commit SHA and runs the sharded unit, browser/package, Worker,
  oldest-node, and server-image gates unless a non-expired green `ci.yml` run
  already verified the exact same git tree (`tested-tree-<tree>`). Regardless of
  CI reuse, `build` always runs `prepare-release.mjs`, `build:package`,
  typecheck, MCP smoke, and clean-machine `npx` drill (plus the 4 release-specific
  package and schema-matrix suites when CI lanes are reused) before publishing
  with `--provenance --access public --tag nightly`. Tick **force_full_gates**
  on manual dispatch to re-run all CI lanes unconditionally.
- **Try or install the latest nightly:**

  ```bash
  npx -y staple-cli@nightly --version
  npx -y staple-cli@nightly install --yes
  npm view staple-cli dist-tags --json
  ```

  To return a managed install to stable:

  ```bash
  staple install --rollback --yes            # back to the previous runtime
  npx -y staple-cli@latest install --yes     # or explicitly install latest stable
  ```

## Prepare canonical notes before tagging

Draft from local first-parent commits and merge titles since the previous stable
tag. Run these commands from a full checkout with tags and installed development
dependencies. Substitute the planned version for `0.7.0`.

```bash
node scripts/generate-release-notes.mjs --structured --version 0.7.0
node --import tsx scripts/release-history.ts
node scripts/validate-release-notes.mjs 0.7.0 --render
```

The draft helper works offline, defaults to `HEAD`, accepts `--ref` and
`--previous-tag`, and refuses to overwrite existing notes. Use `--dry-run`
to print a draft. Edit `release-notes/0.7.0.md` and check the rendered output
before committing. See [the 0.6.0 example](release-notes/0.6.0.md).

```markdown
---
version: 0.7.0
date: 2026-12-24
---

## CLI | Inspect the running build

Check the release channel, commit and database schemas with one command.
Docs: /docs/cli

## Manual actions

### Restart clients
Restart long-running clients after upgrading.
Command: staple --version --json
```

Keep the two frontmatter fields in this order. Include one to five highlights.
Use a plain title of 1–60 characters without a final period and one line of
plain summary text of 1–160 characters. Choose an area from CLI, MCP, Web UI,
Plan, Queue, Autopilot, Sync, Updates, Integrations, Analytics or Core.
The optional `Docs:` line takes a site-relative path beginning with a single
slash. Omit the manual actions section unless operators need to take a step.
Give each step a level-three heading, one line of detail and an optional
`Command:` line.

The history command appends stable snapshots from Git tags to
`release-notes/history.json` for shallow checkouts. Commit any additions.
The builder includes newly reachable stable tags and the bundled skill's
SHA-256 automatically. Never edit derived values by hand. Nightlies need no
committed notes file, generate structured highlights automatically in CI, and
link to their commit.

## Cutting a stable release (`@latest`)

1. **Prepare release notes and verify skills.** Commit the validated notes,
   updated history and changelog, and review `skills/staple/SKILL.md` against
   the current tools. Merge to `master` and wait for CI and website checks to
   pass. The tag supplies the published version.
2. **Publish a GitHub Release on the approved `master` commit:**
   - Tag: `vX.Y.Z` (stable semver only, e.g. `v0.7.0`).
   - Target: `master` (never an unmerged branch or worktree).
   - Leave **This is a pre-release** and **Save draft** unchecked — `release.yml`
     and `site.yml` intentionally ignore drafts and prereleases.
3. The `Release` workflow runs automatically:
   - plan: validates `vX.Y.Z`, pins the exact commit SHA, and selects
     `channel=stable`, `dist_tag=latest`;
   - gates: `scripts/prepare-release.mjs`, sharded unit tests, sharded browser
     & package tests (including the schema matrix), Worker tests, build,
     typecheck, MCP smoke, and clean-machine `npx` drill;
   - `deploy-worker` applies the Sync Worker release gate above.
   - guard: `package.json`, `dist-package/package.json`, `staple.channel`, and
     `staple.commit` must all match, and `dist_tag` must be `latest`;
   - `npm publish ./dist-package --provenance --access public --tag latest`;
   - post-publish check: `.github/workflows/verify-npm-release.yml` runs
     asynchronously after `Release` succeeds and confirms that npm's `latest`
     dist-tag reports `X.Y.Z` and the version manifest is live.
   The plan rejects missing, invalid or mismatched notes before the gates.
   A separate job renders the tagged file into the GitHub Release body with
   `<!-- manual-release-notes -->`. The site workflow deploys the docs and demo.
4. Verify from a clean shell:

   ```bash
   npx -y staple-cli@X.Y.Z --version
   npx -y staple-cli@latest --version
   npm view staple-cli dist-tags --json
   ```

   Both commands must report the released version, and `latest` must name it.
   A running MCP server keeps its loaded version until restarted. A managed
   installation updates separately with `npx -y staple-cli@latest install --yes`.

## Older release notes

`.github/workflows/release-notes.yml` checks the requested tag for canonical
notes on both publication and manual dispatch. It skips regeneration when the
file exists, even if the default branch has different files. For older tags
without a file, the optional Claude workflow can still summarize commits and
pull requests when `ANTHROPIC_API_KEY` is configured. Use **Release Notes →
Run workflow** with **dry_run** to preview those summaries. The manual marker
also opts a published release out of that automatic summary.

## What can go wrong

- **Tag/version mismatch or invalid tag:** the `plan` or guard step fails and
  nothing is published. Delete the bad release/tag and re-create it with a
  valid `vX.Y.Z` tag.
- **Nightly skipped unexpectedly:** check the `Plan release` step summary — it
  reports whether `master` `HEAD` already matches `staple-cli@nightly`
  (`already-published-nightly`) or the latest stable tag
  (`no-commits-since-stable`). Re-run with `force: true` if you need a fresh
  build of the same commit.
- **Publish fails with an auth error:** the trusted publisher on npmjs.com
  does not match `vpetkovic/staple-tracker` + `release.yml`, or npm was
  somehow < 11.5.1. Fix the publisher config; never work around it by adding a
  token secret.
- **Publish fails with E403 "OIDC permission denied for this action":** the
  trusted publisher does not allow `npm publish` (stage-only). Tick **Allow npm
  publish** on it, then re-run the failed publish job; no re-tag is needed.
- **Publish fails with ENEEDAUTH:** something wrote an `_authToken` line into
  `.npmrc` (for example `registry-url` on `actions/setup-node`), so npm never
  tried OIDC. Remove it.
- **Publish fails with E422 about provenance:** the published manifest's
  `repository.url` does not match `github.com/vpetkovic/staple-tracker`.
- **Post-publish dist-tag check fails after retries:** check the **Verify npm
  release** workflow run summary — the registry did not serve the new version
  within 15 minutes; investigate on npmjs.com before re-running or re-tagging
  (you can re-check manually via **Actions → Verify npm release → Run
  workflow**).
