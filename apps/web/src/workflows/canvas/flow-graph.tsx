import type {
  DiagramScope,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Text } from "@grasp-os/ui/components/text";
import { CheckIcon, Icon, PlusIcon, ZapIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";

import type { LabPhase as FlowPhase } from "./flow-layouts.ts";
import { kindOf, scopeWordOf, stepKinds } from "./step-kinds.ts";
import type { StepKindName } from "./step-kinds.ts";

// Concept E (concept/workflow-canvas only): concept A's line, left to
// right, drawn with Damsko's parts and every line measured from where
// the cards really are. Each step is an Item (outline, pressed to open
// it beside the canvas, `active` while open); after layout each card's
// box is measured, as flow-wrap.tsx does, and the lines are SVG paths
// between those boxes, their corners rounded: a step to the next along
// the spine; a condition forks into its branches, each named on its line
// by a label Badge, and a branch that goes on rejoins the spine before
// the next step; a repeat is a bracketed group whose last step returns
// to its start on an arc under it. Every line carries a + that adds a
// step there. How the phases show is the concept's to compare
// (`PhaseLook`): a strip of names over their steps, or lanes behind
// them; the other two looks stand over the canvas (concept route).

/** Where a new step goes: in the top-level list, or in a step's branch. */
export interface GraphInsertAt {
  /** The step whose branch it goes in; null for the top-level list. */
  parent: string | null;
  /** Which of the parent's branches. */
  scope: number;
  index: number;
}

/** How the phases are drawn in the drawing itself: a strip over the steps, lanes behind them, or none. */
export type PhaseLook = "strip" | "lanes" | "none";

/** The geometry of the lines, in the drawing's own pixels: how far a fork's line runs before it turns. */
const BEND = 20;
/** How far below the lowest card a loop's return arc runs. */
const LOOP_DROP = 28;
const CORNER = 12;
/** How far above its line a branch's label stands, clear of the + on it. */
const LABEL_RISE = 24;

const place = stylex.create({
  span: (x: number, width: number) => ({ left: x, width }),
  at: (x: number, y: number) => ({ left: x, top: y }),
  box: (x: number, y: number, width: number, height: number) => ({
    left: x,
    top: y,
    width,
    height,
  }),
});

// A step's width, its sentence wrapping, so the line stays short. Damsko has no card width token.
const CARD_WIDTH = "16rem";

const styles = stylex.create({
  // The + menu's kinds: their groups in two columns, each a column of its own.
  addGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    columnGap: space["4"],
    rowGap: space["3"],
  },
  addGroup: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["1"],
  },
  wrap: {
    position: "relative",
    width: "max-content",
    // Room for the phases' names over the steps.
    paddingBlockStart: space["16"],
    paddingBlockEnd: space["8"],
    paddingInline: space["8"],
  },
  // The steps, left to right, centred on one line.
  row: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["16"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // A fork's branches, one above the other, each read left to right; it
  // and what follows it keep more room, for the branch's label and its +.
  stack: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["8"],
    marginInlineStart: space["16"],
  },
  afterStack: { marginInlineStart: space["16"] },
  branch: { display: "flex", alignItems: "center", gap: space["16"] },
  // A repeat: its step and the steps it repeats, bracketed together,
  // with room under them for the arc back.
  group: {
    display: "flex",
    alignItems: "center",
    gap: space["24"],
    paddingInline: space["6"],
    paddingBlockStart: space["6"],
    paddingBlockEnd: space["16"],
    borderWidth: size.hairline,
    borderStyle: "dashed",
    borderColor: colors.borderStrongColor,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
  },
  // A step at one width, its sentence wrapping, so the line stays short.
  card: { display: "flex", width: CARD_WIDTH },
  // A step outside the phase looked at: still there, quietly.
  quiet: {
    opacity: size.opacityDisabled,
    transitionProperty: "opacity",
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  shown: {
    transitionProperty: "opacity",
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // The lines, under the cards, over the whole drawing.
  lines: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  },
  line: {
    fill: "none",
    stroke: colors.mutedForeground,
    strokeWidth: size.lineStrong,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  head: { fill: colors.mutedForeground },
  // What stands on a line: its label and its +.
  onLine: {
    position: "absolute",
    zIndex: 2,
    transform: "translate(-50%, -50%)",
  },
  // A phase's name over its steps (the strip), a bracket under it.
  strip: {
    position: "absolute",
    insetBlockStart: space["4"],
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
  name: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    whiteSpace: "nowrap",
  },
  bracket: {
    height: space["2"],
    borderWidth: size.hairline,
    borderBlockEndWidth: 0,
    borderStyle: "solid",
    borderColor: colors.borderStrongColor,
    borderStartStartRadius: radius.sm,
    borderStartEndRadius: radius.sm,
  },
  // A phase's lane behind its steps, its name at the lane's top.
  lane: {
    position: "absolute",
    boxSizing: "border-box",
    paddingBlockStart: space["4"],
    paddingInline: space["5"],
    backgroundColor: colors.card,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    boxShadow: `0 0 0 ${size.hairline} ${colors.border}`,
  },
});

export type EdgeKind = "spine" | "fork" | "merge" | "loop";

/** A line to draw, by the keys of the boxes it joins. */
export interface EdgeSpec {
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string;
  add?: GraphInsertAt;
}

/** Where a line leaves for whatever comes next. */
interface Outlet {
  key: string;
  kind: "spine" | "merge" | "fork";
  /** A fork's line's words: its branch's name. */
  label?: string;
  add?: GraphInsertAt;
}

export interface Point {
  x: number;
  y: number;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  mid: number;
  centre: number;
}

/** A line as drawn: its path, its label's place and its +'s. */
interface Drawn {
  key: string;
  d: string;
  label?: { text: string; at: Point };
  add?: { where: GraphInsertAt; at: Point };
}

/** Where a phase's steps stand, in the drawing's own pixels. */
export interface PhaseBand {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

const num = (value: number): string => String(Math.round(value * 10) / 10);

/** A polyline as a path, its corners rounded. */
export const rounded = (
  points: readonly Point[],
  corner: number = CORNER
): string => {
  const [first] = points;
  if (first === undefined) {
    return "";
  }
  let d = `M ${num(first.x)} ${num(first.y)}`;
  for (let at = 1; at < points.length; at += 1) {
    const point = points[at] ?? first;
    const prev = points[at - 1] ?? first;
    const next = points[at + 1];
    if (next === undefined) {
      d += ` L ${num(point.x)} ${num(point.y)}`;
    } else {
      const inLength = Math.hypot(point.x - prev.x, point.y - prev.y) || 1;
      const outLength = Math.hypot(next.x - point.x, next.y - point.y) || 1;
      const r = Math.min(corner, inLength / 2, outLength / 2);
      const bx = point.x - ((point.x - prev.x) / inLength) * r;
      const by = point.y - ((point.y - prev.y) / inLength) * r;
      const ax = point.x + ((next.x - point.x) / outLength) * r;
      const ay = point.y + ((next.y - point.y) / outLength) * r;
      d += ` L ${num(bx)} ${num(by)} Q ${num(point.x)} ${num(point.y)} ${num(ax)} ${num(ay)}`;
    }
  }
  return d;
};

/**
 * A line as one smooth curve: straight out of its first card and into its
 * last, and between them a single S, its pulls along the way it leaves and
 * the way it arrives, so it stays in the box its two turns span. A line
 * that turns other than twice, or must keep to its gap (`plain`: a
 * repeat's way back, a phase's way into the next), keeps its stretches,
 * with wide round corners.
 */
export const curved = (points: readonly Point[], plain = false): string => {
  const [p0, p1] = points;
  const p2 = points.at(-2);
  const p3 = points.at(-1);
  if (
    plain ||
    points.length !== 6 ||
    p0 === undefined ||
    p1 === undefined ||
    p2 === undefined ||
    p3 === undefined
  ) {
    return rounded(points, 28);
  }
  const out = { x: Math.sign(p1.x - p0.x), y: Math.sign(p1.y - p0.y) };
  const into = { x: Math.sign(p3.x - p2.x), y: Math.sign(p3.y - p2.y) };
  // Pulled as far as the line runs along the way it leaves: a short jog bends softly.
  const pull = Math.abs((p2.x - p1.x) * out.x + (p2.y - p1.y) * out.y) / 2;
  return [
    `M ${num(p0.x)} ${num(p0.y)}`,
    `L ${num(p1.x)} ${num(p1.y)}`,
    `C ${num(p1.x + out.x * pull)} ${num(p1.y + out.y * pull)} ${num(p2.x - into.x * pull)} ${num(p2.y - into.y * pull)} ${num(p2.x)} ${num(p2.y)}`,
    `L ${num(p3.x)} ${num(p3.y)}`,
  ].join(" ");
};

/** From `a`'s end to `b`'s start, turning once at `x` if they stand at different heights. */
const across = (a: Box, b: Box, x: number): Point[] =>
  Math.abs(a.mid - b.mid) < 1
    ? [
        { x: a.right, y: a.mid },
        { x: b.left, y: b.mid },
      ]
    : [
        { x: a.right, y: a.mid },
        { x, y: a.mid },
        { x, y: b.mid },
        { x: b.left, y: b.mid },
      ];

/** An edge laid out between the boxes it joins. */
const drawnOf = (edge: EdgeSpec, a: Box, b: Box, key: string): Drawn => {
  const base = { key };
  if (edge.kind === "loop") {
    // Down from the last step, back under the group, up into its start.
    const y = Math.max(a.bottom, b.bottom) + LOOP_DROP;
    const points = [
      { x: a.centre, y: a.bottom },
      { x: a.centre, y },
      { x: b.centre, y },
      { x: b.centre, y: b.bottom },
    ];
    return {
      ...base,
      d: rounded(points),
      label:
        edge.label === undefined
          ? undefined
          : {
              text: edge.label,
              at: { x: (a.centre + b.centre) / 2, y },
            },
    };
  }
  if (edge.kind === "fork" || edge.label !== undefined) {
    // Out of the step, turning near it; on the stretch into the next
    // card, the label stands just above the line and the + on it.
    const x = a.right + BEND;
    const middle = (x + b.left) / 2;
    return {
      ...base,
      d: rounded(across(a, b, x)),
      label:
        edge.label === undefined
          ? undefined
          : { text: edge.label, at: { x: middle, y: b.mid - LABEL_RISE } },
      add:
        edge.add === undefined
          ? undefined
          : { where: edge.add, at: { x: middle, y: b.mid } },
    };
  }
  if (edge.kind === "merge") {
    // Back to the spine: along from the branch, turning just before the
    // step it rejoins; the + adds to the branch's end.
    const x = b.left - BEND;
    return {
      ...base,
      d: rounded(across(a, b, x)),
      add:
        edge.add === undefined
          ? undefined
          : { where: edge.add, at: { x: a.right + 22, y: a.mid } },
    };
  }
  const x = (a.right + b.left) / 2;
  return {
    ...base,
    d: rounded(across(a, b, x)),
    add:
      edge.add === undefined
        ? undefined
        : { where: edge.add, at: { x, y: (a.mid + b.mid) / 2 } },
  };
};

/** Each keyed box in the drawing, in its own pixels, whatever the canvas's zoom. */
export const boxesIn = (
  drawing: HTMLElement,
  attribute: string
): Map<string, Box[]> => {
  const frame = drawing.getBoundingClientRect();
  const scale =
    drawing.offsetWidth === 0 ? 1 : frame.width / drawing.offsetWidth;
  const found = new Map<string, Box[]>();
  for (const element of drawing.querySelectorAll(`[${attribute}]`)) {
    const key = element.getAttribute(attribute);
    if (key === null) {
      continue;
    }
    const box = element.getBoundingClientRect();
    const left = (box.left - frame.left) / scale;
    const right = (box.right - frame.left) / scale;
    const top = (box.top - frame.top) / scale;
    const bottom = (box.bottom - frame.top) / scale;
    const each: Box = {
      left,
      right,
      top,
      bottom,
      mid: (top + bottom) / 2,
      centre: (left + right) / 2,
    };
    found.set(key, [...(found.get(key) ?? []), each]);
  }
  return found;
};

/** The lines and the phase bands, measured from the drawing as it stands. */
const useLayout = (
  drawing: HTMLElement | null,
  edges: readonly EdgeSpec[]
): { lines: Drawn[]; bands: PhaseBand[] } => {
  // The lines as last measured for, kept until they change, so the
  // drawing is measured again only then (or when a card changes size,
  // which its own observer catches).
  const shape = JSON.stringify(edges);
  const [held, setHeld] = useState({ shape, edges });
  if (held.shape !== shape) {
    setHeld({ shape, edges });
  }
  const [layout, setLayout] = useState<{
    lines: Drawn[];
    bands: PhaseBand[];
  }>({
    lines: [],
    bands: [],
  });
  useLayoutEffect(() => {
    if (drawing === null) {
      return () => {
        // Nothing drawn yet.
      };
    }
    const measure = (): void => {
      const nodes = boxesIn(drawing, "data-node");
      const phases = boxesIn(drawing, "data-phase");
      const lines = held.edges.flatMap((edge, at) => {
        const a = nodes.get(edge.from)?.[0];
        const b = nodes.get(edge.to)?.[0];
        return a === undefined || b === undefined
          ? []
          : [drawnOf(edge, a, b, `${edge.from}>${edge.to}#${String(at)}`)];
      });
      const bands = [...phases].map(([id, boxes]) => {
        const left = Math.min(...boxes.map((box) => box.left));
        const right = Math.max(...boxes.map((box) => box.right));
        const top = Math.min(...boxes.map((box) => box.top));
        const bottom = Math.max(...boxes.map((box) => box.bottom));
        return { id, left, top, width: right - left, height: bottom - top };
      });
      setLayout({ lines, bands });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(drawing);
    for (const node of drawing.querySelectorAll("[data-node]")) {
      observer.observe(node);
    }
    return () => {
      observer.disconnect();
    };
  }, [drawing, held]);
  return layout;
};

/** The + on a line's menu: every kind of step, in the groups a person thinks in. */
export const addGroups: readonly {
  label: MessageDescriptor;
  kinds: readonly StepKindName[];
}[] = [
  { label: msg`Do something`, kinds: ["call", "generate", "agent"] },
  { label: msg`Decide`, kinds: ["if", "decide"] },
  { label: msg`Repeat`, kinds: ["forEach", "try"] },
  { label: msg`Wait and stop`, kinds: ["wait", "waitForEvent", "raise"] },
];

/** The + on a line: a short menu of every kind of step, in plain words. */
export const AddOn = ({
  at,
  where,
  onAdd,
}: {
  at: Point;
  where: GraphInsertAt;
  onAdd: (kind: StepKindName, at: GraphInsertAt) => void;
}) => {
  const { t, i18n } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <span {...stylex.props(styles.onLine, place.at(at.x, at.y))}>
      {/* Every kind at once, its groups in two columns: no list to scroll. */}
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger asChild>
          <Button
            aria-label={t`Add a step here`}
            size="icon-xs"
            variant="outline"
          >
            <Icon icon={PlusIcon} />
          </Button>
        </PopoverTrigger>
        <PopoverContent>
          <PopoverHeader>
            <PopoverTitle>{t`Add a step`}</PopoverTitle>
          </PopoverHeader>
          <span {...stylex.props(styles.addGrid)}>
            {addGroups.map((group) => (
              <span
                key={group.kinds.join(",")}
                {...stylex.props(styles.addGroup)}
              >
                <Text color="muted" size="sm">
                  {i18n._(group.label)}
                </Text>
                {group.kinds.map((kind) => (
                  <Button
                    key={kind}
                    onClick={() => {
                      setOpen(false);
                      onAdd(kind, where);
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    <Icon icon={stepKinds[kind].icon} />
                    {i18n._(stepKinds[kind].word)}
                  </Button>
                ))}
              </span>
            ))}
          </span>
        </PopoverContent>
      </Popover>
    </span>
  );
};

/** The lines to draw, from the steps alone. */
/** The words on the lines: a branch's, the way back of a repeat. */
export interface EdgeWords {
  branch: (kind: DiagramScope["kind"]) => string;
  otherwise: string;
  next: string;
}

/** The lines to draw, from the steps alone: the spine, each fork and its way back, each repeat. */
export const edgesFrom = (
  tasks: readonly DiagramTask[],
  words: EdgeWords
): EdgeSpec[] => {
  const edges: EdgeSpec[] = [];
  /** A line from each of `from` into `to`, the `index`-th step of its row (`parent`'s `scope`). */
  const into = (
    from: readonly Outlet[],
    to: string,
    parent: string | null,
    scope: number,
    index: number
  ): void => {
    for (const outlet of from) {
      edges.push({
        from: outlet.key,
        to,
        kind: outlet.kind === "fork" ? "fork" : outlet.kind,
        label: outlet.label,
        add: outlet.kind === "spine" ? { parent, scope, index } : outlet.add,
      });
    }
  };
  /**
   * The lines of a row of steps (the main path, a branch, a repeat's
   * body) at any depth, coming in from `entering`: where they leave it.
   */
  const row = (
    inner: readonly DiagramTask[],
    parent: string | null,
    scope: number,
    entering: readonly Outlet[]
  ): Outlet[] => {
    let outlets: Outlet[] = [...entering];
    for (const [index, task] of inner.entries()) {
      into(outlets, task.id, parent, scope, index);
      if (task.kind === "forEach") {
        const body = task.scopes[0]?.tasks ?? [];
        const back = row(body, task.id, 0, [
          {
            key: task.id,
            kind: "fork",
            label: words.branch("each"),
            add: { parent: task.id, scope: 0, index: 0 },
          },
        ]);
        // Its way back, once: from each step its body ends on, the first labelled.
        for (const [at, outlet] of back.entries()) {
          edges.push({
            from: outlet.key,
            to: task.id,
            kind: "loop",
            ...(at === 0 ? { label: words.next } : {}),
          });
        }
        outlets = [{ key: `group:${task.id}`, kind: "spine" }];
      } else if (task.scopes.length > 0) {
        const next: Outlet[] = [];
        for (const [at, branch] of task.scopes.entries()) {
          if (branch.tasks.length === 0) {
            continue;
          }
          next.push(
            ...row(branch.tasks, task.id, at, [
              {
                key: task.id,
                kind: "fork",
                // A way its builder named says its name; else what its kind says.
                label:
                  branch.name ??
                  (branch.kind === "else"
                    ? words.otherwise
                    : words.branch(branch.kind)),
                add: { parent: task.id, scope: at, index: 0 },
              },
            ])
          );
        }
        // A step whose branches hold nothing yet goes on from itself.
        outlets =
          next.length === 0 &&
          task.scopes.every((each) => each.tasks.length === 0)
            ? [{ key: task.id, kind: "spine" }]
            : next;
      } else {
        // A branch that stops never goes on.
        outlets =
          task.kind === "raise" ? [] : [{ key: task.id, kind: "spine" }];
      }
    }
    // Leaving a branch or a body, a line rejoins: a step added there goes at its end.
    return parent === null
      ? outlets
      : outlets.map((outlet) =>
          outlet.kind === "spine"
            ? {
                key: outlet.key,
                kind: "merge",
                add: { parent, scope, index: inner.length },
              }
            : outlet
        );
  };
  const out = row(tasks, null, 0, [{ key: "start", kind: "spine" }]);
  into(out, "end", null, 0, tasks.length);
  return edges;
};

export const useEdgesOf = () => {
  const { i18n, t } = useLingui();
  const words: EdgeWords = {
    branch: (kind) => i18n._(scopeWordOf(kind)),
    otherwise: t({ message: "Otherwise", context: "a workflow branch" }),
    next: t({ message: "Next one", context: "a loop's way back" }),
  };
  return (tasks: readonly DiagramTask[]): EdgeSpec[] => edgesFrom(tasks, words);
};

/** A step's card: what it does in a sentence, its kind under it. */
export const StepCard = ({
  task,
  selected,
  quiet,
  onSelect,
}: {
  task: DiagramTask;
  selected: boolean;
  quiet: boolean;
  onSelect: (task: DiagramTask) => void;
}) => {
  const { i18n } = useLingui();
  const kind = kindOf(task);
  return (
    <span
      data-node={task.id}
      {...stylex.props(styles.card, quiet ? styles.quiet : styles.shown)}
    >
      <Item
        active={selected}
        onClick={() => {
          onSelect(task);
        }}
        size="sm"
        variant="outline"
      >
        <ItemMedia variant="icon">
          <Icon icon={kind.icon} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{task.label ?? task.detail ?? task.id}</ItemTitle>
          <ItemDescription>{i18n._(kind.word)}</ItemDescription>
        </ItemContent>
      </Item>
    </span>
  );
};

/** Where it starts or ends: a card of its own, not pressed. */
export const EndCard = ({
  node,
  icon,
  title,
  kind,
}: {
  node: string;
  icon: IconData;
  title: ReactNode;
  kind: string;
}) => (
  <span data-node={node} {...stylex.props(styles.card)}>
    <Item size="sm" variant="outline">
      <ItemMedia variant="icon">
        <Icon icon={icon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{kind}</ItemDescription>
      </ItemContent>
    </Item>
  </span>
);

/** A phase's name, its number before it and its count after: in the strip and on a lane. */
export const PhaseName = ({
  phase,
  number,
}: {
  phase: FlowPhase;
  number: number;
}) => {
  const { t } = useLingui();
  const count = phase.steps.length;
  return (
    <span {...stylex.props(styles.name)}>
      <Heading level={3} size="2xs">
        {t`${number}. ${phase.title}`}
      </Heading>
      <Text color="muted" size="sm">
        {t`${plural(count, { one: "# step", other: "# steps" })}`}
      </Text>
    </span>
  );
};

/** What a drawing of the flow is given. */
export interface FlowGraphProps {
  /** The top-level steps, in the order they run. */
  tasks: readonly DiagramTask[];
  /** The phases the steps are grouped in. */
  phases: readonly FlowPhase[];
  /** How the phases show in the drawing. */
  look: PhaseLook;
  /** The phase looked at: the others' steps go quiet. Null for all. */
  focus: string | null;
  /** What starts it, in words. */
  starts: ReactNode;
  /** The step open beside the canvas. */
  selected: string | null;
  onSelect: (task: DiagramTask) => void;
  onAdd?: (kind: StepKindName, at: GraphInsertAt) => void;
  /** Where each phase's steps stand, measured, for whatever moves the view to one. */
  onBands?: (bands: readonly PhaseBand[]) => void;
}

/** The workflow as one line of measured cards. */
export const FlowGraph = ({
  tasks,
  phases,
  look,
  focus,
  starts,
  selected,
  onSelect,
  onAdd,
  onBands,
}: FlowGraphProps) => {
  const { t } = useLingui();
  const edgesOf = useEdgesOf();
  const [drawing, setDrawing] = useState<HTMLDivElement | null>(null);
  const { lines, bands } = useLayout(drawing, edgesOf(tasks));
  useLayoutEffect(() => {
    onBands?.(bands);
  }, [bands, onBands]);
  const phaseOf = new Map(
    phases.flatMap((phase) => phase.steps.map((id) => [id, phase.id]))
  );
  /** Whether a top-level step, or a step in its branches, is out of the phase looked at. */
  const quietIn = (top: DiagramTask): boolean =>
    focus !== null && phaseOf.get(top.id) !== focus;
  const card = (task: DiagramTask, quiet: boolean) => (
    <StepCard
      onSelect={onSelect}
      quiet={quiet}
      selected={selected === task.id}
      task={task}
    />
  );
  const [firstPhase] = phases;
  // The lanes stand one height, under every phase's steps.
  const laneTop = Math.min(...bands.map((band) => band.top));
  const laneBottom = Math.max(...bands.map((band) => band.top + band.height));
  // The lanes stand under a phase's steps with a little room round them.
  const laneRoom = 24;
  const nameRoom = 56;
  return (
    <div ref={setDrawing} {...stylex.props(styles.wrap)}>
      {look === "lanes"
        ? bands.map((band) => {
            const phase = phases.find(({ id }) => id === band.id);
            return phase === undefined ? null : (
              <div
                key={band.id}
                {...stylex.props(
                  styles.lane,
                  place.box(
                    band.left - laneRoom,
                    laneTop - nameRoom,
                    band.width + laneRoom * 2,
                    laneBottom - laneTop + nameRoom + laneRoom
                  ),
                  focus !== null && focus !== band.id
                    ? styles.quiet
                    : styles.shown
                )}
              >
                <PhaseName number={phases.indexOf(phase) + 1} phase={phase} />
              </div>
            );
          })
        : null}
      {look === "strip"
        ? bands.map((band) => {
            const phase = phases.find(({ id }) => id === band.id);
            return phase === undefined ? null : (
              <div
                key={band.id}
                {...stylex.props(
                  styles.strip,
                  place.span(band.left, band.width)
                )}
              >
                <PhaseName number={phases.indexOf(phase) + 1} phase={phase} />
                <span aria-hidden="true" {...stylex.props(styles.bracket)} />
              </div>
            );
          })
        : null}
      <svg aria-hidden="true" {...stylex.props(styles.lines)}>
        <defs>
          <marker
            id="flow-graph-head"
            markerHeight="8"
            markerWidth="8"
            orient="auto-start-reverse"
            refX="7"
            refY="4"
            viewBox="0 0 8 8"
          >
            <path
              d="M 0 0.5 L 7.5 4 L 0 7.5 Z"
              {...stylex.props(styles.head)}
            />
          </marker>
        </defs>
        {lines.map((line) => (
          <path
            d={line.d}
            key={line.key}
            markerEnd="url(#flow-graph-head)"
            {...stylex.props(styles.line)}
          />
        ))}
      </svg>
      <ol aria-label={t`Steps`} {...stylex.props(styles.row)}>
        <li data-phase={firstPhase?.id}>
          <EndCard
            icon={ZapIcon}
            kind={t({ message: "Starts it", context: "a workflow's trigger" })}
            node="start"
            title={starts}
          />
        </li>
        {tasks.map((task, index) => {
          const phase = phaseOf.get(task.id);
          const before = tasks[index - 1];
          const afterFork =
            before !== undefined &&
            before.scopes.length > 0 &&
            before.kind !== "forEach";
          const quiet = quietIn(task);
          if (task.kind === "forEach") {
            const inner = task.scopes[0]?.tasks ?? [];
            return (
              <li
                data-node={`group:${task.id}`}
                data-phase={phase}
                key={task.id}
                {...stylex.props(
                  styles.group,
                  afterFork ? styles.afterStack : null
                )}
              >
                {card(task, quiet)}
                {inner.map((each) => (
                  <span key={each.id}>{card(each, quiet)}</span>
                ))}
              </li>
            );
          }
          return [
            <li
              data-phase={phase}
              key={task.id}
              {...stylex.props(afterFork ? styles.afterStack : null)}
            >
              {card(task, quiet)}
            </li>,
            task.scopes.length > 0 ? (
              <li
                data-phase={phase}
                key={`${task.id}:branches`}
                {...stylex.props(styles.stack)}
              >
                {task.scopes.map((scope, at) => (
                  <div
                    key={`${scope.kind}-${String(at)}`}
                    {...stylex.props(styles.branch)}
                  >
                    {scope.tasks.map((each) => (
                      <span key={each.id}>{card(each, quiet)}</span>
                    ))}
                  </div>
                ))}
              </li>
            ) : null,
          ];
        })}
        <li
          {...stylex.props(
            (tasks.at(-1)?.scopes.length ?? 0) > 0 &&
              tasks.at(-1)?.kind !== "forEach"
              ? styles.afterStack
              : null
          )}
        >
          <EndCard
            icon={CheckIcon}
            kind={t({ message: "Ends it", context: "where a workflow ends" })}
            node="end"
            title={t({ message: "Done", context: "where a workflow ends" })}
          />
        </li>
      </ol>
      {lines.map((line) =>
        line.label === undefined ? null : (
          <span
            key={`${line.key}:label`}
            {...stylex.props(
              styles.onLine,
              place.at(line.label.at.x, line.label.at.y)
            )}
          >
            <Badge size="sm" variant="secondary">
              {line.label.text}
            </Badge>
          </span>
        )
      )}
      {onAdd === undefined
        ? null
        : lines.map((line) =>
            line.add === undefined ? null : (
              <AddOn
                at={line.add.at}
                key={`${line.key}:add`}
                onAdd={onAdd}
                where={line.add.where}
              />
            )
          )}
    </div>
  );
};
