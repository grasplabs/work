import type { Look } from "@grasp-os/souls/design";
import { designOf } from "@grasp-os/souls/design";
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
import { placeIn, settled, useStill } from "./stills.ts";
import { usePointed } from "./use-pointed.ts";

// The one head a Soul has wherever only its head stands: a row, a chip, a
// message, a picker. At rest it is a still (stills.ts); under the pointer,
// and while the Soul is writing, the same head moves in the same place. It is
// decoration: the words beside it always say its name and what it does.

/** What a Soul is doing: paused it sleeps, working it moves by itself. */
export type Mood = "paused" | "watching" | "working";

/** One that only answers the pointer starts nothing of its own. */
const NEVER_S = 1e6;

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
  still: {
    position: "absolute",
    inset: 0,
    display: "block",
    width: "100%",
    height: "100%",
    maxWidth: "none",
  },
  // The first time ever a look is shown it has to be drawn: then it comes in softly.
  first: {
    animationName: appear,
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  hidden: { visibility: "hidden" },
  asleep: { filter: "grayscale(1)" },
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
  canvas: (side: number, left: number, top: number) => ({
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
  /** Before a name on a small badge. */
  "2xs": { width: "0.875rem", height: "0.875rem" },
  sm: { width: "1.75rem", height: "1.75rem" },
  pick: { width: "2rem", height: "2rem" },
  md: { width: "2.5rem", height: "2.5rem" },
  lg: { width: "3.5rem", height: "3.5rem" },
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

/** Each head acts at its own moment. */
export const useSeed = (): number => {
  let seed = 7;
  for (const letter of useId()) {
    seed = (seed * 31 + (letter.codePointAt(0) ?? 0)) % 9973;
  }
  return seed;
};

/** The head in motion, over its still: it starts as the still is, and ends as it. */
const MovingHead = ({
  look: { shape, hue },
  side,
  pointed,
  working,
  onDrawn,
  onRest,
}: {
  look: Look;
  side: number;
  pointed: boolean;
  working: boolean;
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
  const { size, wide, left, top } = placeIn({ shape, hue }, side);

  useEffect(() => {
    if (drawn) {
      moving.current?.live(pointed || working);
      if (pointed && moving.current?.act === null) {
        moving.current.do("notice");
      }
    }
  }, [pointed, working, drawn]);

  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    const start = async () => {
      const drawing = await loadDrawing();
      const at = canvas.current;
      if (gone || drawing === null || at === null) {
        return;
      }
      const head = drawing.mountHead(designOf({ shape, hue }), { seed });
      const paper = { canvas: at, size, drawn: false };
      moving.current = head;
      let ready = false;
      let shown = false;
      const leave = drawing.onStage(at, (seconds) => {
        if (ready) {
          head.step(shown ? seconds : 0);
        } else {
          // To where its still was drawn, so that the one becomes the other unseen.
          ready = settled(head);
          head.quiet(working ? 0.6 + (seed % 10) * 0.42 : NEVER_S);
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
  }, [canvas, shape, hue, seed, size, working]);

  return (
    <canvas
      ref={canvas}
      {...stylex.props(styles.canvas(wide, left, top), !drawn && styles.hidden)}
    />
  );
};

/** One still over the box. */
const Still = ({
  picture,
  style,
}: {
  picture: string | undefined;
  style: stylex.StyleXStyles;
}) =>
  picture === undefined ? null : (
    <img
      alt=""
      decoding="sync"
      draggable={false}
      src={picture}
      {...stylex.props(styles.still, style)}
    />
  );

/** Asleep: grey, its eyes closed, and half open while it is pointed at. */
const Sleeping = ({
  look,
  side,
  pointed,
}: {
  look: Look;
  side: number;
  pointed: boolean;
}) => {
  const shut = useStill(look, "shut", side);
  const half = useStill(look, "half", pointed ? side : 0);
  return (
    <>
      <Still picture={shut} style={styles.asleep} />
      <Still
        picture={half}
        style={[styles.asleep, styles.lid, pointed && styles.lifted]}
      />
    </>
  );
};

/** Awake: its still, and over it the head that moves, for as long as it does. */
const Awake = ({
  look,
  side,
  pointed,
  working,
}: {
  look: Look;
  side: number;
  pointed: boolean;
  working: boolean;
}) => {
  const still = useStill(look, "open", side);
  const reduced = useReducedMotion();
  // Whether its still was there as it came; if not, it comes in softly.
  // oxlint-disable-next-line react/hook-use-state -- as it was when it came, never told anew
  const [first] = useState(still === undefined);
  // It goes on until it is back as it was, a moment after the pointer left.
  const [moving, setMoving] = useState(false);
  const [drawn, setDrawn] = useState(false);
  if (!moving && !reduced && (pointed || working)) {
    setMoving(true);
  }
  return (
    <>
      <Still
        picture={still}
        style={[first && styles.first, drawn && styles.hidden]}
      />
      {moving && still !== undefined ? (
        <MovingHead
          look={look}
          onDrawn={() => {
            setDrawn(true);
          }}
          onRest={() => {
            setMoving(false);
            setDrawn(false);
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
}: {
  look: Look;
  mood?: Mood;
  size?: keyof typeof sizes;
}) => {
  const box = useRef<HTMLSpanElement>(null);
  const side = useSide(box);
  const pointed = usePointed(box);
  const plain = usePlain();
  const asleep = mood === "paused";
  const { shape, hue } = look;
  let head = null;
  if (plain) {
    head = <PlainHead asleep={asleep} look={look} />;
  } else if (side > 0) {
    head = asleep ? (
      <Sleeping look={look} pointed={pointed} side={side} />
    ) : (
      // Another look starts anew from its own still.
      <Awake
        key={`${shape}-${hue}`}
        look={look}
        pointed={pointed}
        side={side}
        working={mood === "working"}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      data-hue={hue}
      data-mood={mood}
      data-shape={shape}
      data-slot="soul-head"
      ref={box}
      {...stylex.props(styles.box, sizes[size], asleep && styles.sleep)}
    >
      {head}
    </span>
  );
};
