---
title: Connect your agent
description: Connect an installed ACP agent or any MCP client to staple, name the agent, and point it at the protocol.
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

### Use an installed ACP agent

An [Agent Client Protocol](https://agentclientprotocol.com/protocol/schema) host
starts a coding agent. The agent starts MCP servers to get tools. To give the
agent Staple tools and capture the measurements it reports, put `staple acp`
between the host and the agent.

For example, in [T3 Code's local ACP command settings](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-acp.md),
choose the installed `staple` executable. Enter each argument after `staple`
on its own line. For an installed OpenCode using a Google billing account,
the full command looks like this.

```bash
staple acp --harness opencode --provider google --account studio -- opencode acp
```

Replace everything after `--` with the executable and literal arguments
your agent uses for ACP over stdio. Install and sign in to that agent first.
Staple does no shell expansion, installation or sign-in. The host still
handles permissions and cancellation.

- `--harness` sets a stable agent id. Omit it to use the agent's initialization
  name. Supply it for agents that omit their name or share one. Use up to 96
  lowercase letters, digits, dots, dashes or underscores, starting with a
  letter or digit.
- `--provider` and `--account` identify who bills this work and which local
  account label to use. Omit both if unknown. A model name alone cannot
  tell you who bills it. `--model` supplies a fallback when the agent does
  not report its selection.
- Staple adds its stdio MCP server on session creation, load, resume or fork.
  ACP v2 agents must advertise stdio MCP support. Without it, the wrapper
  still observes usage and leaves MCP setup to the host.
  **An existing server named `staple` is left alone.** To get automatic
  session attribution, let the wrapper supply this server for that agent.
  If the host supplies its own server or the agent ignores MCP configuration,
  use the explicit fields below. The agent still needs to identify the
  writer with `actor` or `STAPLE_AGENT`.

The injected server reads the active model and hashed session identity when
opening an attempt. Claude Code, Codex and Antigravity need no wrapper for this.
Staple reads their [session variable](agent-hooks.md#see-which-session-holds-a-task)
when the agent checks out a ticket. Direct MCP clients with recognizable names can supply
the harness automatically. A generic client name leaves the harness open.
You can always give `checkout_task` the fields `harness`, `harness_session`,
`model`, `provider` and `account`. The equivalent CLI call is

```bash
staple checkout APP-4 --harness opencode --harness-session "$SESSION_ID" \
  --model "$MODEL_ID" --provider google --account studio
```

See [Budget and estimates](budget-and-estimates.md#7-see-what-agents-used) for
usage capture. It works for ACP agents, for Claude Code and Codex without ACP, and for
any app that reports usage itself.

## 3. Point the agent at the protocol

`staple init` wrote `.staple/AGENTS.md`, the rules agents follow in this repository.
Your agent does not read files in `.staple/` on its own, so add one line to the
instructions file it does read, `CLAUDE.md` for Claude Code or `AGENTS.md` at the
root for Codex:

```markdown
This repository tracks its work in staple. Read .staple/AGENTS.md before you start.
```

[How an agent works a ticket](working-a-ticket.md) explains what the protocol asks.

### Review updates to the guide

After updating Staple, run these commands inside the initialized repository.

```bash
staple guide
staple guide --export AGENTS.candidate.md
```

The first command shows a local diff from the repository guide to the installed
template, rendered with this workspace's slug and prefix. A difference can be a
team rule you want to keep. The second command writes the template to a new
file and refuses an existing destination. Compare the files in your editor,
merge the changes you want into `.staple/AGENTS.md`, then remove the candidate.
Keep the root instruction pointing at the guide. Neither upgrades nor a repeat
`staple init` replace your edits.

### Install the reusable Staple skill

The public skill lives at
[`skills/staple/SKILL.md`](https://github.com/vpetkovic/staple-tracker/blob/master/skills/staple/SKILL.md).
The `staple-cli` package carries the same file, and Staple installs and updates it:

```bash
staple skill status                          # where the skill is, and whether it is current
staple skill install --harness claude --yes  # or codex, agents (~/.agents/skills), all
staple skill update --yes                    # after updating Staple
```

`CLAUDE_CONFIG_DIR` and `CODEX_HOME` are respected. Without `--yes`, `install` and
`update` show what they would do and change nothing. Start a new agent session
afterwards so it loads the new skill.

A [managed Staple update](updates.md#agent-skills) also refreshes eligible global
skills. Use `staple update --no-skills --yes` to keep the runtime and skill
updates separate. Restart any running MCP server after a runtime update.

`staple skill status` says what Staple may do with each skill it finds:

| State | Meaning | `staple skill update --yes` |
|---|---|---|
| `managed` | Staple installed it and nobody changed it. | Updates it. |
| `adoptable` | An unchanged copy of a released skill, such as one you copied by hand. | Updates it and manages it from then on. |
| `modified` | Changed since Staple installed it. | Keeps it. The preview shows the differences, and `--replace-modified` saves a `SKILL.md.bak-<time>` copy and replaces it. |
| `foreign` | Reached through a symlink, not writable, or not a skill Staple released. | Never touches it. |
| `conflict` | Two or more Staple skills in one skills directory. | Never touches them. Remove the extra ones. |

A skill committed inside a repository (`.claude/skills`, `.codex/skills` or
`.agents/skills`) is listed when that repository is a registered workspace, and Staple
never changes it.

The skill teaches workspace discovery, tool selection, claims, checkpointing and
refusals across repositories. `.staple/AGENTS.md` carries each repository's protocol
and stays authoritative. Keep the root instruction above even with a skill installed;
the skill is optional, and MCP alone does not load its instructions. The public skill
contains no Workshop paths or machine-specific configuration.

### When to use hooks

Keep repository instructions and skills for decisions about the work.
If your client can report the end of a turn, an optional hook can also connect
the session to the ticket it checked out, ask for a missing checkpoint when you
request reminders, or drive a bound [Autopilot run](runs.md).
A crash can bypass the hook, so keep writing checkpoints as you work.

### Check hook delivery and connected sessions

Open **Settings → Usage → Agent hooks** to see the last delivery.
Run `staple run hook status --check` to test the adapters offline.
End a real turn to verify delivery.
Follow [Agent hooks](agent-hooks.md) to choose a mode, see which session
holds a ticket, request reminders, or remove an installation.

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
