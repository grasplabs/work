import {
  colors,
  duration,
  media,
  shadow,
} from "@grasp-os/ui/lib/tokens.stylex";
import { pixel } from "@grasp-os/ui/lib/vars.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import * as stylex from "@stylexjs/stylex";

// The orbs (concept/workflow-canvas only): an AI step's and an agent's
// face, a round pane of Grasp's light, so each agent is known by its orb
// and no provider's mark stands for it. Each orb is one of Damsko's lights
// from its brand book, drawn in CSS from the seven stops, in their order
// (paper, lime, sea, mint, pine, ink, night):
//
//   door      the door's warm light: paper at the core, through lime and
//             mint to pine and night (brand/entrance.tsx)
//   glass     the reeded glass: the light seen through upright reeds
//             (brand/glass.tsx, its flutes)
//   bloom     the switch's light: a lime bloom over mint (switch-light)
//   approve   the approve light: deep mint to pine, its sheen and bevel,
//             no lime (success-light)
//   working   the working light: its beams of mint, sea and lime round a
//             ring of ink (prompt-input-light)
//   texture   the texture: mint light from one corner through the pixel
//             grid (lib/styles texture)
//   silk      the silk ground: soft folds of pine seen through the pixels
//             (start/ground/shader)
//   embers    the embers: mint rising through the pixels from a night
//             foot (brand/embers.tsx)
//
// An orb stands still at rest. While its step runs, its light drifts,
// slowly (the working light's own beam time), and only that orb: one moving
// light in a view. With reduced motion it stays still.

/** The orbs, by the Damsko light each is drawn from. */
export type OrbId =
  | "door"
  | "glass"
  | "bloom"
  | "approve"
  | "working"
  | "texture"
  | "silk"
  | "embers";

/** Every orb in the palette's order, with its name. */
export const orbs: readonly { id: OrbId; name: MessageDescriptor }[] = [
  {
    id: "door",
    name: msg({ message: "Door", context: "an orb: Damsko's door light" }),
  },
  { id: "glass", name: msg({ message: "Reeded glass", context: "an orb" }) },
  {
    id: "bloom",
    name: msg({ message: "Bloom", context: "an orb: the switch's light" }),
  },
  {
    id: "approve",
    name: msg({ message: "Approve", context: "an orb: the approve light" }),
  },
  { id: "working", name: msg({ message: "Working light", context: "an orb" }) },
  { id: "texture", name: msg({ message: "Texture", context: "an orb" }) },
  { id: "silk", name: msg({ message: "Silk", context: "an orb" }) },
  { id: "embers", name: msg({ message: "Embers", context: "an orb" }) },
];

/** An orb's colour: Grasp's own mint, or another hue drawn the same way. */
export type OrbHue =
  | "mint"
  | "blue"
  | "violet"
  | "amber"
  | "coral"
  | "graphite";

/** Every colour, in the swatches' order, with its name. */
export const orbHues: readonly { id: OrbHue; name: MessageDescriptor }[] = [
  { id: "mint", name: msg({ message: "Mint", context: "an orb's colour" }) },
  { id: "blue", name: msg({ message: "Blue", context: "an orb's colour" }) },
  {
    id: "violet",
    name: msg({ message: "Violet", context: "an orb's colour" }),
  },
  { id: "amber", name: msg({ message: "Amber", context: "an orb's colour" }) },
  { id: "coral", name: msg({ message: "Coral", context: "an orb's colour" }) },
  {
    id: "graphite",
    name: msg({ message: "Graphite", context: "an orb's colour" }),
  },
];

/** A hue's seven stops, from one colour: paper light at the top, night at the foot. */
const stopsOf = (base: string) => ({
  // Damsko's colours are light-dark pairs; an orb always takes the light,
  // clear one, as mint is, so the family reads the same on paper and on ink.
  colorScheme: "dark",
  "--o-paper": `color-mix(in oklch, ${base} 8%, white)`,
  "--o-lime": `color-mix(in oklch, ${base} 32%, white)`,
  "--o-sea": `color-mix(in oklch, ${base} 58%, white)`,
  "--o-mint": base,
  "--o-pine": `color-mix(in oklch, ${base} 62%, black)`,
  "--o-ink": `color-mix(in oklch, ${base} 34%, black)`,
  "--o-night": `color-mix(in oklch, ${base} 18%, black)`,
});

// Mint is the brand's own seven stops; the others are drawn from one Damsko
// colour each, in its dark-scheme (clear) form.
const hues = stylex.create({
  mint: {
    "--o-paper": colors.brandPaper,
    "--o-lime": colors.brandLime,
    "--o-sea": colors.brandSea,
    "--o-mint": colors.brandMint,
    "--o-pine": colors.brandPine,
    "--o-ink": colors.brandInk,
    "--o-night": colors.brandNight,
  },
  blue: stopsOf(colors.info),
  violet: stopsOf(colors.lavender),
  amber: stopsOf(colors.warning),
  coral: stopsOf(colors.destructive),
  graphite: stopsOf(colors.mutedForeground),
});

const drift = stylex.keyframes({
  "0%": { transform: "rotate(0deg) scale(1)" },
  "50%": { transform: "rotate(180deg) scale(1.08)" },
  "100%": { transform: "rotate(360deg) scale(1)" },
});

const breathe = stylex.keyframes({
  "0%": { opacity: 0.55 },
  "50%": { opacity: 1 },
  "100%": { opacity: 0.55 },
});

const glint = stylex.keyframes({
  "0%": { transform: "translateX(-60%)" },
  "100%": { transform: "translateX(60%)" },
});

const styles = stylex.create({
  orb: {
    position: "relative",
    display: "block",
    flexShrink: 0,
    overflow: "hidden",
    borderRadius: "50%",
    // The ring every orb wears: a light along its top, a faint edge.
    boxShadow:
      "inset 0 0.75px 0 oklch(1 0 0 / 0.22), inset 0 0 0 1px oklch(0 0 0 / 0.12)",
    isolation: "isolate",
  },
  // On an ink card the rim would melt into the card: a faint light edge.
  onInk: {
    boxShadow:
      "inset 0 0.75px 0 oklch(1 0 0 / 0.28), inset 0 0 0 1px oklch(1 0 0 / 0.12), 0 0 0 1px oklch(1 0 0 / 0.08)",
  },
  sm: { width: 24, height: 24 },
  md: { width: 32, height: 32 },
  lg: { width: 48, height: 48 },
  xl: { width: 64, height: 64 },
  hero: { width: 112, height: 112 },
  huge: { width: 176, height: 176 },
  // A layer over the ground: the part that drifts while the step runs.
  layer: {
    position: "absolute",
    inset: "-15%",
    pointerEvents: "none",
  },
  layerFlat: { inset: 0 },
  running: {
    animationName: { default: drift, [media.reducedMotion]: "none" },
    animationDuration: duration.promptInputBeam,
    animationTimingFunction: duration.easeInOut,
    animationIterationCount: "infinite",
  },
  // The pixel orbs never move their grid (it would shimmer): their light breathes instead.
  breathing: {
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDuration: duration.promptInputBeam,
    animationTimingFunction: duration.easeInOut,
    animationIterationCount: "infinite",
  },
  glinting: {
    animationName: { default: glint, [media.reducedMotion]: "none" },
    animationDuration: duration.agentIndicatorGlide,
    animationTimingFunction: duration.easeInOut,
    animationIterationCount: "infinite",
    animationDirection: "alternate",
  },
  // ---- Door: the warm light, paper at its core ----
  door: {
    backgroundImage: `radial-gradient(circle at 50% 36% in oklch, var(--o-paper) 0%, var(--o-lime) 22%, var(--o-mint) 48%, var(--o-pine) 74%, var(--o-night) 100%)`,
  },
  doorGlow: {
    backgroundImage: `radial-gradient(circle at 50% 40%, color-mix(in oklch, var(--o-lime) 90%, transparent) 0%, color-mix(in oklch, var(--o-mint) 45%, transparent) 22%, transparent 60%)`,
    mixBlendMode: "screen",
    opacity: 0.6,
  },
  // ---- Reeded glass: the light through upright reeds ----
  glass: {
    backgroundImage: `linear-gradient(115deg in oklch, var(--o-paper), var(--o-lime) 26%, var(--o-sea) 40%, var(--o-mint) 52%, var(--o-pine) 69%, var(--o-ink) 85%, var(--o-night))`,
  },
  reeds: {
    backgroundImage:
      "repeating-linear-gradient(90deg, oklch(1 0 0 / 0.1) 0 1px, oklch(1 0 0 / 0) 1px 3px, oklch(0 0 0 / 0.1) 3px 4px), radial-gradient(circle at 35% 30%, oklch(1 0 0 / 0.35), transparent 55%)",
    mixBlendMode: "soft-light",
  },
  // ---- Bloom: the switch's light over mint ----
  bloom: {
    backgroundImage: `radial-gradient(circle at 50% 60%, var(--o-mint), var(--o-pine) 95%)`,
  },
  bloomLight: {
    backgroundImage: `radial-gradient(closest-side, var(--o-lime) 0%, color-mix(in oklch, var(--o-sea) 70%, transparent) 35%, transparent 62%)`,
    backgroundSize: "85% 85%",
    backgroundPosition: "25% 20%",
    backgroundRepeat: "no-repeat",
    mixBlendMode: "screen",
  },
  // ---- Approve: deep mint to pine, its sheen, no lime ----
  approve: {
    backgroundImage: `linear-gradient(180deg in oklch, color-mix(in oklch, var(--o-mint) 62%, var(--o-pine)) 0%, var(--o-pine) 70%, color-mix(in oklch, var(--o-pine) 80%, var(--o-ink)) 100%)`,
    boxShadow: shadow.bevelSuccessFace,
  },
  sheen: {
    backgroundImage: `linear-gradient(105deg, transparent 20%, color-mix(in oklch, var(--o-paper) 55%, transparent) 50%, transparent 80%)`,
    opacity: 0.6,
  },
  // ---- Working light: its beams round a ring of ink ----
  working: { backgroundColor: "var(--o-ink)" },
  beams: {
    backgroundImage: `conic-gradient(from 0turn, var(--o-mint), var(--o-sea) 12%, transparent 22%, var(--o-lime) 34%, var(--o-mint) 44%, transparent 54%, var(--o-sea) 64%, var(--o-lime) 76%, transparent 88%, var(--o-mint))`,
    filter: "blur(4px)",
    maskImage: "radial-gradient(closest-side, #000 40%, transparent 100%)",
    opacity: 0.95,
  },
  // ---- Texture: mint from one corner through the pixel grid ----
  texture: { backgroundColor: "var(--o-pine)" },
  pixels: {
    maskImage: pixel.mask,
    maskSize: "3px 3px",
  },
  textureLight: {
    backgroundImage: `radial-gradient(120% 90% at 0% 0%, var(--o-mint), transparent 70%)`,
    opacity: 0.9,
  },
  // ---- Silk: soft folds of pine through the pixels, on paper ----
  silk: { backgroundColor: "var(--o-paper)" },
  silkFolds: {
    backgroundImage: `radial-gradient(60% 45% at 30% 70%, var(--o-pine), transparent 70%), radial-gradient(50% 60% at 75% 30%, var(--o-pine), transparent 65%)`,
    opacity: 0.7,
  },
  // ---- Embers: mint rising through the pixels from a night foot ----
  embers: { backgroundColor: "var(--o-night)" },
  embersLight: {
    backgroundImage: `radial-gradient(90% 80% at 50% 100%, var(--o-mint), transparent 70%)`,
    maskSize: "4px 4px",
  },
});

/** The layers of each orb over its ground: which drift, which hold the pixels. */
const layersOf: Record<
  OrbId,
  { ground: stylex.StyleXStyles; layers: stylex.StyleXStyles[] }
> = {
  door: { ground: styles.door, layers: [styles.doorGlow] },
  glass: { ground: styles.glass, layers: [styles.reeds] },
  bloom: { ground: styles.bloom, layers: [styles.bloomLight] },
  approve: { ground: styles.approve, layers: [styles.sheen] },
  working: { ground: styles.working, layers: [styles.beams] },
  texture: { ground: styles.texture, layers: [styles.textureLight] },
  silk: { ground: styles.silk, layers: [styles.silkFolds] },
  embers: { ground: styles.embers, layers: [styles.embersLight] },
};

/** Which orbs see their light through the pixel grid (still: the grid never moves). */
const pixelled: ReadonlySet<OrbId> = new Set(["texture", "silk", "embers"]);

/** How an orb's light lives while its step runs. */
const motionOf = (orb: OrbId) => {
  if (pixelled.has(orb)) {
    return styles.breathing;
  }
  return orb === "approve" ? styles.glinting : styles.running;
};

/** An orb: a face of Grasp's light. Decoration: the name beside it says whose it is. */
export const Orb = ({
  orb,
  hue = "mint",
  size = "lg",
  running = false,
  dark = false,
}: {
  orb: OrbId;
  /** Its colour. */
  hue?: OrbHue;
  size?: "sm" | "md" | "lg" | "xl" | "hero" | "huge";
  /** Its step runs now: its light drifts, slowly. */
  running?: boolean;
  /** On an ink card. */
  dark?: boolean;
}) => {
  const { ground, layers } = layersOf[orb];
  const still = pixelled.has(orb);
  return (
    <span
      aria-hidden="true"
      data-orb={orb}
      {...stylex.props(
        hues[hue],
        styles.orb,
        styles[size],
        ground,
        dark && styles.onInk
      )}
    >
      {layers.map((layer, index) => (
        <span
          // An orb's layers are fixed and never reorder.
          key={index}
          {...stylex.props(
            styles.layer,
            still && styles.layerFlat,
            still && styles.pixels,
            layer,
            running && motionOf(orb)
          )}
        />
      ))}
    </span>
  );
};
