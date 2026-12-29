---
title: Back up a workspace to a file
description: Save a local workspace offline, recover an earlier copy or move your work to another computer.
---

# Back up a workspace to a file

From the workspace folder, save a copy before a big change or take your work to
another computer. Both commands run offline. Only a person can run them from
the CLI.

## Save a copy

```sh
staple backup export garden.db
```

Choose a path outside the repository for long-term storage. Staple prints the
path, file size and counts of tickets and attachments. If the file exists, use
another name or add `--force` to replace it. Even with `--force`, choose a
regular file outside the Staple home, `.staple/` and `.tasks/`. Staple protects
registered databases, refuses symbolic links and checks for SQLite sidecars.

Staple checks a private copy before giving it the name you chose. If an export is
interrupted, no half-written backup is left under that name. On a drive without
hard links, an empty file can remain: delete it and export again.

**Keep the file private.** Anyone who can read it can read the whole workspace
database, including comments, documents, plans, voided tickets and attachment
bytes. The file is unencrypted. Staple gives only the owner read and write
access on systems that support Unix permissions.

Large files attached on this computer are included, even when they were too big
to sync. Check the count of attachments with missing bytes. If another computer
has the only copy, export there. Files outside the database stay behind, including
the checkout, repository manifest, run briefs and session logs. The hub and this
computer's credentials stay here too.

## Put the workspace back

Start with a preview. Check the backup's date, schema version, counts and
destination. The date is the file's modification time, which can change when
you copy it. A preview changes nothing and exits with code 2.

```sh
staple backup restore garden.db
```

Restoring replaces all the content in the local database. Changes made since
the backup disappear from the active workspace. To proceed, repeat the command
with confirmation.

```sh
staple backup restore garden.db --yes
```

Staple checks the file and saves the current workspace first. It prints the
safety copy's path under `snapshots/` beside the database, usually
`.staple/snapshots/`. To undo the restore, use that file in place of
`garden.db` in the same two commands.

The UI can stay open. Refresh any open views to see the restored data.
Staple holds the SQLite writer lock from the safety copy through the commit.
Earlier writes are in the safety copy and later writes go to the restored
workspace. If a writer holds the lock too long, wait for it and try again.

Leave room for a working copy, the safety copy and SQLite's write-ahead log.
For two similarly sized databases, allow at least three extra database sizes
plus free space for SQLite's temporary files and other writes. A reader that
keeps an old transaction open can delay reclaiming the log. Finish that read
or restart that reader if space stays tight.

The destination keeps its repository identity, workspace name and ticket
prefix. If the backup used another prefix, check the change in the preview.
Staple upgrades older backups on a working copy. If the backup came from a newer
schema, upgrade Staple first.

## Restore into another folder or computer

To keep both copies, choose a folder without a workspace. To move computers,
transfer just the backup file privately and run these commands on the receiving
computer.

```sh
staple backup restore garden.db --into garden-copy
staple backup restore garden.db --into garden-copy --yes
```

Staple creates the workspace under `garden-copy/.staple/` and registers it in
the local hub. A new folder gets a new repository identity. A checkout with a
repository manifest keeps that identity. If a live workspace already uses it,
choose a different folder. When the original prefix is taken, the preview shows
the new prefix for tickets and ideas. Occupied numbers stay with their
holders. Incoming tickets and ideas that would collide get unused numbers.

## Recover a missing or damaged workspace

If the database is missing, use the registered workspace name. This works for
both a project checkout and a global workspace. You can skip `staple init`.

If Staple reports damage, stop other writers first. Move the database and any
`-wal`, `-shm` and `-journal` files aside together and keep them for recovery.
Leave `repository.json` in place. Run the command Staple printed, or preview
the recovery first. For a workspace named `garden`, run

```sh
staple backup restore garden.db --ws garden
staple backup restore garden.db --ws garden --yes
```

You can also use `--db` with the registered database path. From a checkout,
`--into .` still works. Staple keeps the registered name, prefix and repository
identity. It clears leftover sidecars before publishing the new database.
If interrupted before the database appears, repeat the command. If it already
appeared, open the workspace normally.

## If you use sync

You can export while connected. File restore refuses when either repository is
connected on this computer. For shared history, use
[cloud restore](cloud-sync.md#9-disconnect-revoke-restore-purge) with a service
backup. For a local restore, disconnect the connected workspace on this computer
first. A local restore leaves the service and other devices alone.

The restored workspace starts disconnected. Staple clears the old sync position,
pending operations, conflict records, leases, device list and incoming feed
data. That lets a later connection start fresh. For an existing repository identity,
Staple starts above both the highest known operation number for that identity
and the current time in microseconds. This protects changes made after export
even if you already ran `staple init` after losing the database. Check the
computer's clock before recovery. A workspace outside a Git checkout is bound
to the receiving computer.
