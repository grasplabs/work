import {
  colors,
  duration,
  media,
  radius,
  shadow,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { pixel } from "@grasp-os/ui/lib/vars.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import * as stylex from "@stylexjs/stylex";

import { orbVars } from "./canvas.stylex.ts";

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

// The two orbs larger than any Damsko size token: a hero's and the builder's chosen one.
const ORB_HERO = "112px";
const ORB_HUGE = "176px";

/** A hue's seven stops, from one colour: paper light at the top, night at the foot. */
const stopsOf = (base: string) => ({
  // Damsko's colours are light-dark pairs; an orb always takes the light,
  // clear one, as mint is, so the family reads the same on paper and on ink.
  colorScheme: "dark",
  [orbVars.paper]: `color-mix(in oklch, ${base} 8%, white)`,
  [orbVars.lime]: `color-mix(in oklch, ${base} 32%, white)`,
  [orbVars.sea]: `color-mix(in oklch, ${base} 58%, white)`,
  [orbVars.mint]: base,
  [orbVars.pine]: `color-mix(in oklch, ${base} 62%, black)`,
  [orbVars.ink]: `color-mix(in oklch, ${base} 34%, black)`,
  [orbVars.night]: `color-mix(in oklch, ${base} 18%, black)`,
});

// Mint is the brand's own seven stops; the others are drawn from one Damsko
// colour each, in its dark-scheme (clear) form.
const hues = stylex.create({
  mint: {
    [orbVars.paper]: colors.brandPaper,
    [orbVars.lime]: colors.brandLime,
    [orbVars.sea]: colors.brandSea,
    [orbVars.mint]: colors.brandMint,
    [orbVars.pine]: colors.brandPine,
    [orbVars.ink]: colors.brandInk,
    [orbVars.night]: colors.brandNight,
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
    borderRadius: radius.circle,
    // The ring every orb wears: a light along its top, a faint edge.
    boxShadow: `inset 0 ${sizes.hairline} 0 color-mix(in oklch, white 22%, transparent), inset 0 0 0 ${sizes.hairline} color-mix(in oklch, black 12%, transparent)`,
    isolation: "isolate",
  },
  // On an ink card the rim would melt into the card: a faint light edge.
  onInk: {
    boxShadow: `inset 0 ${sizes.hairline} 0 color-mix(in oklch, white 28%, transparent), inset 0 0 0 ${sizes.hairline} color-mix(in oklch, white 12%, transparent), 0 0 0 ${sizes.hairline} color-mix(in oklch, white 8%, transparent)`,
  },
  // Avatar's sizes, then two larger than any Damsko size token (its largest, avatarXl, is 64px).
  sm: { width: sizes.avatarXs, height: sizes.avatarXs },
  md: { width: sizes.avatarSm, height: sizes.avatarSm },
  lg: { width: sizes.avatarLg, height: sizes.avatarLg },
  xl: { width: sizes.avatarXl, height: sizes.avatarXl },
  hero: { width: ORB_HERO, height: ORB_HERO },
  huge: { width: ORB_HUGE, height: ORB_HUGE },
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
    backgroundImage: `radial-gradient(circle at 50% 36% in oklch, ${orbVars.paper} 0%, ${orbVars.lime} 22%, ${orbVars.mint} 48%, ${orbVars.pine} 74%, ${orbVars.night} 100%)`,
  },
  doorGlow: {
    backgroundImage: `radial-gradient(circle at 50% 40%, color-mix(in oklch, ${orbVars.lime} 90%, transparent) 0%, color-mix(in oklch, ${orbVars.mint} 45%, transparent) 22%, transparent 60%)`,
    mixBlendMode: "screen",
    opacity: 0.6,
  },
  // ---- Reeded glass: the light through upright reeds ----
  glass: {
    backgroundImage: `linear-gradient(115deg in oklch, ${orbVars.paper}, ${orbVars.lime} 26%, ${orbVars.sea} 40%, ${orbVars.mint} 52%, ${orbVars.pine} 69%, ${orbVars.ink} 85%, ${orbVars.night})`,
  },
  reeds: {
    backgroundImage:
      "repeating-linear-gradient(90deg, color-mix(in oklch, white 10%, transparent) 0 1px, transparent 1px 3px, color-mix(in oklch, black 10%, transparent) 3px 4px), radial-gradient(circle at 35% 30%, color-mix(in oklch, white 35%, transparent), transparent 55%)",
    mixBlendMode: "soft-light",
  },
  // ---- Bloom: the switch's light over mint ----
  bloom: {
    backgroundImage: `radial-gradient(circle at 50% 60%, ${orbVars.mint}, ${orbVars.pine} 95%)`,
  },
  bloomLight: {
    backgroundImage: `radial-gradient(closest-side, ${orbVars.lime} 0%, color-mix(in oklch, ${orbVars.sea} 70%, transparent) 35%, transparent 62%)`,
    backgroundSize: "85% 85%",
    backgroundPosition: "25% 20%",
    backgroundRepeat: "no-repeat",
    mixBlendMode: "screen",
  },
  // ---- Approve: deep mint to pine, its sheen, no lime ----
  approve: {
    backgroundImage: `linear-gradient(180deg in oklch, color-mix(in oklch, ${orbVars.mint} 62%, ${orbVars.pine}) 0%, ${orbVars.pine} 70%, color-mix(in oklch, ${orbVars.pine} 80%, ${orbVars.ink}) 100%)`,
    boxShadow: shadow.bevelSuccessFace,
  },
  sheen: {
    backgroundImage: `linear-gradient(105deg, transparent 20%, color-mix(in oklch, ${orbVars.paper} 55%, transparent) 50%, transparent 80%)`,
    opacity: 0.6,
  },
  // ---- Working light: its beams round a ring of ink ----
  working: { backgroundColor: orbVars.ink },
  beams: {
    backgroundImage: `conic-gradient(from 0turn, ${orbVars.mint}, ${orbVars.sea} 12%, transparent 22%, ${orbVars.lime} 34%, ${orbVars.mint} 44%, transparent 54%, ${orbVars.sea} 64%, ${orbVars.lime} 76%, transparent 88%, ${orbVars.mint})`,
    filter: `blur(${space["1"]})`,
    maskImage: "radial-gradient(closest-side, black 40%, transparent 100%)",
    opacity: 0.95,
  },
  // ---- Texture: mint from one corner through the pixel grid ----
  texture: { backgroundColor: orbVars.pine },
  pixels: {
    maskImage: pixel.mask,
    maskSize: `${sizes.texturePitch} ${sizes.texturePitch}`,
  },
  textureLight: {
    backgroundImage: `radial-gradient(120% 90% at 0% 0%, ${orbVars.mint}, transparent 70%)`,
    opacity: 0.9,
  },
  // ---- Silk: soft folds of pine through the pixels, on paper ----
  silk: { backgroundColor: orbVars.paper },
  silkFolds: {
    backgroundImage: `radial-gradient(60% 45% at 30% 70%, ${orbVars.pine}, transparent 70%), radial-gradient(50% 60% at 75% 30%, ${orbVars.pine}, transparent 65%)`,
    opacity: 0.7,
  },
  // ---- Embers: mint rising through the pixels from a night foot ----
  embers: { backgroundColor: orbVars.night },
  embersLight: {
    backgroundImage: `radial-gradient(90% 80% at 50% 100%, ${orbVars.mint}, transparent 70%)`,
    // A coarser pitch than the texture's, a space-1 square.
    maskSize: `${space["1"]} ${space["1"]}`,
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
