import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The ground a miniature-sheet card's pocket holds (Skills, Sources, Memories): a calm wash with
// one quiet finish over it, both chosen from the card's own seed, so the same thing always wears
// the same ground and a shelf of them reads as a set rather than a row of copies. A draft (a
// proposed skill, a memory sources disagree on) wears a warm amber instead. Never dots: every
// finish is a light, a line or a wash, soft enough that the white sheet stands off it. Each colour
// is mixed from Damsko's, so it follows light and dark mode with them.

/** Which ground: the evergreen washes, or a draft's warm one. */
export type CardBackdropTone = "evergreen" | "draft";

const clear = "transparent";
const light = (share: number) =>
  `color-mix(in oklab, ${colors.background} ${share}%, ${clear})`;
const ink = (colour: string, share: number) =>
  `color-mix(in oklab, ${colour} ${share}%, ${clear})`;

const styles = stylex.create({
  backdrop: {
    position: "absolute",
    inset: 0,
    zIndex: 0,
    borderRadius: "inherit",
    pointerEvents: "none",
  },
  // Eight calm greens: sage, mint, pine and sea, each a step from the white matte and sheet.
  sage: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 36%, ${colors.muted})`,
  },
  mint: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 46%, ${colors.background})`,
  },
  pine: {
    backgroundColor: `color-mix(in oklab, ${colors.pine} 14%, ${colors.muted})`,
  },
  sea: {
    backgroundColor: `color-mix(in oklab, ${colors.brandSea} 22%, ${colors.muted})`,
  },
  lime: {
    backgroundColor: `color-mix(in oklab, ${colors.brandLime} 24%, ${colors.muted})`,
  },
  fern: {
    backgroundColor: `color-mix(in oklab, color-mix(in oklab, ${colors.mint} 60%, ${colors.brandLime}) 34%, ${colors.muted})`,
  },
  lagoon: {
    backgroundColor: `color-mix(in oklab, color-mix(in oklab, ${colors.mint} 55%, ${colors.brandSea}) 34%, ${colors.background})`,
  },
  moss: {
    backgroundColor: `color-mix(in oklab, color-mix(in oklab, ${colors.pine} 40%, ${colors.mint}) 24%, ${colors.muted})`,
  },
  // A draft's ground: a warm, calm amber.
  draft: {
    backgroundColor: `color-mix(in oklab, ${colors.warning} 16%, color-mix(in oklab, ${colors.muted} 50%, ${colors.background}))`,
  },
  // A soft light off the centre, as if from a window.
  bloom: {
    backgroundImage: `radial-gradient(120% 90% at 24% 16%, ${light(70)}, ${clear} 62%)`,
  },
  // Whisper-thin rings from a far corner, a leaf's growth lines.
  arcs: {
    backgroundImage: `repeating-radial-gradient(circle at 108% 112%, ${clear} 0 13px, ${ink(colors.pine, 9)} 13px 14px), radial-gradient(90% 80% at 10% 0%, ${light(45)}, ${clear} 70%)`,
  },
  // A silk band of light across it.
  sheen: {
    backgroundImage: `linear-gradient(118deg, ${clear} 26%, ${light(48)} 46%, ${clear} 68%)`,
  },
  // Two poles of a paper wash: lighter at one corner, deeper at the other.
  grain: {
    backgroundImage: `radial-gradient(80% 70% at 0% 0%, ${light(55)}, ${clear} 70%), radial-gradient(90% 80% at 100% 100%, ${ink(colors.pine, 10)}, ${clear} 72%)`,
  },
  // A draft's sheen: warmer light.
  draftSheen: {
    backgroundImage: `linear-gradient(118deg, ${clear} 24%, ${light(52)} 46%, ${clear} 70%), radial-gradient(90% 80% at 100% 100%, ${ink(colors.warning, 12)}, ${clear} 72%)`,
  },
  draftBloom: {
    backgroundImage: `radial-gradient(120% 90% at 22% 14%, ${light(62)}, ${clear} 60%), radial-gradient(90% 80% at 100% 100%, ${ink(colors.warning, 10)}, ${clear} 72%)`,
  },
});

const washes = [
  styles.sage,
  styles.mint,
  styles.pine,
  styles.sea,
  styles.lime,
  styles.fern,
  styles.lagoon,
  styles.moss,
] as const;
const finishes = [
  styles.bloom,
  styles.arcs,
  styles.sheen,
  styles.grain,
] as const;
const draftFinishes = [styles.draftSheen, styles.draftBloom] as const;

/** `seed` hashed (a polynomial hash, kept under 2^31), so the same seed always picks the same ground. */
const hashOf = (seed: string): number => {
  let hash = 7;
  for (const char of seed) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  return hash;
};

/** The ground behind a card's pocket: absolute, filling it, never caught by the pointer. */
export const CardBackdrop = ({
  seed,
  tone = "evergreen",
}: {
  seed: string;
  tone?: CardBackdropTone;
}) => {
  const hash = hashOf(seed);
  const look =
    tone === "draft"
      ? [styles.draft, draftFinishes[hash % draftFinishes.length]]
      : [
          washes[hash % washes.length],
          finishes[Math.floor(hash / washes.length) % finishes.length],
        ];
  return <span aria-hidden="true" {...stylex.props(styles.backdrop, look)} />;
};
