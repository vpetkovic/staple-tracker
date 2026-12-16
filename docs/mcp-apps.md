---
title: Views in the thread
description: The ticket card, live progress and queue views staple draws inside your agent's conversation, which clients show them, and what the others get instead.
---

# Views in the thread

Use this page to see what staple shows inside your agent's conversation: a ticket
as a card, a ticket's progress as it happens, and the pickup queue. You read them
where you already talk to the agent, and you answer a gate or hand out work from
there, without switching to the web UI.

The views use [MCP Apps](https://github.com/modelcontextprotocol/ext-apps), an
extension to MCP. A client that supports it draws a tool's view as a small page in
the conversation. Any other client shows the tool's answer as text, so every view
tool works everywhere. There is nothing to install or turn on: the views ship
inside `staple-cli`, and `staple mcp` serves them once your agent is
[connected](connect-your-agent.md).

## The three views

The screenshots come from separate fictional demo workspaces, so the same
ticket number can name different tickets from one picture to the next.

### Ticket card: `show_ticket`

![The ticket card for DEM-5 Gift cards: awaiting approval, a pending gate waiting on mira.lane with Approve and Request changes buttons, two acceptance criteria, time against the estimate and Open in Staple](../site/static/img/screens/mcp-ticket-light.webp)

One ticket: its status, kind, priority and assignee, the acceptance criteria with
their marks, the gate and who it waits on, the current attempt, the branch it is
on, and time spent against the estimate.

- While a gate is pending, **Approve** and **Request changes** answer it, as you.
  Your client asks you first, and the decision is recorded under your name, not
  the agent's (see [Your clicks are recorded as you](#your-clicks-are-recorded-as-you)).
  Request changes asks for a note, which becomes a comment on the ticket
  ([Approval gates](approval-gates.md)). Once decided, the card says who and
  where: **Gate approved** by Mira Lane · from the card.
- **Open in Staple** opens the ticket in the [web UI](web-ui.md), at
  `<base>?ws=<workspace>&issue=<REF>`. The server cannot see a running UI, so it
  builds the base from `STAPLE_UI_URL` when that is set, and otherwise uses
  `http://127.0.0.1:<port>/` with the port `staple ui` tries first
  (`staple config set port`). `STAPLE_UI_URL=off` leaves the button out. The link
  never carries the UI token.
- The branch is the newest branch pointer comment on the ticket (`Branch pointer:
  branch feat/x, base 3f2a1bc.`, see [How an agent works a ticket](working-a-ticket.md)).
  The criteria show as met once the ticket is done; a milestone's show its goal
  check.

`checkout_task` draws the same card, so a ticket an agent claims over MCP shows up
without an extra call.

### Progress: `show_progress`

![The progress view for DEM-1 Retry failed card payments: Live, updated a few seconds ago, 34s of a 3h estimate, and a timeline of the attempt with three milestones and two comments](../site/static/img/screens/mcp-progress-light.webp)

How one ticket's current attempt is going: its status, the agent, a timeline of
the milestones it recorded and the comments it posted, time against the estimate,
and its last activity.

The view shows the attempt as it stood when the agent called it. **Refresh**
reads it again through your client. Some clients, T3 Code among them, ask you
before every call a view makes, so the views never call anything on their own:
nothing asks you unless you click.

If a read fails the view says why, in your client's words, and when it last read.
There is no Refresh once the client has closed the view, or in a client that
does not let views call tools.

### The queue: `show_queue`

![The queue view in lanes: Ready with DEM-5 marked next and a Take button on each row, Gated with the epic Gift cards waiting on mira.lane and an Approve button, In progress with two tickets, their agents and milestones, and one blocked ticket at the bottom](../site/static/img/screens/mcp-queue-light.webp)

The [pickup queue](queue.md) in lanes: **Ready** in pickup order, **Gated** with
the person each gate waits on, and **In progress** with who holds each ticket and
how its attempt is going. Blocked work is counted at the bottom. `scope` narrows
the lanes to one epic or milestone.

- The first ready row is what `staple queue next` and `next_task` answer, and every
  row they step over shows in Gated, In progress or the blocked line.
- **Take** on a ready row posts "Work DEM-5" into the conversation as your
  message (the client asks you first). The agent that reads it takes the ticket.
  The view claims nothing itself.
- **Approve** on a gated row approves the gate as you, the same way the card
  does: the client asks first, the view says "Approved DEM-4 by Mira Lane · from
  the queue", and redraws the lanes from the approval's answer. A gate someone sent back from the card
  says so on its row.
- Under `queue.policy = strict` only the row checkout accepts now has a Take
  button; the others say which row they wait for.

**Refresh** reads the lanes again.

## Your clicks are recorded as you

The buttons on the card and the queue do not call the tools an agent uses. They
call two tools only a view can call, `approve_gate_from_view` and
`request_changes_from_view`, which record the decision under the person on this
machine:

1. the name you set with `staple config set humanName "Mira Lane"`
   ([Configuration](configuration.md#your-name-in-the-views)), or
2. while that is unset, the gate's owner, the person the gate was waiting on.

They never record the agent's name (`STAPLE_AGENT`), and they take no name from
whoever calls them. The comment the decision leaves is yours, and says where it
came from ("Approved by Mira Lane from the ticket card."), and the gate event
carries the view (`via: ticket_card` or `queue`). The card, the queue, their text
answers and `events_since` all show it.

An agent you ask to approve calls `approve_task` or `request_changes`, and that
decision is recorded under the agent, as before.

**Where the line is.** Both tools declare MCP Apps `visibility: ["app"]`. A client
that follows the standard lets the view call them and leaves them out of the
agent's tool list, so the agent cannot click for you. The client enforces this,
not staple: the server cannot tell a call the view made from one the agent made.
In a client that ignores `visibility`, an agent could call these tools and the
record would name you, marked as from the card, for its decision. Check your
client before you rely on the mark.

The name alone proves less than the mark. Every agent write takes an `actor`, so
an agent can still pass your name to `approve_task`, as it always could. Such a
decision carries no "from the card" or "from the queue": the mark, not the name,
is what says a person clicked.

## When an agent shows each view

The views are display only: they change nothing. The protocol `staple init` writes
into `.staple/AGENTS.md` still keeps agents to these moments, so a conversation is
not buried in cards:

| When | The agent calls | You see |
|---|---|---|
| right after it claims a ticket with `staple checkout` | `show_ticket`, once | the card of the ticket it took |
| after it records a milestone (`staple attempt milestone`, `record_attempt_event`) | `show_progress` | its progress, which then follows every later milestone |
| you ask what is next, what is queued, or what waits on you | `show_queue` | the lanes |
| it hands a ticket on for review, or gates a parent | `show_ticket` | the card, with Approve and Request changes while the gate is pending |

And when not to:

- **One card per claim.** `checkout_task` already draws the card, so an agent that
  claims over MCP does not follow it with `show_ticket`.
- **One progress view per stretch of work.** The view is live, so an agent shows
  it again after a milestone only if it has not shown that ticket's progress since
  you last wrote. It never calls it to refresh.
- **The queue answers you, not the agent.** To choose its own work, an agent asks
  `next_task` (`staple queue next`).

Asked to "pick up the next ticket and start it", an agent that claimed DEM-1 with
`staple checkout` shows its card on its own:

![A Codex thread: the person asks to pick up the next ticket and start it, the ticket card for DEM-1 Show the order summary on phones appears in progress with its two criteria and the running attempt](../site/static/img/screens/mcp-agent-checkout-light.webp)

You can always ask for a view yourself: "show me DEM-12", "how is DEM-12 going?",
"what is in the queue?".

`staple init` never overwrites `.staple/AGENTS.md`. To get these rules into a
repository set up before them, move the file aside, run `staple init` again, and
carry your own edits over into the new one.

## Which clients draw the views

MCP Apps is an extension, so support depends on the client. The
[MCP Apps project](https://github.com/modelcontextprotocol/ext-apps) lists Claude,
ChatGPT, VS Code and Goose among the clients that support it, and the
[MCP clients page](https://modelcontextprotocol.io/clients) has the full list.
`staple mcp` runs on your computer over stdio, so you need a client that starts
local MCP servers, such as Claude Desktop, VS Code or Goose.

| Client | What you see |
|---|---|
| T3 Code, in a Codex thread | The views. The screenshots on this page come from one |
| T3 Code, in a Claude thread | Text |
| Claude Code, Codex CLI and other terminal agents | Text |
| Any other client with MCP Apps | It should draw the views, in its light or dark theme. staple's views are tested in T3 Code and in a reference host |

To check a client, ask the agent to call `show_about`. Where views work, it draws
a small card with staple's version, the workspace and its tickets by status.

## What a client without views gets

Each view tool answers with plain text that says the same thing, so an agent in a
terminal can read it to you. `show_ticket DEM-1` on a fictional demo workspace:

```text
DEM-1 Show the order summary on phones
Todo · Task · high priority · unassigned
Estimate 2h, ran 0s.
Done when:
  [ ] The summary fits a 375px screen
  [ ] Totals stay visible while scrolling
```

`show_queue` on the same workspace:

```text
Queue (advisory) · 2 ready · 1 gated · 0 in progress · 1 blocked
Next: DEM-1 Show the order summary on phones
Ready, in pickup order:
  1. DEM-1 Show the order summary on phones
  2. DEM-2 Add saved cards to checkout
Gated, waiting on a person:
  DEM-4 Gift cards: waiting on mira.lane; holds DEM-5. Approve with approve_task.
Blocked: DEM-3 (by DEM-1).
To take one, say "Work DEM-1".
```

Once a person decides a gate from a view, the card's text says so:
`Gate approved by Mira Lane from the ticket card (owner mira.lane).`

`show_progress` lists the status, the time and the milestones the same way.

## What changed since the last read

A conversation can follow its own tickets, epics, milestones, ideas and linked pull
requests, apart from the workspace queue. `thread_snapshot` answers "where are we
here?" for one page of them: what needs you (a pending gate, a review, an idea's open
questions), what is blocked, what changed since you last read it, then the rest, and
last anything that has gone. It has no view of its own yet; any client gets it as
text. On a fictional demo workspace, after a gate, a status change, a late comment and
new pull request checks:

```text
In this conversation, workspace demo, as of 2026-12-16T14:32:05.000Z · 5 items · 1 need you · 1 blocked · 4 changed since the last read
Needs you:
- DEM-3 [epic] Gift cards — awaiting_approval · gate pending, owner mira · needs a gate decision
    changed: 1 new comment (latest from demo-agent: "Balance page is ready for a look"); status backlog → awaiting_approval; gate none → pending; 2 events (gate requested, status changed)
Blocked:
- DEM-7 [task] Refunds to a saved card — backlog · blocked by DEM-6
Changed since the last read:
- DEM-5 [task] Saved cards at checkout — done
    PR demo/shop#41, merged, checks failing (e2e), read 3m ago
    changed: 1 new comment (latest from lane-laptop: "Sandbox keys rotated yesterday"); status backlog → done; pull request updated (demo/shop#41), checks pending → failing; 1 event (status changed)
- DEM-8 [milestone] Winter release — backlog · 1/2 done, criteria 1/1 met
    changed: progress 0/2 → 1/2 done, criteria 0/1 → 1/1 met
```

- **The first read is the baseline.** An item read for the first time shows no
  changes; staple records where its history starts on this machine.
- **Only you clear a change.** A refresh, a failed refresh or a second card never
  does. `mark_thread_read` records the position the snapshot showed you, so anything
  that arrived after that card stays new, and an older card's position is refused as
  stale.
- **Late changes count.** A comment synced in from another device counts as new even
  when it is dated before your last read.
- **Pull requests come from the last read.** Their state and checks are the copy this
  machine last fetched, with its age; a snapshot never calls GitHub.
- **A gone item stays in its place.** A ticket removed from the workspace, or a pull
  request no longer linked to anything, is listed as missing and the rest reads as
  usual.
- **A one-off list keeps no history.** With `refs` instead of a saved selection, the
  snapshot shows the items as they are and records nothing.

The selection and its read positions stay on this machine (`hub.db`); they never
sync, and the tracker is not written.

## What a view can reach

Each view is one HTML file with its script and styles inside, served as a
`ui://staple/<name>` resource. The client draws it in a sandboxed frame with no
network access, follows its own light or dark theme, and passes the view the
tool's answer. A view reads and writes only by calling staple's tools through the
client, so a write goes through the same prompt as any other tool call.

[MCP tools](mcp-tools.md) lists every tool, and
[the MCP tools in detail](../design/mcp-tools.md#mcp-apps-views) has each view's
answer shape.
