/**
 * Where everything on a flow's diagram goes. Pure and deterministic: the same flow and the same number
 * of tickets give the same drawing, wherever it is drawn.
 *
 *   stages     on one row in the flow's order, joined at a line through their headers. One reached only
 *              on a condition is raised above the gap it branches from. A stage keeps the place a
 *              person gave it (`position`), and only one without a place is given one.
 *   forward    along the row, or over it past the stages it skips.
 *   back       out of the bottom of a stage into one lane under the row, and up into the stage it goes
 *              back to. Every way back to the same stage shares that lane, drawn once. One out of a stage
 *              that stands over another goes up and round it instead.
 *   exit       over the row, or under it to an end that sits below. Over a raised stage too, where the
 *              way forward already comes down from it to the same place.
 *
 * A stage's `position` is the corner of its column. An end is a circle: the start sits at the right of
 * its column and every other at the left of its own, so both are one gap from the row.
 */
import type { Flow, OutcomeBlock, StageBlock } from "../../../../../core/flows/model";
import { outcomeLine, outcomeName, stageRole } from "../../../../../core/flows/validate";

export const STAGE_WIDTH = 148;
const STAGE_GAP = 44;
export const TERMINAL_SIZE = 28;
/** Tickets named on a stage before the rest are counted. */
export const TOKENS_SHOWN = 3;

const COLUMN = STAGE_WIDTH + STAGE_GAP;
/** From a stage's top to the line the row is joined at. */
const PORT = 22;
const TOKEN = 20;
const TOKEN_GAP = 4;
const TERMINAL_LABEL = 20;
/** How far a raised stage sits above the row, and an end under another end below it. */
const RAISE = 152;
const STACK = 120;
const LANE = 26;
const LANE_STEP = 22;
const CORNER = 8;

export type EdgeLine = "forward" | "back" | "exit";
export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Box extends Point {
  readonly width: number;
  readonly height: number;
}

export interface LaidStage extends Box {
  readonly id: string;
  readonly stage: StageBlock;
  readonly role: "entry" | "exit" | undefined;
}

export interface LaidEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly line: EdgeLine;
  /** What the way is called, and the outcomes it stands for by their place on the stage. */
  readonly label: string;
  /** When it is taken, where the drawing says so (`WayWords`). */
  readonly chip: string;
  readonly outcomes: readonly number[];
  readonly conditional: boolean;
  /** The whole way, end to end. */
  readonly path: string;
  /** The part of it no other way has drawn, and whether that part has the arrow. */
  readonly drawn: string;
  readonly arrow: boolean;
  readonly labelAt: Point & { readonly anchor: "start" | "middle" | "end"; readonly width: number; /** Between two stages, with no more room than the gap. */ readonly tight?: boolean };
}

export interface FlowLayout {
  readonly stages: readonly LaidStage[];
  readonly edges: readonly LaidEdge[];
  readonly bounds: Box;
}

/** The ticket rows drawn on a stage: three at most, then how many more. */
const tokenRows = (tickets: number): number => Math.min(tickets, TOKENS_SHOWN) + (tickets > TOKENS_SHOWN ? 1 : 0);

export function stageHeight(tickets: number): number {
  const rows = tokenRows(tickets);
  return 66 + (rows === 0 ? 0 : 17 + rows * TOKEN + (rows - 1) * TOKEN_GAP);
}

/** What a person reads on the way: its own label, or what the agent records. */
export function outcomeLabel(outcome: OutcomeBlock): string {
  const label = outcome.unknown ? "" : outcome.fields.label;
  return typeof label === "string" && label.trim() ? label : outcomeName(outcome).replaceAll("_", " ");
}

/** The condition written beside an outcome's name; empty for none. */
export type WayWords = (stage: StageBlock, index: number) => string;

const isConditional = (outcome: OutcomeBlock): boolean => !outcome.unknown && Array.isArray(outcome.fields.when) && outcome.fields.when.length > 0;

// ------------------------------------------------------------------------ places

/** The stage a conditional one branches from: it is reached on a condition and in no other way. */
function branchesFrom(flow: Flow, stage: StageBlock): StageBlock | null {
  if (stageRole(stage) !== undefined) return null;
  const incoming = flow.stages.flatMap((from) => from.outcomes.filter((outcome) => outcome.to === stage.id && from.id !== stage.id).map((outcome) => ({ from, outcome })));
  const ahead = incoming.filter(({ from }) => flow.stages.indexOf(from) < flow.stages.indexOf(stage));
  return ahead.length > 0 && ahead.every(({ outcome }) => isConditional(outcome)) ? ahead[0]!.from : null;
}

/** Every stage's column: where a person put it, else where the flow's order does. */
export function placeStages(flow: Flow): Map<string, Point> {
  const places = new Map<string, Point>();
  const taken = (at: Point): boolean => [...places.values()].some((other) => Math.abs(other.x - at.x) < STAGE_WIDTH && Math.abs(other.y - at.y) < STACK);
  for (const { id, position } of flow.stages) if (position) places.set(id, position);

  const row = flow.stages.filter((stage) => stageRole(stage) !== "exit" && branchesFrom(flow, stage) === null);
  const start = flow.stages.find((stage) => stageRole(stage) === "entry");
  const line = (start && places.get(start.id)?.y) ?? 0;
  let next = 0;
  for (const stage of row) {
    const held = places.get(stage.id);
    if (!held) {
      while (taken({ x: next, y: line })) next += COLUMN;
      places.set(stage.id, { x: next, y: line });
    }
    next = Math.max(next, places.get(stage.id)!.x + COLUMN);
  }
  for (const stage of flow.stages) {
    if (places.has(stage.id) || stageRole(stage) === "exit") continue;
    const from = places.get(branchesFrom(flow, stage)!.id) ?? { x: 0, y: line };
    const at = { x: from.x + COLUMN / 2, y: from.y - RAISE };
    while (taken(at)) at.y -= RAISE;
    places.set(stage.id, at);
  }
  for (const stage of flow.stages) {
    if (places.has(stage.id)) continue;
    const at = { x: next, y: line };
    while (taken(at)) at.y += STACK;
    places.set(stage.id, at);
  }
  return places;
}

/** Every stage where it is drawn now, so that moving one leaves the others alone. */
export function settledStages(flow: Flow): Flow {
  const places = placeStages(flow);
  return { ...flow, stages: flow.stages.map((stage) => (stage.unknown ? stage : { ...stage, position: places.get(stage.id)! })) };
}

/** A stage let go this close to another's line is put on it. */
const SNAP = 12;

/** The flow with one stage where a person put it. */
export function placeStage(flow: Flow, id: string, { x, y }: Point): Flow {
  const from = settledStages(flow);
  const line = from.stages.filter((stage) => stage.id !== id).flatMap(({ position }) => (position && Math.abs(position.y - y) <= SNAP ? [position.y] : [])).sort((a, b) => Math.abs(a - y) - Math.abs(b - y))[0];
  return { ...from, stages: from.stages.map((stage) => (stage.id === id && !stage.unknown ? { ...stage, position: { x: Math.round(x), y: line ?? Math.round(y) } } : stage)) };
}

/** The corner of a stage's column, from where its box is drawn: an end's circle is not at its column's corner. */
export const columnOf = ({ role }: Pick<LaidStage, "role">, { x, y }: Point): Point => (role ? { x: role === "entry" ? x - STAGE_WIDTH + TERMINAL_SIZE : x, y: y - PORT + TERMINAL_SIZE / 2 } : { x, y });

// ------------------------------------------------------------------------- lines

type Way = "straight" | "over" | "under" | "rise" | "drop" | "dip";
interface Edge {
  readonly from: LaidStage;
  readonly to: LaidStage;
  readonly line: EdgeLine;
  readonly outcomes: number[];
  readonly labels: string[];
  readonly chips: string[];
  readonly conditional: boolean;
  readonly way: Way;
}

const centre = (box: Box): number => box.x + box.width / 2;
const portY = (stage: LaidStage): number => (stage.role ? stage.y + stage.width / 2 : stage.y + PORT);
/** The bottom a line leaves from or passes under. */
const bottom = (stage: LaidStage): number => stage.y + stage.height;

/** Whether a line from one point across to another, then down or up, runs over a stage. */
function crosses(stages: readonly LaidStage[], from: LaidStage, to: LaidStage): boolean {
  const y = portY(from);
  const [left, right] = [from.x + from.width, centre(to)];
  return stages.some((stage) => stage !== from && stage !== to && stage.x < right && stage.x + stage.width > left && stage.y < y && bottom(stage) > y);
}

/** Whether a stage has another straight under it: a line down out of it would run through that one. */
const stands = (stages: readonly LaidStage[], stage: LaidStage): boolean => stages.some((other) => other !== stage && other.y > stage.y && other.x < centre(stage) && other.x + other.width > centre(stage));

function wayOf(stages: readonly LaidStage[], from: LaidStage, to: LaidStage, line: EdgeLine, joined: boolean): Way {
  const [here, there] = [portY(from), portY(to)];
  const level = Math.abs(here - there) < 4;
  if (to.x <= from.x) return line === "exit" || stands(stages, from) ? "over" : "under";
  if (level) {
    const between = stages.some((stage) => stage.x > from.x && stage.x < to.x && Math.abs(portY(stage) - here) < 4);
    return line === "exit" || between || joined ? "over" : "straight";
  }
  if (there < here) return to.x > centre(from) ? "rise" : "over";
  if (!crosses(stages, from, to)) return joined ? "over" : "drop";
  return to.role === "exit" ? "dip" : "over";
}

/** A path through right-angled points, its corners rounded. */
function roundedPath(points: readonly Point[]): string {
  const [first, ...rest] = points.filter((point, index) => index === 0 || point.x !== points[index - 1]!.x || point.y !== points[index - 1]!.y);
  let path = `M${first!.x} ${first!.y}`;
  let before = first!;
  rest.forEach((point, index) => {
    const after = rest[index + 1];
    if (!after) path += `L${point.x} ${point.y}`;
    else {
      const [enter, leave] = [Math.hypot(point.x - before.x, point.y - before.y), Math.hypot(after.x - point.x, after.y - point.y)];
      const radius = Math.min(CORNER, enter / 2, leave / 2);
      const towards = (to: Point, length: number) => ({ x: point.x + ((to.x - point.x) / (length || 1)) * radius, y: point.y + ((to.y - point.y) / (length || 1)) * radius });
      const [a, b] = [towards(before, enter), towards(after, leave)];
      path += `L${a.x} ${a.y}Q${point.x} ${point.y} ${b.x} ${b.y}`;
    }
    before = point;
  });
  return path;
}

/** Room for the words of a label at the diagram's size. */
const wordsWidth = (words: string): number => Math.ceil(words.length * 6.4) + 8;
/** The longest condition drawn whole. */
const CHIP_MAX = 150;
const chipWidth = (chip: string): number => (chip ? Math.min(CHIP_MAX, wordsWidth(chip) + 4) + 4 : 0);
const wayLabel = ({ labels }: Edge): string => labels.filter(Boolean).join(", ");
const wayChip = ({ chips }: Edge): string => chips.join(", ");
const wayWidth = (edge: Edge): number => wordsWidth(wayLabel(edge)) + chipWidth(wayChip(edge));

export function layoutFlow(flow: Flow, tickets: Readonly<Record<string, number>> = {}, when: WayWords = () => ""): FlowLayout {
  const stages = boxes(flow, tickets);
  const first = route(stages, when);
  // An end below the row stays below the lanes back, however many tickets push those down.
  const low = Math.max(...stages.filter(({ role }) => !role).map(bottom), ...[...first.lanes].filter(([, { edges }]) => edges[0]!.way === "under").map(([, { y }]) => y)) + LANE;
  const sunk = new Set(first.edges.filter(({ way, to }) => way === "dip" && portY(to) < low).map(({ to }) => to));
  if (sunk.size === 0) return drawn(stages, first);
  const settled = stages.map((stage) => (sunk.has(stage) ? { ...stage, y: low - TERMINAL_SIZE / 2 } : stage));
  return drawn(settled, route(settled, when));
}

interface Routed {
  readonly edges: readonly Edge[];
  readonly ports: Ports;
  readonly lanes: ReadonlyMap<string, Lane>;
}

function route(stages: readonly LaidStage[], when: WayWords): Routed {
  const byId = new Map(stages.map((stage) => [stage.id, stage]));
  const edges: Edge[] = [];
  for (const from of stages) {
    from.stage.outcomes.forEach((outcome, index) => {
      const to = outcome.to === null ? undefined : byId.get(outcome.to);
      if (!to) return;
      const line = outcomeLine(outcome, to.stage);
      const label = from.role === "entry" ? "" : outcomeLabel(outcome);
      const chip = when(from.stage, index);
      const same = edges.find((edge) => edge.from === from && edge.to === to && edge.line === line);
      if (same) {
        same.outcomes.push(index);
        if (chip && !same.chips.includes(chip)) same.chips.push(chip);
        if (!same.labels.includes(label)) same.labels.push(label);
        return;
      }
      // Two kinds of line to one stage part ways: the one forward keeps the short one.
      const joined = line === "exit" ? from.stage.outcomes.some((other) => other.to === outcome.to && outcomeLine(other, to.stage) !== "exit") : edges.some((edge) => edge.from === from && edge.to === to && (edge.way === "straight" || edge.way === "drop"));
      edges.push({ from, to, line, outcomes: [index], labels: [label], chips: chip ? [chip] : [], conditional: isConditional(outcome), way: wayOf(stages, from, to, line, joined) });
    });
  }
  const ports = portsOf(edges);
  return { edges, ports, lanes: lanesOf(edges, stages, ports) };
}

function drawn(stages: readonly LaidStage[], { edges, ports, lanes }: Routed): FlowLayout {
  const lines = edges.map((edge) => pointsOf(edge, ports, lanes));
  const starts = dropLabels(edges, lines);
  const laid = edges.map((edge, index): LaidEdge => {
    const points = lines[index]!;
    const label = wayLabel(edge);
    // The farthest on each side draws the lane. The others join it.
    const joins = lanes.get(laneKey(edge))?.edges.some((other) => other !== edge && side(other) === side(edge) && reach(other) > reach(edge)) === true;
    const path = roundedPath(points);
    const at = labelAt(edge, points, ports, starts.get(edge));
    return {
      id: outKey(edge), from: edge.from.id, to: edge.to.id, line: edge.line, label, chip: at.tight && at.width < wayWidth(edge) ? "" : wayChip(edge), outcomes: edge.outcomes, conditional: edge.conditional,
      path, drawn: joins ? roundedPath(points.slice(0, 2)) : path, arrow: !joins, labelAt: at,
    };
  });
  // A way along the row is drawn last, so its words are over a line that comes down between its stages.
  laid.sort((a, b) => Number(a.labelAt.tight === true) - Number(b.labelAt.tight === true));
  return { stages, edges: laid, bounds: boundsOf(stages, lines, laid) };
}

const side = ({ from, to }: Edge): number => Math.sign(centre(from) - centre(to));
const reach = ({ from, to }: Edge): number => Math.abs(centre(from) - centre(to));

/** The stages as boxes: their places, made room for where tickets would cover another stage. */
function boxes(flow: Flow, tickets: Readonly<Record<string, number>>): LaidStage[] {
  const places = placeStages(flow);
  const made = flow.stages.map((stage): LaidStage => {
    const role = stageRole(stage);
    const { x, y } = places.get(stage.id)!;
    if (!role) return { id: stage.id, stage, role, x, y, width: STAGE_WIDTH, height: stageHeight(tickets[stage.id] ?? 0) };
    return { id: stage.id, stage, role, x: role === "entry" ? x + STAGE_WIDTH - TERMINAL_SIZE : x, y: y + PORT - TERMINAL_SIZE / 2, width: TERMINAL_SIZE, height: TERMINAL_SIZE + TERMINAL_LABEL };
  });
  const row = places.get(flow.stages.find((stage) => stageRole(stage) === "entry")?.id ?? "")?.y ?? 0;
  const above = made.filter((stage) => !stage.role && places.get(stage.id)!.y < row).sort((a, b) => b.y - a.y);
  const settled = new Set(made.filter((stage) => !above.includes(stage)));
  const lifted = new Map<LaidStage, LaidStage>();
  for (const stage of above) {
    const under = [...settled].filter((other) => other.x < stage.x + stage.width && other.x + other.width > stage.x && other.y > stage.y);
    const y = Math.min(stage.y, ...under.map((other) => other.y - STAGE_GAP + 8 - stage.height));
    const moved = { ...stage, y };
    lifted.set(stage, moved);
    settled.add(moved);
  }
  return made.map((stage) => lifted.get(stage) ?? stage);
}

type Ports = ReadonlyMap<string, number>;
const outKey = (edge: Edge): string => `${edge.from.id}>${edge.to.id}:${edge.line}`;
/** Ways that share a lane share the point they arrive at. */
const inKey = (edge: Edge): string => `>${edge.to.id}:${edge.way}:${edge.line}`;

/** Where along a stage's top or bottom each line meets it: spread evenly, those from the left on the left. */
function portsOf(edges: readonly Edge[]): Ports {
  const met = new Map<string, Map<string, { stage: LaidStage; order: number }>>();
  const add = (stage: LaidStage, edgeSide: "top" | "bottom", key: string, order: number) => {
    const at = `${stage.id}:${edgeSide}`;
    if (!met.has(at)) met.set(at, new Map());
    if (!met.get(at)!.has(key)) met.get(at)!.set(key, { stage, order });
  };
  for (const edge of edges) {
    const { from, to, way } = edge;
    const right = Math.sign(centre(to) - centre(from)) || 1;
    if (way === "under" || way === "dip") add(from, "bottom", outKey(edge), way === "dip" ? 2 : -1);
    if (way === "over" || way === "rise") add(from, "top", outKey(edge), right * 2 + (way === "over" ? 0 : 1));
    if (way === "under") add(to, "bottom", inKey(edge), 1);
    if (way === "over" || way === "drop") add(to, "top", inKey(edge), -right);
  }
  const ports = new Map<string, number>();
  for (const [at, lines] of met) {
    const sorted = [...lines].sort((a, b) => a[1].order - b[1].order);
    sorted.forEach(([key, { stage }], index) => {
      const step = stage.role ? 10 : Math.min(48, STAGE_WIDTH / (sorted.length + 1));
      ports.set(`${at}:${key}`, centre(stage) + (index - (sorted.length - 1) / 2) * step);
    });
  }
  return ports;
}

interface Lane {
  readonly y: number;
  readonly edges: readonly Edge[];
}
const laneKey = (edge: Edge): string => `${edge.way}:${edge.to.id}:${edge.line}`;

/** One lane to every stage gone back to, or skipped to, each clear of the stages it passes and of the other lanes. */
function lanesOf(edges: readonly Edge[], stages: readonly LaidStage[], ports: Ports): Map<string, Lane> {
  const groups = new Map<string, Edge[]>();
  for (const edge of edges) if (edge.way === "under" || edge.way === "over") groups.set(laneKey(edge), [...(groups.get(laneKey(edge)) ?? []), edge]);
  const spans = [...groups].map(([key, members]) => {
    const under = members[0]!.way === "under";
    const met = members.flatMap((edge) => [ports.get(`${edge.from.id}:${under ? "bottom" : "top"}:${outKey(edge)}`)!, ports.get(`${edge.to.id}:${under ? "bottom" : "top"}:${inKey(edge)}`)!]);
    return { key, members, under, left: Math.min(...met), right: Math.max(...met) };
  }).sort((a, b) => a.right - a.left - (b.right - b.left));
  const floor = Math.max(...stages.filter((stage) => !stage.role).map(bottom), 0);
  const lanes = new Map<string, Lane>();
  const placed: { y: number; left: number; right: number }[] = [];
  for (const { key, members, under, left, right } of spans) {
    const passed = stages.filter((stage) => stage.x < right && stage.x + stage.width > left);
    let y = under ? floor + LANE : Math.min(...passed.map((stage) => stage.y)) - LANE;
    while (placed.some((lane) => lane.left < right && lane.right > left && Math.abs(lane.y - y) < LANE_STEP - 2)) y += under ? LANE_STEP : -LANE_STEP;
    placed.push({ y, left, right });
    lanes.set(key, { y, edges: members });
  }
  return lanes;
}

function pointsOf(edge: Edge, ports: Ports, lanes: ReadonlyMap<string, Lane>): Point[] {
  const { from, to, way } = edge;
  const [y, there] = [portY(from), portY(to)];
  const out = (at: "top" | "bottom") => ports.get(`${from.id}:${at}:${outKey(edge)}`)!;
  const into = (at: "top" | "bottom") => ports.get(`${to.id}:${at}:${inKey(edge)}`)!;
  switch (way) {
    case "straight": return [{ x: from.x + from.width, y }, { x: to.x, y: there }];
    case "drop": return [{ x: from.x + from.width, y }, { x: into("top"), y }, { x: into("top"), y: to.y }];
    case "rise": return [{ x: out("top"), y: from.y }, { x: out("top"), y: there }, { x: to.x, y: there }];
    // An end below the row is entered from the left, along its own line.
    case "dip": return [{ x: out("bottom"), y: bottom(from) }, { x: out("bottom"), y: there }, { x: to.x, y: there }];
    default: {
      const at = way === "under" ? "bottom" : "top";
      const lane = lanes.get(laneKey(edge))!.y;
      const edgeOf = (stage: LaidStage) => (at === "bottom" ? bottom(stage) : stage.y);
      return [{ x: out(at), y: edgeOf(from) }, { x: out(at), y: lane }, { x: into(at), y: lane }, { x: into(at), y: edgeOf(to) }];
    }
  }
}

/** Where the words of each way down from a raised stage begin. All leave by one side, so those of one that goes farther follow those of the one before it. */
function dropLabels(edges: readonly Edge[], lines: readonly (readonly Point[])[]): ReadonlyMap<Edge, number> {
  const starts = new Map<Edge, number>();
  const clear = new Map<LaidStage, number>();
  const drops = edges.flatMap((edge, index) => (edge.way === "drop" ? [{ edge, from: lines[index]![0]!.x, down: lines[index]![1]!.x }] : [])).sort((a, b) => a.down - b.down);
  for (const { edge, from } of drops) {
    const start = clear.get(edge.from) ?? from + 8;
    starts.set(edge, start);
    clear.set(edge.from, start + wayWidth(edge) + 8);
  }
  return starts;
}

/** Forward above the line, back where it leaves the stage, an exit and a skip on their own lane. */
function labelAt(edge: Edge, points: readonly Point[], ports: Ports, start?: number): LaidEdge["labelAt"] {
  const { way, from, to } = edge;
  const width = wayWidth(edge);
  const [first, second, third] = points as [Point, Point, Point | undefined];
  if (way === "straight") return { x: (first.x + second.x) / 2, y: first.y - 11, anchor: "middle", width: to.x - from.x - from.width, tight: true };
  if (way === "drop") return { x: start!, y: first.y - 11, anchor: "start", width };
  if (way === "rise") {
    const room = Math.min(width, 132 + chipWidth(wayChip(edge)));
    // Another line at the top of the stage, close on the left, would run through the words.
    const crowded = [...ports].some(([key, x]) => key.startsWith(`${from.id}:top:`) && x < first.x && x > first.x - 6 - room);
    return { x: first.x + (crowded ? 6 : -6), y: (first.y + second.y) / 2, anchor: crowded ? "start" : "end", width: room };
  }
  if (way === "over") return { x: (second.x + third!.x) / 2, y: second.y, anchor: "middle", width };
  // Another line down the same side, close on the right, would run through the words.
  const crowded = [...ports].some(([key, x]) => key.startsWith(`${from.id}:bottom:`) && x > first.x && x < first.x + 7 + width);
  return { x: first.x + (crowded ? -7 : 7), y: second.y - 11, anchor: crowded ? "end" : "start", width };
}

function boundsOf(stages: readonly LaidStage[], lines: readonly (readonly Point[])[], edges: readonly LaidEdge[]): Box {
  const points = lines.flat();
  const labels = edges.filter(({ label }) => label).map(({ labelAt: { x, y, anchor, width } }) => ({ left: anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2, width, y }));
  const left = Math.min(...stages.map(({ x }) => x), ...points.map(({ x }) => x), ...labels.map((label) => label.left));
  const top = Math.min(...stages.map(({ y }) => y), ...points.map(({ y }) => y), ...labels.map(({ y }) => y - 8));
  const right = Math.max(...stages.map(({ x, width }) => x + width), ...points.map(({ x }) => x), ...labels.map((label) => label.left + label.width));
  const low = Math.max(...stages.map(bottom), ...points.map(({ y }) => y), ...labels.map(({ y }) => y + 8));
  return { x: left, y: top, width: right - left, height: low - top };
}
