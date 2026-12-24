/** The words for a ticket's agent session, said the same in the task drawer and on a run. */
import type { AgentSession } from "./types";

export const SESSION_WORDS: Record<AgentSession["state"], { label: string; hint?: string }> = {
  connected: { label: "Connected" },
  paused: { label: "Paused" },
  identified: { label: "Identified · waiting for first stop", hint: "Connects by itself when this session next ends a turn." },
  observe_only: { label: "Observation only", hint: "This agent's hook records turns. Assist mode in Settings → Usage connects its sessions too." },
  unreported: { label: "Session not reported", hint: "An agent session shows here once it checks out, comments or checkpoints." },
  ended: { label: "Last session" },
};
