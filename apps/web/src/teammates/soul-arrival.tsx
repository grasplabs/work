import { ROOM, createArrival } from "@grasp-os/souls/arrival";
import type { Scene } from "@grasp-os/souls/arrival";
import type { Entrance, LookName, SoulDesign } from "@grasp-os/souls/draw";
import { duration } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef } from "react";

// What is round a Soul as it comes in on its page: the room it is in, which
// takes on what it feels, its shadow and its likeness on the floor, and the
// dust in the air. All of it follows the same camera as the Soul itself, and
// ends as the page's own stage under it.

/** One of the units everything in the room is measured in: ROOM of them is how high it is. */
const UNIT = "(var(--room) / 500)";
/** So many of them, from where the Soul stands. */
const across = (units: number) => `calc(var(--home) + ${units} * ${UNIT})`;
const units = (count: number) => `calc(${count} * ${UNIT})`;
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
  trail: (light: string) => ({
    position: "absolute",
    insetInlineStart: across(-10),
    insetBlockStart: units(-300),
    width: units(20),
    height: units(600),
    opacity: 0,
    filter: `blur(${units(9)})`,
    backgroundImage: `linear-gradient(transparent, color-mix(in oklab, ${light}, #fff 40%))`,
  }),
  ring: (light: string) => ({
    position: "absolute",
    insetInlineStart: across(-150),
    insetBlockStart: units(446),
    boxSizing: "border-box",
    width: units(304),
    height: units(70),
    borderWidth: units(2),
    borderStyle: "solid",
    borderColor: "rgb(255 255 255 / 80%)",
    borderRadius: "50%",
    boxShadow: `0 0 ${units(34)} ${units(8)} ${light}, inset 0 0 ${units(34)} ${units(4)} ${light}`,
    opacity: 0,
  }),
  // Where the camera ends, it is the page's own.
  shadow: {
    position: "absolute",
    insetInlineStart: across(-121.5),
    insetBlockStart: units(461),
    width: units(243),
    height: units(33.3),
    opacity: 0,
    backgroundImage:
      "radial-gradient(closest-side, rgb(10 6 24 / 80%), transparent)",
  },
  likeness: {
    position: "absolute",
    insetInlineStart: across(-280),
    insetBlockStart: units(-36),
    width: units(560),
    height: units(560),
    opacity: 0,
    filter: `blur(${units(3)})`,
    maskImage: "linear-gradient(transparent 62%, #000 93%)",
  },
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

const drawDust = (
  air: HTMLCanvasElement,
  home: number,
  { t, camera, pose: { light, ring } }: Scene
) => {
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
  // What comes down on the floor blows it away.
  const push = ring > 0 ? Math.exp(-ring * 2.2) * ring * 260 : 0;
  for (const mote of dust.slice(0, Math.round(wide / APART))) {
    const zoom = 1 + (camera.near - 1) * mote.near;
    let x = mote.x * wide + Math.sin(t * 0.4 + mote.beat) * 14;
    let y = (((mote.y - t * mote.pace) % ROOM) + ROOM) % ROOM;
    const [dx, dy] = [x - at, y - 470];
    const far = Math.hypot(dx, dy) || 1;
    x += (dx / far) * push * mote.near;
    y += (dy / far) * push * mote.near;
    paper.globalAlpha =
      (0.16 + 0.3 * Math.abs(Math.sin(t * 0.7 + mote.beat))) * light;
    paper.beginPath();
    paper.arc(
      at + (x - at) * zoom,
      ROOM / 2 + (y - camera.y) * zoom,
      (0.7 + mote.near * 0.8) * Math.sqrt(zoom),
      0,
      7
    );
    paper.fill();
  }
};

/** Everything it moves. */
interface Parts {
  back: HTMLElement;
  world: HTMLElement;
  trail: HTMLElement;
  ring: HTMLElement;
  shadow: HTMLElement;
  likeness: HTMLCanvasElement;
  air: HTMLCanvasElement;
}
/** Where across the stage the Soul stands, in px: over the middle of its shadow. */
const homeOf = ({ offsetLeft, offsetWidth }: HTMLElement) =>
  offsetLeft + offsetWidth / 2;

/** Shows one frame of it, `drawn` the Soul in that. */
const paint = (
  { back, world, trail, ring, shadow, likeness, air }: Parts,
  scene: Scene,
  drawn: HTMLCanvasElement
) => {
  const {
    camera: { near, roll, y },
    pose,
    on,
  } = scene;
  // The room is further away than the Soul, so it moves less.
  back.style.opacity = `${on}`;
  back.style.transform = `scale(${1 + (near - 1) * 0.45}) translateY(${units((ROOM / 2 - y) * 0.55)})`;
  world.style.transform = `scale(${near}) rotate(${roll}rad) translateY(${units(ROOM / 2 - y)})`;
  const high = Math.max(0, -pose.y);
  const close =
    (1 / (1 + high / 90)) * Math.max(0, 1 - Math.max(0, pose.y) / 120);
  shadow.style.opacity = `${0.6 * close}`;
  shadow.style.transform = `translateX(${units(pose.x)}) scaleX(${(1 - 0.45 * pose.ball) * (1 + high / 500)})`;
  const ran = Math.min(1, Math.max(0, pose.ring / 0.9));
  ring.style.opacity = `${pose.ring > 0 ? (1 - ran) ** 2 * 0.9 : 0}`;
  ring.style.transform = `scale(${0.15 + 2.6 * (1 - (1 - ran) ** 3)})`;
  trail.style.opacity = `${pose.trail}`;
  trail.style.transform = `translateY(${units(pose.y)})`;
  // About where it stands, or about its middle as a ball.
  const pivot = 474 - 123 * pose.ball;
  likeness.style.opacity = `${0.3 * close * on}`;
  likeness.style.transformOrigin = `50% ${pivot / 5.12}%`;
  likeness.style.transform = `translate(${units(pose.x)}, ${units((474 - pivot) * 1.09375 - pose.y)}) scale(${pose.sx}, ${-pose.sy})`;
  air.style.opacity = `${on}`;
  // Neither is to be seen any more.
  if (on === 0) {
    return;
  }
  const paper = likeness.getContext("2d");
  if (paper !== null) {
    paper.globalCompositeOperation = "copy";
    paper.drawImage(drawn, 0, 0, likeness.width, likeness.height);
  }
  drawDust(air, homeOf(shadow), scene);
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
  const back = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const trail = useRef<HTMLSpanElement>(null);
  const ring = useRef<HTMLSpanElement>(null);
  const shadow = useRef<HTMLSpanElement>(null);
  const likeness = useRef<HTMLCanvasElement>(null);
  const air = useRef<HTMLCanvasElement>(null);
  const ready = useEffectEvent(onReady);
  const start = useEffectEvent(onStart);
  const end = useEffectEvent(onEnd);

  useEffect(() => {
    if (
      back.current === null ||
      world.current === null ||
      trail.current === null ||
      ring.current === null ||
      shadow.current === null ||
      likeness.current === null ||
      air.current === null
    ) {
      return;
    }
    const parts: Parts = {
      back: back.current,
      world: world.current,
      trail: trail.current,
      ring: ring.current,
      shadow: shadow.current,
      likeness: likeness.current,
      air: air.current,
    };
    // Two lights take turns, so the room goes from one feeling to the next without a cut.
    let [next, before] =
      parts.back.querySelectorAll<HTMLElement>("[data-mood]");
    ready(
      createArrival(soul, {
        size: () => ({
          wide: parts.world.clientWidth,
          high: parts.world.clientHeight,
          home: homeOf(parts.shadow),
        }),
        air: (colour, much, quick) => {
          next?.style.setProperty(
            "--felt",
            `rgb(${colour.map((part) => part * 255).join(" ")})`
          );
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
        show: (scene, drawn) => {
          paint(parts, scene, drawn);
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
        {...stylex.props(styles.room, !seen && styles.unseen)}
      >
        <div ref={back} {...stylex.props(styles.near)}>
          <span
            {...stylex.props(styles.light, styles.night(light, middle, deep))}
          />
          <span data-mood="" {...stylex.props(styles.light, styles.mood)} />
          <span data-mood="" {...stylex.props(styles.light, styles.mood)} />
        </div>
        <div ref={world} {...stylex.props(styles.near)}>
          <span ref={trail} {...stylex.props(styles.trail(light))} />
          <span ref={ring} {...stylex.props(styles.ring(light))} />
          <span ref={shadow} {...stylex.props(styles.shadow)} />
          <canvas
            height={280}
            ref={likeness}
            width={280}
            {...stylex.props(styles.likeness)}
          />
        </div>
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
