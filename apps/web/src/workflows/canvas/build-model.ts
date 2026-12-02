// The build canvas's drawing (concept/workflow-canvas only): what a person
// draws, kept as grasp-workflow/2 keeps a workflow. A person sees six kinds
// of step: Do (a connector's action), Ask AI, Ask a person, If, For each and
// Wait (for a time, or until something happens), and an End. What happens
// when a step fails is a setting of that step, not a step: try again, skip
// it, or do something else, in a "when it fails" lane of its own. Underneath
// each maps to today's step types (`documentOf`). Its steps are a tree: a
// list, each `if` and `forEach` holding its own lists (its lanes), so
// a line can only ever join two steps the format can say follow each other.
// What the format can't hold yet is still drawn, and says so: a step no line
// leads to (a loose chain), and an End anywhere but at the end of its list.
// Nothing here changes the SDK or the format; `documentOf` writes the shape,
// with "…" where the step's panel fills a field in.

/** A step on the drawing: the offer it came from, and its lanes when it holds lists. */
export interface BuildNode {
  id: string;
  offer: string;
  lanes?: BuildNode[][];
  /** A Wait's kind: for a time, or until something happens (at most so long). */
  wait?: WaitKind;
  /** What happens when the step fails; unset, the run stops. */
  fails?: Fails;
  /** The "when it fails" lane, when it does something else. */
  fail?: BuildNode[];
}

export type WaitKind = "time" | "event";
export type Fails = "retry" | "skip" | "other";

/** The steps that can fail: they reach out (Do) or think (Ask AI). */
export const failing = new Set([
  "ai",
  "sort",
  "extract",
  "summary",
  "send-mail",
  "exact",
  "hubspot",
  "sendcloud",
  "files",
  "http",
]);

/** Steps no line leads to yet: drawn where they were let go, not in the workflow. */
export interface Chain {
  id: string;
  /** The first card's centre on the x axis, and its top. */
  x: number;
  y: number;
  steps: BuildNode[];
}

/** The whole drawing: how it starts, its steps, and what is not joined yet. */
export interface Drawing {
  trigger: string;
  steps: BuildNode[];
  loose: Chain[];
  /** The next number for a new ID. */
  next: number;
}

/** Where a step goes: a list ("main", "<node>/<lane>" or "loose:<chain>") and its place in it. */
export interface Spot {
  list: string;
  index: number;
}

export const MAIN = "main";

/** The steps that hold lists, and how many each holds. */
const laneCounts: Record<string, number> = { if: 2, each: 1 };

/** A trigger's offers: they start the workflow, they are never a step. */
export const triggerOffers = new Set([
  "schedule",
  "mail-in",
  "connection",
  "webhook",
  "hand",
]);

/** A new step of `offer`, with its empty lanes. */
export const nodeOf = (
  drawing: Drawing,
  offer: string
): [Drawing, BuildNode] => {
  const count = laneCounts[offer];
  const node: BuildNode = {
    id: `${offer}-${String(drawing.next)}`,
    offer,
    ...(count === undefined
      ? {}
      : { lanes: Array.from({ length: count }, () => []) }),
  };
  return [{ ...drawing, next: drawing.next + 1 }, node];
};

/** A fresh drawing: it starts by hand, and has no steps yet. */
export const freshDrawing = (): Drawing => ({
  trigger: "hand",
  steps: [],
  loose: [],
  next: 1,
});

/** The lists `node` holds, each with its key: its lanes, then its "when it fails" lane. */
export const listsOf = (node: BuildNode): [string, BuildNode[]][] => [
  ...(node.lanes ?? []).map((lane, index): [string, BuildNode[]] => [
    `${node.id}/${String(index)}`,
    lane,
  ]),
  ...(node.fail === undefined
    ? []
    : [[`${node.id}/fail`, node.fail] satisfies [string, BuildNode[]]]),
];

/** Whether `id` is `node` or anywhere inside it. */
export const holds = (node: BuildNode, id: string): boolean =>
  node.id === id ||
  listsOf(node).some(([, steps]) => steps.some((each) => holds(each, id)));

/** `node` with each list it holds changed by `change`. */
const withLists = (
  node: BuildNode,
  change: (key: string, steps: BuildNode[]) => BuildNode[]
): BuildNode => ({
  ...node,
  ...(node.lanes === undefined
    ? {}
    : {
        lanes: node.lanes.map((lane, index) =>
          change(`${node.id}/${String(index)}`, lane)
        ),
      }),
  ...(node.fail === undefined
    ? {}
    : { fail: change(`${node.id}/fail`, node.fail) }),
});

/** Every list key in `node`'s lists, its own and those nested in it. */
const listsIn = (node: BuildNode): string[] =>
  listsOf(node).flatMap(([key, steps]) => [key, ...steps.flatMap(listsIn)]);

/** A list's steps changed by `change`, wherever the list is; every other list as it was. */
const mapList = (
  drawing: Drawing,
  key: string,
  change: (steps: BuildNode[]) => BuildNode[]
): Drawing => {
  const inside = (steps: BuildNode[]): BuildNode[] =>
    steps.map((node) =>
      withLists(node, (list, held) =>
        list === key ? change(held) : inside(held)
      )
    );
  return {
    ...drawing,
    steps: key === MAIN ? change(drawing.steps) : inside(drawing.steps),
    loose: drawing.loose
      .map((chain) => ({
        ...chain,
        steps:
          key === `loose:${chain.id}`
            ? change(chain.steps)
            : inside(chain.steps),
      }))
      .filter((chain) => chain.steps.length > 0),
  };
};

/** Where step `id` is: its list and its place, or null. */
export const spotOf = (drawing: Drawing, id: string): Spot | null => {
  const search = (steps: BuildNode[], key: string): Spot | null => {
    for (const [index, node] of steps.entries()) {
      if (node.id === id) {
        return { list: key, index };
      }
      for (const [list, inner] of listsOf(node)) {
        const found = search(inner, list);
        if (found !== null) {
          return found;
        }
      }
    }
    return null;
  };
  const main = search(drawing.steps, MAIN);
  if (main !== null) {
    return main;
  }
  for (const chain of drawing.loose) {
    const found = search(chain.steps, `loose:${chain.id}`);
    if (found !== null) {
      return found;
    }
  }
  return null;
};

/** The step `id`, wherever it is. */
export const findNode = (drawing: Drawing, id: string): BuildNode | null => {
  const search = (steps: BuildNode[]): BuildNode | null => {
    for (const node of steps) {
      if (node.id === id) {
        return node;
      }
      for (const [, lane] of listsOf(node)) {
        const found = search(lane);
        if (found !== null) {
          return found;
        }
      }
    }
    return null;
  };
  const main = search(drawing.steps);
  if (main !== null) {
    return main;
  }
  for (const chain of drawing.loose) {
    const found = search(chain.steps);
    if (found !== null) {
      return found;
    }
  }
  return null;
};

/** The drawing with step `id` changed by `change`, wherever it is. */
export const changeNode = (
  drawing: Drawing,
  id: string,
  change: (node: BuildNode) => BuildNode
): Drawing => {
  const inside = (steps: BuildNode[]): BuildNode[] =>
    steps.map((node) =>
      withLists(node.id === id ? change(node) : node, (_, held) => inside(held))
    );
  return {
    ...drawing,
    steps: inside(drawing.steps),
    loose: drawing.loose.map((chain) => ({
      ...chain,
      steps: inside(chain.steps),
    })),
  };
};

/** What happens when step `id` fails: its lane comes with "other" and goes without it. */
export const setFails = (
  drawing: Drawing,
  id: string,
  fails: Fails | undefined
): Drawing =>
  changeNode(drawing, id, (node) => {
    const { fails: _was, fail, ...rest } = node;
    if (fails === undefined) {
      return rest;
    }
    return fails === "other"
      ? { ...rest, fails, fail: fail ?? [] }
      : { ...rest, fails };
  });

/** The drawing without step `id` (and what it holds); the list closes up. */
export const without = (drawing: Drawing, id: string): Drawing => {
  const spot = spotOf(drawing, id);
  if (spot === null) {
    return drawing;
  }
  return mapList(drawing, spot.list, (steps) =>
    steps.filter((node) => node.id !== id)
  );
};

/** The drawing with `node` put at `spot`. */
export const insert = (
  drawing: Drawing,
  spot: Spot,
  node: BuildNode
): Drawing =>
  mapList(drawing, spot.list, (steps) => [
    ...steps.slice(0, spot.index),
    node,
    ...steps.slice(spot.index),
  ]);

/** Whether `node` may go at `spot`: never inside itself. */
export const fits = (node: BuildNode, spot: Spot): boolean =>
  !listsIn(node).includes(spot.list);

/**
 * Step `id` moved to `spot`, the spot read as the drawing stands now: a
 * step moved further down its own list lands where the line pointed.
 */
export const move = (drawing: Drawing, id: string, spot: Spot): Drawing => {
  const node = findNode(drawing, id);
  const from = spotOf(drawing, id);
  if (node === null || from === null || !fits(node, spot)) {
    return drawing;
  }
  const index =
    from.list === spot.list && from.index < spot.index
      ? spot.index - 1
      : spot.index;
  return insert(without(drawing, id), { list: spot.list, index }, node);
};

/** Step `id` lifted out of the workflow, left where it stands as a chain of its own. */
export const loosen = (
  drawing: Drawing,
  id: string,
  x: number,
  y: number
): Drawing => {
  const node = findNode(drawing, id);
  if (node === null) {
    return drawing;
  }
  return {
    ...without(drawing, id),
    loose: [
      ...without(drawing, id).loose,
      { id: node.id, x, y, steps: [node] },
    ],
  };
};

/** A loose chain of one, `node`, at `x`, `y`. */
export const drop = (
  drawing: Drawing,
  node: BuildNode,
  x: number,
  y: number
): Drawing => ({
  ...drawing,
  loose: [...drawing.loose, { id: node.id, x, y, steps: [node] }],
});

/** What is wrong with a step for the format, if anything: why it is not in the workflow. */
export type Flaw = "loose" | "end";

/** Every step the format can't hold as drawn, and why. */
export const flawsOf = (drawing: Drawing): Map<string, Flaw> => {
  const flaws = new Map<string, Flaw>();
  const results = (steps: BuildNode[]) => {
    for (const [index, node] of steps.entries()) {
      if (node.offer === "end" && index !== steps.length - 1) {
        flaws.set(node.id, "end");
      }
      for (const [, inner] of listsOf(node)) {
        results(inner);
      }
    }
  };
  results(drawing.steps);
  for (const chain of drawing.loose) {
    results(chain.steps);
    const [first] = chain.steps;
    if (first !== undefined) {
      flaws.set(first.id, "loose");
    }
  }
  return flaws;
};

/** Steps in the order a run meets them, each branch's first lane first. */
const walk = (steps: BuildNode[]): string[] =>
  steps.flatMap((node) => [node.id, ...walk(node.lanes?.[0] ?? [])]);

/** The steps in the order a run meets them, the first lane of each branch first. */
export const runOrder = (drawing: Drawing): string[] => walk(drawing.steps);

/** The format's ID for a step: letters, digits and `_`. */
const idOf = (node: BuildNode) => node.id.replaceAll("-", "_");

// A field the step's panel fills in.
const LATER = "…";

/** The call each action offer makes, by connection and action. */
const calls: Record<string, Record<string, string>> = {
  "send-mail": { connection: "gmail", action: "messages.send" },
  exact: { connection: "exact", action: "suppliers.find" },
  hubspot: { connection: "hubspot", action: "contacts.find" },
  sendcloud: { connection: "sendcloud", action: "shipments.create" },
  http: { connection: "http", action: "request" },
};

/** One step as the format writes it, without what it does on failing; `inner` writes its lanes' steps. */
const bareStepOf = (
  node: BuildNode,
  inner: (held: BuildNode) => Record<string, unknown>
): Record<string, unknown> => {
  const lane = (index: number) => (node.lanes?.[index] ?? []).map(inner);
  const id = idOf(node);
  switch (node.offer) {
    case "ai":
    case "sort":
    case "extract":
    case "summary": {
      return {
        type: "generate",
        id,
        instructions: LATER,
        input: LATER,
        returns: LATER,
      };
    }
    case "if": {
      return {
        type: "if",
        id,
        condition: LATER,
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list, as the format names it
        then: lane(0),
        else: lane(1),
      };
    }
    case "wait": {
      return node.wait === "event"
        ? {
            type: "waitForEvent",
            id,
            events: LATER,
            eventType: LATER,
            timeout: "2 days",
          }
        : { type: "wait", id, for: "1 hour" };
    }
    case "each": {
      return { type: "forEach", id, items: LATER, do: lane(0) };
    }
    case "approval": {
      return {
        type: "decide",
        id,
        decision: LATER,
        recipients: LATER,
        prompt: LATER,
        input: LATER,
      };
    }
    case "files": {
      return {
        type: "call",
        id,
        files: "files",
        action: "write",
        input: LATER,
      };
    }
    case "end": {
      // An End anywhere but at the workflow's own end stops the run, saying why.
      return {
        type: "raise",
        id,
        error: { code: "workflow.stopped", message: LATER },
      };
    }
    default: {
      return { type: "call", id, ...calls[node.offer], input: LATER };
    }
  }
};

/**
 * One step as the format writes it, its lanes inside it, and wrapped in a
 * `try` when it does something on failing: `retry` tries it again, a skip
 * catches with nothing to do, and "other" runs its lane.
 */
const stepOf = (node: BuildNode): Record<string, unknown> => {
  const step = bareStepOf(node, stepOf);
  if (node.fails === undefined) {
    return step;
  }
  const id = `${idOf(node)}_guard`;
  if (node.fails === "retry") {
    return {
      type: "try",
      id,
      try: [step],
      catch: { retry: { limit: 3, delay: "1 minute" }, do: [] },
    };
  }
  return {
    type: "try",
    id,
    try: [step],
    catch: { do: (node.fail ?? []).map(stepOf) },
  };
};

/** The trigger's kind, as core keeps it beside the document. */
const triggerKinds: Record<string, string> = {
  schedule: "schedule",
  "mail-in": "email",
  connection: "connector",
  webhook: "webhook",
  hand: "person",
};

/**
 * The drawing as grasp-workflow/2 writes it: its steps (an End at the
 * very end is the document's `result`, one anywhere else a `raise`), and its trigger beside it, as core
 * keeps triggers. What isn't joined is left out.
 */
export const documentOf = (drawing: Drawing) => {
  const last = drawing.steps.at(-1);
  const ends = last?.offer === "end";
  const steps = ends ? drawing.steps.slice(0, -1) : drawing.steps;
  return {
    trigger: { kind: triggerKinds[drawing.trigger] ?? drawing.trigger },
    document: {
      $schema: "https://grasp.work/schemas/grasp-workflow/2.json",
      steps: steps.map(stepOf),
      ...(ends ? { returns: LATER, result: LATER } : {}),
    },
  };
};
