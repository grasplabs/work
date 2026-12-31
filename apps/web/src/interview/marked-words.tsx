import type { FactTag } from "@grasp-os/shared/interview-turn";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { face } from "./face.stylex.ts";
import { markedPieces } from "./progress.ts";

// What Stephen marked in what someone said: the words that matter take
// colour once he wrote them down, each saying what it is when pointed at.

const styles = stylex.create({
  mark: {
    color: { default: face.mark, [media.forcedColors]: "inherit" },
    backgroundColor: "transparent",
    animationName: {
      default: stylex.keyframes({ from: { color: face.ink } }),
      [media.reducedMotion]: "none",
    },
    animationDuration: "600ms",
  },
});

/** Something the person said, with what Stephen marked in it. */
export const Marked = ({
  text,
  marks,
  names,
}: {
  text: string;
  marks: { quote: string; tag: FactTag }[];
  names: Record<FactTag, string>;
}) =>
  markedPieces(text, marks).map((piece) =>
    piece.tag === null ? (
      <span key={piece.at}>{piece.text}</span>
    ) : (
      <mark
        key={piece.at}
        title={names[piece.tag]}
        {...stylex.props(styles.mark)}
      >
        {piece.text}
      </mark>
    )
  );
