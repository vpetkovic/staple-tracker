# Provider integrations

Staple links existing provider issues and pull requests to local tickets. A link preserves the
provider URL and scoped identity; it does not merge tickets. Multiple tickets can reference the
same source, and one ticket can reference sources from several providers.

GitHub CLI, the Linear GraphQL API, the Azure DevOps REST API, the ClickUp REST API, the monday.com GraphQL API and the Jira Cloud REST API support live reads.

## Connect a plugin provider

For another service, [install and enable its plugin](plugins.md) from the
CLI on this computer. Under **Settings → Integrations → Add connection**,
choose the provider and enter its connection details. For credentials,
enter variable names and set the values in the environment that starts
Staple. Choose a source under **Workspaces** to search and link issues.

Plugin providers are read-only. The workspace can sync mappings and links.
Each computer needs its own approved plugin and matching connection to
read live data. If the plugin is missing or disabled, existing links stay
visible. See [Tiny Issues](../examples/plugins/tiny-issues/README.md) for
a local example.

## Connect GitHub

Install `gh` on the computer running Staple and authenticate there with `gh auth login`.
Open **Settings → Integrations**. Staple notices the sign-in and offers **Connect as <account>**;
**Add connection** covers another account or a GitHub Enterprise host. Staple reuses the effective
CLI authentication, including environment-token precedence. It refuses an unexpected account and
never changes CLI authentication or extracts a token.

Connections belong to the computer, not to a workspace: one list serves every workspace, and
another machine needs its own. Each connection shows its status at all times (Connected, Sign-in
needed, Wrong account, No access, Rate limited, Offline, CLI missing). The screen rechecks when
it opens and every two minutes while it is visible; **Check now** rechecks everything and the
icon on a row rechecks one. A connection that is not working says what is wrong and what to do,
with the command to copy where there is one. Checking a connection does not change it.

## Choose what each workspace searches

Under **Workspaces** on the same screen, each workspace lists its sources: GitHub repositories,
Linear teams and Linear projects, Azure DevOps projects, ClickUp spaces and lists, monday.com boards, and Jira projects. **Add** opens
a searchable list of what your connections can read; adding or removing a source saves at once and syncs with that workspace. Search and linking
follow these sources:

- a workspace with sources searches and links only those;
- a workspace with none searches everything chosen for any workspace on this computer;
- **All workspaces** searches everything chosen;
- with nothing chosen anywhere there is no live search, and an exact pasted URL still links.

Search never covers all of GitHub.

## Review new external issues

Open **Settings → Integrations → Incoming issues**. In a local workspace, a mapped source
starts showing newly opened issues when Staple first checks it. An edit to an older issue
doesn't bring it into the Inbox. For a GitHub repository, **Include specific existing issues
once** accepts up to four issue numbers for manual review. These never trigger automation.
Choose **Off** to stop discovery while keeping manual search and linking available.

In a shared workspace, an owner first chooses a **Discovery machine** with provider access.
Everyone in that workspace can then see summaries, including private issue titles, links,
states and opening times. Provider credentials and descriptions stay on the reader. A member
without provider access can still review the summary and link an existing task. Creating
a task copies the title and description into the shared backlog.

**New external issues** appears first by default. Change its position to **After failing
checks** or **Last** on this computer. Open a row to read the issue and mark it seen.
The row also lets you link an existing task or open the original issue. In Preview, choose
**Create task** or **Ignore for everyone**. Undo an ignore immediately or from **Recent
activity** in integration settings. Ignoring an issue only affects that workspace.

Linking a task or closing the external issue clears the row. Removing the last applicable
link or reopening the issue can bring it back for manual review. When multiple workspaces
map the same source, choose how to handle it from **All workspaces**.

- **One receiving workspace** delivers issues to the workspace you select. This is the default.
- **Handle separately** lets each workspace decide what to link.
- **Clear everywhere on link** shows the issue in participating workspaces until any one
  of them links it. A reader with access to those workspaces shares the result without
  sharing the other workspace's task number.

Staple checks on launch and every 15 minutes while the UI server runs. Choose 5, 10, 15,
30 or 60 minutes, or use **Refresh now**. After downtime, discovery resumes from its last
successful check. If a reader falls behind, check its access and last check time here.

### Automatically create matching tasks

Choose **Auto-create matching tasks**, enter one exact label or tag and use **Preview rule**.
The preview samples pending issues using labels first seen on this computer. Saving the
rule only affects future issues. A verified match creates a linked backlog task without
assigning or queuing it. Nonmatches, possible duplicates and issues with missing labels
stay in the Inbox. Adding a label later won't trigger the rule. Review outcomes in
**Recent activity**.

## Link an issue or pull request

Open the link dialog from a task's **Linked issues** or **Pull requests** row, the **External
links** tab, or the command palette. The task you opened it from is the target, shown in the
header and changeable there. Type to search every source in scope, or paste an exact HTTPS URL.
The scope control states what is being searched and can narrow to one source. Results show their
state, their key and whether they are already linked here or to another task. **Enter** links the
selected result and the dialog stays open for the next one; **Undo** removes a link just made.
A source that cannot be reached is named in one line while the rest of the results still show.
An item outside the workspace's sources is refused, with the
offer to add that source and link.

Search does not import work. Earlier AI migrations can be matched by a retained scoped identity
or full source URL, including completed tickets. Similar titles never establish identity.

**Create task from this** copies an issue's title and body once and requires a stable retry key.
If a task for it may already exist, Staple shows the matches and asks before creating another.
Creation never adds the task to the pickup queue. Pull requests attach to existing tasks as
references.

## Pull requests for a ticket's branch

A ticket records the branch its work lives on and the commit that branch was cut from:
`staple branch ABC-12 feat/abc-12 --base 3f2a1bc` (MCP `set_branch`), at checkout. A ticket
worked before this existed is read from its newest `Branch pointer: ... branch <name>, base
<sha>` comment while the field is empty.

The pull requests opened for that branch then link themselves. While the web UI is open, its
poll asks the local `gh` every two minutes, per workspace, for the most recently updated pull
requests of each GitHub repository mapped to the workspace (one request per repository), and
links every one whose head is an open ticket's branch in that repository and that was opened
after the ticket was filed (an older pull request on a reused name such as `fix/typo` is
somebody else's work). A pull request you unlink stays unlinked. A replaced pull
request and its successor are both linked; a stacked one on another branch is linked by hand
(**Link pull request**, `staple integrations link`) and kept current the same way, with
**Stacked on** to draw the stack. For an open or draft pull request it also reads the checks on
the head commit, and it reads every open ticket's open and draft linked pull requests again,
branch or not, so a failing check clears once it passes. A repository the account cannot read is
reported and the others are still read. `staple branch ABC-12 --discover`, `staple integrations discover` and
`integration_write` `discover` run the same lookup on demand.

It only reads. It never unlinks, never writes to GitHub, and never changes a ticket's status:

- the task row's pull request badge draws every linked pull request, draft, open, merged and
  closed each with its own glyph, and the detail's **Pull requests** row lists them all;
- a failing check puts a crossed circle beside the pull request, and a check still running a
  dashed one, on the row badge, the detail's chip and the External links row. Passing checks
  draw nothing. A badge that stands for several pull requests opens their list on hover,
  keyboard focus or tap: each title, state and check, one click from the provider;
- a merged pull request puts **Mark done** beside a line saying so, under the status, and
  `staple branch` prints the `staple done` command; finishing stays your call;
- a failing check on an open or draft pull request of an open ticket is a row on the
  attention list (**Pull requests with failing checks**) until a later read sees the checks
  pass, or the pull request merges or closes.

A `gh` that is not signed in, a connection in another failing state, or a workspace with no
GitHub repository mapped finds nothing: the answer names the connection's state and what to do,
and the connection's status in Settings shows the same. When the web UI's last lookup found no
pull request for an open ticket's branch, the detail says so in a line under **Branch**, with
the reason and the connection's action when the lookup failed (for example
`Run gh auth login --hostname github.com ...`). The line follows the lookup, so it can lag a
change by up to two minutes; mapping a repository, editing a connection or checking it again in
Settings makes the next poll look again. A repository outside the workspace's mapping is never
read, and a branch of the same name in a fork does not count.

Check results come from both places GitHub keeps them: every check run on the head commit
(`gh api .../check-runs`, a page of 100 at a time until its `total_count` is read, at most ten
pages) and the commit statuses older CI still reports (`gh api .../status`). They sum up as one
result. Any failing run (`failure`, `timed_out`, `cancelled`, `action_required`,
`startup_failure`) or failing status (`failure`, `error`) fails it; otherwise a run still going,
a run concluded `stale` or with a conclusion Staple does not know, a `pending` status, or more
check runs than ten pages hold leaves it pending, never passing. A commit with neither check runs
nor statuses has no checks. When the account cannot read one of the two, a failure in the other
still fails, and otherwise the checks are unknown.

### A parent's pull requests

A parent, an epic included, also shows every pull request linked on its descendants, so a
feature is reviewed from its parent without opening each child. Its own come first, then its
descendants' in tree order. A pull request linked on two tickets of the subtree is listed once
and names both. Done and cancelled children count, because a merged pull request on a finished
child is part of the feature's history. While the parent is open, the background refresh
reads a finished child's open or draft pull request again too, so a pull request merged after
its child was closed does not stay open on the parent.

- The parent's row badge is a tally of the whole set by state: failing checks first, then open,
  draft, merged and closed. It never leads with one number, because that number could be a
  child's pull request. Its list names the tickets of each pull request, the ones that need a
  person first. On a narrow row the tally folds to a glyph and the total, and it stays on a
  phone row.
- The detail's **Pull requests** row keeps the parent's own chips, exactly as on a ticket
  with no children. Under them one line, for example "8 in tasks inside" with the same tally,
  stands for the descendants' pull requests and opens their list.
- **External links** lists them under **In tasks inside**, after the parent's own links, each
  row naming the tickets it is linked on. Clicking a ticket opens it; unlinking and stacking
  stay with the ticket that owns the link. **Refresh all** reads these again too.
- Each row under **Tasks inside** shows that child's pull requests, a tally when the child is
  itself a parent.
- On a phone the pull request pill counts the whole set and opens External links.
- The ticket card in an agent host lists the same set under **Pull requests**.
- `staple show <parent>` prints the set under `pull requests (this ticket and its descendants):`.
  `staple show --json`, MCP `get_task` and `/api/agent-context` carry it as
  `subtreePullRequests`: each pull request with `own`, `tickets`, `checks` and its provider
  `ref`, and each ticket with `childId`, the parent's direct child it sits under (null for the
  parent itself). The terminal and the card text add `checks failing: <names>` or
  `checks pending` after a pull request's state, and nothing when its checks pass. `show_ticket`
  has the same field, null on a ticket with no children, and every card also carries the
  ticket's own `pullRequests`.
- A ticket with no children is unchanged and has no `subtreePullRequests`. A parent with no
  pull requests in its subtree shows nothing in that slot.

## Connect Linear

Create a personal API key in Linear's **Settings → Security & access** with read access to the
teams you want to use. Set it in the environment of the process running Staple, then restart that
process. For a background service, configure its environment privately. Never pass the key as a
CLI argument or paste it into a connection form.

From the CLI or an agent, name only the variable: Staple reads the key's user and organization once
with Linear's `viewer` and `organization` query and saves their ids. The key is sent only to
Linear's API; it is never saved, returned or logged. Editing a connection without ids checks the
key against the user and organization it was made with, and configuring the same user,
organization and variable again updates that connection instead of adding another. You can still pass `--account USER_UUID` and `--scope ORGANIZATION_UUID`
(MCP `account` and `scopeId`); they are checked against the key, and a key that answers for a
different user or organization is refused. A missing or rejected key is refused with the same
message and action that connection health would show, in the error's `detail.state` and
`detail.action`, and nothing is saved. Configure needs a live session, because it reads the key.

In **Settings → Integrations**, choose **Set up** on the Linear row (or **Add connection → Linear
workspace**), enter the environment variable name and the two ids, and save. To find the ids, run
`query { viewer { id } organization { id urlKey } }` with the key in
[Linear's GraphQL explorer](https://studio.apollographql.com/public/Linear-API/variant/current/explorer).
Then add teams or projects to a workspace under **Workspaces**. Staple checks the key's user and
organization on every response. A revoked key or changed account fails without replacing the
saved copy.

The key value stays server-side. Only the variable name and expected identity are saved in a
machine-local connection file. Use different variable names for different accounts. Organization
UUIDs scope team preferences; old GitHub repository preferences and browser defaults still work.

```sh
# Connections belong to this computer; every workspace uses them.
staple integrations configure --provider linear --credential-env STAPLE_LINEAR_API_KEY --json
# Or say who you expect, and have the key checked against it:
staple integrations configure --provider linear \
  --account USER_UUID --scope ORGANIZATION_UUID --credential-env STAPLE_LINEAR_API_KEY --json
staple integrations containers --connection CONNECTION_ID --json                          # teams
staple integrations containers --connection CONNECTION_ID --container-kind project --json  # projects
staple integrations map --ws my-workspace --connection CONNECTION_ID --container TEAM_UUID --json
staple integrations search --ws my-workspace --text login --json
staple integrations preview --ws my-workspace --connection CONNECTION_ID --container TEAM_UUID --key ENG-123 --json
staple integrations link --ws my-workspace --ref ABC-12 \
  --url https://linear.app/my-workspace/issue/ENG-123/example --confirmed --json
staple integrations refresh --ws my-workspace --resource RESOURCE_ID --json
```

Paste an exact issue URL in the link dialog, or type to search the mapped teams and projects,
most recently updated first, with **Show more** for further pages. An empty field lists recent
issues. Linear preserves native workflow states and uses organization, team and issue UUIDs for
identity. A Linear status also carries its workflow category (`triage`, `backlog`, `unstarted`,
`started`, `completed` or `canceled`, from the state's type) as `status.category`, in the saved copy
and in shared context; GitHub statuses have no category. A machine on an earlier Staple version
keeps only the state's id and name, so context it shares arrives without a category until a
newer machine reads the issue again. Issue identifiers and URL slugs are display context. Linear
has no PR capability; GitHub PRs can coexist with Linear issues on the same Staple ticket, and the **Pull requests** filter
skips Linear sources.

Requests use the fixed `https://api.linear.app/graphql` endpoint, a 15-second timeout, a 2 MB
response limit and 50 items per page. Cursors are bound to the connection and search. Authentication,
permission, rate-limit and GraphQL failures return redacted messages. No provider writes, two-way
synchronization or outbound projection are included.

Sources: [GraphQL API](https://linear.app/developers/graphql), [TypeScript SDK](https://linear.app/developers/sdk).

## Connect Azure DevOps

Create a personal access token in Azure DevOps (**User settings → Personal access tokens**) with
the **Work Items (Read)** and **Project and Team (Read)** scopes, for one organization or for all
accessible organizations. Set it in the environment of the process running Staple, then restart
that process. Never pass the token as a CLI argument or paste it into a connection form.

In **Settings → Integrations**, choose **Add connection → Azure DevOps organization** and enter
the environment variable name. A token made for all accessible organizations lists them, and you
pick one; otherwise type the organization name from `dev.azure.com/<organization>`. Save. Staple
reads the token once to learn your user id and the organization's id and binds the connection to
both. Every later command checks them again, so a token for another user fails with **Wrong
account**, and a token for another organization fails with **Sign-in needed** (or **No access**,
for a token that reaches all your organizations) instead of reading through it. An organization
that no longer exists under that name, for example after a rename, says so and asks you to add the
connection again with its current name. Then add projects to a workspace under **Workspaces**.

One connection serves one organization. Add another connection, with its own variable if it needs
another token, for each further organization; they sit side by side in the list.

For **Azure DevOps Server**, fill in **Server** with its host name (`tfs.example.com`, with a port
if it has one) and **Collection** with the collection name or its path (`DefaultCollection`, or
`tfs/DefaultCollection` behind a virtual directory). The server lists its collections the same
way. Staple always uses HTTPS, sends the token only to that host and refuses redirects, so the
token never goes anywhere else. Server connections bind to the collection id and your user id.

The token stays server-side. Only the host, the organization or collection, the variable name and
the two ids are saved in a machine-local connection file.

```sh
# The organizations (or Server collections) a token reaches, as the form lists them.
staple integrations organizations --provider azure_devops --credential-env STAPLE_AZURE_DEVOPS_PAT --json
# Staple reads the user and organization ids with the token in this process's environment.
staple integrations configure --provider azure_devops --organization fabrikam \
  --credential-env STAPLE_AZURE_DEVOPS_PAT --json
# Or name them, when the token is only in the Staple service's environment.
staple integrations configure --provider azure_devops --organization fabrikam \
  --account USER_GUID --scope ORGANIZATION_GUID --credential-env STAPLE_AZURE_DEVOPS_PAT --json
# Azure DevOps Server: its host and collection.
staple integrations configure --provider azure_devops --host tfs.example.com \
  --organization tfs/DefaultCollection --credential-env STAPLE_TFS_PAT --json
staple integrations containers --connection CONNECTION_ID --json                          # projects
staple integrations map --ws my-workspace --connection CONNECTION_ID --container PROJECT_GUID --json
staple integrations search --ws my-workspace --text login --json
staple integrations preview --ws my-workspace --connection CONNECTION_ID --container PROJECT_GUID --key 123 --json
staple integrations link --ws my-workspace --ref ABC-12 \
  --url https://dev.azure.com/fabrikam/Fabrikam%20Web/_workitems/edit/123 --confirmed --json
```

Paste a work item URL in the link dialog: `https://dev.azure.com/<organization>/<project>/_workitems/edit/<id>`,
its older form `https://<organization>.visualstudio.com/<project>/_workitems/edit/<id>`, or a
Server's `https://<host>/<collection>/<project>/_workitems/edit/<id>`. The address picks the
connection for its own organization or collection; when there is none, the message names the
organization to add a connection for. An older address links the same work item as its
dev.azure.com one. Or type to search the mapped projects: one text matches titles and tags, and a
work item by number when the text is one (`123` or `#123`). An empty field lists the newest work
items. Results come newest first, 50 at a time, with **Show more** for further pages.

Identity is the organization (or collection) id, the project id and the work item number;
organization and project names are display context, so a renamed project keeps its links. A work
item moved to another project fails to refresh with a message to resolve its current URL again.
States are Azure DevOps's own words (`Active`, `Resolved`) and are shown without a colour, as for
Linear and ClickUp: the task's Staple status is the one that counts. HTML descriptions, and a
Bug's repro steps, are saved as text. Azure DevOps has no PR capability here; the **Pull
requests** filter skips Azure DevOps sources.

Requests go to `https://dev.azure.com/<organization>` with REST API version 7.1, or to
`https://<host>/<collection>` with version 5.0 for Azure DevOps Server 2019 and later, with a
15-second timeout and a 2 MB response limit. Listing organizations asks the Services profile
directory, `https://app.vssps.visualstudio.com`. Search runs a fixed WIQL query scoped to the
project and paged by work item id; there is no free-form WIQL, so every provider keeps the same
single search box. Cursors are bound to the connection and search. A rate limit reports how long
Azure DevOps asked to wait. Authentication, permission, rate-limit and server failures return
redacted messages. No provider writes or two-way synchronization are included.

Sources: [WIQL query](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/wiql/query-by-wiql?view=azure-devops-rest-7.1),
[work items batch](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/get-work-items-batch?view=azure-devops-rest-7.1),
[projects](https://learn.microsoft.com/en-us/rest/api/azure/devops/core/projects/list?view=azure-devops-rest-7.1),
[rate limits](https://learn.microsoft.com/en-us/azure/devops/integrate/concepts/rate-limits).

## Connect ClickUp

Create a personal API token in ClickUp under **Settings → Apps** (it starts with `pk_`). Set it in
the environment of the process running Staple, then restart that process. Staple only reads with
it. Never pass the token as a CLI argument or paste it into a connection form.

Your workspace ID is the number after `app.clickup.com/` in any ClickUp page's address. In
**Settings → Integrations**, choose **Add connection → ClickUp workspace**, enter the environment
variable name and the workspace ID, and save. Staple asks ClickUp who the token belongs to and binds
the connection to that user and workspace; you never type a user id. On every command it checks the
token still belongs to that user (otherwise **Wrong account**) and can see that workspace, and every
task it reads must belong to it. Pass `--account USER_ID` to configure to refuse a token of anyone
else. Add a connection per workspace or token; a pasted task URL is read through whichever connected
workspace holds it. Then add spaces or lists to a workspace under **Workspaces**.

```sh
staple integrations configure --provider clickup \
  --scope WORKSPACE_ID --credential-env STAPLE_CLICKUP_API_TOKEN --json
staple integrations containers --connection CONNECTION_ID --json                       # spaces
staple integrations containers --connection CONNECTION_ID --container-kind list --json  # lists, one space per page
staple integrations map --ws my-workspace --connection CONNECTION_ID --container SPACE_ID --json
staple integrations search --ws my-workspace --text importer --json
staple integrations preview --ws my-workspace --connection CONNECTION_ID --container WORKSPACE_ID --key DEV-42 --json
staple integrations link --ws my-workspace --ref ABC-12 --url https://app.clickup.com/t/86abc123 --confirmed --json
```

A task is identified by its workspace and task id, so moving it between lists or spaces keeps its
links. Paste a task URL (`https://app.clickup.com/t/86abc123`, or `/t/WORKSPACE_ID/DEV-42` for a
custom id), or type a task id or custom id to find it wherever it is. Custom ids are display keys.
ClickUp's API has no text search, so typing matches task names, custom ids and ids in Staple. Each
page of results scans three provider pages (300 tasks, most recently updated first) of the mapped
spaces and lists, and **Show more** scans the next three, further back. A typed task id or custom id
is also looked up directly and shown first, wherever the task is, and not repeated on later pages.
An empty field lists recent tasks. Pages are numbered by ClickUp, not anchored to a task: a task
updated while you page moves to the front, so it can be missed or shown twice until you search again.

The source picker lists spaces, then lists one space at a time in space-id order. Spaces and each
space's lists are reused for a minute, so typing a filter does not read them again.

The saved copy keeps the task's native status and adds a short **ClickUp** block under the
description: the space, folder and list it lives in, where its status sits among that list's own
statuses, assignees (user names only), its parent and subtasks, the tasks it is waiting on or
blocking, and linked tasks. None of this changes a Staple ticket's status or dependencies.

Requests use the fixed `https://api.clickup.com/api/v2` endpoint, a 15-second timeout and an 8 MB
response limit. ClickUp allows 100 requests a minute per token on most plans. Staple keeps one budget
per token on the computer running it, adopts the limit ClickUp reports, waits up to five seconds when
the budget is nearly free, and otherwise reports **Rate limited** with ClickUp's own retry time
(`Retry-After`, else `X-RateLimit-Reset`). A read that would need more requests than remain fails
whole; it never returns a partial page. ClickUp answers an unknown task id with the same 401 it uses
for a workspace the token cannot see, so that reads as not found, while a missing, invalid or revoked
token reads as **Sign-in needed**. No provider writes, two-way synchronization or status and
dependency projection are included.

Sources: [API reference](https://developer.clickup.com/reference/getfilteredteamtasks),
[rate limits](https://developer.clickup.com/docs/rate-limits), [errors](https://developer.clickup.com/docs/common_errors).

## Connect monday.com

Create a personal API token in monday.com from your avatar under **Developers → My access tokens**
(admins also find it under **Administration → Connections → Personal API token**). Set it in the
environment of the process running Staple, then restart that process. Staple only reads with it.
Never pass the token as a CLI argument or paste it into a connection form.

In **Settings → Integrations**, choose **Add connection → monday.com account**, keep or change the
environment variable name, and save. That is the whole form: Staple asks monday.com who the token
belongs to and binds the connection to that user, that account and the account's address
(`<slug>.monday.com`). On every request it checks the token still belongs to that user (otherwise
**Wrong account**) and that account (otherwise **No access**). Pass `--account USER_ID` or
`--scope ACCOUNT_ID` to configure to refuse a token of anyone else. Item links and mapped boards name
the account's address, so if an admin changes it, reads say so and ask you to connect again; links
and boards saved under the old address then stop refreshing, and need linking and adding again under
the new one. Add a connection per account; a pasted item URL is read through the connection for its address. Then add
boards to a workspace under **Workspaces**.

```sh
staple integrations configure --provider monday --credential-env STAPLE_MONDAY_API_TOKEN --json
staple integrations containers --connection CONNECTION_ID --json               # boards, newest first
staple integrations containers --connection CONNECTION_ID --text roadmap --json
staple integrations map --ws my-workspace --connection CONNECTION_ID --container BOARD_ID --json
staple integrations search --ws my-workspace --text importer --json
staple integrations preview --ws my-workspace --connection CONNECTION_ID --container ACCOUNT_ID --key ITEM_ID --json
staple integrations link --ws my-workspace --ref ABC-12 --url https://acme.monday.com/boards/BOARD_ID/pulses/ITEM_ID --confirmed --json
```

An item is identified by its account and item id, so moving it to another board or group keeps its
links. Paste an item URL (`https://<slug>.monday.com/boards/<board>/pulses/<item>`, with or without a
`/views/<view>` part), or type the item id. monday.com has no keys like `ENG-42`, so the item id is
its display key. Typing searches item names on each mapped board through monday.com's own
`contains_text` filter, 25 items a page in the board's order, and **Show more** follows monday.com's
cursor. A typed item id of six digits or more is also read directly and shown first when it is on
that board, and not repeated on later pages. An empty field lists the board's items. Search lists
top-level items; paste a subitem's URL to link it. A subitem belongs to its parent's board, so it
links wherever that board is mapped. Linking an item on an unmapped board is refused with the board
to map.

The source picker lists active classic boards, newest first, named `<workspace> / <board>`; subitem
boards, docs and multi-level boards are left out.

The saved copy uses the item's first long-text column as its description and adds a short
**monday.com** block under it: the board and group, the status (the column titled Status, else the
first status column), every other column monday.com returns text for, by its title (people, dates,
numbers, dropdowns, further long-text columns and so on; mirror and connect-board columns usually
have none), its parent item and its subitems. A status monday.com marks done reads as done. None of this
changes a Staple ticket's status or dependencies. Updates (comments) are not read.

Requests are GraphQL queries to the fixed `https://api.monday.com/v2` endpoint with
`API-Version: 2026-10`, a 15-second timeout and an 8 MB response limit. monday.com limits requests
per minute by plan and query complexity per minute per token, and a daily call count on some plans.
Staple keeps one budget per token on the computer running it, waits once when monday.com asks for a
wait of five seconds or less, and otherwise reports **Rate limited** with monday.com's own retry time
(`retry_in_seconds`, else `Retry-After`). monday.com answers many failures with HTTP 200 and an
`errors` list, and rate limits with HTTP 429 and the same list; Staple reads its error code, never
its message, so an unknown item or a board that is gone or hidden from the token reads as not found,
an action the token's permissions refuse as **No access**, an expired search as start again, and a
missing or revoked token as **Sign-in needed**. A response that carries any error fails whole, even
when monday.com also returned part of the data. No provider writes, two-way synchronization or status
projection are included.

Sources: [API versioning](https://developer.monday.com/api-reference/docs/api-versioning),
[items_page](https://developer.monday.com/api-reference/reference/items-page),
[name column filters](https://developer.monday.com/api-reference/reference/name),
[boards](https://developer.monday.com/api-reference/reference/boards),
[rate limits](https://developer.monday.com/api-reference/docs/rate-limits),
[errors](https://developer.monday.com/api-reference/docs/errors).

## Connect Jira

Staple reads Jira Cloud sites (`<site>.atlassian.net`). Jira Data Center and Server are not read yet.

Create an API token for your Atlassian account at **id.atlassian.com → Security → API tokens**. A
classic token works, and so does a scoped one (**Create API token with scopes**, app Jira) with the
classic scopes `read:jira-work` and `read:jira-user`. Set it in the environment of the process
running Staple, then restart that process. Staple only reads with it. Never pass the token as a CLI
argument or paste it into a connection form.

In **Settings → Integrations**, choose **Add connection → Jira Cloud site** and enter the site (`acme`,
`acme.atlassian.net` or any address on it, with or without `https://`), the email of the Atlassian account the token belongs to,
and the token's variable name. Staple asks the site for its cloud id (a public read that sends no
credential) and asks Jira whose token it is, then binds the connection to that site and that account.
Authenticated requests go to the Atlassian gateway, `https://api.atlassian.com/ex/jira/<cloud id>`,
which is the only address that accepts a scoped token. If the gateway refuses the token when you save,
Staple tries the site's own address once and, if that accepts it, reads through the site from then on.
The token goes to no other host. Each command
checks once that the token still belongs to that account (otherwise **Wrong account**). Pass
`--account ACCOUNT_ID` or `--scope CLOUD_ID` to configure to refuse anything else. If the site's
address changes, the connection check says so and asks you to connect again. Add a connection per site.

```sh
staple integrations configure --provider jira --host acme --email you@example.com --credential-env STAPLE_JIRA_API_TOKEN --json
staple integrations containers --connection CONNECTION_ID --json               # projects, by name
staple integrations map --ws my-workspace --connection CONNECTION_ID --container PROJECT_ID --json
staple integrations search --ws my-workspace --text importer --json
staple integrations preview --ws my-workspace --connection CONNECTION_ID --container CLOUD_ID --key ENG-42 --json
staple integrations link --ws my-workspace --ref ABC-12 --url https://acme.atlassian.net/browse/ENG-42 --confirmed --json
```

An issue is identified by its site and its numeric id, so moving it to another project keeps its
links; the saved copy then shows its new key. Paste a `https://<site>/browse/ENG-42` URL, any page on
the site with `?selectedIssue=ENG-42` (a board or backlog with the issue open), or type the key.
Typing searches each mapped project with JQL (`project = <id> AND text ~ "<words>"`, newest update
first), 25 issues a page, and **Show more** follows Jira's page token. Typing searches words only:
JQL syntax, wildcards and the operators AND, OR and NOT are not passed on. A typed key in a mapped project is also
read directly once and shown first. An empty field lists the project's issues. Linking an issue in an
unmapped project is refused with the project to map.

The saved copy turns the issue's description (Atlassian Document Format) into markdown: paragraphs,
headings, lists, code blocks, quotes, links and the usual text marks; images and attachments are left
out, and other blocks keep their text. A **Jira** block under it adds the project, type, status,
resolution, priority, assignee, reporter, labels, components, fix versions, due date, parent,
subtasks and issue links. The status carries its Jira category: To Do, In Progress and Done read as
not started, started and done. None of this changes a Staple ticket's status or dependencies.
Comments and worklogs are not read.

Requests use Jira's REST API v3 (`/rest/api/3/search/jql` for search), a 15-second timeout and an
8 MB response limit. Jira Cloud limits requests by cost per account and site. Staple keeps one budget
per token on the computer running it, waits once when Jira asks for a short wait, and otherwise
reports **Rate limited** with Jira's `Retry-After`. A rejected token or email reads as **Sign-in
needed**, a project the account cannot browse as **No access**, and an issue Jira does not show (it
answers the same way whether the issue is missing or hidden) as not found.

Sources: [API tokens](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/),
[REST API v3](https://developer.atlassian.com/cloud/jira/platform/rest/v3/),
[JQL search](https://confluence.atlassian.com/jirakb/run-jql-search-query-using-jira-cloud-rest-api-1289424308.html),
[rate limiting](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/).

## Local execution and cached context

Staple remains authoritative for execution status, claims, descriptions, gates and queue order.
Refreshing updates separate provider context. Unlinking removes only an association. The
integration makes read-only provider requests; it cannot create, close or merge PRs, post comments,
change remote status, rebase or restack branches.

Links sync with a connected workspace. Cached title/body/status stay private to the fetching
machine until a person explicitly enables source-context sharing. The choice applies to that
source across its linked tickets. Turning sharing off clears the current shared copy while
preserving local cache; retained operation history and backups may still contain earlier shared
context. Provider credentials and account bindings never enter workspace replication.

The UI calls this the saved copy. It shows the copy's age and marks one older than 24 hours.
A failed refresh preserves the saved copy. A cloud-only session can show synced links and
consented context, but live reads need a connection on the machine running Staple. There is no cloud-to-desktop execution bridge,
hosted provider credential store or cloud scheduler. Incoming issue checks run on the designated computer.

The **External links** tab lists a task's links by repository or team, one row each, with state,
key and the age of the saved copy. A row opens in place for the description, **Stacked on**, the
sharing switch and **Unlink**. Only an explicit **Stacked on** choice forms a stack, drawn as
indented rows; a parent that is not linked to the task stays labelled, and PR numbers and branch
names never imply ancestry. **Stacked on** changes Staple references only.

## CLI and MCP

```sh
# Connections and their health are per computer, so these take no workspace.
staple integrations configure --host github.com --account my-account --json
staple integrations connections --json
staple integrations health --connection CONNECTION_ID --force --json

# What each workspace searches and links. The mapping syncs with the workspace.
staple integrations containers --connection CONNECTION_ID --text api --json
staple integrations map --ws my-workspace --connection CONNECTION_ID --container REPOSITORY_ID --json
staple integrations mapping --ws my-workspace --json
staple integrations mapping --all-workspaces --json
staple integrations unmap --ws my-workspace --target-key github.com/REPOSITORY_ID --json

# Search and link inside that scope; --all-workspaces spans every mapping on this computer.
staple integrations search --ws my-workspace --text login --json
staple integrations search --ws my-workspace --all-workspaces --text login --json
staple integrations preview --ws my-workspace --url https://github.com/owner/repo/issues/42 --json
staple integrations link --ws my-workspace --ref ABC-12 --url https://github.com/owner/repo/issues/42 --confirmed --json

# The pull requests whose head is each open ticket's branch (or one ticket's), linked.
staple integrations discover --ws my-workspace --json
staple integrations discover --ws my-workspace --ref ABC-12 --json
```

A workspace with a mapping searches and links only its mapped repositories, teams, projects, spaces, lists and boards. A
workspace with no mapping, and `--all-workspaces`, cover everything mapped on this computer. With
nothing mapped anywhere, search reads cached context only and an exact URL still links. Search runs
once per mapped source; a source that fails is reported in `failures` beside the others' results.
Linking outside the scope is refused with `outside_scope` and names the repository or team to map.

`staple integrations --help` lists the available operations. MCP exposes `integration_read`,
`integration_write` and `configure_integration` through the same operation service, with the same
fields (`allWorkspaces`, `containerKind`, `targetKey`, `containerKey`). Configure is machine-local;
mapping and link/context writes sync with the workspace.

An agent can read, map, search and link through a plugin provider that a person connected. Connecting
or editing one stays with a person, in **Settings → Integrations** or with `staple integrations
configure`, because its fields name environment variables that the plugin's program will read.

## Add a provider or API transport

Implement `IntegrationAdapter` in `src/core/integrations/contracts.ts` and register its factory at
the shared operations boundary. An adapter supplies health, container discovery, paginated issue
search, exact URL/key resolution, detail reads and optional PR reads/search. Unsupported PR search
must remain explicit; exact PR references can still be linked without metadata support.

For a direct GitHub API transport, preserve the existing `providerId`, normalized host, stable
scope, numeric repository id, resource kind and issue/PR number. Account names, display keys,
repository names and transport mode are not identity. The CLI and API modes must converge on the
same resource. An HTTP SDK does not supply credential consent, hosting or account lifecycle.

Before enabling another adapter:

- Validate configured hosts and returned scope/identity, canonical safe URLs and resource kind.
- Bound I/O, output size, timeouts and pagination; bind opaque cursors to the original query.
- Translate health/rate-limit failures without returning tokens, raw stderr or private bodies.
- Keep account bindings/credentials machine-local; use the shared linking, matching, creation and
  replication services rather than implementing parallel persistence.
- Test exact identity, rename, repeated/concurrent create, many-to-many links, close/reopen,
  missing CLI or revoked access, stale/offline cache and two-device convergence.
- Verify keyboard/touch, long names, bounded row/property previews and deep/missing-parent stacks.

Outbound provider changes, OAuth/API hosting, comment/attachment mirroring and fuzzy task merging
require separate product decisions.
