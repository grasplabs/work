import { designOf, stephen } from "@grasp-os/souls/design";
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps } from "react";

import { usePlain } from "./drawing.ts";
import { SoulHead } from "./soul-head.tsx";

// A Soul's head before its name on the pill over its chat. A head's box has
// its face in the middle, so one with something on it hangs a little low:
// here its body is what stands level with the name. A plain head already sits
// in the middle of its box, so it stays put.

const styles = stylex.create({
  head: {
    display: "inline-flex",
    flexShrink: 0,
  },
  level: (shift: string) => ({
    transform: `translateY(${shift})`,
  }),
});

export const PillHead = ({
  look,
  mood,
}: Pick<ComponentProps<typeof SoulHead>, "look" | "mood">) => {
  const plain = usePlain();
  const { head } = look === "stephen" ? stephen : designOf(look);
  return (
    <span
      {...stylex.props(
        styles.head,
        !plain && styles.level(`${-100 * head.bare.y}%`)
      )}
    >
      <SoulHead look={look} mood={mood} size="pick" />
    </span>
  );
};
