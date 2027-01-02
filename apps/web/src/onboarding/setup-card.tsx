import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { PointerEvent, ReactNode } from "react";
import { createPortal } from "react-dom";

import { face } from "../interview/face.stylex.ts";
import { cardWide, NARROW, stephen } from "../interview/stage/stephen.ts";
import { fits, room } from "../interview/talk.stylex.ts";
import { reacts } from "./reactions.ts";
import { oncePerDoubleClick, useEnterGoesOn } from "./step-keys.ts";
import { spokenStep, useSayOnce } from "./step-say.ts";

// The one card of the setup, a pane of glass before Stephen. It stands for
// the whole setup: a step changes what is on it, and it glides to the new
// place and size rather than being another card. At its foot one button
// stays where it is from step to step; only its words change.

/** Where the card stands: low in the middle, Stephen over it, or beside him (on a phone a sheet at the bottom). */
export type CardPlace = "low" | "beside";

const low = "@container interview (height < 36rem)";
/** How long the card takes to its new place, in ms. */
const glideMs = 300;
/** And where it grows wider, or back: it has further to go. */
const growMs = 480;

const comes = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(10px)" },
});
const comesBack = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(-10px)" },
});

// The card's heights (`cqh`) are of the room under the header, and under an
// error over it (setup-frame.tsx's `main`): it never reaches past that.
const styles = stylex.create({
  card: {
    position: "absolute",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    width: "var(--card-wide)",
    height: "fit-content",
    maxHeight: "var(--card-most)",
    overflow: "hidden",
    borderRadius: "28px",
    color: face.ink,
    backgroundColor: { default: face.glass, [media.forcedColors]: "Canvas" },
    boxShadow: `${face.edge}, ${face.lift}`,
    backdropFilter: face.blur,
  },
  low: {
    "--card-wide": "min(34rem, calc(100cqw - 24px))",
    "--card-most": {
      default: "calc(95cqh - 4px)",
      [fits.narrow]: "calc(100cqh - max(12px, env(safe-area-inset-bottom)))",
      [low]: "calc(100cqh - 12px)",
    },
    insetInlineStart: "calc((100cqw - var(--card-wide)) / 2)",
    insetBlockEnd: {
      default: "5cqh",
      [fits.narrow]: "max(12px, env(safe-area-inset-bottom))",
      [low]: "12px",
    },
  },
  beside: {
    "--card-wide": { default: room.paneWide, [fits.narrow]: "100cqw" },
    "--card-most": {
      default: "calc(100cqh - 28px)",
      // Two thirds of the whole window, the header over it counted: he stands in the rest.
      [fits.narrow]: { default: "calc(67cqh + 39px)", [low]: "100cqh" },
    },
    insetInlineEnd: { default: "34px", [fits.narrow]: 0 },
    insetBlockStart: { default: 0, [fits.narrow]: "auto" },
    insetBlockEnd: { default: "28px", [fits.narrow]: 0 },
    marginBlock: { default: "auto", [fits.narrow]: 0 },
    borderRadius: { default: "28px", [fits.narrow]: "28px 28px 0 0" },
    backgroundColor: {
      default: "rgb(255 255 255 / 0.72)",
      [fits.narrow]: "rgb(255 255 255 / 0.84)",
      [media.forcedColors]: "Canvas",
    },
  },
  // What asks for more room than beside him gets it from his side: the card grows out to there.
  wide: {
    "--card-wide": {
      default: `max(${room.paneWide}, min(760px, 54cqw))`,
      [fits.narrow]: "100cqw",
    },
  },
  // What is more than the card may hold scrolls in it, over the foot, which stays.
  scroller: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "auto",
    minHeight: 0,
    overflowX: "hidden",
    overflowY: "auto",
    scrollbarWidth: "none",
  },
  // As wide as the card will be, so nothing on it wraps anew while the card glides.
  inner: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    width: "var(--card-wide)",
  },
  // A list that scrolls in itself takes what the title and the foot leave it.
  // A low window (a phone on its side) leaves it too little: there the whole card scrolls.
  fills: (foot: number) => ({
    maxHeight: {
      default: `calc(var(--card-most) - ${foot}px)`,
      [low]: "none",
    },
  }),
  foot: {
    flexShrink: 0,
    boxSizing: "border-box",
    width: "var(--card-wide)",
    paddingInline: { default: space["6"], [fits.narrow]: space["4"] },
    paddingBlockStart: { default: space["4"], ":empty": 0 },
    paddingBlockEnd: {
      default: "20px",
      ":empty": 0,
      [fits.narrow]: {
        default: "max(14px, env(safe-area-inset-bottom))",
        ":empty": 0,
      },
    },
  },
  // Damsko's own sizes, beside each other; on a phone each as wide as the card, one over the other.
  ways: {
    display: "flex",
    flexDirection: { default: "row", [fits.narrow]: "column" },
    flexWrap: { default: "wrap", [fits.narrow]: "nowrap" },
    alignItems: { default: "center", [fits.narrow]: "stretch" },
    gap: space["1"],
  },
  waysCentred: { justifyContent: "center" },
  step: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    boxSizing: "border-box",
    minHeight: 0,
    paddingInline: { default: space["6"], [fits.narrow]: space["4"] },
    paddingBlockStart: { default: space["6"], [fits.narrow]: "20px" },
    paddingBlockEnd: "4px",
  },
  centred: { alignItems: "center", textAlign: "center" },
  // One after the other, a breath apart; on the way back from above.
  part: {
    flexShrink: 0,
    boxSizing: "border-box",
    width: "100%",
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: "300ms",
    animationTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
    animationFillMode: "backwards",
  },
  second: { animationDelay: "50ms" },
  back: {
    animationName: { default: comesBack, [media.reducedMotion]: "none" },
  },
  takes: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 1,
    minHeight: 0,
  },
  head: { display: "grid", gap: "6px", textWrap: "pretty" },
  headCentred: { textWrap: "balance" },
  ask: { display: "flex", flexDirection: "column", gap: space["3"] },
});

/** Where the step's way on stands, at the card's foot. */
const CardFoot = createContext<HTMLElement | null>(null);

/** Gives the card more room for as long as the step on it asks for it. */
const CardRoom = createContext<(wide: boolean) => void>(() => {
  // No card to widen.
});

/** The step was come back to: it arrives from the other side. */
const CardBack = createContext(false);

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const rectIn = (card: HTMLElement): Rect => {
  const { left, top, width, height } = card.getBoundingClientRect();
  const from = card.offsetParent?.getBoundingClientRect();
  return {
    left: left - (from?.left ?? 0),
    top: top - (from?.top ?? 0),
    width,
    height,
  };
};
const px = ({ left, top, width, height }: Rect): Keyframe => ({
  left: `${left}px`,
  top: `${top}px`,
  width: `${width}px`,
  height: `${height}px`,
  right: "auto",
  bottom: "auto",
  margin: "0",
});
const apart = (a: Rect, b: Rect): boolean =>
  Math.abs(a.left - b.left) +
    Math.abs(a.top - b.top) +
    Math.abs(a.width - b.width) +
    Math.abs(a.height - b.height) >
  2;

/**
 * Has the card glide to its new place and size whenever what stands on it
 * asks for another: from where it is seen now, even halfway there. Another
 * window, or a keyboard over it, moves it at once.
 */
const glides = (
  card: HTMLElement,
  parts: readonly (Element | null)[]
): (() => void) => {
  let last: Rect | null = null;
  let within = { width: 0, height: 0 };
  let moving: Animation | null = null;
  const look = () => {
    const seen = moving === null ? last : rectIn(card);
    moving?.cancel();
    moving = null;
    const to = rectIn(card);
    const grows = seen !== null && Math.abs(seen.width - to.width) > 2;
    const around = {
      width: card.offsetParent?.clientWidth ?? 0,
      height: card.offsetParent?.clientHeight ?? 0,
    };
    const resized =
      around.width !== within.width || around.height !== within.height;
    within = around;
    last = to;
    // He makes way for the card as it will be.
    stephen.besides(card.dataset.place === "beside" ? card.offsetWidth : null);
    if (
      seen === null ||
      resized ||
      !apart(seen, to) ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      // Not every browser a test runs in animates.
      typeof card.animate !== "function"
    ) {
      return;
    }
    const move = card.animate([px(seen), px(to)], {
      duration: grows ? growMs : glideMs,
      easing: grows
        ? "cubic-bezier(0.3, 0.7, 0.1, 1)"
        : "cubic-bezier(0.2, 0.8, 0.2, 1)",
    });
    moving = move;
    move.addEventListener("finish", () => {
      if (moving === move) {
        moving = null;
      }
    });
  };
  const sized = new ResizeObserver(look);
  for (const part of [card.offsetParent, ...parts]) {
    if (part !== null) {
      sized.observe(part);
    }
  }
  return () => {
    sized.disconnect();
    moving?.cancel();
  };
};

const bound = (n: number): number => Math.max(-1, Math.min(1, n));

/** His eyes go along with the pointer over the card, and back to whoever sits across from him. */
const watches = (event: PointerEvent): void => {
  if (event.pointerType !== "mouse") {
    return;
  }
  const { innerWidth: width, innerHeight: height } = window;
  const beside = width >= NARROW;
  const his = beside ? (width - cardWide(width)) / 2 : width / 2;
  stephen.watches({
    x: bound((event.clientX - his) / (width / 2)),
    y: bound((event.clientY - height * 0.42) / (height / 2)),
    on: 0.42,
  });
};

/** The card, and on it the step (`children`), keyed by the step so each arrives anew. */
export const SetupCard = ({
  place,
  back,
  children,
}: {
  place: CardPlace;
  /** The step on it was come back to. */
  back: boolean;
  children: ReactNode;
}) => {
  const card = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const [footHigh, setFootHigh] = useState(0);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const at = card.current;
    if (at === null || foot === null) {
      return () => {
        // Nothing stands yet.
      };
    }
    const sized = new ResizeObserver(() => {
      setFootHigh(foot.offsetHeight);
    });
    sized.observe(foot);
    stephen.over(at);
    const stop = glides(at, [inner.current, foot]);
    return () => {
      sized.disconnect();
      stop();
      stephen.over(null);
      stephen.besides(null);
      stephen.watches(null);
    };
  }, [foot]);
  return (
    <div
      data-place={place}
      data-setup-card=""
      ref={card}
      onClickCapture={(event) => {
        reacts(event.target);
      }}
      onPointerLeave={() => {
        stephen.watches(null);
      }}
      onPointerMove={watches}
      {...stylex.props(
        styles.card,
        styles[place],
        place === "beside" && wide && styles.wide
      )}
    >
      <div {...stylex.props(styles.scroller)}>
        <div
          ref={inner}
          {...stylex.props(styles.inner, styles.fills(footHigh))}
        >
          <CardFoot value={foot}>
            <CardRoom value={setWide}>
              <CardBack value={back}>{children}</CardBack>
            </CardRoom>
          </CardFoot>
        </div>
      </div>
      <div ref={setFoot} {...stylex.props(styles.foot)} />
    </div>
  );
};

/**
 * A step's ways on, at the card's foot: its one button, and beside it a
 * lesser way, as large and quieter (Ruben: "waarom staat het niet gewoon
 * hiernaast"). The next step's stands in the same place, so the second press of a double click does nothing.
 */
const Ways = ({
  centred,
  children,
}: {
  centred: boolean;
  children: ReactNode;
}) => {
  const foot = use(CardFoot);
  const ref = useEnterGoesOn();
  return foot === null
    ? null
    : createPortal(
        <div
          ref={ref}
          onClickCapture={oncePerDoubleClick}
          {...stylex.props(styles.ways, centred && styles.waysCentred)}
        >
          {children}
        </div>,
        foot
      );
};

/**
 * One step on the card: the serif title in Stephen's voice (he says it, and
 * its line, as the step first arrives), a line under it where it tells
 * something the screen doesn't, what the step asks, and at the card's foot
 * its way on.
 */
export const CardStep = ({
  title,
  body = null,
  centred = false,
  fills = false,
  wide = false,
  silent = false,
  spoken,
  children,
  end,
}: {
  title: string;
  body?: ReactNode;
  /** Its few words in the middle: a greeting, or a wait. */
  centred?: boolean;
  /** What it asks holds a list that scrolls in itself: the title and the foot stay in sight. */
  fills?: boolean;
  /** It asks for more room than the card has beside him: the card grows out to his side. */
  wide?: boolean;
  /** Not said as it arrives: the step's own work began before he got to it, which he answers instead. */
  silent?: boolean;
  /** What Stephen says as the step arrives, in his own words; without it the title and its line. */
  spoken?: string;
  children?: ReactNode;
  end?: ReactNode;
}) => {
  useSayOnce(spoken ?? spokenStep(title, body), 250, !silent);
  const back = use(CardBack);
  const widen = use(CardRoom);
  useLayoutEffect(() => {
    widen(wide);
    return () => {
      widen(false);
    };
  }, [widen, wide]);
  // Another step starts at its top, however far the one before was scrolled.
  const step = useRef<HTMLElement>(null);
  const toTop = useEffectEvent(() => {
    step.current?.parentElement?.parentElement?.scrollTo({ top: 0 });
  });
  useEffect(() => {
    toTop();
  }, []);
  return (
    <section
      ref={step}
      {...stylex.props(styles.step, centred && styles.centred)}
    >
      <div
        {...stylex.props(
          styles.part,
          back && styles.back,
          styles.head,
          centred && styles.headCentred
        )}
      >
        <Heading level={1} size="xl">
          {title}
        </Heading>
        {typeof body === "string" ? <Text color="muted">{body}</Text> : body}
      </div>
      {children === undefined || children === null ? null : (
        <div
          {...stylex.props(
            styles.part,
            styles.second,
            back && styles.back,
            styles.ask,
            fills && styles.takes
          )}
        >
          {children}
        </div>
      )}
      {end === undefined || end === null ? null : (
        <Ways centred={centred}>{end}</Ways>
      )}
    </section>
  );
};
