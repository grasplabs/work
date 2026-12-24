import type { SoulDesign } from "@grasp-os/souls/draw";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// What a Soul in a line stands on, in its own colours: a small shadow, and
// under the one that is pointed at a ring. The ring is one still picture,
// softer towards its far side, so no blur is worked out as it comes or goes.

/** The ring as it is drawn, and the room round it for its blur, in px; how deep it lies, as a part of its width. */
const WIDTH = 108;
const EDGE = 28;
const DEPTH = 0.25;

const styles = stylex.create({
  box: (width: string, ground: string) => ({
    position: "absolute",
    insetInlineStart: "50%",
    insetBlockEnd: ground,
    width: `calc(${width} * ${(WIDTH + 2 * EDGE) / WIDTH})`,
    height: `calc(${width} * ${(WIDTH * DEPTH + 2 * EDGE) / WIDTH})`,
    translate: "-50% 50%",
    pointerEvents: "none",
  }),
  shadow: (colour: string) => ({
    position: "absolute",
    insetInline: "33%",
    insetBlock: "40%",
    backgroundImage: `radial-gradient(closest-side, color-mix(in srgb, ${colour} 24%, transparent), transparent)`,
  }),
  // It comes and goes as a transition, so one turned round halfway goes on
  // from where it is: a sweep over the line leaves no ring behind.
  ring: (picture: string) => ({
    position: "absolute",
    inset: 0,
    backgroundImage: picture,
    backgroundSize: "100% 100%",
    opacity: 0,
    transform: { default: "scale(0.86)", [media.reducedMotion]: "none" },
    transitionProperty: "opacity, transform",
    transitionDuration: "300ms",
    transitionTimingFunction: "cubic-bezier(0.33, 0, 0.2, 1)",
  }),
  shown: {
    opacity: 0.8,
    transform: "none",
    transitionDuration: "280ms",
    transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
  },
});

const pictureOf = ([, light, middle, deep]: SoulDesign["colours"]): string => {
  const height = WIDTH * DEPTH;
  const w = WIDTH + 2 * EDGE;
  const h = height + 2 * EDGE;
  const ellipse = (inset: number, look: string) =>
    `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${WIDTH / 2 - inset}" ry="${height / 2 - inset / 3}" ${look}/>`;
  const blur = (id: string, by: number) =>
    `<filter id="${id}-soft" filterUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><feGaussianBlur stdDeviation="${by}"/></filter>`;
  const fade = (id: string, stops: string) =>
    `<linearGradient id="${id}-fade" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${EDGE - 4}" y2="${EDGE + height + 2}">${stops}</linearGradient><mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="url(#${id}-fade)"/></mask>`;
  const band = (id: string, width: number) =>
    `<g mask="url(#${id})">${ellipse(0, `fill="none" stroke="url(#ink)" stroke-width="${width}" filter="url(#${id}-soft)"`)}</g>`;
  const picture = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><defs><linearGradient id="ink" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${light}"/><stop offset=".5" stop-color="${middle}"/><stop offset="1" stop-color="${deep}"/></linearGradient>${fade("near", '<stop offset=".3" stop-color="#000"/><stop offset="1" stop-color="#fff"/>')}${fade("far", '<stop stop-color="#bbb"/><stop offset=".85" stop-color="#000"/>')}${blur("near", 1.9)}${blur("far", 4)}${blur("pool", 11)}</defs>${ellipse(6, `fill="${middle}" opacity=".3" filter="url(#pool-soft)"`)}${band("far", 4)}${band("near", 2.4)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(picture)}")`;
};

export const SoulRing = ({
  colours,
  width,
  ground,
  shown,
}: {
  colours: SoulDesign["colours"];
  /** How wide the ring is shown, and how high its middle lies, as CSS lengths. */
  width: string;
  ground: string;
  shown: boolean;
}) => (
  <span
    aria-hidden="true"
    data-part="ground"
    {...stylex.props(styles.box(width, ground))}
  >
    <span {...stylex.props(styles.shadow(colours[3]))} />
    <span
      {...stylex.props(styles.ring(pictureOf(colours)), shown && styles.shown)}
    />
  </span>
);
