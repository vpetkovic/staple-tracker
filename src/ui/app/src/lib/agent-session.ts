/** The words for a ticket's agent session, said the same in the task drawer and on a run. */
import { cacheBreakdown, costText } from "./usage-format";
import type { AgentSession } from "./types";

type State = AgentSession["state"];
type Assist = AgentSession["assist"];
interface Words {
  label: string;
  hint?: string;
}

/** What a Staple server from before the session states were split answers with. */
const LEGACY: Record<string, State> = { paired: "connected", unpaired: "unreported" };

const RECORDED = "This session is recorded on the ticket.";

/** Only an installed assist hook connects a session, so only then is there a stop to wait for. */
function identified(assist: Assist | undefined): Words {
  switch (assist) {
    case "on":
      return { label: "Identified · waiting for first stop", hint: "Connects by itself when this session next ends a turn." };
    case "off":
      return { label: "Identified", hint: `${RECORDED} To connect it when a turn ends, turn on Assist mode in Settings → Usage.` };
    case "unsupported":
      return { label: "Identified", hint: `${RECORDED} Connecting it when a turn ends isn't supported for this agent.` };
    default:
      return { label: "Identified", hint: RECORDED };
  }
}

function observing(assist: Assist | undefined): Words {
  const records = "This agent's hook records turns.";
  const more = assist === "off" ? " Assist mode in Settings → Usage connects its sessions too." : assist === "unsupported" ? " Connecting its sessions isn't supported." : "";
  return { label: "Observation only", hint: records + more };
}

const WORDS: Record<State, (assist: Assist | undefined) => Words> = {
  connected: () => ({ label: "Connected" }),
  paused: () => ({ label: "Paused" }),
  identified,
  observe_only: observing,
  unreported: () => ({ label: "Session not reported", hint: "An agent session shows here once it checks out, comments or checkpoints." }),
  ended: () => ({ label: "Last session" }),
};

/**
 * How a session's state reads. The page can outlive or predate the server it talks to, so
 * the older names are read as today's, and a state this build does not know says only that.
 */
export function sessionWords(session: { state: string; assist?: Assist }): Words & { live: boolean } {
  const state = Object.hasOwn(LEGACY, session.state) ? LEGACY[session.state]! : session.state;
  if (!Object.hasOwn(WORDS, state)) return { label: "Status unknown", live: false };
  return { ...WORDS[state as State](session.assist), live: state === "connected" };
}

export function sessionUsageText(usage: NonNullable<AgentSession["usage"]>): string {
  const scope = usage.shared === undefined ? "Session total" : usage.shared ? "Shared across tickets" : "This attempt";
  const price = costText(usage.costs ?? (usage.cost ? [usage.cost] : []));
  const lifetime = usage.sessionCost && costText([{ ...usage.sessionCost, sessionLifetime: false }]);
  return [scope, `${usage.tokens?.toLocaleString() ?? "—"} tokens`, cacheBreakdown([usage]),
    price ? `Cost ${price}` : !lifetime && "Cost —", lifetime && `Session cost ${lifetime}`].filter(Boolean).join(" · ");
}
