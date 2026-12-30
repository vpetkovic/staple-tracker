---
title: Use a plugin
description: Check what a plugin can do, grant access and run it in one workspace.
---

# Use a plugin

A plugin can add a command, send a notification when a task changes or
connect an issue service. You install it from a directory or GitHub.

**A plugin is a program that runs as you, with your access to files and network.
Staple limits what it can ask Staple for. It does not sandbox it.**

## See what’s installed

Open **Settings → This computer → Plugins**. The list reads local files
without starting plugins or contacting their services. Select **Refresh**
after making changes in a terminal.

Open a row to see its commands, events and issue services. Each workspace
shows the access the plugin requested, why it asked and what you allowed.
Credential variables show their names and whether they’re set in the
environment running the web UI. Their values stay out of the page.
For a running issue service, follow **Manage connections in Integrations**.

**Turn off** stops commands and event delivery in the selected workspace,
or search and link refreshes for an issue service across this computer.
Linked issues stay readable and connections are kept. Turning a workspace
plugin back on needs fresh approval and its settings again.

**Limited access** means the plugin is on and you allowed less than it asked for.

Copy commands to your terminal to add a plugin, turn it on or change access.
Open **Terminal commands** to check, update, restore or remove a plugin.
For GitHub releases, append `--to` and the new tag to the update command.

## Check the source

Start with a direct link from an author you trust or browse the
[staple-tracker-plugin topic](https://github.com/topics/staple-tracker-plugin).
Anyone can add that topic. Staple does not review these plugins. Check who
published the release, what the executable does and where it sends data.
A matching hash identifies the files. It says nothing about the author.

## Try a command

These examples use an existing workspace called `demo` and a fictional
publisher called `example`. Substitute the repository and release tag from
your author. For a working local copy, follow [Build a plugin](plugin-authoring.md).

```sh
staple plugins add github:example/release-notes@v1
staple plugins info example.release-notes --ws demo
```

Check the source, version, executable, requested access and reasons before
confirming. Adding a plugin saves a copy. It runs no plugin code.
The release notes command needs to list tasks in just one workspace.

```sh
staple plugins enable example.release-notes --ws demo --grant task.list
staple plugins grants example.release-notes --ws demo
staple plugins run example.release-notes draft '{}' --ws demo
```

The draft lists up to 20 completed tasks. The grant lets the program list
other tasks in that workspace too. Grant only the methods you need. Use
`--no-grants` to enable without granting any. To withdraw access, run
the following command. The draft will stop working until you restore it.

```sh
staple plugins grants example.release-notes --ws demo --revoke task.list
staple plugins grants example.release-notes --ws demo --grant task.list
```

Only the CLI can install a plugin or approve access. In scripts, `--yes`
skips the prompt. If a workspace plugin requests access, make an explicit
grant choice too. Read the preview first.

## Watch for completions

For the [webhook example](../examples/plugins/notify-webhook/README.md),
install its build first. Set `HOOK_URL` and `HOOK_TOKEN` in the shell you
will use. Give Staple the **variable names**. This plugin sends completed
task details to the receiver even with no host grants.

```sh
staple plugins enable example.notify-webhook --ws demo --set url=HOOK_URL --set token=HOOK_TOKEN
staple plugins watch --ws demo --plugin example.notify-webhook
```

The first watch starts with new events on this machine. Complete a task
while it runs. Stop with Ctrl-C. A later watch resumes from the saved
position. A retry can repeat a delivery. Choose a receiver that remembers
each delivery key.

```sh
staple plugins subscriptions --ws demo
```

After five failures Staple pauses the subscription. Fix the cause, then use
the retry command printed by the watcher and restart the watch.

## Connect an issue service

After installing a provider such as [Tiny Issues](../examples/plugins/tiny-issues/README.md),
enable it once on this computer.

```sh
staple plugins enable example.tiny-issues
```

In **Settings → Integrations → Add connection**, choose the provider and fill
in the requested fields. Under **Workspaces**, choose **Add** to select
a project. Search for an issue and link it to a task. Providers can read
their service. Staple gives them no host methods.

Once a provider is enabled and connected, Staple starts it whenever it needs
the service: when you open **Settings → Integrations**, when you open a task
that has a link to the service, and when you search. Disable the plugin to
stop that. Saved link details stay readable.
See [Provider integrations](integrations.md) for connection and link details.

## Update or remove a plugin

Updates are manual. This example moves to another GitHub tag. Review the
changes before approving. Staple starts the new code to check compatibility.
New capabilities need your approval.

```sh
staple plugins update example.release-notes --to v2
staple plugins doctor
```

If the new version causes trouble, restore the previous version and its local
settings, grants, connections and state. Delivery positions stay current.
Rollback cannot undo comments, document edits or requests already sent.

```sh
staple plugins rollback example.release-notes
```

Disable it for one workspace or remove it from this computer.

```sh
staple plugins disable example.release-notes --ws demo
staple plugins remove example.release-notes
```

Removal keeps connections, cached links and local state by default.
On a synced workspace, source mappings, issue links and ordinary task
changes such as comments travel with the workspace. Plugin code, approvals,
configuration, credentials, connections, delivery positions and plugin
state stay on each computer. Install and approve separately wherever you
want to run the plugin.
