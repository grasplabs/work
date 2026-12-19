import { media } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { playSnap, snapBeats } from "./snap.ts";
import film from "./stephen-snap.webp";
import type { SummaryPoint } from "./summary-points.ts";

// He changes a card himself: he says so, raises his hand and snaps his fingers, and the card spins
// round with its new words. The facts behind it changed at once; only what shows waits for him.

/** He says what he is about to do, and then does it, in ms. */
const sayingMs = 750;

interface Snap {
  was: SummaryPoint[];
  /** He says so; his fingers go and the spark flies; the cards have their new words. */
  at: "says" | "conjures" | "lands";
}

/** What one snap does to the cards: which say something else, which are new, which go. */
const doneTo = (was: SummaryPoint[], now: SummaryPoint[]) => {
  const before = new Map(was.map(({ id, text }) => [id, text]));
  const after = new Set(now.map(({ id }) => id));
  const added = now.filter(({ id }) => !before.has(id));
  const changed = now.filter(
    ({ id, text }) => before.has(id) && before.get(id) !== text
  );
  const gone = was.filter(({ id }) => !after.has(id));
  return {
    added,
    changed: changed.length,
    gone: gone.length,
    ids: new Set([...added, ...changed, ...gone].map(({ id }) => id)),
  };
};

/**
 * The snap that plays, if one does. `rewritten` is how the points stood before he changed them, new
 * each time he does; `ready` whether the cards are there to see it on. What he changes while one
 * plays comes along with it. Asked for less motion as it plays, it is over at once.
 */
export const useSnap = (
  points: SummaryPoint[] | null,
  rewritten: { was: SummaryPoint[] } | null,
  ready: boolean
) => {
  const reduced = useReducedMotion();
  const [seen, setSeen] = useState(rewritten);
  const [snap, setSnap] = useState<Snap | null>(null);
  if (seen !== rewritten) {
    setSeen(rewritten);
    if (rewritten !== null && ready && !reduced && snap === null) {
      setSnap({ was: rewritten.was, at: "says" });
    }
  }
  if (reduced && snap !== null) {
    setSnap(null);
  }
  const was = snap?.was;
  useEffect(() => {
    if (was === undefined) {
      return nothing;
    }
    const timers = [
      window.setTimeout(() => {
        setSnap({ was, at: "conjures" });
      }, sayingMs),
      window.setTimeout(() => {
        setSnap({ was, at: "lands" });
      }, sayingMs + snapBeats.swap),
      window.setTimeout(() => {
        setSnap(null);
      }, sayingMs + snapBeats.done),
    ];
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [was]);
  if (snap === null || points === null || !ready) {
    return null;
  }
  const done = doneTo(snap.was, points);
  return {
    ...done,
    at: snap.at,
    // A new one has its place from the start, and shows as he snaps.
    shown: snap.at === "lands" ? points : [...snap.was, ...done.added],
  };
};

export type Snapping = NonNullable<ReturnType<typeof useSnap>>;

/** His hand is up, or just was. */
export const isSnapping = (snap: Snapping | null) =>
  snap !== null && snap.at !== "says";

/** He is about to change a card: until he has, its old words show. */
export const isAbout = (snap: Snapping | null) =>
  snap !== null && snap.at !== "lands";

// From far enough off that the near edge never grows in under the title above.
const edgeOn = "perspective(2200px) rotateY(90deg)";
const turns = snapBeats.done - snapBeats.hit;
const until = (ms: number) => (ms - snapBeats.hit) / turns;

/**
 * What the snap does to one card: it spins round as the spark lands, away from them, and back with
 * its new words.
 */
export const useTurn = (id: string, snap: Snapping | null) => {
  const card = useRef<HTMLLIElement>(null);
  const at = snap?.ids.has(id) === true ? snap.at : null;
  const spinning = at === "conjures" || at === "lands";
  useLayoutEffect(() => {
    if (!spinning) {
      return nothing;
    }
    const spin = card.current?.animate(
      [
        { transform: "perspective(2200px) rotateY(0deg)", easing: "ease-in" },
        // Edge on for a moment, so the words are never seen to change.
        { transform: edgeOn, offset: until(snapBeats.swap - 25) },
        {
          transform: edgeOn.replace("90deg", "-90deg"),
          offset: until(snapBeats.swap + 25),
          easing: "cubic-bezier(.2, .7, .3, 1)",
        },
        {
          transform: "perspective(2200px) rotateY(20deg) scale(1.03)",
          offset: until(snapBeats.swap + 330),
          easing: "ease-in-out",
        },
        {
          transform: "perspective(2200px) rotateY(-6deg) scale(1.01)",
          offset: until(snapBeats.swap + 560),
          easing: "ease-in-out",
        },
        { transform: "perspective(2200px) rotateY(0deg)" },
      ],
      { delay: snapBeats.hit, duration: turns }
    );
    return () => {
      spin?.finish();
    };
  }, [spinning]);
  return {
    card,
    turning: at === null ? undefined : "",
    landed: at === "lands",
    /** A new one, until it comes round. */
    unseen:
      at !== null &&
      at !== "lands" &&
      snap?.added.some((point) => point.id === id) === true,
  };
};

const raise = stylex.keyframes({
  "0%": { opacity: 0, transform: "translateY(58%) rotate(34deg) scale(.4)" },
  "9%": { opacity: 1 },
  "17%": { transform: "translateY(-7%) rotate(-7deg) scale(1.06)" },
  "24%": { transform: "none" },
  // He strains, and it goes.
  "41.67%": { transform: "rotate(6deg) scale(.95)" },
  "47%": { transform: "translateY(-5%) rotate(-13deg) scale(1.14)" },
  "54%": { transform: "rotate(-4deg)" },
  "80%": { opacity: 1, transform: "rotate(-4deg)" },
  "100%": { opacity: 0, transform: "translateY(52%) rotate(24deg) scale(.4)" },
});
// The eight frames, side by side: pressed, straining, and open within a blink of the snap.
const roll = stylex.keyframes({
  "0%": { transform: "translateX(0)" },
  "24%": { transform: "translateX(-12.5%)" },
  "30%": { transform: "translateX(-25%)" },
  "35%": { transform: "translateX(-37.5%)" },
  "41.67%": { transform: "translateX(-50%)" },
  "44%": { transform: "translateX(-62.5%)" },
  "46%": { transform: "translateX(-75%)" },
  "52%": { transform: "translateX(-87.5%)" },
  "100%": { transform: "translateX(-87.5%)" },
});
const sweep = stylex.keyframes({
  from: { transform: "translateX(-110%) skewX(-18deg)" },
  to: { transform: "translateX(260%) skewX(-18deg)" },
});
/** As long as his hand is up: the snap falls at 500 of it (`snapBeats`). */
const handMs = "1200ms";

const styles = stylex.create({
  // Up behind him on the side of the cards, clear of his cloud.
  hand: {
    position: "absolute",
    insetBlockEnd: { default: "63px", [media.sm]: "82px" },
    insetInlineStart: { default: "-8px", [media.sm]: "-10px" },
    width: { default: "34px", [media.sm]: "44px" },
    height: { default: "34px", [media.sm]: "44px" },
    pointerEvents: "none",
  },
  fingers: {
    display: "block",
    overflow: "hidden",
    height: "100%",
    opacity: 0,
    transformOrigin: "28% 36%",
  },
  raised: {
    animationName: raise,
    animationDuration: handMs,
    animationTimingFunction: "ease-out",
  },
  film: {
    display: "block",
    width: "800%",
    maxWidth: "none",
    height: "100%",
  },
  rolling: {
    animationName: roll,
    animationDuration: handMs,
    animationTimingFunction: "step-end",
    animationFillMode: "forwards",
  },
  sky: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    zIndex: 3,
    pointerEvents: "none",
  },
  gloss: {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    borderStartStartRadius: "24px",
    borderStartEndRadius: "24px",
    pointerEvents: "none",
  },
  shine: {
    position: "absolute",
    insetBlock: 0,
    insetInlineStart: 0,
    width: "45%",
    backgroundImage:
      "linear-gradient(90deg, transparent, oklch(100% 0 0 / .7), transparent)",
    transform: "translateX(-110%)",
    animationName: sweep,
    animationDuration: "620ms",
    animationDelay: "160ms",
    animationTimingFunction: "ease-in-out",
    animationFillMode: "backwards",
  },
});

/** Two fingers of his, up behind him; there while he may need them, so their film is in by then. */
export const SnappingHand = ({ up }: { up: boolean }) => (
  <span aria-hidden="true" data-hand="" {...stylex.props(styles.hand)}>
    <span {...stylex.props(styles.fingers, up && styles.raised)}>
      <img
        alt=""
        draggable={false}
        src={film}
        {...stylex.props(styles.film, up && styles.rolling)}
      />
    </span>
  </span>
);

/** The light over the picture of a card that has just come round. */
export const Gloss = ({ on }: { on: boolean }) =>
  on ? (
    <span aria-hidden="true" {...stylex.props(styles.gloss)}>
      <span {...stylex.props(styles.shine)} />
    </span>
  ) : null;

/** Over the page while he snaps: the spark from his fingers to each card that is in view. */
const Sky = () => {
  const sky = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = sky.current;
    const room = canvas?.parentElement;
    const hand = room?.querySelector("[data-hand]");
    if (!canvas || !room || !hand?.parentElement) {
      return nothing;
    }
    const page = canvas.getBoundingClientRect();
    const him = hand.parentElement.getBoundingClientRect();
    // The film pivots about the pressed fingertips inside this fixed box.
    const box = hand.getBoundingClientRect();
    const cards = [...room.querySelectorAll("[data-turning]")]
      .map((card) => card.getBoundingClientRect())
      .filter((card) => card.bottom > page.top && card.top < him.top)
      .map((card) => ({
        x: card.x - page.x,
        y: card.y - page.y,
        width: card.width,
        height: card.height,
      }));
    return playSnap(
      canvas,
      {
        x: box.x - page.x + box.width * 0.28,
        y: box.y - page.y + box.height * 0.36,
      },
      cards
    );
  }, []);
  return <canvas ref={sky} aria-hidden="true" {...stylex.props(styles.sky)} />;
};

export const SnapSky = ({ on }: { on: boolean }) => (on ? <Sky /> : null);
