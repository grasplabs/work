import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The calm ground behind a card's picture (a skill's miniature sheet, an App's window, a memory's
// or a source's page), one system for every card in Grasp so the cards of every page read as one
// family. Something in use stands on one of eight airy Evergreen washes with one of four quiet
// finishes over it: twin light orbs (`bloom`), whisper-fine contour arcs from a corner (`arcs`),
// a soft diagonal veil of light (`sheen`) or paper grain (`grain`), 32 in all, kept by the card's
// own `seed` so the same thing always wears the same ground. A draft, a proposal or anything that
// still waits for someone is warm instead, an apricot linen with a veil or arcs of its own, so it
// stands apart from what is live at a glance without shouting. Never dots, never hatching.
//
// It fills its host behind everything in it (z-index -1): the host is positioned and makes its own
// stacking context (`isolation: isolate`), or the ground falls behind the host's own background.
// Decorative: hidden from assistive technology and from the pointer.

/** Whether the card is in use (`evergreen`) or still a draft, a proposal or waiting (`draft`). */
export type CardBackdropTone = "evergreen" | "draft";

/** The eight Evergreen washes, in order round the wheel from mint. */
const WASHES = [
  "mint",
  "sage",
  "eucalyptus",
  "moss",
  "fern",
  "jade",
  "meadow",
  "spruce",
] as const;

/** The four finishes over an Evergreen wash. */
const FINISHES = ["bloom", "arcs", "sheen", "grain"] as const;

/** The two finishes over the draft's warm wash: the quiet ones, so the warmth carries it. */
const DRAFT_FINISHES = ["draftSheen", "draftArcs"] as const;

/** Paper grain: fractal noise, tiled. */
const GRAIN = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='g'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 0 0 0 0 1'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url%28%23g%29'/%3E%3C/svg%3E")`;

const styles = stylex.create({
  backdrop: {
    position: "absolute",
    inset: 0,
    zIndex: -1,
    overflow: "hidden",
    pointerEvents: "none",
    backgroundColor: colors.muted,
  },
  // Eight airy botanical washes: high lightness, gentle chroma, each a soft light from one corner
  // over a slow gradient; in dark mode a deep twin of the same hue.
  mint: {
    backgroundImage:
      "radial-gradient(85% 75% at 14% 0%, light-dark(oklch(0.98 0.03 156 / 0.85), oklch(0.34 0.04 156 / 0.35)), transparent 68%), linear-gradient(148deg, light-dark(oklch(0.9 0.046 160), oklch(0.25 0.034 160)) 4%, light-dark(oklch(0.95 0.034 142), oklch(0.2 0.022 142)) 96%)",
  },
  sage: {
    backgroundImage:
      "radial-gradient(85% 72% at 86% 4%, light-dark(oklch(0.98 0.026 138 / 0.8), oklch(0.32 0.035 138 / 0.32)), transparent 68%), linear-gradient(154deg, light-dark(oklch(0.905 0.038 146), oklch(0.245 0.028 146)) 6%, light-dark(oklch(0.95 0.032 126), oklch(0.2 0.02 126)) 95%)",
  },
  eucalyptus: {
    backgroundImage:
      "radial-gradient(88% 75% at 16% 100%, light-dark(oklch(0.97 0.034 176 / 0.78), oklch(0.33 0.04 176 / 0.34)), transparent 70%), linear-gradient(145deg, light-dark(oklch(0.895 0.042 178), oklch(0.245 0.034 178)) 6%, light-dark(oklch(0.948 0.034 156), oklch(0.2 0.022 156)) 94%)",
  },
  moss: {
    backgroundImage:
      "radial-gradient(82% 70% at 18% 0%, light-dark(oklch(0.98 0.034 118 / 0.82), oklch(0.33 0.036 118 / 0.32)), transparent 68%), linear-gradient(152deg, light-dark(oklch(0.905 0.044 128), oklch(0.25 0.032 128)) 6%, light-dark(oklch(0.95 0.034 104), oklch(0.205 0.02 104)) 94%)",
  },
  fern: {
    backgroundImage:
      "radial-gradient(80% 72% at 52% 0%, light-dark(oklch(0.985 0.03 152 / 0.84), oklch(0.34 0.04 152 / 0.35)), transparent 68%), linear-gradient(160deg, light-dark(oklch(0.89 0.044 152), oklch(0.245 0.034 152)) 6%, light-dark(oklch(0.946 0.034 172), oklch(0.2 0.024 172)) 94%)",
  },
  jade: {
    backgroundImage:
      "radial-gradient(84% 72% at 88% 92%, light-dark(oklch(0.975 0.036 166 / 0.8), oklch(0.34 0.042 166 / 0.34)), transparent 70%), linear-gradient(142deg, light-dark(oklch(0.898 0.048 168), oklch(0.248 0.036 168)) 4%, light-dark(oklch(0.95 0.034 146), oklch(0.202 0.022 146)) 96%)",
  },
  meadow: {
    backgroundImage:
      "radial-gradient(84% 72% at 84% 0%, light-dark(oklch(0.985 0.036 114 / 0.85), oklch(0.34 0.038 114 / 0.32)), transparent 68%), linear-gradient(150deg, light-dark(oklch(0.912 0.046 116), oklch(0.255 0.032 116)) 6%, light-dark(oklch(0.95 0.034 140), oklch(0.205 0.022 140)) 94%)",
  },
  spruce: {
    backgroundImage:
      "radial-gradient(84% 72% at 14% 4%, light-dark(oklch(0.975 0.032 186 / 0.82), oklch(0.32 0.034 186 / 0.32)), transparent 68%), linear-gradient(156deg, light-dark(oklch(0.895 0.04 188), oklch(0.24 0.028 188)) 6%, light-dark(oklch(0.948 0.034 162), oklch(0.198 0.02 162)) 94%)",
  },
  // The draft's warm wash: apricot to amber linen, calm, never loud; a deep warm twin in dark mode.
  draft: {
    backgroundImage:
      "radial-gradient(85% 75% at 86% 0%, light-dark(oklch(0.985 0.03 82 / 0.85), oklch(0.36 0.045 70 / 0.34)), transparent 68%), linear-gradient(150deg, light-dark(oklch(0.93 0.048 66), oklch(0.28 0.04 62)) 4%, light-dark(oklch(0.958 0.036 84), oklch(0.22 0.026 78)) 96%)",
  },
  // The finish, one layer over the wash.
  finish: {
    position: "absolute",
    inset: 0,
  },
  // Twin soft orbs of light, one high on the left, one low on the right.
  bloom: {
    backgroundImage:
      "radial-gradient(58% 68% at 12% 18%, light-dark(oklch(0.99 0.03 142 / 0.6), oklch(0.45 0.06 142 / 0.22)), transparent 70%), radial-gradient(62% 62% at 92% 94%, light-dark(oklch(0.82 0.06 166 / 0.3), oklch(0.38 0.06 166 / 0.2)), transparent 70%)",
  },
  // Whisper-fine contour arcs, round the top left corner.
  arcs: {
    backgroundImage:
      "repeating-radial-gradient(circle at 0% 0%, transparent 0 18px, light-dark(oklch(0.32 0.05 156 / 0.075), oklch(0.9 0.04 156 / 0.07)) 18px 19px)",
  },
  // A soft diagonal veil of light across the card, with a fainter second band after it.
  sheen: {
    backgroundImage:
      "linear-gradient(118deg, transparent 18%, light-dark(oklch(1 0 0 / 0.42), oklch(1 0 0 / 0.06)) 42%, transparent 62%), linear-gradient(118deg, transparent 58%, light-dark(oklch(1 0 0 / 0.22), oklch(1 0 0 / 0.035)) 72%, transparent 86%)",
  },
  // Botanical paper grain under a breath of light from the top left.
  grain: {
    backgroundImage: `linear-gradient(125deg, light-dark(oklch(1 0 0 / 0.28), oklch(1 0 0 / 0.04)) 0%, transparent 45%, light-dark(oklch(0.78 0.05 158 / 0.16), oklch(0.35 0.04 158 / 0.12)) 100%), ${GRAIN}`,
    backgroundSize: "100% 100%, 160px 160px",
    mixBlendMode: "overlay",
    opacity: 0.38,
  },
  // The draft's finishes: the same veil, warmer; the same arcs, in amber, from the far corner.
  draftSheen: {
    backgroundImage:
      "linear-gradient(118deg, transparent 18%, light-dark(oklch(1 0.01 85 / 0.45), oklch(1 0 0 / 0.06)) 42%, transparent 62%), linear-gradient(118deg, transparent 58%, light-dark(oklch(1 0.01 85 / 0.24), oklch(1 0 0 / 0.035)) 72%, transparent 86%)",
  },
  draftArcs: {
    backgroundImage:
      "repeating-radial-gradient(circle at 100% 0%, transparent 0 18px, light-dark(oklch(0.45 0.08 60 / 0.08), oklch(0.9 0.05 75 / 0.07)) 18px 19px)",
  },
});

/** A whole number from `seed`, the same for the same seed: arithmetic, so it stays in range. */
const hashOf = (seed: string): number => {
  let hash = 0;
  for (const letter of seed) {
    hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  return hash;
};

/** The item of `list` that `index` falls on, round and round. */
const pick = <T,>(list: readonly [T, ...T[]], index: number): T =>
  list[index % list.length] ?? list[0];

/** A card's calm ground: an Evergreen wash and finish of its own, or the draft's warm one. */
export const CardBackdrop = ({
  seed,
  tone = "evergreen",
}: {
  /** What the card shows, by its stable ID: the same seed always wears the same ground. */
  seed: string;
  /** In use, or still a draft, a proposal or waiting for someone. */
  tone?: CardBackdropTone;
}) => {
  const hash = hashOf(seed);
  const turn = Math.floor(hash / WASHES.length);
  const wash = tone === "draft" ? "draft" : pick(WASHES, hash);
  const finish =
    tone === "draft" ? pick(DRAFT_FINISHES, turn) : pick(FINISHES, turn);
  return (
    <span aria-hidden="true" {...stylex.props(styles.backdrop, styles[wash])}>
      <span {...stylex.props(styles.finish, styles[finish])} />
    </span>
  );
};
