/**
 * Staple's built-in default flow: today's protocol, described so it can be drawn and copied.
 * `executes: "legacy"` says nothing runs it. It is not stored, cannot be edited, and a ticket it
 * applies to carries no flow state. A copy drops `executes` and is an ordinary flow.
 */
import type { Flow, GateBlock, Outcome } from "./model.js";
import { FLOW_SCHEMA } from "./stored-form.js";

/** How the settings and the surfaces name it. It is not a row: a flow a person makes has a UUID. */
export const STAPLE_DEFAULT_FLOW_ID = "staple-default";

const worklogCurrent: GateBlock = { kind: "worklog-current", fields: {} };

const path = (kind: string, to: string, fields: { name?: string; label?: string; countsRound?: boolean } = {}): Outcome =>
  ({ kind, to, fields: { name: "", label: "", when: [], countsRound: false, ...fields } });

export const STAPLE_DEFAULT_FLOW: Flow = {
  schema: FLOW_SCHEMA,
  name: "Staple default",
  executes: "legacy",
  fields: { roundCap: 3, escalationOwner: "", merge: "person" },
  stages: [
    { id: "start", kind: "start", name: "Claimed", position: { x: 0, y: 0 }, fields: {}, gates: [], outcomes: [path("pass", "work")] },
    {
      id: "work", kind: "agent", name: "Work", position: { x: 192, y: 0 },
      fields: { instructions: "Work on the ticket's branch. Keep the worklog current.", suggestedAgent: "" },
      gates: [worklogCurrent],
      outcomes: [
        path("pass", "in-review", { label: "in review" }),
        path("pass", "done", { name: "done", label: "done" }),
        path("fail", "cancelled", { name: "cancel", label: "cancel" }),
      ],
    },
    {
      id: "in-review", kind: "review", name: "In review", position: { x: 384, y: 0 },
      fields: {
        instructions: "Review the change. Record what you find on the ticket.",
        reviewers: [{ id: "reviewer", fields: { name: "Reviewer", when: [], suggestedAgent: "", independence: "none" } }],
      },
      gates: [worklogCurrent],
      outcomes: [
        path("pass", "done", { label: "done" }),
        path("changes", "work", { countsRound: true }),
        path("fail", "cancelled", { name: "cancel", label: "cancel" }),
      ],
    },
    { id: "done", kind: "end", name: "Done", position: { x: 576, y: 0 }, fields: { resolution: "done" }, gates: [], outcomes: [] },
    { id: "cancelled", kind: "end", name: "Cancelled", position: { x: 576, y: 120 }, fields: { resolution: "cancelled" }, gates: [], outcomes: [] },
  ],
};
