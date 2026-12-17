import { join } from "node:path";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { writeFileAtomic } from "../config/atomic.js";
import { stapleHome } from "../config/home.js";
import { IssueInbox, sourceInput } from "../core/integrations/issue-inbox.js";
import { IssueRefresh } from "../core/integrations/issue-refresh.js";
import { StapleError } from "../core/types.js";

const preferences = z.object({
  minutes: z.union([z.literal(5),z.literal(10),z.literal(15),z.literal(30),z.literal(60)]),
  position: z.enum(["first", "checks", "last"]),
}).strict();

export class IncomingIssues {
  readonly refresh: IssueRefresh;
  private readonly file: string;
  constructor(readonly inbox: IssueInbox, home = stapleHome()) {
    const directory = join(home, "integrations", "issue-inbox");
    this.file = join(directory, "preferences.json");
    this.refresh = new IssueRefresh(directory, () => inbox.jobs());
  }
  preferences(): z.infer<typeof preferences> {
    try { return preferences.parse(JSON.parse(readFileSync(this.file, "utf8"))); }
    catch { return { minutes: 15, position: "first" }; }
  }

  view() {
    const sources = this.inbox.sources();
    const activity = this.inbox.workspaces().flatMap(h => this.inbox.activity(h.slug).map(entry => ({ ...entry, slug: h.slug })))
      .sort((a,b) => b.at.localeCompare(a.at));
    return { ...this.preferences(), activity, sources: sources.map(({ slug, target, records, policy }) => {
      const peers = sources.filter(s => s.target.key === target.key);
      const receiver = peers.find(s => s.policy?.mode !== "off" && s.policy?.receives &&
        (s.policy.route === "single" || s.policy.mode === "auto" && s.policy.automaticTarget));
      return { slug, target, policy, access: records.access(), status: policy && records.status(target.key, policy),
        destinations: peers.map(s => s.slug), destination: receiver?.slug };
    }) };
  }

  async execute(action: string, command: Record<string, unknown>, ws: string | undefined, write: boolean) {
    if (action === "incoming") return this.view();
    if (action === "incomingRulePreview" && ws && typeof command.label === "string" && typeof command.key === "string") {
      return this.inbox.rulePreview(ws, command.key, command.label);
    }
    const id = typeof command.id === "string" ? command.id : "";
    if (ws && id && action === "incomingPreview") return this.inbox.preview(ws, id, command.summaryOnly === true);
    if (!write) throw new StapleError("validation", "Incoming issue changes require the write route.");
    if (ws && id) {
      if (action === "incomingIgnore" || action === "incomingUndo") {
        const revision = this.inbox.ignore(ws, id, action === "incomingIgnore", typeof command.revision === "string" ? command.revision : undefined);
        return action === "incomingIgnore" ? { revision } : this.view();
      }
      if (action === "incomingLink" && typeof command.ref === "string" && typeof command.taskId === "string") {
        return { task: this.inbox.link(ws, id, command.ref, command.confirmed === true, command.taskId) };
      }
      if (action === "incomingCreate" && command.confirmed === true && typeof command.requestKey === "string" && typeof command.digest === "string") {
        return { task: await this.inbox.create(ws, id, command.requestKey, command.digest) };
      }
    }
    if (action === "incomingPreferences") {
      const result = preferences.safeParse(command.preferences);
      if (!result.success) throw new StapleError("validation", "Choose a listed refresh interval and position.");
      writeFileAtomic(this.file, JSON.stringify(result.data), { mode: 0o600, dirMode: 0o700 });
      this.refresh.schedule(result.data.minutes);
    } else if (action === "incomingSource") {
      const result = sourceInput.safeParse(command.settings);
      if (!result.success || !ws || typeof command.key !== "string") throw new StapleError("validation", "Select a mapped source and check its settings.");
      this.inbox.configure(ws, command.key, result.data);
      await this.refresh.changed();
    } else if (action === "incomingRefresh") await this.refresh.refresh();
    else throw new StapleError("validation", "Unknown incoming issue action.");
    return this.view();
  }
}
export type IncomingView = ReturnType<IncomingIssues["view"]>;
