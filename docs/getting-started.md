---
title: Install and first workspace
description: Install staple, set up a repository, open the web UI and file the first tickets.
---

# Install and first workspace

Use this page to go from nothing to a repository your agents can work in: install
staple, set the repository up, open the web UI and file your first tickets. It takes
about five minutes and needs Node 22.16+ on 22.x or Node 24+, nothing else.

## 1. Set up the repository

At the root of a git repository, run:

```bash
npx staple-cli
```

The first run asks a few questions, sets the repository up and opens the web UI.
Where there is no terminal to answer in (CI, a script), run `npx staple-cli init --yes`
instead: the same setup with the defaults, and no UI.

Bare `staple` sets a folder up on its own only inside a Git repository. In any other
folder it writes nothing and opens the web UI on the *Workspaces* page with **Add
workspace** already on that folder, showing what adding it would write before it
writes anything ([Workspaces](web-ui.md#9-workspaces-and-adding-one)); `staple init`
makes the folder a workspace anyway. No command sets up `/`, your home folder, or a
folder inside staple's own `~/.staple` folder as a workspace; a workspace without a
folder (`staple init --global <name>`) is the one kind staple keeps there.

```text
Created workspace "app" (prefix APP) at /work/app/.staple/staple.db — registered in hub.
Wrote the agent protocol guide to /work/app/.staple/AGENTS.md — read it before working this repo.
Wrote /work/app/.staple/.gitignore so the database stays out of git; AGENTS.md is deliberately NOT ignored.
Planning is set up: ideas, and the horizons Now and Next, which are milestones.
```

The prefix is the first three letters of the directory name, in capitals: tickets in
a repository called `app` are `APP-1`, `APP-2`, and in `payments-service` they are
`PAY-1`, `PAY-2`. [Planning](plan.md)'s horizons Now and Next take the first two numbers,
so the first ticket you file is `APP-3`. If another repository on this machine already has
a workspace called `app`, `init --yes` stops with a `conflict` and writes nothing. Name this one yourself with
`staple init --yes --slug <name>`, and staple picks a prefix no other workspace uses
(`APPA`, for example).

Everything lives in a new `.staple/` folder:

- **Your tickets**, in one local file that git ignores.
- **`AGENTS.md`**, the working protocol for agents in this repository. Commit it.
  [How an agent works a ticket](working-a-ticket.md) explains what it is for.
  After upgrading, use [`staple guide`](connect-your-agent.md#review-updates-to-the-guide)
  to check for changes while keeping your team’s rules.
- **`repository.json`**, which lets [cloud sync](cloud-sync.md) recognise the
  repository on another machine. Commit it.

Commit the folder (its own `.gitignore` keeps the tickets out) so every clone, and
every agent in it, gets the same protocol:

```bash
git add .staple && git commit -m "chore: set up staple"
```

## 2. Put `staple` on your PATH (optional)

`npx` runs staple without installing anything. To type `staple` instead, install a
runtime under your home directory (no `sudo`, with rollback):

```bash
npx staple-cli install --yes --update-path
```

Installing also turns on [usage capture](budget-and-estimates.md#7-see-what-agents-used),
which stays on this machine, and adds a [stop hook](agent-hooks.md) to the settings of
each agent CLI it finds. Run it without `--yes` to see the plan first. `--no-telemetry`
and `--no-hooks` leave those out, and settings you already have are kept.

The rest of the docs write `staple`. Without the install, read it as `npx staple-cli`.

A managed install can update itself. Automatic checks are off until you opt in.
See [Update Staple](updates.md) to check once, review a release or update
your other computers.

### Release channels (`latest` vs `nightly`)

`npx staple-cli` and `npx staple-cli@latest` always stay on the latest **stable**
release. If you want to test work merged to `master` before the next stable
release, opt into the daily **nightly** build:

```bash
npx -y staple-cli@nightly --version        # try the latest nightly without changing latest
npx -y staple-cli@nightly install --yes    # install it as your managed runtime
```

Return to stable anytime with `staple install --rollback --yes` or
`npx -y staple-cli@latest install --yes`. Note that if a nightly includes a new
workspace database migration, opening a workspace upgrades it (after saving a
pre-upgrade snapshot beside the database), and stable will not open that
upgraded database until stable includes the migration or you restore the
snapshot.

## 3. Open the web UI

```bash
staple open
```

```text
staple ui — all workspaces at http://localhost:4400/?ws=app
```

The browser opens on this repository's workspace, and the switcher at the top of the
rail reaches every other workspace on this computer. The UI runs until you press
Ctrl-C, on port 4400 or a free port if that one is busy; run `staple open` again
while it runs and it opens the same page instead of starting another. It shows the
board, the ticket tree, dependencies and every ticket's plan, worklog and comments.
[Tour](web-ui.md) covers each view. To try the web UI organised as Tasks, Features and
Milestones, turn on the [unified workflow](unified-workflow.md) in Settings → Labs.

To add another repository later, run `staple` in it, or use **Add workspace** on the
web UI's *Workspaces* page and pick its folder.

## 4. File your first tickets

Create two tickets, the second waiting on the first:

```bash
staple new "Add a health check endpoint"
staple new "Document the endpoint" --blocked-by APP-1
staple inbox
```

```text
READY (pickup order):
  ◌  APP-1     backlog     Add a health check endpoint
BLOCKED:
  ◌  APP-2     backlog     Document the endpoint  [waiting on APP-1]
```

The inbox is what an agent reads first: READY is the work it may take, in order, and
BLOCKED is waiting on other work. When APP-1 is done, APP-2 moves to READY on its own.

## 5. Connect your agent

Wire Claude Code, Codex or another MCP client to staple, then ask your agent to take
the next ticket: [Connect your agent](connect-your-agent.md).

## Next

- [How an agent works a ticket](working-a-ticket.md): the loop your agents follow.
- [Plans become tickets](plans-to-tickets.md): turn a feature plan into an epic.
- [Planning](plan.md): capture ideas and plan horizons before they become tickets. On in a
  new workspace.
- [Configuration](configuration.md): machine preferences and workspace settings.

Going deeper: [packaging and install](../design/packaging.md) covers the runtime,
upgrades and rollback.
