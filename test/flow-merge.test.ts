/** A draft brought on to a newer version: both sides' changes are in it, and what both changed is named and stays the draft's. */
import { expect, it } from "vitest";
import { mergeFlows } from "../src/core/flow-merge.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { parseFlow, serializeFlow } from "../src/core/flows/stored-form.js";
import { oneLine, path, stage, withStage } from "./flow-fixtures.js";

const at = (flow: Flow, id: string) => flow.stages.find((each) => each.id === id) as Stage;
const told = (id: string, instructions: string, flow: Flow = oneLine) => withStage(id, { fields: { ...at(flow, id).fields, instructions } }, flow);
const gates = (id: string, kinds: string[], flow: Flow = oneLine) => withStage(id, { gates: kinds.map((kind) => ({ kind, fields: {} })) }, flow);

it("keeps the draft's changes and takes in the newer version's, down to one field, gate and outcome", () => {
  const draft = gates("build", ["worklog-current", "branch-set"], told("build", "The draft's", { ...oneLine, fields: { ...oneLine.fields, roundCap: 5 } }));
  let newer = withStage("build", { name: "Make it" }, { ...oneLine, fields: { ...oneLine.fields, merge: "agent-when-gates-pass" } });
  newer = gates("build", ["worklog-current", "plan-present"], newer);
  newer = withStage("review", { outcomes: [...at(newer, "review").outcomes, path("fail", "checks")] }, newer);
  const { flow, clashes } = mergeFlows(oneLine, draft, newer);
  expect(clashes).toEqual([]);
  expect(flow.fields).toMatchObject({ roundCap: 5, merge: "agent-when-gates-pass" });
  expect(at(flow, "build")).toMatchObject({ name: "Make it", fields: { instructions: "The draft's" } });
  expect(at(flow, "build").gates.map(({ kind }) => kind)).toEqual(["worklog-current", "branch-set", "plan-present"]);
  expect(at(flow, "review").outcomes.map(({ kind }) => kind)).toEqual(["pass", "changes", "escalate", "fail"]);
});

it("keeps the draft's where both changed one thing, and names the stage and the thing", () => {
  const { flow, clashes } = mergeFlows(oneLine, withStage("checks", { outcomes: [path("pass", "approval"), path("fail", "build")] }, told("build", "The draft's")), withStage("checks", { outcomes: [path("pass", "build"), path("fail", "build")] }, told("build", "Theirs")));
  expect([at(flow, "build").fields.instructions, at(flow, "checks").outcomes[0]!.to]).toEqual(["The draft's", "approval"]);
  expect(clashes).toEqual([
    { stage: "build", message: "Both changed What the agent is told. The draft's is kept." },
    { stage: "checks", message: "Both changed where pass goes. The draft's is kept." },
  ]);
  // The same change twice is one.
  expect(mergeFlows(oneLine, told("build", "One"), told("build", "One")).clashes).toEqual([]);
});

it("adds and removes the stages either did", () => {
  const added = (id: string, after: string, flow: Flow): Flow => ({ ...flow, stages: flow.stages.flatMap((each) => (each.id === after ? [each, stage("agent", id, {}, [path("pass", "review")])] : [each])) });
  const without = (id: string, flow: Flow): Flow => ({ ...flow, stages: flow.stages.filter((each) => each.id !== id) });
  const ids = ({ stages }: Flow) => stages.map(({ id }) => id);
  const { flow, clashes } = mergeFlows(oneLine, added("mine", "review", oneLine), added("theirs", "build", without("checks", oneLine)));
  expect(ids(flow)).toEqual(["start", "build", "theirs", "review", "mine", "approval", "finished"]);
  // The way to the stage that went leads nowhere until a person says where.
  expect(at(flow, "build").outcomes[0]!.to).toBeNull();
  expect(clashes).toEqual([]);
  // One went and the other changed it: the draft's word stands, and is said. It is a new stage, so it has a new id.
  const kept = mergeFlows(oneLine, told("checks", "Changed"), without("checks", oneLine), ["checks-2"]);
  expect(ids(kept.flow)).toEqual(["start", "build", "checks-3", "review", "approval", "finished"]);
  expect(at(kept.flow, "build").outcomes[0]!.to).toBe("checks-3");
  expect(kept.clashes).toEqual([{ stage: "checks-3", message: "The newer version removed Checks, which the draft changed. The draft's is kept, as a new stage." }]);
  const gone = mergeFlows(oneLine, without("checks", oneLine), told("checks", "Changed"));
  expect([ids(gone.flow).includes("checks"), gone.clashes[0]!.stage]).toEqual([false, null]);
});

it("takes a block it does not know whole, byte for byte", () => {
  const vote = (body: string) => parseFlow(serializeFlow(oneLine).replace('"stages":[', `"stages":[{ "kind":"vote", "id":"vote","name":"Vote","fields":${body}},`));
  const theirs = '{ "quorum": [2.0] }';
  const { flow, clashes } = mergeFlows(vote("{}"), told("build", "Mine", vote("{}")), vote(theirs));
  expect(clashes).toEqual([]);
  expect(serializeFlow(flow)).toContain(theirs);
  expect(at(flow, "build").fields.instructions).toBe("Mine");
  expect(mergeFlows(vote("{}"), vote('{"a":1}'), vote(theirs)).clashes).toEqual([{ stage: "vote", message: "Both changed this stage. The draft's is kept." }]);
});
