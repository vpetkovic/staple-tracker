---
title: Connect your agent
description: Wire Claude Code, Codex or any MCP client to staple, name the agent, and point it at the protocol.
---

# Connect your agent

Use this page to give your coding agent staple's tools. Agents work the tracker
through staple's MCP server, the same package started with `mcp`, so there is nothing
else to run. Set it up once per machine, then every repository with a `.staple/`
folder works.

## 1. Pick a name for the agent

`STAPLE_AGENT` names the agent. Every claim, comment and document it writes is
recorded under that name, and a write with no name is refused, so a misconfigured
agent fails loudly instead of writing anonymously. Use one name per harness
(`claude`, `codex`), or one per session if you run several at once
(`claude-7f3a`), so the web UI shows who did what.

## 2. Add the server

**Claude Code**

```bash
claude mcp add staple -e STAPLE_AGENT=claude -- npx -y staple-cli mcp
```

**Codex**

```bash
codex mcp add staple --env STAPLE_AGENT=codex -- npx -y staple-cli mcp
```

**Any other MCP client** starts the same command. In a client that takes a JSON
configuration:

```json
{
  "mcpServers": {
    "staple": {
      "command": "npx",
      "args": ["-y", "staple-cli", "mcp"],
      "env": { "STAPLE_AGENT": "my-agent" }
    }
  }
}
```

With `staple` [installed on your PATH](getting-started.md#2-put-staple-on-your-path-optional),
use `staple mcp` in place of `npx -y staple-cli mcp`.

The server starts from any directory and uses the workspace above the agent's working
directory. Outside a repository with staple, its tools answer with instructions
instead of failing, and its `init` tool sets a repository up.

## 3. Point the agent at the protocol

`staple init` wrote `.staple/AGENTS.md`, the rules agents follow in this repository.
Your agent does not read files in `.staple/` on its own, so add one line to the
instructions file it does read, `CLAUDE.md` for Claude Code or `AGENTS.md` at the
root for Codex:

```markdown
This repository tracks its work in staple. Read .staple/AGENTS.md before you start.
```

[How an agent works a ticket](working-a-ticket.md) explains what the protocol asks.

### Install the reusable Staple skill

The public skill lives at
[`skills/staple/SKILL.md`](https://github.com/vpetkovic/staple-tracker/blob/master/skills/staple/SKILL.md).
Give that repository path to your harness's skill installer, or copy the
`skills/staple` directory from a checkout into its skills directory:

```bash
# From a staple-tracker checkout, choose the harness you use.
mkdir -p ~/.codex/skills
cp -R -n skills/staple ~/.codex/skills/

mkdir -p ~/.claude/skills
cp -R -n skills/staple ~/.claude/skills/
```

These commands preserve an existing skill. If you already maintain a custom Staple
skill, compare it before replacing it. Start a new agent session after installation.

Releases from 0.2.0 also include `skills/staple/SKILL.md` inside the `staple-cli`
npm package, so you can copy the skill from the same package version as your runtime.
Install the skill once per harness and update it when updating Staple.

The skill teaches workspace discovery, tool selection, claims, checkpointing and
refusals across repositories. `.staple/AGENTS.md` carries each repository's protocol
and stays authoritative. Keep the root instruction above even with a skill installed;
the skill is optional, and MCP alone does not load its instructions. The public skill
contains no Workshop paths or machine-specific configuration.

## 4. Check it works

Start a new session in the repository and ask:

> What is in the staple inbox?

The agent calls `show_queue` to show the pickup queue. Clients without MCP Apps
rendering receive the same information as text. Then give it real work:

> Take the next staple ticket and work it.

It asks `next_task` which ticket to take, claims it with `checkout_task`, and follows
the loop. Watch it happen in the web UI (`staple open`).

## 5. See staple in the conversation

In a client that supports MCP Apps, staple draws views inside the conversation: the
ticket card when the agent claims a ticket, its progress as it records milestones,
and the pickup queue when you ask what is next. Ask:

> Call staple's show_about tool.

Where views work, a small card with staple's version and your workspace appears in
the conversation. A terminal agent such as Claude Code or the Codex CLI answers with
the same facts as text, and every view tool answers that way too.
[Views in the thread](mcp-apps.md) shows each view, which clients draw them, and
when an agent shows them.

Ask "where are we here?" and the agent shows what this conversation created, claimed or
followed, and what changed since you last looked (`show_thread`). Two settings make the
cards yours: `staple config set humanName "<your name>"`, so what you click is recorded
as you, and `staple config set tailnetUrl <address>` when you read on another device of
your tailnet ([Set up, resume and clear](mcp-apps.md#set-up-resume-and-clear)).

## If it doesn't work

| What you see | What to do |
|---|---|
| The agent has no staple tools | Restart the session: MCP servers load when a session starts. `claude mcp list` or `codex mcp list` shows whether it is registered. |
| Writes fail with "This write needs an agent identity" | `STAPLE_AGENT` is missing from the server's environment. Add it with `-e` (Claude Code) or `--env` (Codex). |
| Tools answer `not_found` with instructions | The agent is working outside a repository with staple. Run `staple init` there, or let the agent call `init`. |

[MCP tools](mcp-tools.md) lists every tool and its arguments.
