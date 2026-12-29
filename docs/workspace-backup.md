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
another name or add `--force` to replace it.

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

Close the UI and stop any agents using the workspace. Restoring replaces the
entire local database. Changes made since the backup disappear from the active
workspace. To proceed, repeat the command with confirmation.

```sh
staple backup restore garden.db --yes
```

Staple checks the file and saves the current workspace first. It prints the
safety copy's path under `snapshots/` beside the database, usually
`.staple/snapshots/`. To undo the restore, use that file in place of
`garden.db` in the same two commands. Reopen the UI when you're done.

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
the new prefix for tickets and ideas.

## If you use sync

You can export while connected. File restore refuses when either repository is
connected on this computer. For shared history, use
[cloud restore](cloud-sync.md#9-disconnect-revoke-restore-purge) with a service
backup. For a local restore, disconnect the connected workspace on this computer
first. A local restore leaves the service and other devices alone.

The restored workspace starts disconnected. Staple clears the old sync position,
pending operations, conflict records, leases, device list and incoming feed
data. That lets a later connection start fresh. When the repository identity
stays the same, Staple keeps the highest operation number it knows so new
changes get unused numbers. A workspace outside a Git checkout is bound to
the receiving computer.
