---
title: Workspace Pages
sidebar_label: Pages
description: Keep a shared Markdown reference current, link work to a specific revision and let agents read it when they need it.
---

# Workspace Pages

Use a page for information you expect to revise across tickets. A pricing model
belongs on a page. The research that led to a price change belongs in the
ticket's **Documents**. A proposal to introduce a new plan starts as an
[idea](plan.md) until you decide to build it.

A person turns on **Pages** in **Settings → Labs** or runs
`staple labs on pages --person`. This [experiment](configuration.md#labs-experiments)
applies to every workspace on this computer. **Pages stay on this computer.**
Even when tickets sync, pages, revisions and links remain local. Turning Pages off
hides the view, links, commands and tools. Turning it back on restores access.

## Start a page

Open **Pages** from the rail, **More** on a phone, or the command palette
(**⌘K** or **Ctrl+K**). Press **G** then **P** to go there directly.

**New task** stays in the top bar. Choose **New page** from its dropdown or
from the command palette. On **Pages**, you can also use
**New page** in the index toolbar or press **N**. Write Markdown from scratch or
import a `.md` or `.markdown` file. **C** still creates a task.

Give the page a title and check the suggested name before saving. The name
(`pricing-model`) is unique within the workspace and stays fixed. Use 1–80
lowercase letters, digits and internal hyphens. Commands and workspace references
are reserved. Use **⋯ → Edit details** to change the title, project or tags.
**Copy reference** gives you a name like `lumen:pricing-model`.

If a ticket document already says what you need, choose **Promote to page**
on the first visit to create the suggested page under the name shown. To choose
your own name, start from the document's header and confirm with **Promote**.
The page starts at revision 1 with a live link to the ticket.
The original and its history stay on the ticket, with a **Became** link to the
page. Worklogs, briefs and evidence files cannot be promoted.

## Find and revise a page

Press **/** to search, use the arrow keys to move through matches and press
**Enter** to open one. Filter by project or tag. **All workspaces** groups
results by workspace. Each workspace ranks its own pages. The top result
determines where its workspace appears. Matches for all words in the name or
title come first, followed by partial name or title matches and tag matches,
then matches in the change summary or body. The search score breaks ties.
**In ticket documents** opens automatically when only ticket
documents match. **Clear search** returns to the index.

**Read** (**1**) shows the text alongside **Linked work** and **Details**.
In a narrow reader, use the linked count to jump below the text. **History**
(**2**) shows revisions and the work pinned to each. Choose two revisions
to compare their text. Open a revision to read it, then **Back to latest** to
return. Reverting creates a new revision and preserves the history.

Choose **Edit**, check the preview, describe the change and save with
**⌘S** or **Ctrl+S**. If another writer saves first, the editor keeps your draft
and pauses saving. Use **Show their changes**. **Combine both** merges changes
to different lines. For overlapping edits, **Keep mine** keeps your draft for
manual reconciliation. Review the result before saving. **Discard mine**
returns to the saved version.

Archive a page when it is no longer maintained. Retract it with a reason when
the text was wrong. Both leave active search and appear under the folds at the
foot of the index. Existing links still open archived pages. A retracted link
shows the reason in place of the text. A person can restore the page.

## Link work to a page

In a ticket, feature or milestone, open **Documents** and link a page.
Choose **Live** to follow changes or **Pinned** to record exactly which revision
the work used. The **Pages** row reads the linked revision in place. A pin
follows the revision's identity even if its number changes. Only open work
shows how many revisions it is behind.

Use **See what changed** to compare the pin with the latest revision, then
**Move the pin** if the work should use the new text. **Open in Pages** takes
you to the reader. The **Back** button above the title returns to the same
record, tab and selection, even after a reload. In a feature or milestone's
**Open full view**, both ticket documents and linked pages use the full tab width.

**For agents** shows the estimated reading cost. Even with **Include document
bodies** selected, an agent receives only linked page metadata. It can request
the exact revision when needed.

## Command line

Run these in the workspace, or add `--ws lumen`. Create from a file, link a
ticket, then publish a change after checking the current revision.

```bash
staple page pricing-model --put pricing.md --title "Pricing model" --tag sales
staple page link pricing-model LUM-5 --pin
staple page search "margin"
staple page pricing-model --revisions
staple page pricing-model --put updated.md --base 1 --summary "Adjust the Business rate"
staple page pricing-model --revision 1
```

If the base is stale, read the latest text and reconcile the edits before
retrying. See [the CLI reference](cli.md#workspace-pages) for listing, updating
details, unlinking, promotion and the person-only commands.

## MCP tools

Use the same workspace for each call. The [MCP reference](mcp-tools.md#workspace-pages)
lists the arguments.

- `search_pages` lists recent pages or searches their text.
- `get_page` reads a page. For a pin, pass the `revisionId` from `get_task`
  as `revision` to read the exact text the ticket uses.
- `put_page` creates a page or saves a revision using the current
  `base_revision`. On `revision_conflict`, read again before merging.
- `link_page` adds, changes or removes a link. Choose `live` for current
  guidance and `pinned` for a reproducible reference.
