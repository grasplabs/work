import { Button } from "@grasp-os/ui/components/button";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

const appear = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["1"]})` },
});

const styles = stylex.create({
  // A quiet line with a quote's bar before it.
  quoted: {
    position: "relative",
    boxSizing: "border-box",
    minWidth: 0,
    maxWidth: "100%",
    paddingInlineStart: space["3"],
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    "::before": {
      content: "''",
      position: "absolute",
      insetBlock: `calc(${space["1"]} / 2)`,
      insetInlineStart: 0,
      width: size.codeBlockBarWidth,
      borderRadius: radius.full,
      backgroundColor: {
        default: colors.border,
        [media.forcedColors]: "CanvasText",
      },
    },
  },
  words: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    overflowWrap: "anywhere",
  },
  oneLine: { WebkitLineClamp: 1 },
  fewLines: { WebkitLineClamp: 3 },
  // Over the words in the box: the line, then its way out at the end.
  inBox: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    animationName: { default: appear, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
    animationTimingFunction: duration.ease,
  },
  grows: { flexGrow: 1 },
  flat: { margin: 0 },
  // Over the person's bubble, at its end of the line.
  overBubble: { maxWidth: "80%", marginInlineEnd: space["4"] },
});

/** The words of an answer a question is about, over the person's bubble. */
export const QuotedOver = ({ quote }: { quote: string }) => (
  <blockquote
    data-slot="quoted"
    {...stylex.props(styles.quoted, styles.flat, styles.overBubble)}
  >
    <span {...stylex.props(visuallyHidden)}>
      <Trans>About:</Trans>{" "}
    </span>
    <span {...stylex.props(styles.words, styles.fewLines)}>{quote}</span>
  </blockquote>
);

/** The words of an answer the question in the box is about, on one line, and the way to leave them out. */
export const QuotedInBox = ({
  quote,
  onRemove,
}: {
  quote: string;
  /** None while the question is on its way. */
  onRemove: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <div data-slot="quoted" {...stylex.props(styles.inBox)}>
      <div {...stylex.props(styles.quoted, styles.grows)}>
        <span {...stylex.props(visuallyHidden)}>
          <Trans>About:</Trans>{" "}
        </span>
        <span {...stylex.props(styles.words, styles.oneLine)}>{quote}</span>
      </div>
      {onRemove === undefined ? null : (
        <Button
          aria-label={t`Remove the quote`}
          onClick={onRemove}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      )}
    </div>
  );
};
