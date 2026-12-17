import { Button } from "@grasp-os/ui/components/button";
import { CornerDownRightIcon, Icon, XIcon } from "@grasp-os/ui/lib/icons";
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
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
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
  twoLines: { WebkitLineClamp: 2 },
  fewLines: { WebkitLineClamp: 3 },
  // Over the words in the box: a strip let into the box's top, as far from
  // its edges all round as Send is from its own, its corner round inside the
  // box's, and the way out in the middle of that corner.
  inBox: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    flexBasis: `calc(100% + 2 * ${space["2"]})`,
    flexShrink: 0,
    minWidth: 0,
    minHeight: size.controlDefault,
    marginInline: `calc(-1 * ${space["2"]})`,
    marginBlockStart: `calc(-1 * ${space["2"]})`,
    paddingBlock: space["1"],
    paddingInlineStart: space["3"],
    // The way out stands as far from the strip's end as from its top, and,
    // beside one line, its foot.
    paddingInlineEnd: `calc((${size.controlDefault} - ${size.controlXs}) / 2)`,
    borderRadius: `calc(${radius.promptInputRadius} - ${space["2"]})`,
    backgroundColor: colors.accent,
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    animationName: { default: appear, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
    animationTimingFunction: duration.ease,
  },
  mark: { display: "inline-flex", flexShrink: 0 },
  // At the top of two lines, in the corner, not halfway down.
  wayOut: { alignSelf: "flex-start" },
  grows: { flexGrow: 1, minWidth: 0 },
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

/** The words of an answer the question in the box is about, two lines of them at most, and the way to leave them out. */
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
      <span aria-hidden="true" {...stylex.props(styles.mark)}>
        <Icon icon={CornerDownRightIcon} />
      </span>
      <div {...stylex.props(styles.grows)}>
        <span {...stylex.props(visuallyHidden)}>
          <Trans>About:</Trans>{" "}
        </span>
        <span {...stylex.props(styles.words, styles.twoLines)}>{quote}</span>
      </div>
      {onRemove === undefined ? null : (
        <Button
          aria-label={t`Remove the quote`}
          onClick={onRemove}
          size="icon-xs"
          style={styles.wayOut}
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      )}
    </div>
  );
};
