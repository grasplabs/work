import { stephen as his } from "@grasp-os/souls/design";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useSyncExternalStore } from "react";

import { usePlain } from "../../souls/drawing.ts";
import { PlainHead } from "../../souls/plain-head.tsx";
import { face } from "../face.stylex.ts";
import { fits, room } from "../talk.stylex.ts";
import {
  enterRoom,
  isAcross,
  isThrough,
  onStephen,
  stephen,
} from "./stephen.ts";
import type { Seat } from "./stephen.ts";

// The room every screen of the interview stands in, and Stephen in it
// (stephen.ts). Where a browser can't draw it, a soft light and his plain
// head are there instead.

const styles = stylex.create({
  room: {
    position: "absolute",
    inset: 0,
    zIndex: -1,
    overflow: "hidden",
    pointerEvents: "none",
    backgroundColor: face.ground,
    backgroundImage: {
      default:
        "radial-gradient(60% 50% at 22% 12%, #d5e4ff, transparent), radial-gradient(50% 50% at 82% 22%, #e5dcff, transparent), radial-gradient(70% 60% at 50% 100%, #ffe6f2, transparent)",
      [media.forcedColors]: "none",
    },
  },
  drawn: { position: "absolute", inset: 0 },
  gone: { display: "none" },
  plain: {
    position: "absolute",
    insetBlockStart: "18%",
    insetInlineStart: "50%",
    width: "min(260px, 34vh)",
    height: "min(260px, 34vh)",
    transform: "translateX(-50%)",
  },
  // Beside the transcript, in the middle of the room there is left.
  beside: {
    insetInlineStart: {
      default: `calc((100% - ${room.paneWide}) / 2)`,
      [fits.narrow]: "50%",
    },
    insetBlockStart: { default: "20%", [fits.narrow]: "8%" },
  },
});

export const Stage = () => {
  const plain = usePlain();
  const across = useSyncExternalStore(onStephen, isAcross, isAcross);
  return (
    <div aria-hidden="true" {...stylex.props(styles.room)}>
      <div
        ref={enterRoom}
        {...stylex.props(styles.drawn, plain && styles.gone)}
      />
      {plain ? (
        <span {...stylex.props(styles.plain, across && styles.beside)}>
          <PlainHead colours={his.colours} />
        </span>
      ) : null}
    </div>
  );
};

/** While a screen stands, he sits there; the next screen says where he goes. */
export const useSeat = (seat: Seat): void => {
  useEffect(() => {
    stephen.sit(seat);
  }, [seat]);
};

/** Whether he came through the glass: until then, the talk's own things wait. */
export const useThrough = (): boolean =>
  useSyncExternalStore(onStephen, isThrough, isThrough);
