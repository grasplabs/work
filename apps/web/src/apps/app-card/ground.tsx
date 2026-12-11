import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// An App card's calm botanical ground: one of eight refined Evergreen-spectrum washes paired with
// one of four subtle finishes (dots, contour arcs, twin light bloom, or paper grain), chosen
// deterministically from the App's ID (32 unique variations) so every App feels distinct, calm,
// and unmistakably Grasp with instant first paint.

/** The calm green-palette washes an App card stage can wear. */
export type AppCardGroundTone =
  | "mint"
  | "sage"
  | "eucalyptus"
  | "moss"
  | "fern"
  | "jade"
  | "meadow"
  | "spruce";

/** The subtle surface finish laid softly over the green wash. */
export type AppCardGroundFinish = "dots" | "arcs" | "bloom" | "grain";

const TONES: readonly AppCardGroundTone[] = [
  "mint",
  "sage",
  "eucalyptus",
  "moss",
  "fern",
  "jade",
  "meadow",
  "spruce",
];

const FINISHES: readonly AppCardGroundFinish[] = [
  "dots",
  "arcs",
  "bloom",
  "grain",
];

const styles = stylex.create({
  ground: {
    position: "absolute",
    inset: 0,
    zIndex: -1,
    overflow: "hidden",
    pointerEvents: "none",
    backgroundColor: colors.muted,
  },
  // Eight calm botanical green washes across Grasp's Evergreen palette (airy lightness, gentle chroma).
  mint: {
    backgroundImage:
      "radial-gradient(85% 75% at 14% 0%, light-dark(oklch(0.98 0.032 156 / 0.85), oklch(0.34 0.04 156 / 0.35)), transparent 68%), linear-gradient(148deg, light-dark(oklch(0.895 0.046 160), oklch(0.25 0.034 160)) 4%, light-dark(oklch(0.95 0.026 142), oklch(0.2 0.022 142)) 96%)",
  },
  sage: {
    backgroundImage:
      "radial-gradient(85% 72% at 86% 4%, light-dark(oklch(0.98 0.026 138 / 0.8), oklch(0.32 0.035 138 / 0.32)), transparent 68%), linear-gradient(154deg, light-dark(oklch(0.9 0.036 146), oklch(0.245 0.028 146)) 6%, light-dark(oklch(0.952 0.022 126), oklch(0.2 0.02 126)) 95%)",
  },
  eucalyptus: {
    backgroundImage:
      "radial-gradient(88% 75% at 16% 100%, light-dark(oklch(0.97 0.034 176 / 0.78), oklch(0.33 0.04 176 / 0.34)), transparent 70%), linear-gradient(145deg, light-dark(oklch(0.892 0.042 178), oklch(0.245 0.034 178)) 6%, light-dark(oklch(0.948 0.024 156), oklch(0.2 0.022 156)) 94%)",
  },
  moss: {
    backgroundImage:
      "radial-gradient(82% 70% at 18% 0%, light-dark(oklch(0.98 0.034 118 / 0.82), oklch(0.33 0.036 118 / 0.32)), transparent 68%), linear-gradient(152deg, light-dark(oklch(0.905 0.044 128), oklch(0.25 0.032 128)) 6%, light-dark(oklch(0.955 0.024 104), oklch(0.205 0.02 104)) 94%)",
  },
  fern: {
    backgroundImage:
      "radial-gradient(80% 72% at 52% 0%, light-dark(oklch(0.985 0.03 152 / 0.84), oklch(0.34 0.04 152 / 0.35)), transparent 68%), linear-gradient(160deg, light-dark(oklch(0.89 0.044 152), oklch(0.245 0.034 152)) 6%, light-dark(oklch(0.946 0.028 172), oklch(0.2 0.024 172)) 94%)",
  },
  jade: {
    backgroundImage:
      "radial-gradient(84% 72% at 88% 92%, light-dark(oklch(0.975 0.038 166 / 0.8), oklch(0.34 0.042 166 / 0.34)), transparent 70%), linear-gradient(142deg, light-dark(oklch(0.898 0.048 168), oklch(0.248 0.036 168)) 4%, light-dark(oklch(0.952 0.024 146), oklch(0.202 0.022 146)) 96%)",
  },
  meadow: {
    backgroundImage:
      "radial-gradient(84% 72% at 84% 0%, light-dark(oklch(0.985 0.038 114 / 0.85), oklch(0.34 0.038 114 / 0.32)), transparent 68%), linear-gradient(150deg, light-dark(oklch(0.912 0.046 116), oklch(0.255 0.032 116)) 6%, light-dark(oklch(0.955 0.026 140), oklch(0.205 0.022 140)) 94%)",
  },
  spruce: {
    backgroundImage:
      "radial-gradient(84% 72% at 14% 4%, light-dark(oklch(0.975 0.028 186 / 0.82), oklch(0.32 0.034 186 / 0.32)), transparent 68%), linear-gradient(156deg, light-dark(oklch(0.895 0.034 188), oklch(0.24 0.028 188)) 6%, light-dark(oklch(0.948 0.024 162), oklch(0.198 0.02 162)) 94%)",
  },
  // Four subtle, tactile finishes laid softly over the botanical wash.
  finish: {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
  },
  dots: {
    backgroundImage:
      "radial-gradient(circle, light-dark(oklch(0.28 0.05 156 / 0.12), oklch(0.92 0.04 156 / 0.1)) 1px, transparent 1px)",
    backgroundSize: "10px 10px",
  },
  arcs: {
    backgroundImage:
      "repeating-radial-gradient(circle at 0% 0%, transparent 0 18px, light-dark(oklch(0.32 0.05 156 / 0.075), oklch(0.9 0.04 156 / 0.07)) 18px 19px)",
  },
  bloom: {
    backgroundImage:
      "radial-gradient(58% 68% at 12% 18%, light-dark(oklch(0.99 0.035 142 / 0.6), oklch(0.45 0.06 142 / 0.22)), transparent 70%), radial-gradient(62% 62% at 92% 94%, light-dark(oklch(0.82 0.065 166 / 0.32), oklch(0.38 0.06 166 / 0.2)), transparent 70%)",
  },
  grain: {
    backgroundImage: `linear-gradient(125deg, light-dark(oklch(1 0 0 / 0.28), oklch(1 0 0 / 0.04)) 0%, transparent 45%, light-dark(oklch(0.78 0.05 158 / 0.16), oklch(0.35 0.04 158 / 0.12)) 100%), url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='g'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 0 0 0 0 1'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url%28%23g%29'/%3E%3C/svg%3E")`,
    backgroundSize: "100% 100%, 160px 160px",
    mixBlendMode: "overlay",
    opacity: 0.38,
  },
});

/** The calm botanical green wash behind an App's preview window. */
export const AppCardGround = ({
  tone,
  finish,
}: {
  tone: AppCardGroundTone;
  finish: AppCardGroundFinish;
}) => (
  <span aria-hidden="true" {...stylex.props(styles.ground, styles[tone])}>
    <span {...stylex.props(styles.finish, styles[finish])} />
  </span>
);

/** Deterministic calm green-palette wash + special finish for an App from its ID (32 variations). */
export const appCardGroundOf = (
  id: string
): { tone: AppCardGroundTone; finish: AppCardGroundFinish } => {
  let hash = 0;
  for (const letter of id) {
    hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  const tone = TONES[hash % TONES.length] ?? "mint";
  const finish =
    FINISHES[Math.floor(hash / TONES.length) % FINISHES.length] ?? "dots";
  return { tone, finish };
};
