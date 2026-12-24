import { media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { attachField, attendField, poseField, releaseField } from "./engine.ts";
import type { Pose } from "./engine.ts";

// Stephen in the setup: never a figure, always the light behind the page.
// One canvas the size of the window under the page, drawn by one shader
// (shader.ts, engine.ts). Anything that can be pressed, chosen or typed
// in reaches him by itself, on every screen: he gathers round it, and his
// light fades there once it is left. Each screen gives him a `pose`, so he rests in
// another place and moves at another pace on every one. He is one for the
// whole app (the engine keeps him), so a screen drawn anew, as when the
// language changes, finds him as he was. Decoration: hidden from assistive
// tech, not drawn in forced colours, and under reduced motion still. Where
// WebGL can't run there is no light.

const styles = stylex.create({
  layer: {
    position: "fixed",
    inset: 0,
    zIndex: -1,
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    imageRendering: "pixelated",
    display: { default: "block", [media.forcedColors]: "none" },
  },
  // Where he listens for what is under the pointer or the keyboard's focus; no box of its own.
  listening: { display: "contents" },
  // Over the page: the pictures he draws on the things he holds.
  marks: { zIndex: 1 },
});

/** What he comes to: anything that can be pressed, chosen or typed in. */
const ALIVE =
  "button, a[href], input, textarea, select, [role=button], [role=radio], [role=option], [role=checkbox], [role=switch], [role=tab]";

/**
 * The thing to press an event happened on, if any. A row whose press is
 * its title (Damsko's Item: the title's target is stretched over the row)
 * is the row itself, so he lies round all of it, not round its words.
 */
const aliveAt = (target: EventTarget | null): Element | null => {
  const press = target instanceof Element ? target.closest(ALIVE) : null;
  // Words that act within a line of prose (a sentence of the read-back)
  // light themselves: a box of light round their lines would cut the prose.
  if (press?.closest("[data-field=still]") !== null && press !== null) {
    return null;
  }
  if (press?.closest("[data-slot=item-title]") === null || press === null) {
    return press;
  }
  return press.closest("[data-slot=item]") ?? press;
};

export const StephenField = ({
  pose,
  children,
}: {
  /** Where he rests on this screen and how he moves there. */
  pose: Pose;
  children: ReactNode;
}) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const marks = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current === null || marks.current === null) {
      return () => {
        // Nothing started.
      };
    }
    const stop = attachField(canvas.current, marks.current);
    return () => {
      stop?.();
    };
  }, []);
  useEffect(() => {
    poseField(pose);
  }, [pose]);
  return (
    <>
      <canvas aria-hidden="true" ref={canvas} {...stylex.props(styles.layer)} />
      {/* He comes to whatever is pressed, chosen or typed in, on every screen, and lets go once it is left. */}
      <div
        onBlur={(event) => {
          const left = aliveAt(event.target);
          if (left !== null) {
            releaseField(left);
          }
        }}
        onFocus={(event) => {
          attendField(aliveAt(event.target));
        }}
        onPointerOut={(event) => {
          const left = aliveAt(event.target);
          if (left !== null && !left.contains(aliveAt(event.relatedTarget))) {
            releaseField(left);
          }
        }}
        onPointerOver={(event) => {
          const over = aliveAt(event.target);
          if (over !== null) {
            attendField(over);
          }
        }}
        {...stylex.props(styles.listening)}
      >
        {children}
      </div>
      <canvas
        aria-hidden="true"
        ref={marks}
        {...stylex.props(styles.layer, styles.marks)}
      />
    </>
  );
};
