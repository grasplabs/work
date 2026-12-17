import { Heading } from "@grasp-os/ui/components/heading";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

// The welcome's title on two whole lines, at the product's own title sizes.

const titleStyles = stylex.create({
  // The room it is measured in: all of its column, however short its words.
  room: { width: "100%" },
  line: { display: { default: "inline", [media.sm]: "block" } },
  whole: { whiteSpace: { default: null, [media.sm]: "nowrap" } },
});

/** The title's sizes, from the largest: a step down before a line of it would break. */
const titleSizes = ["xl", "lg", "default"] as const;
const sizeNames: readonly string[] = titleSizes;

const nothing = (): void => {
  // No title to measure.
};

/**
 * The title's size: the largest at which each of its two lines stands whole
 * in the room. A new width of the room starts again from the largest; a
 * line that runs over takes the next size down. On a phone the lines are
 * one run of words, which never runs over.
 */
const useTitleSize = () => {
  const [step, setStep] = useState(0);
  const firstLine = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const title = firstLine.current?.parentElement;
    const room = title?.parentElement;
    if (
      title === null ||
      title === undefined ||
      room === null ||
      room === undefined
    ) {
      return nothing;
    }
    // The room's width, not the title's: the title is only as wide as its words.
    let width = -1;
    const runsOver = (): boolean =>
      [...title.children].some((line) => line.scrollWidth > line.clientWidth);
    const fit = (): void => {
      const at = sizeNames.indexOf(title.dataset.size ?? "");
      if (room.clientWidth !== width && at > 0) {
        width = room.clientWidth;
        setStep(0);
        return;
      }
      width = room.clientWidth;
      if (runsOver()) {
        setStep(Math.min(at + 1, titleSizes.length - 1));
      }
    };
    const watch = new ResizeObserver(fit);
    watch.observe(room);
    watch.observe(title);
    let current = true;
    // The serif arrives after the first measure, a little wider or narrower: measured again.
    const settle = async (): Promise<void> => {
      try {
        await document.fonts.ready;
      } catch {
        // A page without the fonts' API measures once, as it is.
        return;
      }
      if (current) {
        width = -1;
        fit();
      }
    };
    void settle();
    return () => {
      current = false;
      watch.disconnect();
    };
  }, []);
  return {
    size: titleSizes[step] ?? "xl",
    // At the smallest size a line that still runs over wraps, rather than leave the window.
    whole: step < titleSizes.length - 1,
    firstLine,
  };
};

/** The title's two lines, each whole from a small laptop up; on a phone one balanced run. */
export const Title = ({ lines }: { lines: readonly string[] }) => {
  const { size, whole, firstLine } = useTitleSize();
  return (
    <div {...stylex.props(titleStyles.room)}>
      <Heading level={1} size={size}>
        {lines.map((line, at) => (
          <span
            key={line}
            ref={at === 0 ? firstLine : undefined}
            {...stylex.props(titleStyles.line, whole && titleStyles.whole)}
          >
            {/* On a phone the two lines are one run of words: a space between them. */}
            {at === 0 ? "" : " "}
            {line}
          </span>
        ))}
      </Heading>
    </div>
  );
};
