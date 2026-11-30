import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Icon, PlusIcon, ZapIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";

import type { FlowPhase } from "./flow-phases.tsx";
import type { FlowInsertAt } from "./flow-spine.tsx";
import { StepItem } from "./step-item.tsx";
import { addOrder, kindOf, stepKinds } from "./step-kinds.ts";
import type { StepKindName } from "./step-kinds.ts";

// A workflow laid out so it reads in one look (Ruben, 30 November: "build
// horizontally, but also some steps vertically ... we have to scroll a
// lot, which is not ideal"). Its phases stand side by side, each as tall
// as the tallest; inside a phase its steps read left to right and wrap
// into the next row, as lines of text do. Every step is the one step card
// (step-item.tsx). The lines are drawn from where the cards really are:
// each card to the next, straight along a row, turning down and back at a
// row's end, across into the next phase; a + halfway adds a step there.

/** Cards to a row inside a phase. */
const COLUMNS = 2;
/** How far a line runs out of a card before it turns, and its corners' radius. */
const OUT = 24;
const CORNER = 10;

const place = stylex.create({
  at: (x: number, y: number) => ({ left: x, top: y }),
});

const styles = stylex.create({
  wrap: { position: "relative", width: "max-content" },
  phases: { display: "flex", alignItems: "stretch", gap: space["16"] },
  phase: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    padding: space["8"],
    backgroundColor: `color-mix(in oklab, ${colors.foreground} 3%, transparent)`,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
  },
  head: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  name: { fontWeight: font.weightMedium, color: colors.foreground },
  grid: {
    display: "grid",
    gridTemplateColumns: `repeat(${String(COLUMNS)}, max-content)`,
    columnGap: space["16"],
    rowGap: space["12"],
    alignItems: "center",
  },
  // The lines, over the whole drawing, beneath the cards' presses.
  lines: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  },
  line: { fill: "none", stroke: colors.borderStrongColor, strokeWidth: 1.25 },
  add: { position: "absolute", transform: "translate(-50%, -50%)" },
});

/** A point of a line, in the drawing's own pixels. */
interface Point {
  x: number;
  y: number;
}

/** A line between two cards: its path, and where its + stands. */
interface Joint {
  d: string;
  at: Point;
}

/** A card's box in the drawing's own pixels, whatever the canvas's zoom. */
interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  mid: number;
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
      // Stop short of the corner, curve round it, go on.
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

/** The line from card `a` to card `b`, and the middle of it for its +. */
const jointOf = (a: Box, b: Box): Joint => {
  // On to the right: along, stepping once halfway if the two differ in height.
  if (b.left >= a.right) {
    const x = (a.right + b.left) / 2;
    const points =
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
    return { d: rounded(points), at: { x, y: (a.mid + b.mid) / 2 } };
  }
  // Into the next row: out, down between the rows, back, down, in.
  const y = (a.bottom + b.top) / 2;
  const points = [
    { x: a.right, y: a.mid },
    { x: a.right + OUT, y: a.mid },
    { x: a.right + OUT, y },
    { x: b.left - OUT, y },
    { x: b.left - OUT, y: b.mid },
    { x: b.left, y: b.mid },
  ];
  return { d: rounded(points), at: { x: (a.right + b.left) / 2, y } };
};

/** Each card's box, in the drawing's own pixels. */
const boxesIn = (drawing: HTMLElement): Box[] => {
  const frame = drawing.getBoundingClientRect();
  // The canvas zooms the drawing: its own pixels are the box's over that.
  const scale =
    drawing.offsetWidth === 0 ? 1 : frame.width / drawing.offsetWidth;
  return [...drawing.querySelectorAll("[data-flow-card]")].map((card) => {
    const box = card.getBoundingClientRect();
    const top = (box.top - frame.top) / scale;
    const bottom = (box.bottom - frame.top) / scale;
    return {
      left: (box.left - frame.left) / scale,
      right: (box.right - frame.left) / scale,
      top,
      bottom,
      mid: (top + bottom) / 2,
    };
  });
};

/** Every card's line to the next, measured from the drawing as it stands. */
const useJoints = (drawing: HTMLElement | null): Joint[] => {
  const [joints, setJoints] = useState<Joint[]>([]);
  useLayoutEffect(() => {
    if (drawing === null) {
      return () => {
        // Nothing drawn yet.
      };
    }
    const measure = (): void => {
      const boxes = boxesIn(drawing);
      setJoints(
        boxes.slice(1).flatMap((box, index) => {
          const before = boxes[index];
          return before === undefined ? [] : [jointOf(before, box)];
        })
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(drawing);
    return () => {
      observer.disconnect();
    };
  }, [drawing]);
  return joints;
};

/** The + on a line: a short menu of every kind of step. */
const AddOn = ({
  at,
  where,
  onAdd,
}: {
  at: Point;
  where: FlowInsertAt;
  onAdd: (kind: StepKindName, at: FlowInsertAt) => void;
}) => {
  const { t, i18n } = useLingui();
  return (
    <span {...stylex.props(styles.add, place.at(at.x, at.y))}>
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

/** What a step's line under its title says: which step, its kind, and what it holds. */
const useLineOf = () => {
  const { t, i18n } = useLingui();
  return (task: DiagramTask, step: number): string => {
    const word = i18n._(kindOf(task).word);
    const ways = task.scopes.length;
    const inner = task.scopes.reduce(
      (sum, scope) => sum + scope.tasks.length,
      0
    );
    if (task.kind === "forEach") {
      return t`Step ${step} · ${word} · ${plural(inner, { one: "# step", other: "# steps" })}`;
    }
    if (ways > 0) {
      return t`Step ${step} · ${word} · ${plural(ways, { one: "# way", other: "# ways" })}`;
    }
    return t`Step ${step} · ${word}`;
  };
};

/** The workflow in one look: its phases side by side, each wrapping its steps into rows. */
export const FlowWrap = ({
  tasks,
  phases,
  starts,
  onAdd,
}: {
  tasks: readonly DiagramTask[];
  phases: readonly FlowPhase[];
  starts: ReactNode;
  onAdd?: (kind: StepKindName, at: FlowInsertAt) => void;
}) => {
  const { t } = useLingui();
  const lineOf = useLineOf();
  const [drawing, setDrawing] = useState<HTMLDivElement | null>(null);
  const joints = useJoints(drawing);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  // Steps are numbered as they are read: phase by phase, row by row.
  const numbers = new Map(
    phases.flatMap(({ steps }) => steps).map((id, at) => [id, at + 1])
  );
  const more = t`More for this step`;
  return (
    <div ref={setDrawing} {...stylex.props(styles.wrap)}>
      <svg aria-hidden="true" {...stylex.props(styles.lines)}>
        {joints.map((joint) => (
          <path d={joint.d} key={joint.d} {...stylex.props(styles.line)} />
        ))}
      </svg>
      <div {...stylex.props(styles.phases)}>
        {phases.map((phase, at) => {
          const count = phase.steps.length;
          return (
            <section
              aria-label={phase.title}
              key={phase.id}
              {...stylex.props(styles.phase)}
            >
              <span {...stylex.props(styles.head)}>
                <span>{at + 1}</span>
                <span {...stylex.props(styles.name)}>{phase.title}</span>
                <span>{t`${plural(count, { one: "# step", other: "# steps" })}`}</span>
              </span>
              <div {...stylex.props(styles.grid)}>
                {at === 0 ? (
                  <StepItem
                    icon={ZapIcon}
                    line={t({
                      message: "Starts",
                      context: "where a workflow starts",
                    })}
                    title={starts}
                  />
                ) : null}
                {phase.steps.map((id) => {
                  const found = byId.get(id);
                  if (found === undefined) {
                    return null;
                  }
                  const task = found;
                  return (
                    <StepItem
                      icon={kindOf(task).icon}
                      key={id}
                      line={lineOf(task, numbers.get(id) ?? 0)}
                      more={more}
                      title={task.label ?? task.detail ?? task.id}
                    />
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      {onAdd === undefined
        ? null
        : joints.map((joint, index) => (
            <AddOn
              at={joint.at}
              key={joint.d}
              onAdd={onAdd}
              where={{ list: "/steps", index }}
            />
          ))}
    </div>
  );
};
