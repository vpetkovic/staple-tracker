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
    return { ...this.preferences(), sources: sources.map(({ slug, target, records, policy }) => {
      const peers = sources.filter(s => s.target.key === target.key);
      const receiver = peers.find(s => s.policy?.mode !== "off" && s.policy?.receives &&
        (s.policy.route === "single" || s.policy.mode === "auto" && s.policy.automaticTarget));
      return { slug, target, policy, access: records.access(), status: policy && records.status(target.key, policy),
        destinations: peers.map(s => s.slug), destination: receiver?.slug };
    }) };
  }

  async execute(action: string, command: Record<string, unknown>, ws: string | undefined, write: boolean) {
    if (action === "incoming") return this.view();
    if (!write) throw new StapleError("validation", "Incoming issue changes require the write route.");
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
