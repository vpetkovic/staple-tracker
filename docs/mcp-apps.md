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

The screenshots come from fictional demo workspaces, so the same ticket number
can name different tickets from one picture to the next.

The three cards share one layout. The bar names the card and carries its tools:
the time the card was read (**as of 14:32**, just the time on a narrow card) is
its Refresh button, and Open in Staple sits beside it when the web UI is
configured. Rows sit on thin dividers; only what needs you, such as a pending
gate, gets a tinted area. Time spent and the estimate are figures, never a bar,
and time past the estimate is red. Secondary detail folds away and opens in
place: everything in a folded section is already in the card, so opening it
asks your client nothing. Every button and section is reachable with Tab, Enter
and Space, on a phone-width card and a wide one, in light and dark themes.

### Ticket card: `show_ticket`

![The ticket card for REL-7 Resolve edit conflicts on reconnect: awaiting approval, the acceptance criteria on the left and, beside them, a tinted pending gate waiting on Mira Lane with Approve and Request changes, and a folded Details line with the branch](../site/static/img/screens/mcp-ticket-light.webp)

One ticket: its status, kind, priority and assignee, then the decision beside
what it is about: the gate and who it waits on next to the acceptance criteria
with their marks and the pull requests (on a narrow card the decision comes
first). **Details** folds away the current attempt, the branch it is on, the time
spent and the estimate.

- While a gate is pending, **Approve** and **Request changes** answer it, as you.
  Your client asks you first, and the decision is recorded under your name, not
  the agent's (see [Your clicks are recorded as you](#your-clicks-are-recorded-as-you)).
  Request changes asks for a note, which becomes a comment on the ticket
  ([Approval gates](approval-gates.md)). Once decided, the card says who and
  where: **Gate approved** by Mira Lane · from the card.
- **Retracted comments** folds away the comments taken back on the ticket: who
  retracted each, when and why, without its text. While the
  [Retract mistaken output](configuration.md#labs-experiments) experiment is on,
  **Restore** brings one back, as you.
- **Open in Staple** opens the ticket in the [web UI](web-ui.md), at
  `<base>?ws=<workspace>&issue=<REF>`, on the destination
  [Open in Staple](#open-in-staple) picks.
- The branch is the newest branch pointer comment on the ticket (`Branch pointer:
  branch feat/x, base 3f2a1bc.`, see [How an agent works a ticket](working-a-ticket.md)).
  The criteria show their marks once one was [marked](working-a-ticket.md#mark-each-criterion),
  and until then as met once the ticket is done; a milestone's show its goal
  check.

`checkout_task` draws the same card, so a ticket an agent claims over MCP shows up
without an extra call.

### Undo a scaffold: `unscaffold_idea`

What [undoing an idea's scaffold](plan.md#undo-a-scaffold) would take, when an agent tells you one
was a mistake: the tasks it would void, what else goes and what stays, and the agent's reason,
which you can change. **Undo scaffold** does it as you. When something stops it, the card names
each reason and has no button. If anything changed since the card was drawn, nothing is written
and **Read it again** shows it as it is now. The card is part of the `retraction`
[Labs experiment](configuration.md#labs-experiments).

### Take back an actor's work: `retract_actor`

Everything [one actor wrote in a time window](cli.md#retract-an-actors-work), when an agent tells you
another one (or it itself) went astray: the records that would be voided, the scaffolds undone, the
comments retracted and the documents put back, then what others wrote that is hidden with them, what stays, what nothing reverses and how far
this computer can see. You can change the agent's reason. **Take it back** does all of it as you.
When something is in the way the card names it, offers to leave standing what may stand, and says what the rest needs first. If
anything changed since the card was drawn, nothing is written and **Read it again** shows it as it is
now. The card is part of the `retraction` [Labs experiment](configuration.md#labs-experiments).

### Progress: `show_progress`

![The progress view for REL-4 Debounce the file watcher: the newest milestone, Burst test passes at 500 files, recorded 18 minutes before the snapshot, then time spent 1h 06m beside a 3h estimate, 3 milestones, the last activity, and the activity newest first with two earlier entries folded](../site/static/img/screens/mcp-progress-light.webp)

How one ticket's current attempt is going. It leads with the newest milestone
(even when later comments pushed it out of the entries the card carries) and how
long before the snapshot it was recorded, then the figures: time spent
beside the estimate, milestones recorded and the last activity. The activity
below reads newest first; older entries the card holds fold into **N earlier
entries**, and the card says how many older ones it left out.

The view shows the attempt as it stood when the agent called it. The snapshot
time in the bar (**Refresh**) reads it again through your client. Some clients, T3 Code among them, ask you
before every call a view makes, so the views never call anything on their own:
nothing asks you unless you click.

If a read fails the view says why, in your client's words, and when it last read.
The footer says whether the attempt is open. There is no Refresh once the client
has closed the view, or in a client that does not let views call tools: the time
then shows as plain text.

### The queue: `show_queue`

![The queue card: REL-6 marked Next with Take, Waiting on a person with the gate on REL-7 and Approve, Ready after that with numbered rows and quiet Take buttons, then folded In progress, Blocked and Not takeable lines](../site/static/img/screens/mcp-queue-light.webp)

The [pickup queue](queue.md), leading with what needs you: the **Next** ticket,
then **Waiting on a person** with the gates and who each waits on, then **Ready
after that** in pickup order. **In progress** (who holds each ticket, how its
attempt is going), **Blocked** and **Not takeable now** fold away, their summary
line naming the tickets. `scope` narrows the card to one epic or milestone.

- The Next ticket is what `staple queue next` and `next_task` answer, and every
  row they step over shows under Waiting on a person, In progress, Blocked or Not
  takeable now.
- **Take** on a ready row posts "Work DEM-5" into the conversation as your
  message (the client asks you first). The agent that reads it takes the ticket.
  The view claims nothing itself.
- **Approve** on a gated row approves the gate as you, the same way the card
  does: the client asks first, the view says "Approved DEM-4 by Mira Lane · from
  the queue", and redraws the lanes from the approval's answer. A gate someone sent back from the card
  says so on its row.
- Under `queue.policy = strict` only the row checkout accepts now has a Take
  button; the others say which row they wait for. Strict order is checked
  against the whole plan: when `scope` hides the row checkout takes first, the
  card names it as Next, outside this view, with its Take, and every row in the
  scope waits for it.
- **Open in Staple** opens the web UI's queue page for the workspace
  (`<base>?ws=<workspace>&view=queue`), on the same destinations as the ticket
  card: the payload's `destinations` lists the page on each.

The snapshot time in the bar (**Refresh**) reads the queue again.

## Open in Staple

Every card has the same Open in Staple control beside its snapshot time. It
opens the web UI at the card's own item, and never carries a user name,
password, token, signed query or fragment: links keep only the address, a plain
path, the workspace and the item.

The server cannot see a running UI or where you are reading, so it never probes
or guesses. `STAPLE_UI_URL`, when set, is the only address, and
`STAPLE_UI_URL=off` (or a value that is not an http or https address) leaves the
control out. Otherwise the local address is `http://127.0.0.1:<port>/` with the
port `staple ui` tries first (`staple config set port`), and
`staple config set tailnetUrl <url>` adds the address other devices on your
tailnet reach. A tailnet address is refused when it is a loopback address or
carries a user name, password, query, fragment or anything but plain path
segments, and the refusal never repeats it.

- **One address**: a plain **Open ↗** (**Open in Staple ↗** on a wide card). Its
  tooltip names the address; a local one says it opens only on the computer
  running Staple.
- **Local and tailnet, one preferred** (`staple config set openDestination
  local|tailnet`): **Open ↗** plus a caret. The caret opens a chooser inside the
  card listing both, with the one in use marked. On a wide card the destination
  is written beside the caret; on a narrow one it stays in the chooser, the
  tooltip and the note after opening.
- **Local and tailnet, nobody chose** (`ask`, the default): **Open** with a caret
  asks where, in the card. Picking one opens it there. With **Remember on this
  machine** ticked, and once your client has taken the open, the card also asks
  it to save the pick as this machine's `openDestination` (the app-only `set_open_destination_from_view`, the
  same setting as `staple config set openDestination`), so every card and the
  text answers use it without asking from then on. Unticked, the pick holds for
  that card only. The text answer lists every link, and the payload's `url` is
  null with each link in `destinations`.
- **A preferred tailnet with no address** is never quietly replaced by the local
  one: **Open** asks, the chooser says no tailnet address is set, and only the
  local address is offered, for you to pick.

After opening, the card says what it asked your client to do and where ("Asked
the host to open REL-7 on the tailnet, studio.example.ts.net."), never that the
page loaded. If your client declines, or cannot open links at all, the card
says nothing loaded and shows the link as text to copy. The `show_thread` text says how
each item's link is formed from the workspace links it lists. Your browser signs in
to Staple as it always does; nothing in the conversation authenticates.

## Your clicks are recorded as you

The buttons on the card, the queue and the In this thread card do not call the
tools an agent uses. They call tools only a view can call, `approve_gate_from_view`,
`request_changes_from_view`, `comment_from_view`, `edit_from_view` and `restore_comment`, which record
the write under the person on this machine:

1. the name you set with `staple config set humanName "Mira Lane"`
   ([Configuration](configuration.md#your-name-in-the-views)), or
2. while that is unset, for a gate decision, the gate's owner, the person the gate
   was waiting on. A comment or an edit has nobody to fall back on, so the card
   does not offer them until the name is set, and says how to set it. Undo scaffold
   does the same. Void and Restore on the ticket card (the `retraction`
   [Labs experiment](configuration.md#labs-experiments)) are refused the same way.

They never record the agent's name (`STAPLE_AGENT`), and they take no name from
whoever calls them. The comment the decision leaves is yours, and says where it
came from ("Approved by Mira Lane from the ticket card."), and the gate event
carries the view (`via: ticket_card`, `queue` or `thread`). The card, the queue, their text
answers and `events_since` all show it. A comment from the In this thread card is
your words as you wrote them, author type `user`, and its `comment_added` event
carries `via: thread`.

An agent you ask to approve calls `approve_task` or `request_changes`, and that
decision is recorded under the agent, as before.

What you capture, ask and answer in the In this thread card goes through three
more view-only tools, `capture_idea_from_view`, `ask_question_from_view` and
`answer_question_from_view`. They record the write under your `humanName` and,
with no gate owner to fall back on, refuse while it is unset; the card says so
and shows the command. An agent plans with `capture_idea` and `update_idea`.

**Where the line is.** All of these tools declare MCP Apps `visibility: ["app"]`. A client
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

Opening a view leaves tickets unchanged. A saved thread records a local baseline
on the first read of each item. For everything waiting on you in the workspace,
use `attention` (CLI `staple attention --json`). The protocol in `.staple/AGENTS.md`
calls for a card at these moments.

| When | The agent calls | You see |
|---|---|---|
| right after it claims a ticket with `staple checkout` | `show_ticket`, once | the card of the ticket it took |
| after it records a milestone (`staple attempt milestone`, `record_attempt_event`) | `show_progress` | its progress, which then follows every later milestone |
| you ask what is next or queued | `show_queue` | the lanes |
| it hands a ticket on for review, or gates a parent | `show_ticket` | the card, with Approve and Request changes while the gate is pending |
| you ask what this conversation is tracking, what changed, or what needs you here | `show_thread` with this conversation's `thread` | the [In this thread card](#the-in-this-thread-card) |

And when not to:

- **One card per claim.** `checkout_task` already draws the card, so an agent that
  claims over MCP does not follow it with `show_ticket`.
- **One progress view per stretch of work.** The view is live, so an agent shows
  it again after a milestone only if it has not shown that ticket's progress since
  you last wrote. It never calls it to refresh.
- **The queue answers you, not the agent.** To choose its own work, an agent asks
  `next_task` (`staple queue next`).
- **The conversation rides on every create and claim.** An agent passes the same
  `thread` to `create_task`, `capture_idea`, `import_idea`, `create_milestone` and
  `checkout_task`, so
  what it makes or takes here is followed here. It does not show the In this thread card
  after each one: the card answers you when you ask, and it is never called to refresh.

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

## Following work in a conversation

Ask an agent "where are we here?" and it can answer from what this conversation
followed, not the whole workspace: the tickets it created or claimed here and anything
you asked it to follow. Two conversations about the same workspace keep separate lists.
The list holds references only (no conversation text) and stays on the machine that runs
`staple mcp`, in its hub. It never synchronizes to another device; there, reopen a list
from the references themselves.

How the conversation is named, on each call, as `thread`:

- **`binding`**: the host's own stable identifier for the conversation, when the host gives
  the agent one. staple stores only a digest of it. An agent name, a workspace path, the
  MCP connection or a harness session is never a conversation identifier.
- **`collection`**: the opaque key (`thr_…`) of a saved list. A host with no reliable
  conversation identifier has the agent carry this key from the result that returned it.
- **Neither**: nothing is followed. `list_thread` with `refs` opens a one-off list of
  explicit references (`APP-12`, `I-APP-3`, a linked pull request's URL), saved nowhere and
  with no read history; `follow_items` without `thread` saves it under a new key.

A create or claim that carries `thread` (`create_task`, `capture_idea`, `import_idea`,
`create_milestone`, `checkout_task`) adds its item once. A replayed create, a retried
claim, a preview, a refusal, a read or a mention adds nothing. A claim that resumes work in
a new conversation follows it there too. Removing an item with `unfollow_items` changes
only that list: the ticket, its gate and its queue position stay. An item whose record has
gone stays listed until you remove it, by the id the list shows.

If following fails after the write (an unknown key, for example), the write still stands.
The answer's `thread` says why and names the `follow_items` call that recovers, and its
text carries the same note. A URL you pass is repeated in an answer without its query or
fragment.

Work done outside the MCP server, with the CLI or in the web UI, is not followed on its
own. After it, the agent calls `follow_items` with the same `thread` and the references.

## What changed since the last read

`thread_snapshot` answers "where are we here?" for one page of what a conversation
follows (named by `thread` as above): what needs you (a pending gate, a review, an idea's open
questions), what is blocked, what changed since you last read it, then the rest, and
last anything that has gone. `show_thread` draws the same page as the
[In this thread card](#the-in-this-thread-card); `thread_snapshot` is the agent's
read and any client gets it as text. On a fictional demo workspace, after a gate, a status change, a late comment and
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

The read positions stay on this machine with the list; they never sync, and the
tracker is not written.

## The In this thread card

`show_thread` shows what this conversation follows as a card of its own, separate
from the queue: **Decisions and blockers** first (a pending gate, a review, an idea's
open questions, blocked work), then **Changed** since your last read with a count of
what is new on each row, then **Unchanged**, then anything **Not readable**. It takes
the same `thread` (or `refs` for a one-off list) as `thread_snapshot`.

- **+** opens a field: type a ticket, an idea number or a linked pull request's
  link and press **Track**. The client asks first; the card then reads the list
  again with the new row. Tracking something already tracked says so and adds
  nothing.
- **Open a row** to see the item inside the card: its status, gate, blockers, open
  questions, milestone figures, pull requests with their checks and age, and what
  changed. A ticket is then read once more for its criteria and time figures.
  **Back** returns to the list on the same row, with the keyboard on it and the
  sections you opened still open. Rows keep their place until you refresh.
- **Decide and update a ticket in the card.** A row whose gate waits on you has
  **Approve**. A ticket's page adds **Request changes** (with a note for the next
  agent), **Comment** and **Edit** (title and description), says who your click is
  recorded as, and folds the description and the newest five comments (opening
  them asks nothing). The client asks before each write. Its answer carries the
  ticket as it now stands, so the page redraws and, after **Back**, the row shows
  what you did ("Approved by Mira Lane · from the thread") in its place until you
  refresh.
- **A click lands once.** A second click while one is out does nothing. A refusal
  or a declined prompt keeps what you typed and says nothing changed. A decision
  that was already made elsewhere is refused and its buttons go. When the answer
  is lost, the card says the write is not confirmed: Approve or Send back then
  reads the ticket before trying again, a comment is sent again with the same
  retry key (so it is posted once), and an edit names the words it started from
  (so a save that already landed is not written twice, and one somebody else
  changed meanwhile is refused with your typing kept).
- **Related records open in the card too.** An epic lists its children (how many,
  how many are resolved, and the first eight), a blocked ticket its blockers, a
  milestone its criteria with whether each is met, not met or not known yet (and
  why), and a followed pull request the records it is linked to with where each
  stands in review. Open one and **Back** returns to the page you came from, on
  that row, then to the list.
- **Ideas.** Opening an idea reads its plan once: its stage, brief, goal, open
  questions, decisions, breakdown and acceptance (the last three folded). Each open
  question has **Answer**, also on the idea's row in the list: your answer is
  recorded as a decision ("Answered by Mira Lane from the thread card: …") and the
  question is resolved, in one write; sending the same answer again adds nothing.
  **Ask** adds a question. A dropped or delivered idea takes neither, and its page
  says so. Marking an idea
  shaped, scheduling it and its dates stay yours in Staple's Plan, which the
  idea's **Open** button takes you to. An idea that became an epic keeps its idea
  number on its page, with **Review the plan** a click away.
- **New idea**, in the **+** field, captures a raw idea and tracks it in this
  conversation. A second click, or a retry of the same draft, adds nothing.
- **Pull requests** show their state, checks and when this machine last read them,
  each labelled unknown when the saved copy has none. A provider's own review
  decision is not in that copy, so it reads unknown; the card makes no provider
  call.
- **Workspace queue · N ready**, in the footer, asks the agent to show the queue
  card (`show_queue`).
- **Open in Staple** on the list opens the workspace; on an item it opens that
  item: a ticket's detail, an idea's Plan panel (`view=plan&issue=<REF>`), and for
  a linked pull request the ticket it is linked on, with **Open #84** beside its
  checks for the review itself. A destination picked on the list holds for every
  item you open in the card, and one changed on an item holds when you go back.
- **Stop tracking** (on an item, or on a row that can no longer be read) removes it
  from this conversation only. The ticket, its gate, the queue and other
  conversations are untouched.
- **Mark read** clears the changes the card shows; opening a changed item does
  too. A refresh never does.
- A long list folds each group after six rows (opening them asks nothing) and
  loads the next page with **Load more**, one read.
- If a ticket can't be read when you open it, the card says why and offers
  **Try again**, **Stop tracking** and **Back to the list**. A failed refresh keeps
  the card as it was, unread changes included. A client that lets cards call no
  tools shows the list read-only; a card the client closed turns its buttons off
  and tells you to ask for a fresh one.

## Set up, resume and clear

### Set it up once per computer

1. [Connect your agent](connect-your-agent.md) so it runs `staple mcp`.
2. Tell staple who you are, so what you click in a card is recorded as you:
   `staple config set humanName "Mira Lane"`.
3. Say where Open in Staple goes. Reading on the computer that runs `staple ui` needs
   nothing more: the card opens `http://127.0.0.1:<port>/`. To read on another device
   of your tailnet, add the address it reaches, and say which one to use without asking
   if you want:

   ```bash
   staple config set tailnetUrl https://studio.example.ts.net/
   staple config set openDestination tailnet    # local, tailnet, or ask (the default)
   ```

   `STAPLE_UI_URL` in the agent's MCP configuration pins one address instead, and
   `STAPLE_UI_URL=off` hides the button ([Where Open in Staple
   goes](configuration.md#where-open-in-staple-goes)).
4. Ask the agent to call `show_about`. A card means your client draws views; text means
   it does not, and every answer comes as text instead. Then ask "where are we here?".

### Resume a conversation

- **A host with a stable conversation identifier.** The agent passes it as
  `thread.binding` on every call, and the same list comes back on any new connection on
  this computer, with what you have read.
- **A host without one.** The first `follow_items` without `thread` answers with a key
  (`thr_…`). The agent keeps it in the conversation and passes it as
  `thread.collection`. The key is random, so it cannot be guessed or rebuilt: if the
  conversation loses it, the agent follows the items again and gets a new key.
- **On another computer.** The list and its read positions stay on the computer that
  made them, so the binding names nothing there and the key resolves nothing. The agent
  opens the same items from their references (`show_thread` with `refs`), a one-off list
  with no read history; `follow_items` with the same references saves it on that
  computer, under a key of its own.

### Clear tracking

- **One item:** **Stop tracking** on its page in the card, or `unfollow_items` with
  `refs`.
- **Everything:** `unfollow_items` with `all: true` empties the list and keeps its key,
  so what the agent creates or claims next is followed into it again.
- **Only the list changes.** The ticket, its gate, the queue and every other
  conversation's list stay as they are.
- **What changed** clears with **Mark read** in the card (`mark_thread_read`), or by
  opening the item. A refresh never clears it.

## What a view can reach

Each view is one HTML file with its script and styles inside, served as a
`ui://staple/<name>` resource. The client draws it in a sandboxed frame with no
network access, follows its own light or dark theme, and passes the view the
tool's answer. A view reads and writes only by calling staple's tools through the
client, so a write goes through the same prompt as any other tool call.

[MCP tools](mcp-tools.md) lists every tool, and
[the MCP tools in detail](../design/mcp-tools.md#mcp-apps-views) has each view's
answer shape.
