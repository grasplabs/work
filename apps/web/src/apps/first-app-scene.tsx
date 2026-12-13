import { media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";

// The three centres and poses exported with the plate, in its own pixels.
// The pencil, helmet and grips are part of the foreground, above all three.
const plate = {
  width: 920,
  height: 504,
  orbs: [
    {
      palette: "evergreen",
      cx: 802.81,
      cy: 197.63,
      diameter: 146.9,
      faceYawDeg: -24.35,
      facePitchDeg: 9.85,
      rollDeg: -12,
    },
    {
      palette: "ember",
      cx: 107.29,
      cy: 355.9,
      diameter: 123.47,
      faceYawDeg: 22.52,
      facePitchDeg: 0.8,
      rollDeg: 7,
    },
    {
      palette: "ocean",
      cx: 248.65,
      cy: 68.7,
      diameter: 102.23,
      faceYawDeg: 21.72,
      facePitchDeg: -4.24,
      rollDeg: 8,
    },
  ],
} as const;

// StyleX compiles these coordinates into the stylesheet. The plate and
// the three solo frames all use the same containing block from first paint.
const styles = stylex.create({
  scene: {
    width: "100%",
    maxWidth: { default: 460, [media.maxSm]: 300 },
    aspectRatio: `${plate.width} / ${plate.height}`,
    position: "relative",
    pointerEvents: "none",
  },
  foreground: {
    display: "block",
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
  },
  frame: {
    position: "absolute",
    aspectRatio: "1",
    transformOrigin: "50% 51%",
    translate: "-50% -51%",
  },
  // The Orb fills 69% of its solo frame.
  evergreen: {
    left: `${(100 * plate.orbs[0].cx) / plate.width}%`,
    top: `${(100 * plate.orbs[0].cy) / plate.height}%`,
    width: `${(100 * plate.orbs[0].diameter) / (0.69 * plate.width)}%`,
    rotate: `${plate.orbs[0].rollDeg}deg`,
  },
  ember: {
    left: `${(100 * plate.orbs[1].cx) / plate.width}%`,
    top: `${(100 * plate.orbs[1].cy) / plate.height}%`,
    width: `${(100 * plate.orbs[1].diameter) / (0.69 * plate.width)}%`,
    rotate: `${plate.orbs[1].rollDeg}deg`,
  },
  ocean: {
    left: `${(100 * plate.orbs[2].cx) / plate.width}%`,
    top: `${(100 * plate.orbs[2].cy) / plate.height}%`,
    width: `${(100 * plate.orbs[2].diameter) / (0.69 * plate.width)}%`,
    rotate: `${plate.orbs[2].rollDeg}deg`,
  },
  fill: { display: "block", width: "100%", height: "100%" },
  target: (x: number, y: number) => ({
    position: "absolute",
    insetInlineStart: `${x}%`,
    insetBlockStart: `${y}%`,
  }),
});

const radians = Math.PI / 180;

const Builder = ({ pose }: { pose: (typeof plate.orbs)[number] }) => {
  const { faceYawDeg, facePitchDeg, palette } = pose;
  const target = useRef<HTMLSpanElement>(null);
  const [lookAt, setLookAt] = useState<{ x: number; y: number }>();
  useEffect(() => {
    // Only the eyes need a viewport point. Once the prop is in view,
    // the stage holds the direction as the illustration scales.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting === true) {
        const { x, y } = entry.boundingClientRect;
        setLookAt({ x, y });
        observer.disconnect();
      }
    });
    if (target.current !== null) {
      observer.observe(target.current);
    }
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div {...stylex.props(styles.frame, styles[palette])}>
      <AgentOrb live palette={palette} lookAt={lookAt} style={styles.fill} />
      <span
        ref={target}
        {...stylex.props(
          styles.target(
            50 + 100 * Math.tan(faceYawDeg * radians),
            50 - 100 * Math.tan(facePitchDeg * radians)
          )
        )}
      />
    </div>
  );
};

export const FirstAppScene = () => (
  <div
    aria-hidden="true"
    data-slot="first-run-hero"
    {...stylex.props(styles.scene)}
  >
    {plate.orbs.map((pose) => (
      <Builder key={pose.palette} pose={pose} />
    ))}
    <img
      alt=""
      aria-hidden="true"
      src="/first-run/app-scene.webp"
      width={plate.width}
      height={plate.height}
      {...stylex.props(styles.foreground)}
    />
  </div>
);
