import { Button } from "@grasp-os/ui/components/button";
import {
  markScrollEdges,
  useScrollEdges,
} from "@grasp-os/ui/hooks/use-scroll-edges";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { useLessMotion } from "../brain/less-motion.ts";

// A row that scrolls sideways, and the two buttons that move it for who has
// no trackpad to.

/** How much of a view one press moves it. */
const STEP = 0.8;

const styles = stylex.create({
  steps: { display: "flex", alignItems: "center", gap: space[1] },
});

/** `onRow`, the row's ref, and its buttons while there is more to either side. */
export const useRail = (words: { previous: string; next: string }) => {
  const lessMotion = useLessMotion();
  const row = useRef<HTMLElement | null>(null);
  const [before, setBefore] = useState(false);
  const [after, setAfter] = useState(false);
  const edges = useScrollEdges({
    onChange: (found, element) => {
      markScrollEdges(found, element);
      setBefore(found.start);
      setAfter(found.end);
    },
  });
  /** Moves the row most of a view on, or back; right to left, the other way on the screen. */
  const step = (forward: boolean) => {
    const element = row.current;
    if (element === null) {
      return;
    }
    const sideways = getComputedStyle(element).direction === "rtl" ? -1 : 1;
    element.scrollBy({
      left: element.clientWidth * STEP * (forward ? 1 : -1) * sideways,
      behavior: lessMotion ? "auto" : "smooth",
    });
  };
  return {
    onRow: (element: HTMLElement | null) => {
      row.current = element;
      return edges(element);
    },
    steps:
      before || after ? (
        <div {...stylex.props(styles.steps)}>
          <Button
            aria-label={words.previous}
            disabled={!before}
            onClick={() => {
              step(false);
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ChevronLeftIcon} />
          </Button>
          <Button
            aria-label={words.next}
            disabled={!after}
            onClick={() => {
              step(true);
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ChevronRightIcon} />
          </Button>
        </div>
      ) : null,
  };
};
