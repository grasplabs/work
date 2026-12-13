import { CardLink } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";

import { pageTransitionAs, useCodeAhead } from "../navigation.ts";
import { agentCardMarker } from "./agent-card.stylex.ts";
import { useCardGaze } from "./card-gaze.tsx";
import { AgentOrb } from "./orb/agent-orb.tsx";
import { orbColours } from "./orb/palette.ts";
import type { AgentPalette } from "./orb/palette.ts";

/** Shared with the placeholders so the grid stays put as it loads. */
export const agentCardStyles = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    width: "100%",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 17.5rem), 1fr))",
    // The tallest card sets the row height, with the same floor while loading.
    gridAutoRows: "minmax(7rem, auto)",
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  item: { display: "grid", alignSelf: "stretch", minWidth: 0 },
  desk: {
    position: "relative",
    boxSizing: "border-box",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["3"],
    height: "100%",
    paddingBlock: space["5"],
    paddingInlineStart: space["5"],
    paddingInlineEnd: space["4"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
  },
  words: {
    alignSelf: "start",
    position: "relative",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["1"],
    minWidth: 0,
  },
  orb: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: "4.5rem",
    height: "4.5rem",
  },
});

const styles = stylex.create({
  host: { display: "grid", minWidth: 0, height: "100%" },
  link: { display: "block", height: "100%" },
  // Keep the Orb's hue at the same lightness and chroma across palettes.
  // In dark mode set the edge colour directly so the green surface doesn't
  // neutralise reds or brighten yellows when the wash comes forward.
  wash: (colour: string) => ({
    backgroundImage: `linear-gradient(to left, light-dark(oklch(from ${colour} 0.69 0.135 h / 20%), oklch(from ${colour} 0.315 0.055 h)), transparent 54%)`,
  }),
  ground: {
    position: "absolute",
    inset: 0,
    borderRadius: "inherit",
    cornerShape: "inherit",
    pointerEvents: "none",
    opacity: {
      default: 0.64,
      [stylex.when.ancestor(":hover", agentCardMarker)]: {
        default: 0.64,
        [media.hover]: 1,
      },
      [stylex.when.ancestor(":has(:focus-visible)", agentCardMarker)]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  line: {
    display: "block",
    minWidth: 0,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  name: {
    color: {
      default: colors.bodyForeground,
      [stylex.when.ancestor(":hover", agentCardMarker)]: {
        default: colors.bodyForeground,
        [media.hover]: colors.foreground,
      },
      [stylex.when.ancestor(":has(:focus-visible)", agentCardMarker)]:
        colors.foreground,
      [stylex.when.ancestor(":focus-visible", agentCardMarker)]:
        colors.foreground,
    },
    transitionProperty: "color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  twoLines: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
  },
  job: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    letterSpacing: font.trackingUi,
    color: colors.mutedForeground,
  },
  meta: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    letterSpacing: font.trackingUi,
    color: colors.mutedForeground,
  },
  make: {
    // Draw the edge without taking space from the shared card grid.
    "::before": {
      content: '""',
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
      cornerShape: "inherit",
      borderWidth: size.hairline,
      borderStyle: "dashed",
      borderColor: colors.border,
    },
    backgroundColor: {
      default: colors.muted,
      ":hover": { default: colors.muted, [media.hover]: colors.card },
      ":focus-visible": colors.card,
    },
    fontFamily: font.sans,
    textDecorationLine: "none",
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  makeDisabled: {
    width: "100%",
    borderWidth: 0,
    textAlign: "start",
    backgroundColor: colors.muted,
    opacity: size.opacityDisabled,
    cursor: "not-allowed",
  },
  makeTitle: {
    fontFamily: font.sans,
    fontWeight: font.weightMedium,
    fontSize: font.headingXs,
    lineHeight: font.headingXsLine,
    letterSpacing: font.trackingUiTitle,
    color: colors.bodyForeground,
  },
  makeBadge: {
    // The sphere in the card frame (orb/stage.ts) spans 69% and centres at 51%.
    position: "relative",
    top: "1%",
    display: "grid",
    placeItems: "center",
    width: "69%",
    height: "69%",
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: `inset 0 0 0 1px ${colors.border}`,
    color: colors.foreground,
  },
});

export const NewAgentCard = ({
  title,
  line,
  disabledReason,
}: {
  title: string;
  line: string;
  disabledReason?: string | undefined;
}) => {
  // The new agent's page is there before the card is pressed, so its Orb
  // glides at once (navigation.ts).
  useCodeAhead("/_shell/agents/new");
  const badge = (
    <span aria-hidden="true" {...stylex.props(agentCardStyles.orb)}>
      <span data-slot="agent-card-new-orb" {...stylex.props(styles.makeBadge)}>
        <Icon icon={PlusIcon} />
      </span>
    </span>
  );
  if (disabledReason !== undefined) {
    return (
      <Tooltip toggleable>
        <TooltipTrigger asChild aria-disabled>
          <button
            type="button"
            data-disabled=""
            data-slot="agent-card-new"
            {...stylex.props(
              agentCardMarker,
              agentCardStyles.desk,
              styles.make,
              styles.makeDisabled,
              focusRing
            )}
          >
            <span {...stylex.props(agentCardStyles.words)}>
              <span {...stylex.props(styles.line, styles.makeTitle)}>
                {title}
              </span>
              <span {...stylex.props(styles.twoLines, styles.job)}>{line}</span>
            </span>
            {badge}
          </button>
        </TooltipTrigger>
        <TooltipContent>{disabledReason}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Link
      data-slot="agent-card-new"
      to="/agents/new"
      // Its badge becomes the new agent's Orb at the chat's top-left (styles.css `agent-new`).
      {...pageTransitionAs("agent-new")}
      {...stylex.props(
        agentCardMarker,
        agentCardStyles.desk,
        styles.make,
        focusRing
      )}
    >
      <span {...stylex.props(agentCardStyles.words)}>
        <Heading level={2} size="xs">
          <span {...stylex.props(styles.line, styles.name)}>{title}</span>
        </Heading>
        <span {...stylex.props(styles.twoLines, styles.job)}>{line}</span>
      </span>
      {badge}
    </Link>
  );
};

interface AgentCardProps {
  id: string;
  name: string;
  job: string;
  palette: AgentPalette;
  paused: boolean;
  status: string | undefined;
}

/** One link. The full job and any exception stay available to a screen reader. */
export const AgentCard = ({
  id,
  name,
  job,
  palette,
  paused,
  status,
}: AgentCardProps) => {
  const description = useId();
  const { host, orb, gaze } = useCardGaze(paused);
  return (
    <span
      ref={host}
      data-slot="agent-card"
      data-paused={paused ? "" : undefined}
      {...stylex.props(agentCardMarker, styles.host)}
    >
      <CardLink
        asChild
        padding="none"
        style={styles.link}
        aria-label={name}
        aria-describedby={
          status === undefined
            ? description
            : `${description} ${description}-status`
        }
      >
        <Link params={{ agent: id }} to="/agents/$agent">
          <span {...stylex.props(agentCardStyles.desk)}>
            {paused ? null : (
              <span
                aria-hidden="true"
                {...stylex.props(
                  styles.ground,
                  styles.wash(orbColours[palette])
                )}
              />
            )}
            <span
              data-slot="agent-card-words"
              {...stylex.props(agentCardStyles.words)}
            >
              <Heading level={2} size="xs">
                <span {...stylex.props(styles.line, styles.name)}>{name}</span>
              </Heading>
              <span
                id={description}
                {...stylex.props(
                  status === undefined ? styles.twoLines : styles.line,
                  styles.job
                )}
              >
                {job}
              </span>
              {status === undefined ? null : (
                <span
                  id={`${description}-status`}
                  data-slot="agent-card-foot"
                  {...stylex.props(styles.line, styles.meta)}
                >
                  {status}
                </span>
              )}
            </span>
            <span
              ref={orb}
              data-slot="agent-card-orb"
              {...stylex.props(agentCardStyles.orb)}
            >
              <AgentOrb
                {...(paused || gaze === null ? {} : { lookAt: gaze })}
                palette={palette}
                size="card"
                state={paused ? "sleep" : "idle"}
              />
            </span>
          </span>
        </Link>
      </CardLink>
    </span>
  );
};
