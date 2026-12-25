import type { HeadDesign, Look } from "@grasp-os/souls/design";
import { designOf, silver, stephen } from "@grasp-os/souls/design";
import type { Head } from "@grasp-os/souls/draw";
import { duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";

import { loadDrawing, usePlain } from "./drawing.ts";
import { PlainHead } from "./plain-head.tsx";
import { placeIn, settled, stillIn, useStill } from "./stills.ts";
import { usePointed } from "./use-pointed.ts";

// The one head a Soul has wherever only its head stands: a row, a chip, a
// message, a picker. At rest it is a still (stills.ts); under the pointer,
// and while the Soul is writing, the same head moves in the same place.
// Beside what it says it does, it turns into three dots now and then. It is
// decoration: the words beside it always say its name and what it does.

/** What a Soul is doing: paused it sleeps, working it moves by itself. */
export type Mood = "paused" | "watching" | "working";

const breathe = stylex.keyframes({
  from: { transform: "scale(1)" },
  to: { transform: "scale(1.012, 1.027)" },
});
const appear = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

const styles = stylex.create({
  box: {
    position: "relative",
    display: "inline-block",
    flexShrink: 0,
    userSelect: "none",
  },
  // The first time ever a look is shown it has to be drawn: until then a soft
  // drop of its colours is in its place, in the form of its head, and then it
  // comes in over that.
  drop: (light: string, deep: string) => ({
    position: "absolute",
    backgroundImage: `linear-gradient(${light}, ${deep})`,
    maskImage:
      "radial-gradient(closest-side, rgb(0 0 0 / 60%) 35%, transparent)",
    transitionProperty: "opacity",
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  }),
  over: (left: string, top: string, width: string, height: string) => ({
    left,
    top,
    width,
    height,
  }),
  gone: { opacity: 0 },
  first: {
    animationName: appear,
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  hidden: { visibility: "hidden" },
  sleep: {
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDirection: "alternate",
    animationIterationCount: "infinite",
    animationDuration: "3.2s",
    animationTimingFunction: duration.easeInOut,
  },
  lid: {
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: duration.open,
    transitionTimingFunction: duration.ease,
  },
  lifted: { opacity: 1 },
  picture: (side: number, left: number, top: number) => ({
    position: "absolute",
    left,
    top,
    width: side,
    height: side,
    maxWidth: "none",
    pointerEvents: "none",
  }),
});

const sizes = stylex.create({
  /** In an icon's place. */
  "2xs": { width: "1.25rem", height: "1.25rem" },
  /** Before its name over its chat. */
  xs: { width: "1.5rem", height: "1.5rem" },
  sm: { width: "1.75rem", height: "1.75rem" },
  pick: { width: "2rem", height: "2rem" },
  md: { width: "2.5rem", height: "2.5rem" },
  /** Beside a name and two lines of words; smaller on a phone. */
  row: {
    width: { default: "3.25rem", [media.maxSm]: "2.5rem" },
    height: { default: "3.25rem", [media.maxSm]: "2.5rem" },
  },
  lg: { width: "3.5rem", height: "3.5rem" },
  /** One among the parts of a drawing. */
  part: { width: "5rem", height: "5rem" },
  /** Over its name, where it is told about. */
  xl: { width: "6rem", height: "6rem" },
  /** As large as the box it is put in. */
  fill: { width: "100%", height: "100%" },
});

/** The side of its box as laid out, read before it is first painted; 0 while it is hidden. */
const useSide = (box: RefObject<HTMLElement | null>): number => {
  const [side, setSide] = useState(0);
  useLayoutEffect(() => {
    const read = () => {
      const width = box.current?.offsetWidth ?? 0;
      if (width > 0) {
        setSide(width);
      }
    };
    read();
    const resized = new ResizeObserver(read);
    if (box.current !== null) {
      resized.observe(box.current);
    }
    return () => {
      resized.disconnect();
    };
  }, [box]);
  return side;
};

/** Each head acts at its own moment. Never 0, from which it would do the same thing for ever. */
export const useSeed = (): number => {
  let seed = 7;
  for (const letter of useId()) {
    seed = (seed * 31 + (letter.codePointAt(0) ?? 0)) % 9973;
  }
  return seed + 1;
};

/** The dots are for a real wait: first after so many seconds, then every so many. */
const FIRST = 3.5;
const AGAIN = 9;
/** So long into a wait new words come with the dots rather than a glance. */
const LONG = 5;

/** What a head beside words does over a wait: a glance at new ones, its dots now and then. */
const useWait = (beside: string | undefined) => {
  const wait = useRef({ passed: 0, patience: FIRST, words: beside });
  return (head: Head, seconds: number) => {
    const { passed, patience, words } = wait.current;
    const news = words !== undefined && words !== beside;
    wait.current = { passed: passed + seconds, patience, words: beside };
    if (beside === undefined || head.act === "dots") {
      return;
    }
    if ((news && passed > LONG) || (head.act === null && passed > patience)) {
      head.dots();
      wait.current = { passed: 0, patience: AGAIN, words: beside };
    } else if (news) {
      head.notice();
    }
  };
};

/** The head in motion, over its still: it starts as the still is, and ends as it. */
const MovingHead = ({
  design,
  side,
  pointed,
  working,
  beside,
  onDrawn,
  onRest,
}: {
  design: HeadDesign;
  side: number;
  pointed: boolean;
  working: boolean;
  beside: string | undefined;
  onDrawn: () => void;
  /** It faces front and is still again. */
  onRest: () => void;
}) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const moving = useRef<Head>(null);
  const seed = useSeed();
  const [drawn, setDrawn] = useState(false);
  const seen = useEffectEvent(() => {
    setDrawn(true);
    onDrawn();
  });
  const rests = useEffectEvent(() => {
    if (!working && !pointed) {
      onRest();
    }
  });
  // Only at work: one that comes to rest starts nothing more.
  const waits = useEffectEvent(useWait(working ? beside : undefined));
  const { size, wide, left, top } = placeIn(design, side);

  useEffect(() => {
    if (drawn) {
      // One that only answers the pointer starts nothing of its own.
      moving.current?.live(pointed || working, working);
    }
  }, [pointed, working, drawn]);
  useEffect(() => {
    if (drawn && pointed && moving.current?.act === null) {
      moving.current.notice();
    }
  }, [pointed, drawn]);

  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    const start = async () => {
      const drawing = await loadDrawing();
      const at = canvas.current;
      if (gone || drawing === null || at === null) {
        return;
      }
      const head = drawing.mountHead(design, { seed });
      const paper = { canvas: at, size, drawn: false };
      moving.current = head;
      let ready = false;
      let shown = false;
      const { leave } = drawing.onStage(at, (seconds) => {
        if (ready) {
          if (shown) {
            waits(head, seconds);
          }
          head.step(shown ? seconds : 0);
        } else {
          // To where its still was drawn, so that the one becomes the other unseen.
          ready = settled(head);
          head.quiet(0.6 + (seed % 10) * 0.42);
        }
        head.draw(paper);
        if (!shown && paper.drawn) {
          shown = true;
          seen();
        } else if (shown && head.front) {
          rests();
        }
      });
      stop = () => {
        leave();
        head.stop();
        moving.current = null;
      };
    };
    void start();
    return () => {
      gone = true;
      stop?.();
    };
  }, [canvas, design, seed, size]);

  return (
    <canvas
      ref={canvas}
      {...stylex.props(
        styles.picture(wide, left, top),
        !drawn && styles.hidden
      )}
    />
  );
};

const share = (of: number): string => `${(of * 100).toFixed(1)}%`;

/** What is in its place until its still is there. */
const Drop = ({
  design,
  asleep,
  gone,
}: {
  design: HeadDesign;
  asleep: boolean;
  gone: boolean;
}) => {
  const { colours, head } = design;
  const [, light, , deep] = asleep ? silver : colours;
  const { wide, high, y } = head.bare;
  return (
    <span
      {...stylex.props(
        styles.drop(light, deep),
        styles.over(
          share((1 - wide) / 2),
          share((1 - high) / 2 + y),
          share(wide),
          share(high)
        ),
        gone && styles.gone
      )}
    />
  );
};

/** One still over the box, its light round it. */
const Still = ({
  picture,
  side,
  style,
}: {
  picture: string | undefined;
  side: number;
  style: stylex.StyleXStyles;
}) => {
  const { wide, at } = stillIn(side);
  return picture === undefined ? null : (
    <img
      alt=""
      decoding="sync"
      draggable={false}
      src={picture}
      {...stylex.props(styles.picture(wide, at, at), style)}
    />
  );
};

/** Whether its still had to be drawn as it came; if so, it comes in softly. */
const useFirst = (still: string | undefined): boolean => {
  // oxlint-disable-next-line react/hook-use-state -- as it was when it came, never told anew
  const [first] = useState(still === undefined);
  return first;
};

/** Asleep: without its colour, its eyes closed, and half open while it is pointed at. */
const Sleeping = ({
  design,
  side,
  stays,
  pointed,
}: {
  design: HeadDesign;
  side: number;
  stays: boolean;
  pointed: boolean;
}) => {
  const shut = useStill(design, "shut", side, stays);
  const half = useStill(design, "half", pointed ? side : 0, stays);
  const first = useFirst(shut);
  return (
    <>
      {first ? <Drop asleep design={design} gone={shut !== undefined} /> : null}
      <Still picture={shut} side={side} style={first && styles.first} />
      <Still
        picture={half}
        side={side}
        style={[styles.lid, pointed && styles.lifted]}
      />
    </>
  );
};

/** Awake: its still, and over it the head that moves, for as long as it does. */
const Awake = ({
  design,
  side,
  stays,
  pointed,
  working,
  beside,
}: {
  design: HeadDesign;
  side: number;
  stays: boolean;
  pointed: boolean;
  working: boolean;
  beside: string | undefined;
}) => {
  const still = useStill(design, "open", side, stays);
  const reduced = useReducedMotion();
  const first = useFirst(still);
  /** In another look it stays as it was until that is drawn. */
  const [shown, setShown] = useState(still);
  if (still !== undefined && still !== shown) {
    setShown(still);
  }
  // It goes on until it is back as it was, a moment after the pointer left.
  const [moving, setMoving] = useState(false);
  /** What moves: another look or another size starts anew from its own still. */
  const mover = `${design.name}-${side}`;
  /** The one that was last drawn moving. */
  const [drawn, setDrawn] = useState("");
  if (!moving && !reduced && (pointed || working)) {
    setMoving(true);
  }
  if (moving && reduced) {
    // Back to its still at once.
    setMoving(false);
    setDrawn("");
  }
  return (
    <>
      {first ? (
        <Drop asleep={false} design={design} gone={shown !== undefined} />
      ) : null}
      <Still
        picture={shown}
        side={side}
        style={[first && styles.first, drawn === mover && styles.hidden]}
      />
      {moving && still !== undefined ? (
        <MovingHead
          beside={beside}
          design={design}
          key={mover}
          onDrawn={() => {
            setDrawn(mover);
          }}
          onRest={() => {
            setMoving(false);
            setDrawn("");
          }}
          pointed={pointed}
          side={side}
          working={working}
        />
      ) : null}
    </>
  );
};

/** A Soul's head. */
export const SoulHead = ({
  look,
  mood = "watching",
  size = "md",
  beside,
  tried = false,
  pointable = true,
}: {
  /** Stephen has no stored look: his is his alone. */
  look: Look | "stephen";
  mood?: Mood;
  size?: keyof typeof sizes;
  /** What it says it does, in the words beside it: it glances at new ones, and over a wait turns into dots. */
  beside?: string | undefined;
  /** A look that is only tried on: its stills aren't kept past this page. */
  tried?: boolean;
  /** Whether it answers the pointer, on it or on the row it stands in. */
  pointable?: boolean;
}) => {
  const box = useRef<HTMLSpanElement>(null);
  const side = useSide(box);
  const pointed = usePointed(box, pointable);
  const plain = usePlain();
  const asleep = mood === "paused";
  const design = look === "stephen" ? stephen : designOf(look);
  let head = null;
  if (plain) {
    head = <PlainHead asleep={asleep} colours={design.colours} />;
  } else if (side > 0) {
    head = asleep ? (
      <Sleeping design={design} pointed={pointed} side={side} stays={!tried} />
    ) : (
      <Awake
        beside={beside}
        design={design}
        pointed={pointed}
        side={side}
        stays={!tried}
        working={mood === "working"}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      data-soul={design.name}
      data-mood={mood}
      data-slot="soul-head"
      ref={box}
      {...stylex.props(styles.box, sizes[size], asleep && styles.sleep)}
    >
      {head}
    </span>
  );
};
