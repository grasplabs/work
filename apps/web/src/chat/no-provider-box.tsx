import { ArrowRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

// The box to ask in while there is no AI provider to call: the box itself
// says so, in one calm line where the question would go, with nothing of
// a box that pretends to work (no plus, microphone, model or Send). For
// whoever may connect one (an admin) the whole box is the way to the page
// that does it; for anyone else the same line, and nothing to press. What
// the person typed before stays in its store, unread and untouched, and
// comes back with the box once a provider is connected.

/** The capsule's one-line height: its 8px edge around a 32px row (Damsko's PromptInput). */
const capsuleHeight = `calc(${space["2"]} * 2 + ${space["8"]})`;

const styles = stylex.create({
  box: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: size.promptInputWidth,
    minWidth: 0,
    minHeight: capsuleHeight,
    margin: 0,
    paddingInline: space["4"],
    borderRadius: `calc(${capsuleHeight} / 2)`,
    cornerShape: "round",
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    backgroundColor: colors.muted,
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textDecoration: "none",
  },
  link: {
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
  },
  // One line, at every width: words too long for it are cut, never wrapped.
  words: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  mark: { display: "inline-flex", flexShrink: 0 },
});

/** The box while no AI provider is connected: a link to connect one for `canConnect`, else a line. */
export const NoProviderBox = ({
  canConnect,
  personal,
  style,
}: {
  canConnect: boolean;
  personal: boolean;
  /** Layout only, as the box's own. */
  style?: LayoutStyle;
}) => {
  const { t } = useLingui();
  const words = personal
    ? t`Personal AI is unavailable. Check Settings › Personal AI.`
    : t`Off until an AI provider is connected`;
  if (!canConnect && !personal) {
    return (
      <p data-slot="no-provider-box" {...stylex.props(styles.box, style)}>
        <span {...stylex.props(styles.words)}>{words}</span>
      </p>
    );
  }
  return (
    <Link
      aria-label={
        personal
          ? words
          : t`Off until an AI provider is connected. Go to AI providers.`
      }
      data-slot="no-provider-box"
      to={personal ? "/settings/personal-ai" : "/settings/ai-providers"}
      {...stylex.props(styles.box, styles.link, focusRing, style)}
    >
      <span {...stylex.props(styles.words)}>{words}</span>
      <span aria-hidden="true" {...stylex.props(styles.mark)}>
        <Icon icon={ArrowRightIcon} />
      </span>
    </Link>
  );
};
