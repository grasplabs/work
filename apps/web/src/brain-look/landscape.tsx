import { Button } from "@grasp-os/ui/components/button";
import { Slider } from "@grasp-os/ui/components/slider";
import { Text } from "@grasp-os/ui/components/text";
import {
  Icon,
  MinusIcon,
  PauseFilledIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { orbColours } from "../agents/orb/palette.ts";
import { useLessMotion } from "../brain/less-motion.ts";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { useMediaQuery } from "../use-media-query.ts";
import { useToday } from "../use-minute.ts";
import { gaps, sources, topics, workers } from "./fixtures.ts";
import type { Topic, Worker } from "./fixtures.ts";
import { runLandscape } from "./landscape-engine.ts";
import type { Landscape, Scene, Under } from "./landscape-engine.ts";
import { layout } from "./look-styles.ts";
import { Row, RowGroup, SourceMark, TopicMark } from "./parts.tsx";
import { appsOf, countSays, dayInline, topicKeeps } from "./reading.ts";
import { inLens, knownOn, learnedPerDay, openOn, span } from "./terrain.ts";
import type { Lens } from "./terrain.ts";

// The Brain as a land: each topic a hill as high as what Grasp knows of it
// is deep and fresh, each open question a hollow, and the teammates and
// workflows around it with lines to the hills they draw from. A press on a
// hill opens its topic beside the land; the line under it walks the last
// thirty days. The numbers are terrain.ts's, the drawing landscape-engine.ts's.

/** The tray beside the land, where both have their room (a container query takes no var()). */
const beside = "@container (width >= 60rem)";

/** How high the land is where the days stand under it, by how wide it is. */
const narrowHeight = "clamp(26rem, 64cqi, 36rem)";

const styles = stylex.create({
  // Over the whole pane: the land runs on under what lies over it.
  stage: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: { default: "32rem", [beside]: 0 },
    overflow: "hidden",
  },
  canvas: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    width: "100%",
    height: { default: narrowHeight, [beside]: "100%" },
    cursor: "grab",
    touchAction: "pan-y",
    outline: "none",
    borderRadius: radius.xl,
    cornerShape: radius.shape,
  },
  pins: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    width: "100%",
    height: { default: narrowHeight, [beside]: "100%" },
    margin: 0,
    padding: 0,
    listStyleType: "none",
    overflow: "hidden",
    pointerEvents: "none",
  },
  // Placed by the drawing, each frame: its own corner of the pane until then.
  pin: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    maxWidth: "100%",
    opacity: {
      default: 1,
      ":is([data-away])": { default: 0, ":focus-within": 1 },
    },
    pointerEvents: { default: "auto", ":is([data-away])": "none" },
    transitionProperty: "opacity",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  front: { zIndex: 2 },
  name: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    paddingBlock: "2px",
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: radius.base,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    textAlign: "start",
    color: colors.foreground,
    backgroundColor: `color-mix(in oklab, ${colors.background} 72%, transparent)`,
    cursor: "pointer",
  },
  // Pointed at or open: a small card, on the page's own lift.
  card: {
    paddingBlock: space["2"],
    paddingInline: space["3"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    backgroundColor: colors.popover,
    boxShadow: shadow.md,
  },
  aside: { opacity: 0.7 },
  detail: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  apps: { display: "inline-flex", gap: "2px" },
  question: { maxWidth: "17rem", whiteSpace: "normal" },
  worker: {
    [iconVars.size]: "14px",
    display: "inline-flex",
    flexDirection: "row",
    alignItems: "center",
    gap: space["1"],
    paddingBlock: "3px",
    paddingInline: space["2"],
    borderRadius: radius.full,
    color: colors.mutedForeground,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
    cursor: "default",
  },
  working: { color: colors.foreground },
  orb: { width: "9px", height: "9px", borderRadius: radius.circle },
  orbIn: (color: string) => ({ backgroundColor: color }),
  // What lies over the land, in the page's own column.
  over: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(0, 1fr) 26rem",
    },
    gridTemplateRows: { default: null, [beside]: "auto minmax(0, 1fr) auto" },
    alignContent: { default: "start", [beside]: null },
    columnGap: space["6"],
    rowGap: space["4"],
    boxSizing: "border-box",
    flexGrow: 1,
    width: "100%",
    minHeight: 0,
    // The page's own column: its list, its tray, the gap and its edges.
    maxWidth: `calc(71rem + 2 * ${space["6"]} + 2 * ${space["8"]})`,
    marginInline: "auto",
    paddingInline: {
      default: space["6"],
      "@container (width >= 45rem)": `calc(2 * ${space["6"]})`,
      [beside]: `calc(${space["6"]} + ${space["8"]})`,
    },
    pointerEvents: "none",
  },
  top: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    minWidth: 0,
    gridColumn: 1,
  },
  wide: { gridColumn: { default: 1, [beside]: "1 / -1" } },
  touchable: { pointerEvents: "auto", minWidth: 0 },
  camera: {
    display: "flex",
    flexShrink: 0,
    gap: space["1"],
    pointerEvents: "auto",
  },
  room: {
    gridColumn: 1,
    gridRow: 2,
    display: "flex",
    alignItems: "flex-end",
    // What is left of the land under the filters' row.
    minHeight: {
      default: `calc(${narrowHeight} - 4rem)`,
      [beside]: 0,
    },
  },
  legend: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: space["4"],
    rowGap: space["1"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  sign: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  mark: { flexShrink: 0, width: "8px", height: "8px" },
  hill: { borderRadius: radius.circle, backgroundColor: colors.mintDeep },
  hollow: {
    borderRadius: radius.circle,
    backgroundColor: colors.sliderLevelsWarm,
  },
  ring: {
    boxSizing: "border-box",
    borderRadius: radius.circle,
    borderWidth: "2px",
    borderStyle: "solid",
    borderColor: colors.mint,
  },
  time: {
    gridColumn: 1,
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
    paddingBlock: space["3"],
    pointerEvents: "auto",
  },
  timeWords: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
  },
  strong: {
    color: colors.foreground,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
  },
  timeLine: { display: "flex", alignItems: "flex-end", gap: space["3"] },
  play: { paddingBlockEnd: space["1"] },
  days: { flexGrow: 1, minWidth: 0 },
  // Under the dots, where the thumb's middle runs: half a thumb in at each end.
  learned: {
    position: "relative",
    height: "26px",
    marginInline: `calc(${size.sliderThumb} / 2)`,
    marginBlockEnd: `calc(-1 * ${space["3"]})`,
    pointerEvents: "none",
  },
  day: {
    position: "absolute",
    insetBlockEnd: 0,
    display: "flex",
    flexDirection: "column-reverse",
    alignItems: "center",
    gap: "2px",
    width: "4px",
    marginInlineStart: "-2px",
  },
  dayAt: (left: string) => ({ insetInlineStart: left }),
  dot: {
    width: "4px",
    height: "4px",
    borderRadius: radius.circle,
    backgroundColor: colors.mintDeep,
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
  },
  ahead: { opacity: 0.24 },
  dock: {
    gridColumn: { default: 1, [beside]: 2 },
    gridRow: { default: null, [beside]: "1 / -1" },
    minWidth: 0,
    minHeight: 0,
    overflowY: { default: "visible", [beside]: "auto" },
    paddingBlockEnd: space["6"],
    pointerEvents: "auto",
  },
  plain: {
    overflowY: "auto",
    paddingBlock: space["4"],
    pointerEvents: "auto",
  },
});

const lensTabs: { value: Lens; label: string }[] = [
  { value: "all", label: "All" },
  { value: "company", label: "Company" },
  { value: "you", label: "Only you" },
  { value: "gaps", label: "Gaps" },
  { value: "contested", label: "Contested" },
  { value: "teammates", label: "Teammates" },
];

/** A day back in time, for the words over the line. */
const agoSays = (ago: number): string => {
  if (ago === 0) {
    return "Today";
  }
  return ago === 1 ? "Yesterday" : `${ago} days ago`;
};

const freshSays = (topic: Topic, ago: number, today: Date): string => {
  const [newest] = knownOn(topic.id, ago);
  if (newest === undefined) {
    return "nothing yet";
  }
  return `updated ${dayInline(newest.daysAgo, today)}`;
};

/** How long one day takes while the last month plays, in milliseconds. */
const dayPlays = 190;

/** A topic's name over its hill: alone, or as a small card while it is pointed at or open. */
const TopicName = ({
  topic,
  ago,
  gap,
  open,
  aside,
  onChoose,
  onPoint,
}: {
  topic: Topic;
  ago: number;
  /** The question whose hollow is pointed at. */
  gap: string | undefined;
  open: boolean;
  /** Something else stands out now. */
  aside: boolean;
  onChoose: () => void;
  onPoint: (pointed: boolean) => void;
}) => {
  const today = useToday();
  const known = knownOn(topic.id, ago);
  const count = countSays(known.length, "fact");
  const fresh = freshSays(topic, ago, today);
  const question = gaps.find(({ id }) => id === gap)?.question;
  return (
    <button
      aria-label={`${topic.name}, ${count}, ${fresh}`}
      onBlur={() => {
        onPoint(false);
      }}
      onClick={onChoose}
      onFocus={({ currentTarget }) => {
        if (currentTarget.matches(":focus-visible")) {
          onPoint(true);
        }
      }}
      onPointerEnter={() => {
        onPoint(true);
      }}
      onPointerLeave={() => {
        onPoint(false);
      }}
      type="button"
      {...stylex.props(
        styles.name,
        open && styles.card,
        aside && !open && styles.aside,
        focusRing
      )}
    >
      <span>{topic.name}</span>
      {open ? (
        <span {...stylex.props(styles.detail)}>
          <Text as="span" color="muted" size="xs">
            {`${count}, ${fresh}`}
          </Text>
          <span {...stylex.props(styles.apps)}>
            {appsOf(known)
              .slice(0, 3)
              .map((app) => (
                <SourceMark app={app} key={app} size="xs" />
              ))}
          </span>
        </span>
      ) : null}
      {open && question !== undefined ? (
        <span {...stylex.props(styles.question)}>
          <Text as="span" color="muted" size="xs">
            {`Still unknown: ${question}`}
          </Text>
        </span>
      ) : null}
    </button>
  );
};

/** A teammate or a workflow beside the land. Pointed at, the hills it draws from stand out. */
const WorkerName = ({
  worker,
  stands,
  onPoint,
}: {
  worker: Worker;
  stands: boolean;
  onPoint: (pointed: boolean) => void;
}) => (
  <span
    onPointerEnter={() => {
      onPoint(true);
    }}
    onPointerLeave={() => {
      onPoint(false);
    }}
    {...stylex.props(styles.name, styles.worker, stands && styles.working)}
  >
    {worker.palette === undefined ? (
      <Icon icon={WorkflowIcon} />
    ) : (
      <span
        {...stylex.props(styles.orb, styles.orbIn(orbColours[worker.palette]))}
      />
    )}
    {worker.kind === "teammate"
      ? `${worker.name} · ${worker.role}`
      : worker.name}
  </span>
);

const Legend = () => (
  <ul {...stylex.props(styles.legend)}>
    <li {...stylex.props(styles.sign)}>
      <span {...stylex.props(styles.mark, styles.hill)} />
      <Text as="span" color="muted" size="xs">
        Higher: Grasp knows more, and more recently
      </Text>
    </li>
    <li {...stylex.props(styles.sign)}>
      <span {...stylex.props(styles.mark, styles.hollow)} />
      <Text as="span" color="muted" size="xs">
        Hollow: still unknown
      </Text>
    </li>
    <li {...stylex.props(styles.sign)}>
      <span {...stylex.props(styles.mark, styles.ring)} />
      <Text as="span" color="muted" size="xs">
        Ring: new that day
      </Text>
    </li>
  </ul>
);

const learned = learnedPerDay();

/** The last thirty days under the land: a dot for each fact on the day it was learned, and the day shown. */
const Timeline = ({
  ago,
  legend,
  onAgo,
}: {
  ago: number;
  /** Whether the land itself is drawn, and its signs need their words. */
  legend: boolean;
  onAgo: (ago: number) => void;
}) => {
  const [playing, setPlaying] = useState(false);
  const going = playing && ago > 0;
  useEffect(() => {
    const next = going
      ? setTimeout(() => {
          onAgo(ago - 1);
        }, dayPlays)
      : undefined;
    return () => {
      clearTimeout(next);
    };
  }, [going, ago, onAgo]);
  const known = topics.flatMap(({ id }) => knownOn(id, ago)).length;
  return (
    <div {...stylex.props(styles.time, styles.touchable)}>
      <div {...stylex.props(styles.timeWords)}>
        <Text as="span" color="muted" size="xs">
          <span {...stylex.props(styles.strong)}>{agoSays(ago)}</span>
          {` · ${countSays(known, "fact")} known, ${openOn(ago).length} still unknown`}
        </Text>
        {legend ? <Legend /> : null}
      </div>
      <div {...stylex.props(styles.timeLine)}>
        <span {...stylex.props(styles.play)}>
          <Button
            aria-label={going ? "Pause" : "Play the last 30 days"}
            onClick={() => {
              if (!going && ago === 0) {
                onAgo(span);
              }
              setPlaying(!going);
            }}
            size="icon-sm"
            variant="outline"
          >
            <Icon icon={going ? PauseFilledIcon : PlayIcon} />
          </Button>
        </span>
        <div {...stylex.props(styles.days)}>
          <div aria-hidden="true" {...stylex.props(styles.learned)}>
            {learned.map((count, index) => {
              const left = `${(index / span) * 100}%`;
              return (
                <span
                  key={left}
                  {...stylex.props(styles.day, styles.dayAt(left))}
                >
                  {Array.from({ length: Math.min(count, 4) }, (_, dot) => (
                    <span
                      key={dot}
                      {...stylex.props(
                        styles.dot,
                        index > span - ago && styles.ahead
                      )}
                    />
                  ))}
                </span>
              );
            })}
          </div>
          <Slider
            aria-label="Day shown"
            format={{ style: "unit", unit: "day", unitDisplay: "long" }}
            max={0}
            min={-span}
            onValueChange={(day) => {
              setPlaying(false);
              onAgo(-Number(day) || 0);
            }}
            showValue={false}
            value={-ago}
          />
        </div>
      </div>
    </div>
  );
};

/** The topics the land is about now, in words, where a page draws with few colours and no pictures. */
const PlainList = ({
  shown,
  ago,
  picked,
  onChoose,
}: {
  shown: readonly Topic[];
  ago: number;
  picked: string | undefined;
  onChoose: (topic: string) => void;
}) => {
  const today = useToday();
  return (
    <div {...stylex.props(styles.plain)}>
      <RowGroup label="Topics on the landscape">
        {shown.map((topic) => {
          const unknown = openOn(ago).filter((gap) => gap.topic === topic.id);
          return (
            <Row
              key={topic.id}
              line={[
                countSays(knownOn(topic.id, ago).length, "fact"),
                freshSays(topic, ago, today),
                ...(unknown.length === 0
                  ? []
                  : [`${unknown.length} still unknown`]),
              ].join(", ")}
              mark={<TopicMark topic={topic} />}
              onChoose={() => {
                onChoose(topic.id);
              }}
              selected={topic.id === picked}
              title={topic.name}
            />
          );
        })}
      </RowGroup>
    </div>
  );
};

/** What the pointer is over: a hill or a hollow on the land, a name, or a worker. */
interface Pointed extends Partial<Under> {
  worker?: string;
}

/** The topics that stand out: those of a worker or a hill pointed at, the one open, what is typed, or the lens's own. */
const litOf = (
  pointed: Pointed | undefined,
  picked: string | undefined,
  query: string,
  lens: Lens
): ReadonlySet<string> | undefined => {
  const worker = workers.find(({ id }) => id === pointed?.worker);
  if (worker !== undefined) {
    return new Set(worker.topics);
  }
  if (pointed?.topic !== undefined) {
    return new Set([pointed.topic]);
  }
  if (query.trim() !== "") {
    return new Set(
      topics.filter((topic) => topicKeeps(query, topic)).map(({ id }) => id)
    );
  }
  if (picked !== undefined) {
    return new Set([picked]);
  }
  return lens === "all"
    ? undefined
    : new Set(
        topics.filter((topic) => inLens(lens, topic)).map(({ id }) => id)
      );
};

/** A source read again within the last while, whose hills ring softly. */
const fresh: ReadonlySet<string> = new Set(
  sources
    .filter(({ syncedMinutesAgo }) => syncedMinutesAgo < 5)
    .map(({ id }) => id)
);

const turns: Record<string, readonly [number, number]> = {
  ArrowLeft: [0.2, 0],
  ArrowRight: [-0.2, 0],
  ArrowUp: [0, 0.12],
  ArrowDown: [0, -0.12],
};

export const LandscapeView = ({
  picked,
  query,
  onChoose,
  children,
}: {
  /** The topic open beside the land. */
  picked: string | undefined;
  /** What is typed in the search: the hills that have it stand out. */
  query: string;
  onChoose: (topic: string) => void;
  /** The tray beside the land, if one is open. */
  children?: ReactNode;
}) => {
  const [lens, setLens] = useState<Lens>("all");
  const [ago, setAgo] = useState(0);
  const [pointed, setPointed] = useState<Pointed>();
  const still = useLessMotion();
  const plain = useMediaQuery("(forced-colors: active)");
  const canvas = useRef<HTMLCanvasElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const days = useRef<HTMLDivElement>(null);
  const pins = useRef(new Map<string, HTMLElement>());
  const land = useRef<Landscape>(undefined);
  const docked = children !== undefined && children !== null;

  const lit = litOf(pointed, picked, query, lens);
  const working = new Set(
    lens === "teammates" && pointed === undefined
      ? workers.map(({ id }) => id)
      : [pointed?.worker ?? ""]
  );
  const scene = useRef<Scene>({
    ago,
    lens,
    picked,
    lit,
    working,
    fresh,
    clearEnd: 0,
    clearFoot: 0,
    still,
  });

  // Before the drawing starts (the effect below), and after every render: it reads this each frame.
  useLayoutEffect(() => {
    const box = canvas.current?.getBoundingClientRect();
    const tray = dock.current?.getBoundingClientRect();
    const foot = days.current?.getBoundingClientRect();
    scene.current = {
      ago,
      lens,
      picked,
      lit,
      working,
      fresh,
      // Beside the land, not under it as on a phone.
      clearEnd:
        box !== undefined && tray !== undefined && tray.left > box.left + 200
          ? box.right - tray.left
          : 0,
      clearFoot:
        box === undefined || foot === undefined
          ? 0
          : Math.max(box.bottom - foot.top, 0),
      still,
    };
    land.current?.wake();
  });

  const choose = useRef(onChoose);
  useLayoutEffect(() => {
    choose.current = onChoose;
  });

  useEffect(() => {
    // None where the topics are a list.
    const running =
      plain || canvas.current === null
        ? undefined
        : runLandscape(canvas.current, pins.current, scene, {
            under: setPointed,
            choose: (topic) => {
              choose.current(topic);
            },
          });
    land.current = running;
    return () => {
      running?.stop();
      land.current = undefined;
    };
  }, [plain]);

  const pinTo = (id: string) => (element: HTMLElement | null) => {
    if (element === null) {
      pins.current.delete(id);
    } else {
      pins.current.set(id, element);
    }
  };

  const shown = topics.filter((topic) => inLens(lens, topic));
  return (
    <div {...stylex.props(styles.stage)}>
      {plain ? null : (
        <>
          <canvas
            aria-label="A landscape of what Grasp knows. Turn it with the arrow keys; its topics follow as buttons."
            onKeyDown={(event) => {
              const turn = turns[event.key];
              if (turn !== undefined) {
                event.preventDefault();
                land.current?.turn(...turn);
              }
            }}
            ref={canvas}
            tabIndex={0}
            {...stylex.props(styles.canvas, focusRing)}
          />
          <ul
            aria-label="Topics on the landscape"
            {...stylex.props(styles.pins)}
          >
            {topics.map((topic) => {
              const open =
                pointed?.topic === topic.id ||
                (picked === topic.id && pointed === undefined);
              return (
                <li
                  key={topic.id}
                  ref={pinTo(topic.id)}
                  {...stylex.props(styles.pin, open && styles.front)}
                >
                  <TopicName
                    ago={ago}
                    aside={lit?.has(topic.id) === false}
                    gap={pointed?.gap}
                    onChoose={() => {
                      onChoose(topic.id);
                    }}
                    onPoint={(over) => {
                      setPointed(over ? { topic: topic.id } : undefined);
                    }}
                    open={open}
                    topic={topic}
                  />
                </li>
              );
            })}
            {workers.map((worker) => (
              <li
                key={worker.id}
                ref={pinTo(worker.id)}
                {...stylex.props(styles.pin)}
              >
                <WorkerName
                  onPoint={(over) => {
                    setPointed(over ? { worker: worker.id } : undefined);
                  }}
                  stands={working.has(worker.id)}
                  worker={worker}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      <div {...stylex.props(styles.over)}>
        <div {...stylex.props(styles.top, !docked && styles.wide)}>
          <div {...stylex.props(styles.touchable)}>
            <PillTabs
              label="Show on the landscape"
              onChange={setLens}
              tabs={lensTabs}
              value={lens}
            />
          </div>
          {plain ? null : (
            <div {...stylex.props(styles.camera)}>
              <Button
                aria-label="Zoom out"
                onClick={() => {
                  land.current?.zoom(1 / 1.25);
                }}
                size="icon-sm"
                variant="ghost"
              >
                <Icon icon={MinusIcon} />
              </Button>
              <Button
                aria-label="Zoom in"
                onClick={() => {
                  land.current?.zoom(1.25);
                }}
                size="icon-sm"
                variant="ghost"
              >
                <Icon icon={PlusIcon} />
              </Button>
              <Button
                aria-label="Reset the view"
                onClick={() => {
                  land.current?.reset();
                }}
                size="icon-sm"
                variant="ghost"
              >
                <Icon icon={RefreshCwIcon} />
              </Button>
            </div>
          )}
        </div>
        {plain ? (
          <PlainList
            ago={ago}
            onChoose={onChoose}
            picked={picked}
            shown={shown}
          />
        ) : (
          <div {...stylex.props(styles.room, !docked && styles.wide)} />
        )}
        <div ref={days} {...stylex.props(layout.stack, !docked && styles.wide)}>
          <Timeline ago={ago} legend={!plain} onAgo={setAgo} />
        </div>
        {docked ? (
          <div ref={dock} {...stylex.props(styles.dock)}>
            {children}
          </div>
        ) : null}
      </div>
    </div>
  );
};
