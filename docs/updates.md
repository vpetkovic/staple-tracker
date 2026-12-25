---
title: Update Staple
description: Choose when to check for releases, review changes, update your agent skill and keep your computers on compatible versions.
---

# Update Staple

Open **Settings → This computer → Updates** to see what is running and choose
**Check now**. A [managed install](getting-started.md#2-put-staple-on-your-path-optional)
can update the CLI, web UI, MCP server and agent skill together. On a phone,
check the computer name before you confirm. The update runs on the computer
serving the page.

## Choose when to check

Automatic checks start off. Choose **Check daily** in the sidebar or turn on
**Check for updates** in Settings to enable `updates.check` on this computer.
Choose **No thanks** to dismiss the prompt. **Check now** and
`staple update check` each check once without changing that preference.
Opening Settings and running `staple update status` read local files only.

With daily checks on, the local server checks at startup and about once a day
while running. By default it asks `registry.npmjs.org` for the public
`staple-cli` package details. The request includes the running version and
may include a cache tag. It sends no device or workspace identifiers, paths or
ticket content. Set `STAPLE_NO_UPDATE_CHECK=1` in the environment that starts
Staple to block even manual update checks and downloads.

**Stable** (npm tag `latest`) is the default. **Nightly** (tag `nightly`)
includes newer changes from the main development branch and may require a
newer database schema. Set **Channel** under **Settings → This computer →
Updates**. With **Check for updates** on, switching checks the new channel
once. With it off, choose **Check now** when you want to look. Staple
won't silently switch channels or install an older release. Check database
compatibility before [returning to stable](getting-started.md#release-channels-latest-vs-nightly).

## Choose how updates install

On the same page, **When an update is found** has three choices:

- **Ask first** tells you and downloads nothing.
- **Download, then ask** downloads and verifies the release, then waits for you.
- **Install when idle** does the rest by itself. It verifies the signature
  and provenance, rehearses database migrations, installs and restarts once
  this computer has been idle for 15 minutes with no live Autopilot run.

**Install when idle** needs **Check for updates** to be on. Set an **Idle
window** to keep it to certain hours, such as 02:00 to 05:00. Leave the
window empty to allow any time of day. In **History**, these installs are
marked **Automatic**.

If you sync workspaces, **Install when idle** waits until your sync service
supports the release's required features and protocol. Staple remembers the
last capabilities it saw during normal sync and uses them for every workspace
on that service. Reviewing an update makes no request to the service. After
your operator upgrades a self-hosted Worker, choose **Sync now** to refresh
what this computer knows.

You can keep syncing with an older Worker while it understands all your
queued changes. If a change needs a newer Worker, Staple keeps the queue
on this computer until the operator deploys it. If the service requires a
newer client, upgrade Staple on this computer.

## Review and install

1. Open **Update available**. **What's new** groups highlights by release,
   newest first, including versions you skipped. Look for any manual steps,
   such as updating a self-hosted sync service. **Update settings** in the
   same dialog opens the Updates page, where you change the channel or turn
   on **Install when idle**.
2. Choose **Review & update**. **Review** shows the workspaces, running jobs
   and skills affected on this computer. Resolve any blockers, such as a
   required Node upgrade, then choose **Update now**.
3. **Progress** follows the download, checks, installation and restart. If a
   schema change would affect a live Autopilot run, installation waits for
   the run to finish or pause. You can cancel up to the runtime switch.

This computer checks the download's SHA-512 (`sha512`) digest, the npm
registry's ECDSA signature and the SLSA provenance tying the package to
Staple's release workflow and the expected tag or branch. Before switching,
the new runtime rehearses migrations on SQLite copies that include committed
changes in the write-ahead log. A failed rehearsal leaves the originals and
the running version in place.

The launcher restarts the web server on the same port. Open tabs reload when
the new version answers. If you see **Restart Staple to finish**, restart
`staple open` yourself. Restart active MCP and agent sessions to load the
new server and skill.

## If an update fails

If the new server fails its health check, Staple automatically switches back
to the previous runtime once. Read the recovery message and check
`staple update history`. If the server still won't start, run
`staple install status` and `staple doctor` before trying again.

**Rolling back the runtime does not undo database migrations.** When Staple
first opens a workspace that needs an upgrade, it saves a snapshot beside
the database in `.staple/snapshots/`. An older runtime may refuse an
upgraded workspace. Use a compatible release or follow the
[restore procedure](../design/migration.md) after preserving newer work.
Pruning old runtimes never deletes these snapshots.

## From the terminal

```bash
staple update status             # local version and cached information
staple update check              # ask the registry once
staple update                    # preview the plan
staple update --yes              # apply the plan
staple update history            # see successes, failures and rollbacks
```

The preview can fetch release details. It exits with code 2 and leaves the
runtime unchanged. Use the same options when confirming with `--yes`.
Choose a channel with `--channel stable` or `--channel nightly`, a version
with `--to`, or add `--when-idle` to wait for an idle computer. Use
`--no-skills` to leave agent skills alone or `--no-restart` to restart the
web server yourself.

Preview a manual rollback with `staple update rollback` or see which older
versions can be removed with `staple update prune`. Add `--yes` to either
command to proceed. Pruning keeps the current and previous runtimes plus
the five most recently installed others by default. Busy directories can
be retried on the next prune.

### Agent skills

```bash
staple skill status
staple skill install --harness codex --yes
staple skill update --yes
```

Choose `claude`, `codex`, `agents` or `all` when installing. Omit `--yes`
to preview. Updates refresh managed skills and unchanged copies of released
skills. They preserve local edits by default. Review the
[skill states and backup options](connect-your-agent.md#install-the-reusable-staple-skill)
before replacing edits. Repository skills and your team's guide stay yours.

## Keep your computers current

Connect your computers to the same [sync service](cloud-sync.md). On each
computer that should share its version, turn on **Follow my update policy**
under **Settings → This computer → Updates**. This choice is local and off
by default. Sharing a workspace with a teammate gives you no control over
their updates.

In **Settings → Sync & sharing → Your computers**, choose **Ask your sync
service** on first open (or **Ask again** to refresh). Set **Policy** to
**Off**, **Notify** or **Auto**, choose a **Channel** (**Stable** or
**Nightly**), pick **Version** (**Latest** or **Pin** a specific release),
optionally set an **Install window**, and click **Save policy**. Pinning a
nightly version selects **Nightly** for you, and a pinned version has to
belong to the chosen channel. From a terminal, use
`staple update fleet policy set --channel stable|nightly`. For **Auto**,
enable update checks on each managed computer and make sure it runs a
release from the policy's channel. One that does not shows **On another
channel** and stays on its version. Each computer verifies the release
itself and waits until idle. An offline computer catches up when it next
connects.

If sync pauses with `schema_ahead`, the lagging computer needs a version
that understands the newer workspace. Under **Auto**, if the lagging
computer follows your policy, choose **Update this one first** for it from
another computer connected to the same sync service. This lets it go ahead
outside its normal installation window once idle. You can also update
directly on the lagging computer. Refresh the list and retry sync after it
updates.

## Running from npx or source

These runs do not update themselves. To run a fresh release once, use
`npx -y staple-cli@latest open` or `npx -y staple-cli@nightly open`. To switch
to a managed install, choose one of these commands.

```bash
npx -y staple-cli@latest install --yes
npx -y staple-cli@nightly install --yes
```

To keep running from source, update your checkout, rebuild with
`npm run build:package` and restart the processes you started from it.
