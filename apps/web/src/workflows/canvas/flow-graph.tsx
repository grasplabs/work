import type {
  DiagramTask,
  TraceState,
} from "@grasp-os/shared/workflow-diagrams";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  CheckIcon,
  HourglassIcon,
  Icon,
  LoaderIcon,
  PlusIcon,
  XIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";

import {
  FlowLabel,
  FlowMark,
  FlowNode,
  FlowNodeContent,
  FlowNodeHeader,
  FlowPill,
} from "./flow-parts.tsx";
import type { FlowNodeState } from "./flow-parts.tsx";
import type { FlowPhase } from "./flow-phases.tsx";
import { addOrder, kindOf, scopeWordOf, stepKinds } from "./step-kinds.ts";
import type { StepKindName } from "./step-kinds.ts";

// Concept E (concept/workflow-canvas only): concept A's line, left to
// right, with every line drawn from where the cards really are. After
// layout each card's box is measured (as flow-wrap.tsx does) and the
// lines are SVG paths between those boxes, their corners rounded: a step
// to the next along the spine; a condition forks into its branches, each
// labelled ("If true", "Otherwise"), and a branch that goes on rejoins
// the spine before the next step; a repeat is a bracketed group whose
// last step returns to its start on an arc under it. Every line carries
// a + that adds a step there. The phases stand above the drawing as a
// slim strip, each header over the steps it covers, so the ground
// itself stays clean.

/** Where a new step goes: in the top-level list, or in a step's branch. */
export interface GraphInsertAt {
  /** The step whose branch it goes in; null for the top-level list. */
  parent: string | null;
  /** Which of the parent's branches. */
  scope: number;
  index: number;
}

/** How far a fork's line runs out of its step before it turns. */
const BEND = 20;
/** How far below the lowest card a loop's return arc runs. */
const LOOP_DROP = 28;
const CORNER = 12;

const place = stylex.create({
  at: (x: number, y: number) => ({ left: x, top: y }),
  band: (x: number, width: number) => ({ left: x, width }),
});

const styles = stylex.create({
  wrap: {
    position: "relative",
    width: "max-content",
    // Room for the phase strip above the steps.
    paddingBlockStart: space["16"],
  },
  // The steps, left to right, centred on one line.
  row: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["16"],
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
  // A card at one width, its sentence wrapping, so the line stays short.
  card: { display: "flex", width: "15rem" },
  // A repeat: its step and the steps it repeats, bracketed together,
  // with room under them for the arc back.
  group: {
    display: "flex",
    alignItems: "center",
    gap: `calc(${space["16"]} * 2 + ${space["4"]})`,
    paddingInline: space["6"],
    paddingBlockStart: space["6"],
    paddingBlockEnd: space["16"],
    borderWidth: size.hairline,
    borderStyle: "dashed",
    borderColor: colors.borderStrongColor,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: `color-mix(in oklab, ${colors.foreground} 3%, transparent)`,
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
    strokeWidth: 1.5,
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
  onLineStart: {
    position: "absolute",
    zIndex: 2,
    transform: "translateY(-50%)",
  },
  // The phase strip: each header over its steps, a bracket under it.
  band: {
    position: "absolute",
    insetBlockStart: 0,
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
  bandHead: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  bandName: { fontWeight: font.weightMedium, color: colors.foreground },
  bracket: {
    height: space["2"],
    borderWidth: size.hairline,
    borderBlockStartWidth: size.hairline,
    borderBlockEndWidth: 0,
    borderStyle: "solid",
    borderColor: colors.subtleForeground,
    borderStartStartRadius: radius.sm,
    borderStartEndRadius: radius.sm,
  },
});

/** How a run's trace left a step, as the canvas marks it. */
const marks: ReadonlyMap<TraceState, { state: FlowNodeState; icon: IconData }> =
  new Map([
    ["reached", { state: "done", icon: CheckIcon }],
    ["failed", { state: "failed", icon: XIcon }],
    ["waiting", { state: "waiting", icon: HourglassIcon }],
    ["running", { state: "running", icon: LoaderIcon }],
  ]);

type EdgeKind = "spine" | "fork" | "merge" | "loop";

/** A line to draw, by the keys of the boxes it joins. */
interface EdgeSpec {
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string;
  add?: GraphInsertAt;
}

/** Where a line leaves for whatever comes next. */
interface Outlet {
  key: string;
  kind: "spine" | "merge";
  add?: GraphInsertAt;
}

interface Point {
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
  label?: { text: string; at: Point; start: boolean };
  add?: { where: GraphInsertAt; at: Point };
}

interface Band {
  id: string;
  left: number;
  width: number;
}

const num = (value: number): string => String(Math.round(value * 10) / 10);

/** A polyline as a path, its corners rounded. */
const rounded = (points: readonly Point[]): string => {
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
      const r = Math.min(CORNER, inLength / 2, outLength / 2);
      const bx = point.x - ((point.x - prev.x) / inLength) * r;
      const by = point.y - ((point.y - prev.y) / inLength) * r;
      const ax = point.x + ((next.x - point.x) / outLength) * r;
      const ay = point.y + ((next.y - point.y) / outLength) * r;
      d += ` L ${num(bx)} ${num(by)} Q ${num(point.x)} ${num(point.y)} ${num(ax)} ${num(ay)}`;
    }
  }
  return d;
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
              start: false,
            },
    };
  }
  if (edge.kind === "fork" || edge.label !== undefined) {
    // Out of the step, turning near it, the label just after the turn,
    // the + just before the next card.
    const x = a.right + BEND;
    return {
      ...base,
      d: rounded(across(a, b, x)),
      label:
        edge.label === undefined
          ? undefined
          : { text: edge.label, at: { x: x + 10, y: b.mid }, start: true },
      add:
        edge.add === undefined
          ? undefined
          : { where: edge.add, at: { x: b.left - 22, y: b.mid } },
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
const boxesIn = (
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
): { lines: Drawn[]; bands: Band[] } => {
  // The lines as last measured for, kept until they change, so the
  // drawing is measured again only then (or when a card changes size,
  // which its own observer catches).
  const shape = JSON.stringify(edges);
  const [held, setHeld] = useState({ shape, edges });
  if (held.shape !== shape) {
    setHeld({ shape, edges });
  }
  const [layout, setLayout] = useState<{ lines: Drawn[]; bands: Band[] }>({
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
        return { id, left, width: right - left };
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

/** The + on a line: a short menu of every kind of step, in plain words. */
const AddOn = ({
  at,
  where,
  onAdd,
}: {
  at: Point;
  where: GraphInsertAt;
  onAdd: (kind: StepKindName, at: GraphInsertAt) => void;
}) => {
  const { t, i18n } = useLingui();
  return (
    <span {...stylex.props(styles.onLine, place.at(at.x, at.y))}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t`Add a step here`}
            size="icon-xs"
            variant="outline"
          >
            <Icon icon={PlusIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center">
          <DropdownMenuLabel>{t`Add a step`}</DropdownMenuLabel>
          {addOrder.map((kind) => (
            <DropdownMenuItem
              icon={stepKinds[kind].icon}
              key={kind}
              onSelect={() => {
                onAdd(kind, where);
              }}
            >
              {i18n._(stepKinds[kind].add)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
};

/** What a drawing of the flow is given. */
export interface FlowGraphProps {
  /** The top-level steps, in the order they run. */
  tasks: readonly DiagramTask[];
  /** The phases the steps are grouped in, each over its steps. */
  phases: readonly FlowPhase[];
  /** What starts it, in words. */
  starts: ReactNode;
  /** A run laid over it: how its journal left each step. */
  states?: ReadonlyMap<string, TraceState>;
  /** The step open beside the canvas. */
  selected: string | null;
  onSelect: (task: DiagramTask) => void;
  onAdd?: (kind: StepKindName, at: GraphInsertAt) => void;
}

/** The lines to draw, from the steps alone. */
const useEdgesOf = () => {
  const { i18n, t } = useLingui();
  return (tasks: readonly DiagramTask[]): EdgeSpec[] => {
    const edges: EdgeSpec[] = [];
    let outlets: Outlet[] = [
      {
        key: "start",
        kind: "spine",
        add: { parent: null, scope: 0, index: 0 },
      },
    ];
    const into = (key: string, index: number): void => {
      for (const outlet of outlets) {
        edges.push({
          from: outlet.key,
          to: key,
          kind: outlet.kind,
          add:
            outlet.kind === "spine"
              ? { parent: null, scope: 0, index }
              : outlet.add,
        });
      }
    };
    /** The lines between a branch's steps, one to the next. */
    const chain = (
      parent: DiagramTask,
      scope: number,
      inner: readonly DiagramTask[]
    ): void => {
      for (const [at, task] of inner.entries()) {
        const before = inner[at - 1];
        if (before !== undefined) {
          edges.push({
            from: before.id,
            to: task.id,
            kind: "spine",
            add: { parent: parent.id, scope, index: at },
          });
        }
      }
    };
    for (const [index, task] of tasks.entries()) {
      into(task.id, index);
      if (task.kind === "forEach") {
        const inner = task.scopes[0]?.tasks ?? [];
        const [first] = inner;
        const last = inner.at(-1);
        if (first !== undefined && last !== undefined) {
          edges.push({
            from: task.id,
            to: first.id,
            kind: "fork",
            label: i18n._(scopeWordOf("each")),
            add: { parent: task.id, scope: 0, index: 0 },
          });
          chain(task, 0, inner);
          edges.push({
            from: last.id,
            to: task.id,
            kind: "loop",
            label: t({ message: "Next one", context: "a loop's way back" }),
          });
        }
        outlets = [{ key: `group:${task.id}`, kind: "spine" }];
      } else if (task.scopes.length > 0) {
        const next: Outlet[] = [];
        for (const [scope, branch] of task.scopes.entries()) {
          const [first] = branch.tasks;
          const last = branch.tasks.at(-1);
          if (first === undefined || last === undefined) {
            continue;
          }
          edges.push({
            from: task.id,
            to: first.id,
            kind: "fork",
            label:
              branch.kind === "else"
                ? t({ message: "Otherwise", context: "a workflow branch" })
                : i18n._(scopeWordOf(branch.kind)),
            add: { parent: task.id, scope, index: 0 },
          });
          chain(task, scope, branch.tasks);
          // A branch that stops never rejoins.
          if (last.kind !== "raise") {
            next.push({
              key: last.id,
              kind: "merge",
              add: { parent: task.id, scope, index: branch.tasks.length },
            });
          }
        }
        // A step whose branches hold nothing yet goes on from itself.
        outlets = task.scopes.every((scope) => scope.tasks.length === 0)
          ? [{ key: task.id, kind: "spine" }]
          : next;
      } else {
        outlets = [{ key: task.id, kind: "spine" }];
      }
    }
    into("end", tasks.length);
    return edges;
  };
};

/** A step's card: its kind in a word, what it does in a sentence. */
const StepCard = ({
  task,
  states,
  selected,
  onSelect,
}: {
  task: DiagramTask;
  states: ReadonlyMap<string, TraceState> | undefined;
  selected: boolean;
  onSelect: (task: DiagramTask) => void;
}) => {
  const { i18n } = useLingui();
  const kind = kindOf(task);
  const traced = states?.get(task.id);
  const mark = traced === undefined ? undefined : marks.get(traced);
  const sentence = task.label ?? task.detail ?? task.id;
  return (
    <span data-node={task.id} {...stylex.props(styles.card)}>
      <FlowNode
        label={sentence}
        onSelect={() => {
          onSelect(task);
        }}
        selected={selected}
        state={mark?.state}
        stateIcon={mark?.icon}
      >
        <FlowNodeHeader mark={<FlowMark icon={kind.icon} tone={kind.tone} />}>
          {i18n._(kind.word)}
        </FlowNodeHeader>
        <FlowNodeContent>{sentence}</FlowNodeContent>
      </FlowNode>
    </span>
  );
};

/** The workflow as one line of measured cards, its phases over it. */
export const FlowGraph = ({
  tasks,
  phases,
  starts,
  states,
  selected,
  onSelect,
  onAdd,
}: FlowGraphProps) => {
  const { t } = useLingui();
  const edgesOf = useEdgesOf();
  const [drawing, setDrawing] = useState<HTMLDivElement | null>(null);
  const { lines, bands } = useLayout(drawing, edgesOf(tasks));
  // The step opened beside the canvas comes into view, not behind the panel.
  useEffect(() => {
    if (drawing === null || selected === null) {
      return;
    }
    drawing
      .querySelector(`[data-node="${CSS.escape(selected)}"]`)
      ?.scrollIntoView({
        block: "nearest",
        inline: "center",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
  }, [drawing, selected]);
  const phaseOf = new Map(
    phases.flatMap((phase) => phase.steps.map((id) => [id, phase.id]))
  );
  const card = (task: DiagramTask) => (
    <StepCard
      onSelect={onSelect}
      selected={selected === task.id}
      states={states}
      task={task}
    />
  );
  const [firstPhase] = phases;
  return (
    <div ref={setDrawing} {...stylex.props(styles.wrap)}>
      {bands.map((band) => {
        const phase = phases.find(({ id }) => id === band.id);
        if (phase === undefined) {
          return null;
        }
        const count = phase.steps.length;
        return (
          <div
            key={band.id}
            {...stylex.props(styles.band, place.band(band.left, band.width))}
          >
            <span {...stylex.props(styles.bandHead)}>
              <span>{phases.indexOf(phase) + 1}</span>
              <span {...stylex.props(styles.bandName)}>{phase.title}</span>
              <span>{t`${plural(count, { one: "# step", other: "# steps" })}`}</span>
            </span>
            <span aria-hidden="true" {...stylex.props(styles.bracket)} />
          </div>
        );
      })}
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
        <li data-node="start" data-phase={firstPhase?.id}>
          <FlowPill mark={<FlowMark icon={ZapIcon} tone="info" />}>
            {starts}
          </FlowPill>
        </li>
        {tasks.map((task, index) => {
          const phase = phaseOf.get(task.id);
          const afterFork = (tasks[index - 1]?.scopes.length ?? 0) > 0;
          if (task.kind === "forEach") {
            const inner = task.scopes[0]?.tasks ?? [];
            return (
              <li
                data-node={`group:${task.id}`}
                data-phase={phase}
                key={task.id}
                {...stylex.props(
                  styles.group,
                  afterFork && tasks[index - 1]?.kind !== "forEach"
                    ? styles.afterStack
                    : null
                )}
              >
                {card(task)}
                {inner.map((each) => (
                  <span key={each.id}>{card(each)}</span>
                ))}
              </li>
            );
          }
          const forks = task.scopes.length > 0;
          return [
            <li
              data-phase={phase}
              key={task.id}
              {...stylex.props(
                afterFork && tasks[index - 1]?.kind !== "forEach"
                  ? styles.afterStack
                  : null
              )}
            >
              {card(task)}
            </li>,
            forks ? (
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
                      <span key={each.id}>{card(each)}</span>
                    ))}
                  </div>
                ))}
              </li>
            ) : null,
          ];
        })}
        <li
          data-node="end"
          {...stylex.props(
            (tasks.at(-1)?.scopes.length ?? 0) > 0 &&
              tasks.at(-1)?.kind !== "forEach"
              ? styles.afterStack
              : null
          )}
        >
          <FlowPill mark={<FlowMark icon={CheckIcon} tone="success" />}>
            {t({ message: "Done", context: "where a workflow ends" })}
          </FlowPill>
        </li>
      </ol>
      {lines.map((line) =>
        line.label === undefined ? null : (
          <span
            key={`${line.key}:label`}
            {...stylex.props(
              line.label.start ? styles.onLineStart : styles.onLine,
              place.at(line.label.at.x, line.label.at.y)
            )}
          >
            <FlowLabel>{line.label.text}</FlowLabel>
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
