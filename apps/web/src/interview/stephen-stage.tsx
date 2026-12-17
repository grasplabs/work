import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { use, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { ReactNode } from "react";

import { StephenActor } from "./stephen-actor.tsx";
import type { StageRect, StephenTarget } from "./stephen-actor.tsx";
import { StageContext } from "./stephen-spot.tsx";
import type { Mark, Spot } from "./stephen-spot.tsx";

// The stage round every step of the interview, with Stephen on it: one
// Orb, mounted once, however the screens under it come and go. A step
// marks where he is to be with a `StephenSpot`; the newest one on the page
// counts. The stage follows that place frame by frame while it is on
// screen, so he stays on it through a scroll, a resize, words that grow
// above it or a swell of what he is on.

const styles = stylex.create({
  stage: {
    position: "relative",
    isolation: "isolate",
    height: "100svh",
    overflow: "hidden",
    backgroundColor: `light-dark(color-mix(in oklab, ${colors.brandMint} 5%, ${colors.background}), ${colors.background})`,
    backgroundImage: [
      `radial-gradient(76rem 38rem at 50% -6rem, light-dark(color-mix(in oklab, ${colors.brandMint} 24%, transparent), color-mix(in oklab, ${colors.brandPine} 48%, transparent)), transparent 72%)`,
      `radial-gradient(56rem 36rem at 10% 106%, light-dark(color-mix(in oklab, ${colors.brandLime} 34%, transparent), color-mix(in oklab, ${colors.brandMint} 12%, transparent)), transparent 68%)`,
      `radial-gradient(56rem 36rem at 90% 104%, light-dark(color-mix(in oklab, ${colors.brandMint} 20%, transparent), color-mix(in oklab, ${colors.brandPine} 34%, transparent)), transparent 68%)`,
    ].join(", "),
  },
  // Decoration to whoever can't see him: the steps say what he does in words.
  layer: { position: "absolute", inset: 0, pointerEvents: "none" },
  // Under the screen, whose own layer is 1 (frame.tsx), or over it.
  under: { zIndex: 0 },
  over: { zIndex: 2 },
});

/** Tells `tell` where `element` is on `stage`, now and each time that changes, until stopped. */
const follow = (
  element: HTMLElement,
  stage: HTMLElement,
  tell: (rect: StageRect) => void
): (() => void) => {
  let last: StageRect | null = null;
  let frame = 0;
  const look = (): void => {
    const own = element.getBoundingClientRect();
    // A hidden spot can collapse a frame before its ResizeObserver hands over.
    // Keep his last place until the next real measurement.
    if (own.width === 0 || own.height === 0) {
      frame = requestAnimationFrame(look);
      return;
    }
    const round = stage.getBoundingClientRect();
    const rect = {
      x: own.x - round.x,
      y: own.y - round.y,
      width: own.width,
      height: own.height,
    };
    if (
      last?.x !== rect.x ||
      last.y !== rect.y ||
      last.width !== rect.width ||
      last.height !== rect.height
    ) {
      last = rect;
      tell(rect);
    }
    frame = requestAnimationFrame(look);
  };
  look();
  return () => {
    cancelAnimationFrame(frame);
  };
};

/** The places on the page, the newest last. */
const marked = (was: readonly Spot[], { spot, on }: Mark): readonly Spot[] =>
  on ? [...was, spot] : was.filter((each) => each !== spot);

const Stage = ({ children }: { children: ReactNode }) => {
  const stage = useRef<HTMLDivElement>(null);
  const [spots, mark] = useReducer(marked, []);
  const [target, setTarget] = useState<StephenTarget | null>(null);
  const now = spots.findLast(({ fallback }) => !fallback) ?? spots.at(-1);
  // Between two screens nothing is marked for a moment: he stays as he was.
  const [last, setLast] = useState(now);
  if (now !== undefined && now !== last) {
    setLast(now);
  }
  const at = now ?? last;
  const element = now?.element;
  const id = now?.id;
  useLayoutEffect(() => {
    const root = stage.current;
    return root === null || element === undefined || id === undefined
      ? undefined
      : follow(element, root, (rect) => {
          setTarget({ id, rect, size: Math.min(rect.width, rect.height) });
        });
  }, [element, id]);
  return (
    <StageContext value={mark}>
      <div ref={stage} {...stylex.props(styles.stage)}>
        {children}
        <div
          aria-hidden="true"
          {...stylex.props(
            styles.layer,
            at?.layer === "over" ? styles.over : styles.under
          )}
        >
          <StephenActor
            state={at?.state ?? "idle"}
            step={at?.step ?? "opening"}
            target={target}
          />
        </div>
      </div>
    </StageContext>
  );
};

/**
 * The stage, round everything the interview shows; inside another one,
 * only what it holds. So the screens that hold one another each ask for
 * it, and the outermost keeps him.
 */
export const StephenStage = ({
  children,
}: {
  children: ReactNode;
}): ReactNode =>
  use(StageContext) === null ? <Stage>{children}</Stage> : children;
