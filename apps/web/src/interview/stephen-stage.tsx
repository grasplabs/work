import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { use, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { ReactNode } from "react";

import { StephenActor } from "./stephen-actor.tsx";
import type { StageRect, StephenTarget } from "./stephen-actor.tsx";
import { RoomOpening, StageContext } from "./stephen-spot.tsx";
import type { Mark, Spot } from "./stephen-spot.tsx";

// The stage round every step of the interview, with Stephen on it: one
// Orb, mounted once, however the screens under it come and go. A step
// marks where he is to be with a `StephenSpot`; the newest one on the page
// counts. The stage follows that place frame by frame while it is on
// screen, so he stays on it through a scroll, a resize, words that grow
// above it or a swell of what he is on. He stands over the screens, whose
// blocks have grounds of their own, and takes no press from them; where his
// place scrolls out of its block he is cut off with it.

const styles = stylex.create({
  stage: {
    position: "relative",
    isolation: "isolate",
    height: "100dvh",
    // His canvas extends past the phone. Focusing the composer must never
    // scroll the whole stage sideways into that extra space.
    overflow: "clip",
    backgroundColor: colors.background,
  },
  // Decoration to whoever can't see him: the steps say what he does in words.
  // Over the screen, whose own layer is 1 (frame.tsx).
  layer: { position: "absolute", inset: 0, zIndex: 2, pointerEvents: "none" },
});

/** What of the stage shows him, while the block he is in (`data-stephen-room`) scrolls him past its edge. */
const cutBy = (room: DOMRect | undefined, own: DOMRect, round: DOMRect) =>
  room === undefined || (own.top >= room.top && own.bottom <= room.bottom)
    ? ""
    : `inset(${room.top - round.top}px 0 ${round.bottom - room.bottom}px)`;

/** Tells `tell` where `element` is on `stage`, now and each time that changes, until stopped. */
const follow = (
  element: HTMLElement,
  stage: HTMLElement,
  layer: HTMLElement,
  tell: (rect: StageRect) => void
): (() => void) => {
  let last: StageRect | null = null;
  let frame = 0;
  const room = element.closest("[data-stephen-room]");
  const look = (): void => {
    const own = element.getBoundingClientRect();
    // A hidden spot can collapse a frame before its ResizeObserver hands over.
    // Keep his last place until the next real measurement.
    if (own.width === 0 || own.height === 0) {
      frame = requestAnimationFrame(look);
      return;
    }
    const round = stage.getBoundingClientRect();
    layer.style.clipPath = cutBy(room?.getBoundingClientRect(), own, round);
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
  const layer = useRef<HTMLDivElement>(null);
  const [opening, setOpening] = useState(false);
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
    const over = layer.current;
    return root === null ||
      over === null ||
      element === undefined ||
      id === undefined
      ? undefined
      : follow(element, root, over, (rect) => {
          setTarget({
            element,
            id,
            rect,
            size: Math.min(rect.width, rect.height),
          });
        });
  }, [element, id]);
  return (
    <StageContext value={mark}>
      <div ref={stage} {...stylex.props(styles.stage)}>
        <RoomOpening value={opening}>{children}</RoomOpening>
        <div aria-hidden="true" ref={layer} {...stylex.props(styles.layer)}>
          <StephenActor
            onOpening={setOpening}
            rating={at?.rating}
            label={at?.label}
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
