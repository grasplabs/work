import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { CheckIcon, Icon, RepeatIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { createHover, useHovered } from "./canvas-hover.ts";
import type { HoverStore } from "./canvas-hover.ts";
import { PATH_IN, PATH_LEAD } from "./canvas-layout.ts";
import type {
  Box,
  CanvasLayout,
  PlacedBranch,
  PlacedLine,
  PlacedStage,
} from "./canvas-layout.ts";
import { place, styles } from "./canvas.styles.ts";
import { useWayWords } from "./kind-words.ts";
import type { WayTested } from "./path-control.tsx";
import { isNamed, stepName } from "./step-words.ts";
import type { TestPath } from "./test-path.ts";

// What is drawn for the eye alone: the blocks, the loops, the ways on a
// step's card and the lines between them.

/** Where a card's words begin, past its mark: read only, and with room for its grip. */
const WORDS_AT = 46;
const WORDS_AT_GRIP = 52;

/** A block's frame, and its header: its name, and whose way it is on. For the eye: its cards say what it holds. */
const StageFrame = ({
  stage,
  label,
  of,
}: {
  stage: PlacedStage;
  label: string;
  of?: string | undefined;
}) => (
  <div
    aria-hidden="true"
    {...stylex.props(
      styles.placed,
      styles.stage,
      place.at(stage.x, stage.y),
      place.size(stage.width, stage.height)
    )}
  >
    <span {...stylex.props(styles.stageHead)}>
      <span {...stylex.props(styles.stageName)}>{label}</span>
      {of === undefined ? null : (
        <span {...stylex.props(styles.stageOf)}>{of}</span>
      )}
    </span>
  </div>
);

/** Every block of steps: a way's first named by the way. */
export const Stages = ({
  stages,
  tasks,
}: {
  stages: readonly PlacedStage[];
  tasks: ReadonlyMap<string, DiagramTask>;
}) => {
  const { t } = useLingui();
  const wayOf = useWayWords();
  const framed = stages.filter(({ isBare }) => !isBare);
  return framed.map((stage) => {
    const { way, before } = stage;
    const task = way === null ? undefined : tasks.get(way.step);
    if (before !== null) {
      return (
        <StageFrame
          key={stage.id}
          label={t({
            message: "Then",
            context: "the next group of a workflow's steps on its canvas",
          })}
          stage={stage}
        />
      );
    }
    return way === null || task === undefined ? (
      <StageFrame
        key={stage.id}
        label={t({
          message: "Steps",
          context: "a workflow's steps, drawn as a flow",
        })}
        stage={stage}
      />
    ) : (
      <StageFrame
        key={stage.id}
        label={wayOf(task, way.scope)}
        // A named path says enough by its own name.
        of={isNamed(task) ? undefined : stepName(task)}
        stage={stage}
      />
    );
  });
};

/** Where a loop's steps end, each time: on to the next item. */
export const Loops = ({ loops }: { loops: CanvasLayout["loops"] }) => {
  const { t } = useLingui();
  return loops.map((loop) => (
    <span
      aria-hidden="true"
      key={loop.id}
      {...stylex.props(
        styles.placed,
        styles.loop,
        place.at(loop.x, loop.y),
        place.size(loop.width, loop.height)
      )}
    >
      <Icon icon={RepeatIcon} />
      <span {...stylex.props(styles.cutName)}>{t`Next item`}</span>
    </span>
  ));
};

/** That a test's run took a way, before its name. */
const TakenTick = () => (
  <span {...stylex.props(styles.wayTick)}>
    <Icon icon={CheckIcon} />
  </span>
);

/** A way's name on its row, pressed to go `to` its steps where it has any. */
const WayName = ({
  name,
  quiet,
  tested: { taken, passedBy },
  onGo,
}: {
  name: string;
  /** The way no rule of a branch leads to: said under them, less than they are. */
  quiet: boolean;
  tested: WayTested;
  onGo: (() => void) | undefined;
}) => {
  const words = (
    <>
      {taken ? <TakenTick /> : null}
      <span {...stylex.props(styles.cutName)}>{name}</span>
    </>
  );
  const look = [
    styles.wayName,
    (quiet || onGo === undefined || passedBy) && styles.wayEmpty,
    taken && styles.wayTaken,
  ];
  return onGo === undefined ? (
    <span {...stylex.props(look)}>{words}</span>
  ) : (
    <button
      onClick={onGo}
      // The arrow keys go there from the step itself.
      tabIndex={-1}
      type="button"
      {...stylex.props(look, styles.wayLeads)}
    >
      {words}
    </button>
  );
};

/** How round the lines from a choice's mark to its paths turn. */
const TREE_TURN = 8;

/** The lines from each branch's mark down to its paths, each to its control's edge, and to the way none of them leads to: the one a test's run took over the others. */
const PathTree = ({
  layout: { addPaths, branches, cards },
  editing,
  path,
}: {
  layout: CanvasLayout;
  editing: boolean;
  path: TestPath | undefined;
}) => {
  /** On from the mark of step `step` to `end`, level with its middle. */
  const lineTo = (step: string, end: number, level: number) => {
    const card = cards.find(({ task }) => task.id === step);
    if (card?.task.kind !== "if") {
      return [];
    }
    // The middle of a mark 28 wide, 8 before the words.
    const x = card.x + (editing ? WORDS_AT_GRIP : WORDS_AT) - 22;
    return [
      [
        `M ${String(x)} ${String(card.y + card.height / 2 + 18)}`,
        `V ${String(level - TREE_TURN)}`,
        `Q ${String(x)} ${String(level)} ${String(x + TREE_TURN)} ${String(level)}`,
        `H ${String(end)}`,
      ].join(" "),
    ];
  };
  const lines = [
    ...addPaths.flatMap(({ step, x, y, height }) =>
      lineTo(step, x, y + height / 2).map((d) => ({ d, isTaken: false }))
    ),
    ...branches.flatMap(({ id, step, x, port }) =>
      lineTo(step, x + PATH_IN, port.y).map((d) => ({
        d,
        isTaken: path?.branches.has(id) === true,
      }))
    ),
  ];
  /** One shape of them all: where they share their way down, no darker. */
  const shapeOf = (taken: boolean): string =>
    lines
      .filter(({ isTaken }) => isTaken === taken)
      .map(({ d }) => d)
      .join(" ");
  return (
    <svg aria-hidden="true" {...stylex.props(styles.lines, styles.tree)}>
      <path d={shapeOf(false)} {...stylex.props(styles.treeLine)} />
      <path
        d={shapeOf(true)}
        {...stylex.props(styles.treeLine, styles.treeTaken)}
      />
    </svg>
  );
};

/** The cards that hold a branching step's ways, each way a row on to its port: for the eye, and a pointer's way to their steps, or on from its rule. */
export const Ways = ({
  layout,
  tasks,
  chosen,
  editing,
  path,
  onOpen,
  onShow,
}: {
  layout: CanvasLayout;
  tasks: ReadonlyMap<string, DiagramTask>;
  chosen: string | null;
  path: TestPath | undefined;
  editing: boolean;
  onOpen: (task: DiagramTask) => void;
  onShow: (box: Box) => void;
}) => {
  const wayOf = useWayWords();
  /** The first block on `branch`'s way. */
  const stageOn = (branch: PlacedBranch) =>
    layout.stages.find(
      ({ way, before }) =>
        before === null &&
        way?.step === branch.step &&
        way.scope === branch.scope
    );
  return (
    <>
      {layout.groups.map((group) => (
        <span
          aria-hidden="true"
          key={group.step}
          {...stylex.props(
            styles.placed,
            styles.card,
            chosen === group.step && styles.cardChosen,
            place.at(group.x, group.y),
            place.size(group.width, group.height)
          )}
        />
      ))}
      <PathTree editing={editing} layout={layout} path={path} />
      {layout.branches.map((branch) => {
        const task = tasks.get(branch.step);
        if (task === undefined) {
          return null;
        }
        const { rule, scope } = branch;
        const to = stageOn(branch);
        // The one step a path leads to that is its outcome opens as it is
        // gone to: it stands right there.
        const outcome = to?.isBare === true ? tasks.get(to.id) : undefined;
        const tested: WayTested = {
          taken: path?.branches.has(branch.id) === true,
          passedBy: path?.passedBy.ways.has(branch.id) === true,
        };
        const go = () => {
          if (outcome !== undefined) {
            onOpen(outcome);
          } else if (to !== undefined) {
            onShow(to);
          }
        };
        const isPath = task.kind === "if";
        // A rule's control is its own (`PathControl`): here only its line on.
        const from = rule === null ? branch.x : branch.port.x - PATH_LEAD;
        const words = editing ? WORDS_AT_GRIP : WORDS_AT;
        return (
          <span
            aria-hidden="true"
            key={branch.id}
            {...stylex.props(
              styles.placed,
              styles.way,
              rule === null && styles.wayFrom(isPath ? PATH_IN + 8 : words),
              place.at(from, branch.y),
              place.size(branch.port.x - from, branch.height)
            )}
          >
            {rule === null ? (
              <WayName
                name={wayOf(task, scope)}
                onGo={to === undefined ? undefined : go}
                quiet={isPath}
                tested={tested}
              />
            ) : null}
            <svg
              {...stylex.props(styles.lead, rule !== null && styles.pathLead)}
            >
              <line
                x1="0"
                x2="100%"
                y1="2"
                y2="2"
                {...stylex.props(
                  styles.line,
                  (to === undefined || path !== undefined) && styles.lineBypass,
                  tested.taken && styles.lineLit,
                  tested.passedBy && styles.lineSkipped
                )}
              />
            </svg>
          </span>
        );
      })}
    </>
  );
};

/** How a line is drawn. */
type LineLook = "skipped" | "bypass" | "plain" | "lit";
/** Each, the quietest first: where lines meet, it lies under the others. */
const lineLooks: readonly LineLook[] = ["skipped", "bypass", "plain", "lit"];

/** A line's arrowhead, in the line's own tone. */
const Arrow = ({ id, look }: { id: string; look: LineLook }) => (
  <marker
    id={id}
    markerHeight={10}
    markerUnits="userSpaceOnUse"
    markerWidth={8}
    orient="auto"
    refX={1}
    refY={5}
    viewBox="0 0 8 10"
  >
    <path
      d="M 1.25 2 L 6 5 L 1.25 8 z"
      {...stylex.props(
        styles.arrow,
        look === "bypass" && styles.arrowBypass,
        look === "skipped" && styles.arrowSkipped,
        look === "lit" && styles.arrowLit
      )}
    />
  </marker>
);

/** No store: a canvas that doesn't edit never points. */
const noHover = createHover();

/**
 * The lines and the ports they leave by: for the eye alone. Pressing a
 * line goes where it leads (`onGo`). While the canvas edits (`hover`),
 * pointing makes the lines it joins heavier. A test lights those its run
 * went along and quiets the others: those it is proven not to have gone
 * along are grey, and what its trace leaves open keeps the flow's tone
 * (`path`).
 */
export const Lines = ({
  layout,
  hover,
  path,
  onGo,
}: {
  layout: CanvasLayout;
  hover?: HoverStore;
  path: TestPath | undefined;
  onGo: (line: PlacedLine) => void;
}) => {
  const id = useId();
  const store = hover ?? noHover;
  const stage = useHovered(store, (now) => now?.stage ?? null);
  const lineId = useHovered(store, (now) => now?.line ?? null);
  const pointed = stage !== null || lineId !== null;
  const drawn = layout.lines.map((line) => {
    const lit = path?.lines.has(line.id) === true;
    const joins =
      pointed &&
      (line.id === lineId || line.from === stage || line.to === stage);
    let look: LineLook = line.bypass || path !== undefined ? "bypass" : "plain";
    if (lit) {
      look = "lit";
    } else if (path?.passedBy.lines.has(line.id) === true) {
      look = "skipped";
    }
    // Pointing never makes less of a test's way, nor quiets the rest of it.
    return {
      line,
      look,
      joins: joins && !lit,
      quiet: path === undefined && pointed && !joins,
    };
  });
  return (
    <>
      <svg aria-hidden="true" {...stylex.props(styles.lines)}>
        <defs>
          {lineLooks.map((look) => (
            <Arrow id={`${id}${look}`} key={look} look={look} />
          ))}
        </defs>
        {lineLooks.map((layer) =>
          drawn.map(({ line, look, joins, quiet }) =>
            look === layer ? (
              <path
                d={line.d}
                key={line.id}
                markerEnd={`url(#${id}${look})`}
                {...stylex.props(
                  styles.line,
                  look === "bypass" && styles.lineBypass,
                  look === "lit" && styles.lineLit,
                  look === "skipped" && styles.lineSkipped,
                  joins && styles.lineJoins,
                  quiet && styles.lineDim
                )}
              />
            ) : null
          )
        )}
        {layout.lines.map((line) => (
          <path
            d={line.d}
            key={line.id}
            onClick={() => {
              onGo(line);
            }}
            onPointerEnter={() => {
              hover?.set({ line: line.id });
            }}
            onPointerLeave={() => {
              hover?.leave({ line: line.id });
            }}
            {...stylex.props(styles.hit)}
          />
        ))}
      </svg>
      {layout.ports.map(({ id: line, x, y }, index) => (
        <span
          aria-hidden="true"
          key={line}
          {...stylex.props(
            styles.port,
            drawn[index]?.look === "bypass" && styles.portBypass,
            drawn[index]?.look === "skipped" && styles.portSkipped,
            place.at(x, y)
          )}
        />
      ))}
    </>
  );
};
