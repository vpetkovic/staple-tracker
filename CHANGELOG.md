# Changelog

## 0.6.0

- **Pickup and approvals** support explicit holds, preserve team assignment across temporary claims and let reviewers recall selected approvals for work that has yet to start.
- **Inbox** brings new external issues from six integrations into triage.
- **Agent workflows** add session checkpoint prompts, guide comparison and export, and MCP tools for reading history, settings and usage.
- **Analytics** tracks ACP usage and forecast accuracy on completed tasks.

This release uses workspace schema 33 and hub schema 10. See the [release highlights](release-notes/0.6.0.md).

## 0.5.0

- **Workspaces** open together by default. Add, locate and browse them on the Workspaces page.
- **Labs** lets people try the unified Tasks, Features and Milestones workflow with list and graph views.
- **MCP conversations** keep a selection per thread, summarize changes since the last read and let you comment, edit and make decisions from the thread card.
- **Autopilot** groups workers, progress and history by initiative.

This release keeps workspace schema 31 and advances the hub to schema 9.

## 0.4.1

- **Active runs** now report which tickets gained, changed or lost inherited instructions after a parent or milestone move, including the loss of the last rule. Moving between sources with identical effective text stays quiet ([#336](https://github.com/vpetkovic/staple-tracker/issues/336)).
- **Run briefs and stop hooks** summarize large moves and prioritize the current ticket. The JSON response retains every change.

Check the version with `npx -y staple-cli@0.4.1 --version`. For managed installations, run `npx -y staple-cli@0.4.1 install --yes`. Restart running MCP servers to load the update.

This patch keeps workspace schema 31 and hub schema 8. Upgrading from 0.4.0 requires no migration.

## 0.4.0

- **End-to-end performance optimization** across the CLI, core SQLite/hub layer, local UI HTTP server, and web frontend:
  - **CLI startup & packaging**: in-process launcher, code-split/minified CLI chunks with lazy command imports, faster workspace opens, and bounded-concurrency pull-request discovery (`--version` `-64%`, cold commands `-48%` to `-52%`).
  - **Core SQLite & hub**: owner-scoped prepared statement caching, covering indexes, batched queries eliminating N+1 reads across views, and shared open stores for hub reads (`inbox` `-78%`, `tree` `-77%`, `queue` `-74%`, cross-blockers `-51%`).
  - **UI HTTP server & transport**: persistent Hub/store reuse, O(1) steady-state `/api/poll` fingerprinting, weak ETag/`304`, gzip/brotli compression, single-transaction batch writes, hidden-tab poll pause, request cancellation, and in-flight GET deduplication (endpoint latency `-44%` to `-75%`, wire payloads `-90%` to `-100%`).
  - **Web UI bundle & rendering**: on-demand view/dialog/drawer/icon splitting with idle preloading, memoized tree rows with lazy row menus, one shared visibility-aware relative-time clock, isolated comment typing, deferred storage writes, and parallel MCP view builds (initial JS `-63.5%`, first row `-49%`, search typing `-71%`, keyboard navigation `-75%`, active intervals `34 → 1`).
- **Startup workspace preference**: fresh hub launches now open the last used workspace by default, configurable via Settings → General or `staple config set startupWorkspace <last|all|workspace:<slug>>`.

Upgrade with `npx -y staple-cli@0.4.0 --version`, or update a managed installation with `npx -y staple-cli@0.4.0 install --yes`. Restart long-running MCP servers to load the new runtime.

This runtime understands workspace schema 31 and hub schema 8. Opening a schema-30 workspace takes an automatic pre-migration snapshot before adding the performance indexes. On multi-device cloud sync, upgrade all devices to 0.4.0 together: older 0.3.0 builds refuse schema-31 workspaces and sync pages (`schema_ahead`).

## 0.3.0

- **External integrations**: read-only connections, machine-wide workspace mapping, and ticket/PR linking for GitHub, Linear, Azure DevOps, ClickUp, monday.com, and Jira Cloud, plus parent-level child PR aggregation and check summaries.
- **Planning & ideas**: graduated planning out of experimental for every workspace, with permanent `I-<PREFIX>-<n>` numbers, idea blockers and maturity stages, plan-file discovery/upload/import, ticket-to-idea conversion, and a redesigned Plan view and drawer.
- **Web UI views & workflows**: added Analytics (Overview, Return, and Estimates lenses with a synced cost model), Inbox and Autopilot pages, dense Queue and Milestones outlines, multi-row batch actions, saved filters in the command palette, inbox notifications, grouped Settings, and unified empty states.
- **Core, CLI & sync**: full-text search across criteria, comments, and documents; `staple checkpoint` handoffs; review findings; R2 blob storage for synced attachments; claim heartbeats; optional estimate-before-enqueue; and a guided `/demo` playground.
- **Release automation**: tag-driven npm publishing directly from GitHub Releases with sharded CI release gates.

Upgrade with `npx -y staple-cli@0.3.0 --version`, or update a managed installation with `npx -y staple-cli@0.3.0 install --yes`.

This runtime understands workspace schema 30 and hub schema 8.

## 0.2.0

- Ship the accumulated changes since 0.1.0, including MCP Apps conversation views,
  experimental idea and horizon planning, and workspace discovery from linked Git
  worktrees. Planning stays off by default and only a person can enable it.
- Provide a portable Staple agent skill in `skills/staple`, in both the repository
  and the npm package. See the [installation guide](docs/connect-your-agent.md#install-the-reusable-staple-skill).
- Run the package build, Worker checks and isolated tests in the release gates,
  matching the checks on pull requests.
- Report the built package version in the MCP handshake, instead of always
  reporting 0.1.0.

Upgrade with `npx -y staple-cli@0.2.0 --version`, then use that version for your
normal commands. To update a managed installation, run
`npx -y staple-cli@0.2.0 install --yes`. Restart long-running MCP servers to load
the new runtime, and update any installed Staple skill from the same release.

This runtime understands workspace schema 21 and hub schema 8. Opening an older
database can migrate it after taking an automatic snapshot. Keep that snapshot
and the retained prior runtime. `staple install --rollback --yes` selects a prior
runtime; it does not undo database migrations. See [migration and recovery](design/migration.md)
before rolling back an upgraded workspace. Never restore a snapshot over newer work.

## 0.1.0

First public npm release, published October 1, 2026.
