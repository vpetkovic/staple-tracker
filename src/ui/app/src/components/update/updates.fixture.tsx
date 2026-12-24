/**
 * The update surfaces as a page, for the browser tests: the real components over the real store and
 * the real `lib/api.ts`, with `fetch` answered from what the test put in `window.answers`. Every
 * request is written down in `window.requests`.
 */
import { createRoot } from "react-dom/client";
import { SessionContext, type StapleSession } from "@/lib/session";
import { observePoll, useUpdating } from "@/lib/update";
import { ComputersSection } from "@/settings/ComputersSection";
import { UpdatesSection } from "@/settings/UpdatesSection";
import { UpdateMount } from "./UpdateMount";
import { UpdateNotice } from "./UpdateNotice";
import { UpdateAnnouncer, UpdateRailRow } from "./UpdateRailRow";
import { UpdatingOverlay } from "./UpdatingOverlay";

export interface SentRequest {
  method: string;
  path: string;
  body: unknown;
  ifMatch: string | null;
  token: boolean;
}
type Answer = { status?: number; body: unknown };

declare global {
  interface Window {
    surface: "shell" | "updates" | "computers";
    remote: boolean;
    /** By "METHOD path"; a list is used up one by one and its last entry stays. */
    answers: Record<string, Answer | Answer[]>;
    requests: SentRequest[];
    poll: typeof observePoll;
    dirty: boolean;
  }
}

window.requests = [];
window.fetch = async (input, init = {}) => {
  const headers = new Headers(init.headers);
  const method = init.method ?? "GET";
  const path = String(input);
  window.requests.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null, ifMatch: headers.get("if-match"), token: headers.has("x-staple-token") });
  const held = window.answers[`${method} ${path}`];
  const answer = Array.isArray(held) ? (held.length > 1 ? held.shift()! : held[0]!) : held;
  if (!answer) return new Response("{}", { status: 200 });
  return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
};
window.poll = observePoll;

const session = { mode: "hub", ws: "", workspaces: [], host: { name: "MacBook Pro", remote: window.remote }, version: 1 } as unknown as StapleSession;

function Shell() {
  const updating = useUpdating();
  return (
    <>
      <div data-shell="wide" inert={updating || undefined} className="flex w-60 flex-col bg-sidebar p-3">
        <ul>
          <UpdateRailRow />
        </ul>
        <UpdateAnnouncer />
        <UpdateNotice placement="strip" />
      </div>
      <UpdatingOverlay address="127.0.0.1:4440" />
      <UpdateMount />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <SessionContext.Provider value={session}>
    {window.surface === "shell" ? <Shell /> : null}
    {window.surface === "updates" ? <><UpdatesSection /><UpdateMount /></> : null}
    {window.surface === "computers" ? <ComputersSection onDirtyChange={(dirty) => { window.dirty = dirty; }} /> : null}
  </SessionContext.Provider>,
);
