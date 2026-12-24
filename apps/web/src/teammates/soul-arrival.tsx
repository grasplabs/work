import { createArrival } from "@grasp-os/souls/arrival";
import type { Scene } from "@grasp-os/souls/arrival";
import type { Entrance, LookName, SoulDesign } from "@grasp-os/souls/draw";
import { duration } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef } from "react";

// What is round a Soul as it comes in on its page: the room it is in, which
// takes on what it feels, and the dust in the air. It follows the same camera
// as the Soul itself, whose shadow and light on the floor are its own, and
// ends as the page's own stage under it.

/** The room is this high in the units everything in it is measured in. */
const ROOM = 500;
const units = (count: number) => `calc(${count} * var(--room) / ${ROOM})`;
/** How far the night goes on past the stage's sides, for a camera further off, and past its top and bottom. */
const BEYOND = 5;
const OVER = 120;
/** The middle of the light in the room, from the edge of what it is painted on. */
const LIT = `calc(var(--home) + ${BEYOND}cqw)`;

const styles = stylex.create({
  room: {
    position: "absolute",
    insetInline: 0,
    insetBlockEnd: 0,
    height: "var(--room)",
    pointerEvents: "none",
    transitionProperty: "opacity",
    transitionDuration: duration.popup,
    transitionTimingFunction: "ease-out",
  },
  unseen: { opacity: 0 },
  air: { zIndex: 1 },
  // As near as the camera is, about where the Soul stands.
  near: {
    position: "absolute",
    inset: 0,
    transformOrigin: "var(--home) 50%",
    willChange: "transform",
  },
  light: {
    position: "absolute",
    insetInline: `${-BEYOND}cqw`,
    insetBlock: units(-OVER),
  },
  night: (light: string, middle: string, deep: string) => ({
    backgroundImage: [
      `radial-gradient(${units(570)} ${units(370)} at ${LIT} ${units(350)}, color-mix(in oklab, ${middle} 62%, transparent), transparent 75%)`,
      `radial-gradient(${units(1100)} ${units(210)} at ${LIT} ${units(645)}, color-mix(in oklab, ${light} 46%, transparent), transparent 70%)`,
      `linear-gradient(color-mix(in oklab, ${deep}, #07060f 66%) ${units(120)}, color-mix(in oklab, ${middle}, #07060f 38%) ${units(620)})`,
    ].join(", "),
  }),
  mood: {
    opacity: 0,
    willChange: "opacity",
    backgroundImage: `radial-gradient(${units(620)} ${units(400)} at ${LIT} ${units(370)}, color-mix(in oklab, var(--felt) 70%, transparent), transparent 78%), radial-gradient(${units(1200)} ${units(230)} at ${LIT} ${units(645)}, color-mix(in oklab, var(--felt) 60%, transparent), transparent 72%)`,
  },
  /** Where the Soul stands. */
  home: { position: "absolute", insetInlineStart: "var(--home)" },
  dust: { display: "block", width: "100%", height: "100%" },
});

/** The dust in the air, the same on every stage: where, how near, and when it glows and how fast it rises. */
const dust = (() => {
  let seed = 7;
  const next = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  return Array.from({ length: 120 }, () => ({
    x: next(),
    y: next() * ROOM,
    near: 0.35 + next() * 1.3,
    beat: next() * 6.28,
    pace: 4 + next() * 9,
  }));
})();
/** One for so many units of the room's width. */
const APART = 26;

const drawDust = (air: HTMLCanvasElement, home: number, { t, near }: Scene) => {
  const paper = air.getContext("2d");
  const { clientWidth, clientHeight } = air;
  if (paper === null || clientHeight === 0) {
    return;
  }
  const sharp = Math.min(2, devicePixelRatio);
  const [width, height] = [
    Math.round(clientWidth * sharp),
    Math.round(clientHeight * sharp),
  ];
  if (air.width !== width || air.height !== height) {
    air.width = width;
    air.height = height;
  }
  const unit = height / ROOM;
  const wide = width / unit;
  const at = (home * sharp) / unit;
  paper.setTransform(unit, 0, 0, unit, 0, 0);
  paper.clearRect(0, 0, wide, ROOM);
  paper.fillStyle = "#fff";
  // It comes up with the night.
  const light = Math.min(1, t / 1.4);
  for (const mote of dust.slice(0, Math.round(wide / APART))) {
    const zoom = 1 + (near - 1) * mote.near;
    const x = mote.x * wide + Math.sin(t * 0.4 + mote.beat) * 14;
    const y = (((mote.y - t * mote.pace) % ROOM) + ROOM) % ROOM;
    paper.globalAlpha =
      (0.16 + 0.3 * Math.abs(Math.sin(t * 0.7 + mote.beat))) * light;
    paper.beginPath();
    paper.arc(
      at + (x - at) * zoom,
      ROOM / 2 + (y - ROOM / 2) * zoom,
      (0.7 + mote.near * 0.8) * Math.sqrt(zoom),
      0,
      7
    );
    paper.fill();
  }
};

/** Everything it moves. */
interface Parts {
  room: HTMLElement;
  back: HTMLElement;
  home: HTMLElement;
  air: HTMLCanvasElement;
}
/** Up to where the words beside the Soul go, in px; none where they stand over it. */
export const wordsBeside = (room: HTMLElement): number | undefined => {
  const words = room.parentElement?.querySelector<HTMLElement>(
    ":scope > [data-words]"
  );
  if (
    words === null ||
    words === undefined ||
    words.offsetTop + words.offsetHeight <= room.offsetTop
  ) {
    return undefined;
  }
  return words.offsetLeft + words.offsetWidth;
};

/** Shows one frame of it. */
const paint = ({ back, home, air }: Parts, scene: Scene) => {
  const { near, on } = scene;
  // The room is further away than the Soul, so it moves less.
  back.style.opacity = `${on}`;
  back.style.transform = `scale(${Math.max(1, 1 + (near - 1) * 0.35)})`;
  air.style.opacity = `${on}`;
  if (on > 0) {
    drawDust(air, home.offsetLeft, scene);
  }
};

export const SoulArrival = ({
  soul,
  colours,
  seen,
  onReady,
  onStart,
  onEnd,
}: {
  soul: LookName;
  colours: SoulDesign["colours"];
  /** It has begun. */
  seen: boolean;
  /** What brings the Soul in. */
  onReady: (entrance: Entrance) => void;
  onStart: () => void;
  onEnd: () => void;
}) => {
  const [, light, middle, deep] = colours;
  const room = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const home = useRef<HTMLSpanElement>(null);
  const air = useRef<HTMLCanvasElement>(null);
  const ready = useEffectEvent(onReady);
  const start = useEffectEvent(onStart);
  const end = useEffectEvent(onEnd);

  useEffect(() => {
    if (
      room.current === null ||
      back.current === null ||
      home.current === null ||
      air.current === null
    ) {
      return;
    }
    const parts: Parts = {
      room: room.current,
      back: back.current,
      home: home.current,
      air: air.current,
    };
    // Two lights take turns, so the room goes from one feeling to the next without a cut.
    let [next, before] =
      parts.back.querySelectorAll<HTMLElement>("[data-mood]");
    ready(
      createArrival(soul, {
        size: () => ({
          wide: parts.room.clientWidth,
          high: parts.room.clientHeight,
          over: parts.room.offsetTop,
          home: parts.home.offsetLeft,
          words: wordsBeside(parts.room),
        }),
        air: (colour, much, quick) => {
          next?.style.setProperty("--felt", colour);
          next?.animate(
            { opacity: much },
            {
              delay: 160,
              duration: quick ? 180 : 700,
              easing: "cubic-bezier(.3,0,.2,1)",
              fill: "forwards",
            }
          );
          before?.animate(
            { opacity: 0 },
            { delay: 160, duration: 900, easing: "ease", fill: "forwards" }
          );
          [next, before] = [before, next];
        },
        start: () => {
          start();
        },
        show: (scene) => {
          paint(parts, scene);
        },
        end: () => {
          end();
        },
      })
    );
  }, [soul]);

  return (
    <>
      <div
        aria-hidden="true"
        ref={room}
        {...stylex.props(styles.room, !seen && styles.unseen)}
      >
        <div ref={back} {...stylex.props(styles.near)}>
          <span
            {...stylex.props(styles.light, styles.night(light, middle, deep))}
          />
          <span data-mood="" {...stylex.props(styles.light, styles.mood)} />
          <span data-mood="" {...stylex.props(styles.light, styles.mood)} />
        </div>
        <span ref={home} {...stylex.props(styles.home)} />
      </div>
      <div
        aria-hidden="true"
        {...stylex.props(styles.room, styles.air, !seen && styles.unseen)}
      >
        <canvas ref={air} {...stylex.props(styles.dust)} />
      </div>
    </>
  );
};
