import { colors, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The ground a card draws behind what it shows (a page's sheet in its pocket, a skill, a memory,
// a source, an App), so every library of cards speaks one language: a calm wash and one quiet
// finish over it, never dots. Which wash and which finish a card has follows from its seed, its
// own stable ID, so a card keeps its ground from visit to visit and from list to list, and cards
// side by side differ without anyone choosing.
//
// The backdrop fills its nearest positioned ancestor and takes its corners; what the card shows
// stands over it. It is a picture only, hidden from a screen reader and from the pointer, and gone
// in forced colours, where the system paints the card's ground itself.

/** A ground's tone: the evergreen washes, or the muted neutrals of something not yet live. */
export type CardBackdropTone = "evergreen" | "draft";

/** A white wash fading down from the ground's top, so each tint reads as paper rather than paint. */
const paperTop = `linear-gradient(180deg, light-dark(oklch(0.992 0.002 150 / 0.75), oklch(1 0 0 / 0.035)), transparent 68%)`;

/** The finishes' own light and line, in each scheme. */
const light = "light-dark(oklch(1 0 0 / 0.72), oklch(1 0 0 / 0.06))";
const line = `color-mix(in oklab, ${colors.pine} 15%, transparent)`;
const shade = `color-mix(in oklab, ${colors.pine} 8%, transparent)`;

/** Fractal noise as fine as paper's tooth, grey so it takes the wash's own hue under it. */
const noise = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='g'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 0 0 0 0 1'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url%28%23g%29'/%3E%3C/svg%3E")`;

const styles = stylex.create({
  backdrop: {
    position: "absolute",
    inset: 0,
    isolation: "isolate",
    display: { default: "block", [media.forcedColors]: "none" },
    overflow: "hidden",
    borderRadius: "inherit",
    backgroundImage: paperTop,
    pointerEvents: "none",
    "::before": {
      content: "''",
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
    },
  },
  // A bloom of light from the top corner, and a little shade gathered at the opposite foot.
  bloom: {
    "::before": {
      backgroundImage: `radial-gradient(70% 95% at 90% 0%, ${light}, transparent 72%), radial-gradient(60% 85% at 6% 100%, ${shade}, transparent 74%)`,
    },
  },
  // Fine arcs swept from the foot's corner, fading as they reach across the ground.
  arcs: {
    "::before": {
      backgroundImage: `repeating-radial-gradient(circle at 100% 100%, transparent 0 20.5px, ${line} 21px 21.75px, transparent 22.25px)`,
      maskImage: `radial-gradient(circle at 100% 100%, ${colors.foreground} 18%, transparent 78%)`,
    },
  },
  // One soft band of light across the ground, as on a sheet held to a window.
  sheen: {
    "::before": {
      backgroundImage: `linear-gradient(115deg, transparent 20%, ${light} 46%, transparent 66%)`,
    },
  },
  // The paper's own tooth, laid into the wash.
  grain: {
    "::before": {
      backgroundImage: noise,
      backgroundSize: "160px 160px",
      mixBlendMode: "overlay",
      opacity: 0.26,
    },
  },
});

/** The four finishes over a wash: a bloom of light, fine arcs, a sheen and a paper grain. */
const finishes = [styles.bloom, styles.arcs, styles.sheen, styles.grain];

/** Eight calm botanical greens: sage, mint, pine mist, moss, eucalyptus, fern, celadon, lichen. */
const evergreen = stylex.create({
  sage: {
    backgroundColor:
      "light-dark(oklch(0.962 0.018 150), oklch(0.27 0.022 160))",
  },
  mint: {
    backgroundColor:
      "light-dark(oklch(0.964 0.025 165), oklch(0.27 0.028 168))",
  },
  pineMist: {
    backgroundColor:
      "light-dark(oklch(0.956 0.014 185), oklch(0.265 0.02 185))",
  },
  moss: {
    backgroundColor: "light-dark(oklch(0.963 0.022 128), oklch(0.27 0.02 135))",
  },
  eucalyptus: {
    backgroundColor:
      "light-dark(oklch(0.958 0.018 175), oklch(0.268 0.022 178))",
  },
  fern: {
    backgroundColor:
      "light-dark(oklch(0.956 0.026 145), oklch(0.27 0.026 150))",
  },
  celadon: {
    backgroundColor:
      "light-dark(oklch(0.968 0.02 160), oklch(0.275 0.022 162))",
  },
  lichen: {
    backgroundColor:
      "light-dark(oklch(0.966 0.016 115), oklch(0.27 0.016 125))",
  },
});

/** Four muted neutrals for a draft: stone, fog, linen and ash. */
const draft = stylex.create({
  stone: {
    backgroundColor:
      "light-dark(oklch(0.966 0.004 100), oklch(0.27 0.006 100))",
  },
  fog: {
    backgroundColor:
      "light-dark(oklch(0.968 0.005 220), oklch(0.27 0.008 230))",
  },
  linen: {
    backgroundColor: "light-dark(oklch(0.967 0.008 80), oklch(0.275 0.008 80))",
  },
  ash: {
    backgroundColor:
      "light-dark(oklch(0.961 0.003 160), oklch(0.265 0.005 160))",
  },
});

const washes = {
  evergreen: [
    evergreen.sage,
    evergreen.mint,
    evergreen.pineMist,
    evergreen.moss,
    evergreen.eucalyptus,
    evergreen.fern,
    evergreen.celadon,
    evergreen.lichen,
  ],
  draft: [draft.stone, draft.fog, draft.linen, draft.ash],
};

/** A steady number for a seed, as an agent's look is drawn (agents/figure/look.ts). */
const hashOf = (seed: string): number => {
  let hash = 7;
  for (const letter of seed) {
    hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  return hash;
};

/** A card's ground: a wash of its tone and a finish, both chosen by its seed. */
export const CardBackdrop = ({
  seed,
  tone = "evergreen",
}: {
  /** The card's own stable ID: the same ID draws the same ground. */
  seed: string;
  /** The evergreen washes, or the muted neutrals of a draft. */
  tone?: CardBackdropTone;
}) => {
  const hash = hashOf(seed);
  const palette = washes[tone];
  // The wash from the hash's last digits, the finish from those above them, so the two vary apart.
  const wash = palette[hash % palette.length];
  const finish = finishes[Math.floor(hash / 8) % finishes.length];
  return (
    <span aria-hidden="true" {...stylex.props(styles.backdrop, wash, finish)} />
  );
};
