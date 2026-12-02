import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Heading } from "@grasp-os/ui/components/heading";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { CheckIcon, Icon, ZapIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { DragEvent, PointerEvent, ReactNode } from "react";

import { formatList } from "../../format.ts";
import { markOf } from "./app-marks.ts";
import { EndPill, FlowCard, StartCard } from "./flow-card.tsx";
import type { FlowCardProps } from "./flow-card.tsx";
import { collisionsOf, placeMarks } from "./flow-check.ts";
import type { Box, Collision, Mark, MarkedLine } from "./flow-check.ts";
import {
  nearestLine,
  pointIn,
  STEP_DRAG,
  useConnect,
} from "./flow-connect.tsx";
import { AddOn, boxesIn, curved, rounded } from "./flow-graph.tsx";
import type { EdgeSpec, GraphInsertAt } from "./flow-graph.tsx";
import {
  EDGE_ROOM,
  LANE_HEAD,
  loopRoute,
  place,
  route,
  scoreOf,
  sidesOf,
} from "./flow-layouts.ts";
import type {
  LabPhase,
  CardSize,
  LayoutName,
  Placement,
  Point,
  RouteBox,
  Score,
} from "./flow-layouts.ts";
import type { StepContent } from "./sample-content.ts";
import { wordsOf } from "./sample-lab.ts";
import type { Words, StepDetail } from "./sample-lab.ts";
import type { SampleRun, StepRunState } from "./sample-runs.ts";
import { isKindName, kindOf } from "./step-kinds.ts";
import type { StepKindName } from "./step-kinds.ts";
import { useStepRunWord } from "./step-panel.tsx";

// The layout lab's drawing (concept/workflow-canvas only): concept E's
// cards placed by one of the layouts in flow-layouts.ts. Each card
// stands centred in its slot; once drawn the cards are measured and
// every line is routed between them as they really are, out of and into
// the sides the layout reads them by.
//
// A line belongs to both cards: it leaves one by a small port on the
// card's edge and enters the next by another, so no arrowhead is needed
// to read the order: the layout reads it (left to right, or down), and
// a line that turns back (a wrap, a column's end, a repeat's way back)
// carries one small arrowhead where it arrives. The line is glass: a
// soft wide glow, a translucent body and a thin bright core, in the
// accent's tokens, as thick on screen at 10% as at 200%.
//
// Light runs along it once, within the 300ms every answer of the
// interface keeps to: along every line as the canvas opens, and along
// the lines into and out of a step when it is opened. It never repeats
// on its own: a beam that ran all the time would be the one motion
// Damsko forbids. The exception to put to Ruben: a live run's light
// moving through its steps for as long as it runs, the one thing worth
// motion that lasts. Under reduced motion nothing moves; the glow stays.
//
// Labels and +'s stand in the free middle of their own line's stretch
// (flow-check.ts), and the lab counts any collision it finds.

/** The room kept round the drawing, in its own pixels; over it, room for a lane's name too. */
const EDGE = EDGE_ROOM;
const TOP = EDGE + LANE_HEAD;

const at2 = stylex.create({
  at: (x: number, y: number) => ({ left: x, top: y }),
  // A card's width, as its layout chose it for the room (flow-layouts.ts `cardFor`).
  wide: (width: number, height: number) => ({ width, height }),
  box: (x: number, y: number, width: number, height: number) => ({
    left: x,
    top: y,
    width,
    height,
  }),
});

// The dash starts just before the line (offset 0.15) and ends just past
// it (-1), so at rest, before and after, nothing of it shows.
const travel = stylex.keyframes({
  from: { strokeDashoffset: 0.15 },
  to: { strokeDashoffset: -1 },
});

// The lines' widths. Damsko has two line tokens, hairline (1px) and lineStrong (1.5px); the
// glass's layers and the lab's other looks sit between and above them, so the ones no token holds
// are named here.
const GLASS_GLOW = space["2"];
const GLASS_BODY = "3.5px";
const FINE = "1.25px";
const LIGHT = "3px";
const DOTTED = "1.75px";
const DROP = "2.5px";

const styles = stylex.create({
  wrap: { position: "relative" },
  slot: {
    position: "absolute",
    zIndex: 1,
    display: "flex",
    alignItems: "flex-start",
  },
  card: { display: "flex", width: "100%" },
  // A rich card's fact line: the app's mark or a warning, then the fact.
  fact: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    minWidth: 0,
  },
  // A repeat's bracket, in the lines' accent: it belongs to its way back.
  // A repeat's bracket: the same faint band as a phase's lane, its way
  // back drawn by its own line; no fill or edge of its own to shout.
  group: {
    position: "absolute",
    boxSizing: "border-box",
    backgroundColor: `color-mix(in oklab, ${colors.card} 55%, transparent)`,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
  },
  name: { position: "absolute", zIndex: 1 },
  // A phase's lane behind its steps, its name at the top of its first.
  lane: {
    position: "absolute",
    boxSizing: "border-box",
    paddingBlockStart: space["3"],
    paddingInline: space["5"],
    backgroundColor: colors.card,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    boxShadow: `0 0 0 ${size.hairline} ${colors.border}`,
  },
  // Lighter lanes, to compare (`?lane=`): a faint band of the card's
  // ground with no edge, or only a hairline over the phase with its name.
  laneTint: {
    backgroundColor: `color-mix(in oklab, ${colors.card} 55%, transparent)`,
    boxShadow: "none",
  },
  laneRule: {
    backgroundColor: "transparent",
    boxShadow: "none",
    borderRadius: 0,
    paddingInline: 0,
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  nameMiddle: { transform: "translateY(-50%)" },
  // A step a run failed at or waits on, ringed in its status's colour
  // round the card's own corner (as Damsko's Attachment rings a failed
  // file with destructiveBorder): seen at a glance, the card's height
  // kept. Done stays quiet.
  ring: { borderRadius: radius.xl, cornerShape: radius.shape },
  // A repeat's name, at its band's top, in from its edge as a lane's name is.
  loopName: {
    position: "absolute",
    insetBlockStart: space["1"],
    insetInlineStart: space["5"],
  },
  ringFailed: {
    boxShadow: `0 0 0 ${size.ringWidth} ${colors.destructiveBorder}`,
  },
  ringWaiting: {
    boxShadow: `0 0 0 ${size.ringWidth} color-mix(in oklab, ${colors.warning} 60%, transparent)`,
  },
  // A step's state in a run, as a small mark on its tile's corner, so
  // the card keeps its height.
  tile: { position: "relative", display: "flex" },
  stateMark: {
    position: "absolute",
    insetBlockEnd: `calc(-1 * ${space["1"]})`,
    insetInlineEnd: `calc(-1 * ${space["1"]})`,
    display: "flex",
  },
  // A run looked at: a step it did not reach, or a branch it did not take, and their lines, quiet.
  quiet: { opacity: size.opacityDisabled },
  quietLine: { opacity: `calc(${size.opacityDisabled} / 2)` },
  lines: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  },
  // The glass: glow, body, core. Each keeps its width on screen at any zoom.
  glow: {
    fill: "none",
    stroke: colors.mint,
    strokeOpacity: 0.14,
    strokeWidth: GLASS_GLOW,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    vectorEffect: "non-scaling-stroke",
  },
  body: {
    fill: "none",
    stroke: colors.mintDeep,
    strokeOpacity: 0.28,
    strokeWidth: GLASS_BODY,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    vectorEffect: "non-scaling-stroke",
  },
  core: {
    fill: "none",
    stroke: colors.pine,
    strokeWidth: FINE,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    vectorEffect: "non-scaling-stroke",
  },
  // The light: a short bright stretch that runs the line once.
  light: {
    fill: "none",
    stroke: colors.mint,
    strokeWidth: LIGHT,
    strokeLinecap: "round",
    strokeDasharray: "0.15 1.3",
    strokeDashoffset: -1,
    vectorEffect: "non-scaling-stroke",
    animationName: { default: travel, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.easeInOut,
    animationFillMode: "both",
  },
  // A port: the socket on a card's edge a line leaves or enters by.
  port: {
    fill: colors.card,
    stroke: colors.pine,
    strokeWidth: size.lineStrong,
    vectorEffect: "non-scaling-stroke",
  },
  // The quiet lines (`?ln=`): one thin line in the edge's colour, its
  // sockets open circles on the cards' edges; dotted; or a little firmer
  // with wide round corners. The glass is the run's look, kept to compare.
  thin: {
    fill: "none",
    stroke: colors.mutedForeground,
    strokeOpacity: 0.4,
    strokeWidth: FINE,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    vectorEffect: "non-scaling-stroke",
  },
  firm: {
    strokeWidth: size.ringWidth,
    stroke: colors.mutedForeground,
    strokeOpacity: 0.45,
  },
  dotted: {
    stroke: colors.mutedForeground,
    strokeOpacity: 0.7,
    strokeWidth: DOTTED,
    strokeDasharray: "0 6",
  },
  socket: {
    fill: colors.card,
    stroke: colors.mutedForeground,
    strokeOpacity: 0.55,
    strokeWidth: FINE,
    vectorEffect: "non-scaling-stroke",
  },
  socketDot: {
    fill: colors.mutedForeground,
    fillOpacity: 0.55,
    stroke: "none",
  },
  // A step a run has just reached: its socket glows where the line arrives.
  arrived: {
    fill: colors.mint,
    fillOpacity: 0.35,
    stroke: colors.mintDeep,
    strokeWidth: size.lineStrong,
    vectorEffect: "non-scaling-stroke",
  },
  // A + on a line shows only where it is pointed at or focused, or open;
  // at an open end it stays.
  addZone: {
    position: "absolute",
    zIndex: 2,
    width: space["12"],
    height: space["12"],
    transform: "translate(-50%, -50%)",
    opacity: {
      default: 0,
      ":hover": 1,
      ":focus-within": 1,
      ":has([aria-expanded=true])": 1,
    },
    transitionProperty: "opacity",
    transitionDuration: duration.hover,
  },
  addShown: { opacity: 1 },
  // The line a dragged step would go on: the accent, firmer.
  dropOn: { stroke: colors.ring, strokeOpacity: 1, strokeWidth: DROP },
  end: { fill: colors.pine },
  mark: {
    position: "absolute",
    zIndex: 2,
    transform: "translate(-50%, -50%)",
  },
});

/** A line as drawn: its stretches, the edge it draws, and whether it turns back. */
interface LabLine extends MarkedLine {
  from: string;
  to: string;
  where?: GraphInsertAt;
  back: boolean;
  /** From one phase's column into the next's: it keeps to the gap between them. */
  hop: boolean;
}

/** The way each card is read, a repeat's bracket by its first step. */
const flowOf = (placement: Placement, key: string) =>
  placement.slots.get(key.replace(/^group:/u, ""))?.flow ?? "right";

/** Every line routed between the boxes `boxOf` gives, as the placement reads them. */
export const linesOf = (
  placement: Placement,
  edges: readonly EdgeSpec[],
  boxOf: (key: string) => RouteBox | undefined
): LabLine[] =>
  edges.flatMap((edge, at): LabLine[] => {
    const a = boxOf(edge.from);
    const b = boxOf(edge.to);
    if (a === undefined || b === undefined) {
      return [];
    }
    const key = `${edge.from}>${edge.to}#${String(at)}`;
    const base = {
      key,
      from: edge.from,
      to: edge.to,
      label: edge.label,
      where: edge.add,
      add: edge.add !== undefined,
    };
    if (edge.kind === "loop") {
      const group = placement.groups.get(`group:${edge.to}`);
      return [
        {
          ...base,
          points: group === undefined ? [] : loopRoute(a, b, group, group.body),
          back: true,
          hop: false,
        },
      ];
    }
    const branches =
      edge.kind === "fork" ? placement.branchOut.get(edge.from) : undefined;
    const hint = placement.hints.get(`${edge.from}>${edge.to}`);
    const sides = sidesOf(
      flowOf(placement, edge.from),
      flowOf(placement, edge.to),
      branches
    );
    // Into the next phase's column by the cards' sides (flow-layouts.ts `hop`).
    const { out, into } =
      hint?.hop === undefined
        ? sides
        : {
            out: hint.hop === "side" ? ("right" as const) : sides.out,
            into: "left" as const,
          };
    // Ways that meet (branches ending, or ending a phase) go on as one:
    // the one + on their way is the last's, on the way they share.
    const meets = (each: EdgeSpec): boolean =>
      each.kind === "merge" ||
      placement.hints.get(`${each.from}>${each.to}`)?.hop === "foot";
    const firstOfFoot =
      !meets(edge) ||
      edges.findLastIndex((each) => each.to === edge.to && meets(each)) === at;
    return [
      {
        ...base,
        add: base.add && firstOfFoot,
        hop: hint?.hop !== undefined,
        points: route(a, b, out, into, hint),
        // Every line but a repeat's way back reads on, down or into the next phase.
        back: false,
      },
    ];
  });

/** A slot's box, for scoring before anything is drawn. */
const slotBox = (placement: Placement, key: string): RouteBox | undefined => {
  const group = placement.groups.get(key);
  if (group !== undefined) {
    return {
      left: group.left,
      top: group.top,
      right: group.left + group.width,
      bottom: group.top + group.height,
    };
  }
  const slot = placement.slots.get(key);
  return slot === undefined
    ? undefined
    : {
        left: slot.x,
        top: slot.y,
        right: slot.x + placement.slotW,
        bottom: slot.y + slot.size,
      };
};

/** The cards' boxes, by key: what nothing may cross. */
const cardBoxes = (
  keys: Iterable<string>,
  boxOf: (key: string) => RouteBox | undefined
): Map<string, Box> =>
  new Map(
    [...keys].flatMap((key) => {
      const box = boxOf(key);
      return box === undefined ? [] : [[key, box] as const];
    })
  );

/** The lines, their marks and what collides, between the boxes `boxOf` gives. */
export const drawnWith = (
  placement: Placement,
  edges: readonly EdgeSpec[],
  boxOf: (key: string) => RouteBox | undefined
): { lines: LabLine[]; marks: Mark[]; collisions: Collision[] } => {
  const lines = linesOf(placement, edges, boxOf);
  const cards = cardBoxes(placement.slots.keys(), boxOf);
  const marks = placeMarks(lines, [...cards.values()]);
  return { lines, marks, collisions: collisionsOf(cards, lines, marks) };
};

/** The workflow placed for the room, with its score. */
export interface Chosen {
  placement: Placement;
  score: Score;
}

/** Places the workflow for the room (Phases to the right), with its score. */
export const chooseLayout = (
  tasks: readonly DiagramTask[],
  phases: readonly LabPhase[],
  edges: readonly EdgeSpec[],
  layout: LayoutName,
  cards: CardSize,
  /** Each card's height as drawn: a card is as tall as what it holds. */
  lengths: ReadonlyMap<string, number>
): Chosen => {
  const placement = place(tasks, phases, layout, cards, lengths);
  const { lines, collisions } = drawnWith(placement, edges, (key) =>
    slotBox(placement, key)
  );
  return {
    placement,
    score: scoreOf(
      placement,
      lines.map((line) => line.points),
      collisions.length
    ),
  };
};

/** The lines, their marks and the collisions, measured from the cards as drawn. */
const useDrawn = (
  drawing: HTMLElement | null,
  placement: Placement,
  edges: readonly EdgeSpec[],
  onCheck: (collisions: readonly Collision[]) => void,
  onLengths: (lengths: ReadonlyMap<string, number>) => void
) => {
  const shape = JSON.stringify([
    edges,
    [...placement.slots],
    [...placement.groups],
    [...placement.hints],
  ]);
  const [held, setHeld] = useState({ shape, placement, edges });
  if (held.shape !== shape) {
    setHeld({ shape, placement, edges });
  }
  // Told as an event: the drawing is measured when it changes, not each time the page draws.
  const reportLengths = useEffectEvent(onLengths);
  const [drawn, setDrawn] = useState<{ lines: LabLine[]; marks: Mark[] }>({
    lines: [],
    marks: [],
  });
  useLayoutEffect(() => {
    if (drawing === null) {
      return () => {
        // Nothing drawn yet.
      };
    }
    const measure = (): void => {
      const boxes = boxesIn(drawing, "data-node");
      // The placement's own pixels are the drawing's less its edge room.
      const boxOf = (key: string): RouteBox | undefined => {
        const box = boxes.get(key)?.[0];
        return box === undefined
          ? undefined
          : {
              left: box.left - EDGE,
              right: box.right - EDGE,
              top: box.top - TOP,
              bottom: box.bottom - TOP,
            };
      };
      const next = drawnWith(held.placement, held.edges, boxOf);
      setDrawn({ lines: next.lines, marks: next.marks });
      onCheck(next.collisions);
      // Each card's height as drawn, for the layout to place it by.
      reportLengths(
        new Map(
          [...held.placement.slots.keys()].flatMap((key) => {
            const box = boxes.get(key)?.[0];
            return box === undefined
              ? []
              : [[key, Math.ceil(box.bottom - box.top)] as const];
          })
        )
      );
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
  }, [drawing, held, onCheck]);
  return drawn;
};

/** Every step, its branches' steps too, by id. */
const byId = (tasks: readonly DiagramTask[]): Map<string, DiagramTask> =>
  new Map(
    tasks.flatMap((task) => [
      [task.id, task] as const,
      ...byId(task.scopes.flatMap((scope) => scope.tasks)),
    ])
  );

/** The one fact a card says after its kind: the app, who decides, how long, over what, how many ways. */
export const useCardLine = () => {
  const { t, i18n } = useLingui();
  return (task: DiagramTask, detail: StepDetail | undefined): string => {
    const word = i18n._(kindOf(task).word);
    if (detail?.app !== undefined) {
      return t`${word} in ${detail.app.name}`;
    }
    if (detail?.uses !== undefined && detail.uses.length > 0) {
      const apps = formatList(detail.uses);
      return t`${word}, can use ${apps}`;
    }
    if (detail?.who !== undefined) {
      const who = wordsOf(detail.who);
      return t`${word} by ${who}`;
    }
    if (detail?.waits !== undefined) {
      const waits = wordsOf(detail.waits);
      return t`${word}, up to ${waits}`;
    }
    if (detail?.over !== undefined) {
      const over = wordsOf(detail.over);
      return t`${word} for ${over}`;
    }
    if (task.scopes.length > 1) {
      return t`${word}, ${task.scopes.length} ways`;
    }
    return word;
  };
};

/** A repeat's quiet name in its band ("Voor elke bijlage"), so the bracket reads as one. */
const LoopName = ({ over }: { over: Words | undefined }) => {
  const { t } = useLingui();
  if (over === undefined) {
    return null;
  }
  const what = wordsOf(over);
  return (
    <span {...stylex.props(styles.loopName)}>
      <Text color="muted" size="sm">
        {t`For ${what}`}
      </Text>
    </span>
  );
};

/** A card's ring in a run: its status's colour for a step it failed at or waits on; none else. */
const ringOf = (state: StepRunState | undefined) => {
  if (state === "failed") {
    return styles.ringFailed;
  }
  return state === "waiting" ? styles.ringWaiting : null;
};

/** A step's tile, with its state in a run as a dot on its corner. */
const StateTile = ({
  icon,
  tinted,
  ran,
}: {
  icon: IconData;
  tinted: boolean;
  ran: { word: string; variant: BadgeVariant } | undefined;
}) => (
  <span {...stylex.props(styles.tile)}>
    <IconTile icon={icon} size="sm" variant={tinted ? "tinted" : "default"} />
    {ran === undefined ? null : (
      <span title={ran.word} {...stylex.props(styles.stateMark)}>
        <Badge dot variant={ran.variant} />
      </span>
    )}
  </span>
);

/** A card's fact line: what it does, or in a run a repeat's kind and how far it came ("Herhalen, 3 van 3"). */
const FactWords = ({
  task,
  detail,
  items,
  lineOf,
}: {
  task: DiagramTask;
  detail: StepDetail | undefined;
  items: string | undefined;
  lineOf: (task: DiagramTask, detail: StepDetail | undefined) => string;
}) => {
  const { t, i18n } = useLingui();
  const word = i18n._(kindOf(task).word);
  return (
    <ItemDescription>
      {items === undefined ? lineOf(task, detail) : t`${word}, ${items}`}
    </ItemDescription>
  );
};

/**
 * The second card: what a reader needs at a glance. The kind as its tile
 * (tinted for a step that branches or repeats, so the shape of the
 * workflow shows), the title in plain words, then the one fact that says
 * how it acts: the app it works in (its mark at the end), who approves,
 * how long it waits, what it repeats over, how many ways it goes. A step
 * whose app has no account says so in a warning. Settings, instructions
 * and the last run stay in the panel.
 */
const RichCard = ({
  task,
  detail,
  selected,
  onSelect,
  far,
  ran,
}: {
  /** How it went in the run looked at: a mark on its tile, and for a repeat how far it came. */
  ran?: {
    word: string;
    variant: BadgeVariant;
    items?: string;
    state: StepRunState;
  } | null;
  task: DiagramTask;
  detail: StepDetail | undefined;
  selected: boolean;
  onSelect: (task: DiagramTask) => void;
  /** How far the canvas is zoomed out: 0 near, 1 under 60%, 2 under 30%. */
  far: number;
}) => {
  const { t } = useLingui();
  const lineOf = useCardLine();
  const kind = kindOf(task);
  // Tinted: a step that branches or repeats, so the shape shows, and an agent, which thinks for itself.
  const shapes =
    task.kind === "if" || task.kind === "forEach" || task.kind === "agent";
  // The app's own mark leads the fact line; a missing account follows it.
  const missing =
    detail?.missing === true ? (
      // Quiet: a dot in the warning's colour beside the words, not a filled pill.
      <Badge dot size="sm" variant="warning">
        {t`Not connected`}
      </Badge>
    ) : null;
  let lead: ReactNode = null;
  if (detail?.app !== undefined) {
    lead = (
      <BrandIcon
        decorative
        logo={markOf(detail.app.name)}
        name={detail.app.name}
        size="xs"
        tile={false}
      />
    );
  }
  return (
    <span
      data-node={task.id}
      {...stylex.props(styles.card, styles.ring, ringOf(ran?.state))}
    >
      <Item
        active={selected}
        onClick={() => {
          onSelect(task);
        }}
        size="sm"
        variant="outline"
      >
        <ItemMedia align="center">
          <StateTile icon={kind.icon} ran={ran ?? undefined} tinted={shapes} />
        </ItemMedia>
        <ItemContent>
          {/* Zoomed out, the card says less in larger words (semantic
              zoom): the fact line goes under 60%, and under 30% the
              title stands in the serif, as a map names its places. */}
          {far === 2 ? (
            <Heading level={3} size="sm">
              {task.label ?? task.id}
            </Heading>
          ) : null}
          {far === 1 ? (
            <Text size="lg" weight="medium">
              {task.label ?? task.id}
            </Text>
          ) : null}
          {/* A step that cannot run says so at every zoom. */}
          {far > 0 ? missing : null}
          {far === 0 ? <ItemTitle>{task.label ?? task.id}</ItemTitle> : null}
          {far === 0 ? (
            <span {...stylex.props(styles.fact)}>
              {lead}
              <FactWords
                detail={detail}
                items={ran?.items}
                lineOf={lineOf}
                task={task}
              />
              {missing}
            </span>
          ) : null}
        </ItemContent>
      </Item>
    </span>
  );
};

/** Where it starts or ends, saying less in larger words when far out, as the steps do. */
const LabEndCard = ({
  node,
  icon,
  title,
  kind,
  far,
}: {
  node: string;
  icon: IconData;
  title: ReactNode;
  kind: string;
  far: number;
}) => {
  let words: ReactNode = (
    <>
      <ItemTitle>{title}</ItemTitle>
      <ItemDescription>{kind}</ItemDescription>
    </>
  );
  if (far === 2) {
    words = (
      <Heading level={3} size="sm">
        {title}
      </Heading>
    );
  } else if (far === 1) {
    words = (
      <Text size="lg" weight="medium">
        {title}
      </Text>
    );
  }
  // As wide as its slot, which the layout chose (flow-graph.tsx's EndCard keeps 16rem).
  return (
    <span data-node={node} {...stylex.props(styles.card)}>
      <Item size="sm" variant="outline">
        <ItemMedia variant="icon">
          <Icon icon={icon} />
        </ItemMedia>
        <ItemContent>{words}</ItemContent>
      </Item>
    </span>
  );
};

/** How far out the canvas is zoomed, for semantic zoom: 0 near, 1 under 60%, 2 under 30%. */
const farOf = (scale: number): number => {
  if (scale < 0.3) {
    return 2;
  }
  return scale < 0.6 ? 1 : 0;
};

/** A phase's name on its lane: larger when the canvas is far out, so the shape still reads. */
const LaneName = ({
  number,
  title,
  far,
}: {
  number: number;
  title: string;
  far: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Heading level={3} size={far ? "lg" : "2xs"}>
      {t`${number}. ${title}`}
    </Heading>
  );
};

/** Its first and last point: where a line meets its cards. */
const portsOf = (line: LabLine): Point[] => {
  const [first] = line.points;
  const last = line.points.at(-1);
  // A repeat's bracket is not a card: its line has no socket there.
  return [
    line.from.startsWith("group:") ? undefined : first,
    line.to.startsWith("group:") ? undefined : last,
  ].filter((point): point is Point => point !== undefined);
};

export type LaneLook = "box" | "tint" | "rule";

/**
 * How the lines between cards look, to compare (`?ln=`): a thin curve with
 * open sockets (the default), a hairline with small corners, firmer round
 * elbows, a dotted line, or the glass.
 */
export type LineStyle = "curve" | "hair" | "elbow" | "dots" | "glass";

/** A line's path in a style. */
const pathIn = (
  style: LineStyle,
  points: readonly Point[],
  plain: boolean
): string => {
  if (style === "curve") {
    return curved(points, plain);
  }
  if (style === "hair") {
    return rounded(points, 6);
  }
  return rounded(points, style === "elbow" ? 20 : 12);
};

/** The placement with each card moved as far as it was dragged; its lines follow, measured. */
const withMoves = (
  placement: Placement,
  moved: Readonly<Record<string, { dx: number; dy: number }>>
): Placement => ({
  ...placement,
  slots: new Map(
    [...placement.slots].map(([key, slot]) => {
      const by = moved[key];
      return [
        key,
        by === undefined
          ? slot
          : { ...slot, x: slot.x + by.dx, y: slot.y + by.dy },
      ];
    })
  ),
});

/** How far a press moves before it is a drag rather than a press on the card. */
const SLOP = 4;

/** Takes the click that ends a drag, so it opens nothing. */
const swallow = (click: MouseEvent): void => {
  click.stopPropagation();
  click.preventDefault();
};

/**
 * Dragging a card: a press that moves past a few pixels moves the card by
 * as much, in the drawing's own pixels at any zoom, and the click it ends
 * on opens nothing; a press that does not move is a press on the card.
 */
const useCardDrag = (
  scale: number,
  onMove: (key: string, dx: number, dy: number) => void
) => {
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  return {
    handlers: (key: string) => ({
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (event.button === 0) {
          press.current = { x: event.clientX, y: event.clientY, moved: false };
        }
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        const at = press.current;
        if (at === null) {
          return;
        }
        const dx = event.clientX - at.x;
        const dy = event.clientY - at.y;
        if (!at.moved && Math.hypot(dx, dy) < SLOP) {
          return;
        }
        if (!at.moved) {
          at.moved = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        at.x = event.clientX;
        at.y = event.clientY;
        onMove(key, dx / scale, dy / scale);
      },
      onPointerUp: () => {
        const moved = press.current?.moved ?? false;
        press.current = null;
        if (moved) {
          window.addEventListener("click", swallow, {
            capture: true,
            once: true,
          });
          setTimeout(() => {
            window.removeEventListener("click", swallow, { capture: true });
          }, 0);
        }
      },
    }),
  };
};

/** The workflow placed by a layout of the lab. */
export const FlowLab = ({
  placement: laid,
  edges,
  tasks,
  phases,
  details,
  factsOf,
  moved,
  onMove,
  starts,
  startsIn,
  selected,
  onSelect,
  onAdd,
  onCheck,
  onLengths,
  overlay,
  onConnect,
  scale,
  laneLook = "rule",
  lineStyle = "curve",
  compact = false,
  startContent,
  run,
}: {
  /** How the lines look, to compare. */
  lineStyle?: LineStyle;
  /** Only each card's head: for a long workflow. */
  compact?: boolean;
  /** What started its last run, for the start's card. */
  startContent?: StepContent | undefined;
  /** A run looked at: each step's state on its card, the way it took lit, the rest quiet. */
  run?: SampleRun | undefined;
  /** How a phase's lane looks: a box, a faint band, or a hairline with its name. */
  laneLook?: LaneLook;
  /** The canvas's zoom, for what the cards say at it. */
  scale: number;
  placement: Placement;
  edges: readonly EdgeSpec[];
  tasks: readonly DiagramTask[];
  phases: readonly LabPhase[];
  details: Readonly<Record<string, StepDetail>>;
  /** What a step's card says beyond its own: its settings, an agent's model, a rule, its ways, its last run. */
  factsOf: (
    task: DiagramTask
  ) => Pick<FlowCardProps, "settings" | "agent" | "rule" | "ways" | "content">;
  /** How far each card was dragged from where the layout put it. */
  moved: Readonly<Record<string, { dx: number; dy: number }>>;
  /** A card dragged by (dx, dy) more, in the drawing's own pixels. */
  onMove: (key: string, dx: number, dy: number) => void;
  starts: ReactNode;
  /** Where what starts it comes from (a mailbox, an app): the start's quiet line. */
  startsIn?: string | undefined;
  selected: string | null;
  onSelect: (task: DiagramTask) => void;
  onAdd?: (kind: StepKindName, at: GraphInsertAt) => void;
  /** What collides, each time the drawing is measured. */
  onCheck: (collisions: readonly Collision[]) => void;
  /** Each card's height as drawn, each time the drawing is measured. */
  onLengths: (lengths: ReadonlyMap<string, number>) => void;
  /** What stands over the drawing in its own pixels: the comments' pins. */
  overlay?: ReactNode;
  /** A line dragged out of `from`'s socket and let go on `to`. */
  onConnect?: (from: string, to: string) => void;
}) => {
  const { t } = useLingui();
  const [drawing, setDrawing] = useState<HTMLDivElement | null>(null);
  // Where each card stands: where the layout put it, and as far as it was dragged.
  const placement = withMoves(laid, moved);
  const rounds = (count: number): string =>
    t`${plural(count, { one: "# time round", other: "# times round" })}`;
  // In a run, a repeat's way back says how often it went round.
  const shownEdges = edges.map((edge) => {
    const total = run?.steps[edge.to]?.total;
    return edge.kind === "loop" &&
      total !== undefined &&
      edge.label !== undefined
      ? { ...edge, label: rounds(total) }
      : edge;
  });
  const drag = useCardDrag(scale, onMove);
  const { lines, marks } = useDrawn(
    drawing,
    placement,
    shownEdges,
    onCheck,
    onLengths
  );
  const steps = byId(tasks);
  const shift = (point: Point): Point => ({
    x: point.x + EDGE,
    y: point.y + TOP,
  });
  const stepWord = useStepRunWord();
  const itemsOf = (done: number, total: number) => t`${done} of ${total}`;
  // In a run: whether it reached a card, so whether a line between two was taken.
  const reached = (key: string): boolean => {
    if (run === undefined) {
      return true;
    }
    if (key === "start") {
      return true;
    }
    if (key === "end") {
      return run.state === "reached";
    }
    const step = run.steps[key.replace(/^group:/u, "")];
    return step !== undefined && step.state !== "skipped";
  };
  const taken = (line: LabLine): boolean =>
    reached(line.from) && reached(line.to);
  const lit = lines.filter(
    (line) =>
      selected !== null && (line.from === selected || line.to === selected)
  );
  /** A step's mark in the run looked at: its state, and how far a repeat came. */
  const ranOf = (key: string) => {
    const step = run?.steps[key];
    if (step === undefined) {
      return null;
    }
    const word = stepWord(step.state);
    return {
      state: step.state,
      word: word.word,
      variant: word.variant,
      ...(step.total === undefined
        ? {}
        : { items: itemsOf(step.done ?? 0, step.total) }),
    };
  };
  // Nothing is added or moved while a run is looked at.
  const connect = useConnect(
    drawing,
    run === undefined ? onConnect : undefined
  );
  // A kind of step dragged from the palette: the line it would go on.
  const [dropLine, setDropLine] = useState<string | null>(null);
  const placeable = lines.filter((line) => line.where !== undefined);
  const lineAt = (event: DragEvent<HTMLDivElement>): string | undefined => {
    if (drawing === null) {
      return undefined;
    }
    const point = pointIn(drawing, event.clientX, event.clientY);
    return nearestLine(placeable, { x: point.x - EDGE, y: point.y - TOP });
  };
  const dropping = lines.find((line) => line.key === dropLine);
  return (
    <div
      onDragLeave={(event) => {
        // Leaving the drawing, not only one of its cards for another.
        const into = event.relatedTarget;
        if (!(into instanceof Node && event.currentTarget.contains(into))) {
          setDropLine(null);
        }
      }}
      onDragOver={(event) => {
        if (
          onAdd === undefined ||
          run !== undefined ||
          !event.dataTransfer.types.includes(STEP_DRAG)
        ) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDropLine(lineAt(event) ?? null);
      }}
      onDrop={(event) => {
        const kind = event.dataTransfer.getData(STEP_DRAG);
        const line = lines.find((each) => each.key === lineAt(event));
        setDropLine(null);
        if (
          onAdd !== undefined &&
          isKindName(kind) &&
          line?.where !== undefined
        ) {
          event.preventDefault();
          onAdd(kind, line.where);
        }
      }}
      ref={setDrawing}
      {...stylex.props(
        styles.wrap,
        at2.box(0, 0, placement.width + EDGE * 2, placement.height + TOP + EDGE)
      )}
    >
      {placement.lanes.map((lane, at) => {
        const phase = phases.find(({ id }) => id === lane.phase);
        return (
          <div
            key={`${lane.phase}:${String(at)}`}
            {...stylex.props(
              styles.lane,
              laneLook === "tint" && styles.laneTint,
              laneLook === "rule" && styles.laneRule,
              at2.box(
                lane.box.left + EDGE,
                lane.box.top + TOP,
                lane.box.width,
                lane.box.height
              )
            )}
          >
            {lane.first && phase !== undefined ? (
              <LaneName
                far={scale < 0.6}
                number={phases.indexOf(phase) + 1}
                title={phase.title}
              />
            ) : null}
          </div>
        );
      })}
      {[...placement.groups].map(([key, group]) => (
        <div
          data-node={key}
          key={key}
          {...stylex.props(
            styles.group,
            at2.box(
              group.left + EDGE,
              group.top + TOP,
              group.width,
              group.height
            )
          )}
        >
          <LoopName over={details[key.replace(/^group:/u, "")]?.over} />
        </div>
      ))}
      <svg aria-hidden="true" {...stylex.props(styles.lines)}>
        <defs>
          <marker
            id="flow-lab-end"
            markerHeight="7"
            markerUnits="userSpaceOnUse"
            markerWidth="7"
            orient="auto-start-reverse"
            refX="6"
            refY="3.5"
            viewBox="0 0 7 7"
          >
            <path
              d="M 0 0.5 L 6.5 3.5 L 0 6.5 Z"
              {...stylex.props(styles.end)}
            />
          </marker>
        </defs>
        {lines.map((line) => {
          const points = line.points.map(shift);
          const d = pathIn(lineStyle, points, line.back || line.hop);
          const on = taken(line);
          return (
            <g
              // A run looked at lights the way it took once, as it is chosen.
              key={`${run?.id ?? ""}:${on ? "on" : "off"}:${line.key}`}
              {...stylex.props(!on && styles.quietLine)}
            >
              {lineStyle === "glass" ? (
                <>
                  <path d={d} {...stylex.props(styles.glow)} />
                  <path d={d} {...stylex.props(styles.body)} />
                  <path
                    d={d}
                    markerEnd={line.back ? "url(#flow-lab-end)" : undefined}
                    {...stylex.props(styles.core)}
                  />
                </>
              ) : (
                <path
                  d={d}
                  markerEnd={line.back ? "url(#flow-lab-end)" : undefined}
                  {...stylex.props(
                    styles.thin,
                    lineStyle === "elbow" && styles.firm,
                    lineStyle === "dots" && styles.dotted
                  )}
                />
              )}
              {on && run !== undefined ? (
                <path d={d} pathLength={1} {...stylex.props(styles.light)} />
              ) : null}
            </g>
          );
        })}
        {lit.map((line) => (
          <path
            d={pathIn(lineStyle, line.points.map(shift), line.back || line.hop)}
            key={`${selected ?? ""}:${line.key}`}
            pathLength={1}
            {...stylex.props(styles.light)}
          />
        ))}
        {/* The line a step dragged from the palette would go on, lit. */}
        {dropping === undefined ? null : (
          <path
            d={pathIn(
              lineStyle,
              dropping.points.map(shift),
              dropping.back || dropping.hop
            )}
            {...stylex.props(styles.thin, styles.dropOn)}
          />
        )}
        {lineStyle === "dots"
          ? null
          : lines.flatMap((line) =>
              portsOf(line).map((point, at) => {
                const p = shift(point);
                return (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    key={`${line.key}:port${String(at)}`}
                    r={lineStyle === "elbow" ? 3 : 3.5}
                    {...stylex.props(
                      lineStyle === "glass" && styles.port,
                      lineStyle === "elbow" && styles.socketDot,
                      lineStyle !== "glass" &&
                        lineStyle !== "elbow" &&
                        styles.socket
                    )}
                  />
                );
              })
            )}
        {/* Where a run has just arrived: the socket it came in by glows. */}
        {lines.flatMap((line) => {
          const last = line.points.at(-1);
          return last !== undefined && run?.steps[line.to]?.state === "running"
            ? [
                <circle
                  cx={shift(last).x}
                  cy={shift(last).y}
                  key={`${line.key}:arrived`}
                  r={6}
                  {...stylex.props(styles.arrived)}
                />,
              ]
            : [];
        })}
      </svg>
      {[...placement.slots].map(([key, slot]) => {
        const task = steps.get(key);
        // Near, each step's card in full; far out, the card that says
        // less in larger words (semantic zoom).
        const far = farOf(scale);
        let body: ReactNode = null;
        if (key === "start") {
          const kind = t({
            message: "Starts it",
            context: "a workflow's trigger",
          });
          body =
            far === 0 ? (
              <StartCard
                compact={compact}
                content={startContent}
                kind={startsIn ?? kind}
                title={starts}
              />
            ) : (
              <LabEndCard
                far={far}
                icon={ZapIcon}
                kind={kind}
                node={key}
                title={starts}
              />
            );
        } else if (key === "end") {
          const done = t({ message: "Done", context: "where a workflow ends" });
          body =
            far === 0 ? (
              <EndPill title={done} />
            ) : (
              <LabEndCard
                far={far}
                icon={CheckIcon}
                kind={t({
                  message: "Ends it",
                  context: "where a workflow ends",
                })}
                node={key}
                title={done}
              />
            );
        } else if (task !== undefined) {
          body =
            far === 0 ? (
              <FlowCard
                compact={compact}
                detail={details[key]}
                onSelect={onSelect}
                run={run?.steps[key]}
                selected={selected === key}
                task={task}
                {...factsOf(task)}
              />
            ) : (
              <RichCard
                detail={details[key]}
                far={far}
                onSelect={onSelect}
                ran={ranOf(key)}
                selected={selected === key}
                task={task}
              />
            );
        }
        return (
          <div
            data-drag
            key={key}
            {...drag.handlers(key)}
            {...stylex.props(
              styles.slot,
              at2.at(slot.x + EDGE, slot.y + TOP),
              at2.wide(placement.slotW, slot.size),
              !reached(key) && styles.quiet
            )}
          >
            {body}
            {key === "end" ? null : connect.socket(key)}
          </div>
        );
      })}
      {marks.map((mark) => {
        const line = lines.find((each) => each.key === mark.line);
        const x = (mark.box.left + mark.box.right) / 2 + EDGE;
        const y = (mark.box.top + mark.box.bottom) / 2 + TOP;
        if (mark.kind === "label") {
          return (
            <span
              key={`${mark.line}:label`}
              {...stylex.props(
                styles.mark,
                at2.at(x, y),
                line !== undefined && !taken(line) && styles.quietLine
              )}
            >
              <Badge size="sm" variant="secondary">
                {line?.label}
              </Badge>
            </span>
          );
        }
        // Nothing is added while a run is looked at.
        if (
          onAdd === undefined ||
          run !== undefined ||
          line?.where === undefined
        ) {
          return null;
        }
        // Shown at an open end; between two cards, where it is pointed at.
        return (
          <span
            key={`${mark.line}:add`}
            {...stylex.props(
              styles.addZone,
              at2.at(x, y),
              (line.to === "end" || line.key === dropLine) && styles.addShown
            )}
          >
            <AddOn at={{ x: 24, y: 24 }} onAdd={onAdd} where={line.where} />
          </span>
        );
      })}
      {connect.drawn((key) => {
        const slot = placement.slots.get(key);
        return slot === undefined
          ? undefined
          : {
              x: slot.x + EDGE,
              y: slot.y + TOP,
              w: placement.slotW,
              h: slot.size,
            };
      })}
      {overlay}
    </div>
  );
};
