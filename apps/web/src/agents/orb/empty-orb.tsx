import { EmptyMedia } from "@grasp-os/ui/components/empty";
import type { EmptyIllustration } from "@grasp-os/ui/components/empty";
import * as stylex from "@stylexjs/stylex";
import { lazy, Suspense } from "react";

import { useMediaQuery } from "../../use-media-query.ts";

const styles = stylex.create({
  stage: { width: "88px", height: "88px" },
  face: { forcedColorAdjust: "none" },
});

const Face = () => (
  <svg
    aria-hidden="true"
    width="64"
    height="64"
    viewBox="0 0 64 64"
    {...stylex.props(styles.face)}
  >
    <circle cx="32" cy="32" r="31" fill="CanvasText" />
    <path
      d="M22 24v12M42 24v12"
      stroke="Canvas"
      strokeLinecap="round"
      strokeWidth="7"
    />
  </svg>
);

// A missing chunk must never take down the page that offers a retry.
const Canvas = lazy(async () => {
  try {
    const { EmptyOrbCanvas } = await import("./empty-orb-canvas.tsx");
    return { default: EmptyOrbCanvas };
  } catch {
    return { default: Face };
  }
});

export const EmptyOrb = ({ mood }: { mood: EmptyIllustration }) => {
  const contrast = useMediaQuery("(forced-colors: active)");
  return (
    <EmptyMedia style={styles.stage}>
      {contrast ? (
        <Face />
      ) : (
        <Suspense fallback={null}>
          <Canvas mood={mood} />
        </Suspense>
      )}
    </EmptyMedia>
  );
};
