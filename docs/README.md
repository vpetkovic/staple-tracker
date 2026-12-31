---
title: Documentation
description: What staple is, where to start, and every page grouped by what you want to do.
---

# staple documentation

staple is a local-first task tracker for coding agents: the execution layer where
agents work through your plans ticket by ticket, next to the board your team already
uses. These pages show you how to use it. Each one starts with what it is for and
takes a few minutes to read.

**New here?** Read [Why staple](why-staple.md) to see whether it fits your project,
then [Install and first workspace](getting-started.md) to set up a repository:

```bash
# set this repository up and open the web UI
npx staple-cli
# give Claude Code staple's tools
claude mcp add staple -e STAPLE_AGENT=claude -- npx -y staple-cli mcp
```

Use `npx staple-cli@latest` to fetch the current npm release. Pushing source changes
does not publish a new version; publishing a stable GitHub release starts the npm
release workflow.

To ship a version, open the repository's **Releases** page, choose **Draft a new
release**, create a tag such as `v0.3.0` targeting the current `master`, and publish
the release. The workflow takes the package version from the tag, runs the build,
tests and clean-install checks, then publishes `staple-cli` with its bundled agent
skill to npm. No version-bump PR is needed. The committed package version is a
development baseline; the release tag determines the published version.

Use a new stable `vX.Y.Z` tag for each release. Drafts, prereleases and tag pushes
alone do not publish to npm. If publication fails, rerun the failed workflow after
fixing the cause; npm versions that have already been published cannot be reused.

**Already set up?** Find what you want to do below. Guides walk you through a task;
the reference pages at the end are for looking things up.

## Start here

| Page | What it is for |
|---|---|
| [Why staple](why-staple.md) | Why staple exists and where it fits next to GitHub, Linear, Azure DevOps, ClickUp, monday.com or Jira |
| [Install and first workspace](getting-started.md) | Install staple, set up a repository, open the web UI and file your first tickets |
| [Connect your agent](connect-your-agent.md) | Wire Claude Code, Codex or any MCP client to staple |
| [Update Staple](updates.md) | Check for releases, update your computers and recover from a failed update |

## Working with agents

| Page | What it is for |
|---|---|
| [How an agent works a ticket](working-a-ticket.md) | The loop every agent follows: claim, plan, worklog, done |
| [Plans become tickets](plans-to-tickets.md) | Turn an implementation plan into an epic with tickets agents work through |
| [Handoff and resume](handoff.md) | Pick up work after a session dies, hits a limit or changes hands |
| [Agent hooks](agent-hooks.md) | Verify stop events, see which session holds a task and request checkpoint reminders |
| [Views in the thread](mcp-apps.md) | See a ticket, its progress and the queue inside your agent's conversation |

## Planning

| Page | What it is for |
|---|---|
| [Epics and dependencies](epics-and-dependencies.md) | Group work under epics and order it with dependencies |
| [Approval gates](approval-gates.md) | Hold an epic for your review, then approve it or send it back |
| [The pickup queue](queue.md) | Set the order agents take work in |
| [Milestones and goals](milestones.md) | Put a date and a goal on work from several epics, and track it |
| [Planning](plan.md) | Capture ideas, shape them into plans, schedule them on horizons and scaffold the epic and its tasks |
| [Agent flows](flows.md) | Set the steps every agent follows on a ticket, the gates between them and where you decide |
| [Autopilot runs](runs.md) | Let one agent work a scope ticket after ticket, within a budget |

## Across machines and repositories

| Page | What it is for |
|---|---|
| [Provider integrations](integrations.md) | Link provider issues and PR references to local work |
| [Back up a workspace to a file](workspace-backup.md) | Save, restore or move a workspace offline |
| [Cloud sync](cloud-sync.md) | Share one workspace between two machines |
| [Working with a teammate](working-with-a-teammate.md) | Let another person join a workspace by approving a short code |
| [Several repositories](hub.md) | Work across several repositories from one machine |

## Plugins

| Page | What it is for |
|---|---|
| [Use a plugin](plugins.md) | Check the source, approve access and run commands, watchers and providers |
| [Build a plugin](plugin-authoring.md) | Test a command locally and package it for a GitHub release |

## The web UI

| Page | What it is for |
|---|---|
| [Tour](web-ui.md) | Every view of the local web UI and what you do there |
| [Workspace Pages](pages.md) | Keep a living Markdown reference and link tickets to the latest text or a pinned revision |
| [Tasks, Features and Milestones](unified-workflow.md) | Try the Labs experiment that organises the web UI as three kinds of work, with a page for each feature and milestone |
| [Analytics](analytics.md) | What agent work delivered, the return on your AI spend against hiring, and how far off estimates run |
| [Budget and estimates](budget-and-estimates.md) | Estimate work, compare it with what it took, watch your provider budget |

## Reference

| Page | What it is for |
|---|---|
| [CLI](cli.md) | Every command, with its main flags |
| [MCP tools](mcp-tools.md) | Every tool the MCP server offers |
| [Configuration](configuration.md) | The staple home, machine preferences and workspace settings |
| [Plugin reference](plugin-reference.md) | Package a plugin and implement the version 1.0 protocol |
| [Errors and exit codes](errors.md) | What each error means and what to do about it |

Working on staple itself is covered in [CONTRIBUTING.md](https://github.com/vpetkovic/staple-tracker/blob/master/CONTRIBUTING.md),
and cutting a release in [RELEASING.md](https://github.com/vpetkovic/staple-tracker/blob/master/RELEASING.md).
The design documents behind the code (sync protocol, timing, telemetry, the store's
guarantees) live in the repository's [design/](https://github.com/vpetkovic/staple-tracker/tree/master/design) folder.
