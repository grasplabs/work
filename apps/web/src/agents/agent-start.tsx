import { Button } from "@grasp-os/ui/components/button";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";

import { AgentStartStage } from "./agent-start-stage.tsx";
import { agentTemplates } from "./agent-templates.ts";
import type { AgentTemplate } from "./agent-templates.ts";

// What the Agents page shows someone who may make an agent while there is
// none to show: one calm block centred in the page, as the empty Apps and
// Workflows pages have. Its top half leads on the left with a title, one
// sentence and New agent, beside a picture on the right of an agent taking
// form (agent-start-stage.tsx). Along its foot, three of the starting
// points New agent offers (agent-templates.ts), each opening New agent
// with that job previewed on its card and its first sentence in Grasp's
// chat box (`?template=…`), to change and send. Nothing here says agents
// already answer anywhere: the page's notice says they don't yet
// (agents-off.tsx).

/** Whose agent the block offers to make: one of the person's own, or one for the company. */
export type AgentStartScope = "own" | "company";

/** The starting points along the foot, by key, for each scope. */
const startersOf: Record<AgentStartScope, readonly string[]> = {
  company: ["invoices", "inbox", "meetings"],
  own: ["inbox", "meetings", "day"],
};

/** Below this width the top halves and the three foot cells stack. */
const STACKED = "@container (width < 46rem)";

const styles = stylex.create({
  // Centres the block vertically and horizontally inside the page's body.
  room: {
    containerType: "inline-size",
    display: "flex",
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    paddingBlockEnd: { default: space[8], [STACKED]: 0 },
  },
  card: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    maxWidth: "60rem",
    overflow: "clip",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    fontFamily: font.sans,
  },
  top: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1.05fr) minmax(0, 1fr)",
      [STACKED]: "minmax(0, 1fr)",
    },
  },
  copy: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "flex-start",
    gap: space[4],
    minWidth: 0,
    padding: { default: space[10], [STACKED]: space[6] },
  },
  heading: {
    margin: 0,
    maxWidth: "20ch",
    fontFamily: font.serif,
    fontSize: { default: font.headingMd, [STACKED]: font.headingSm },
    lineHeight: { default: font.headingMdLine, [STACKED]: font.headingSmLine },
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
    textWrap: "balance",
    overflowWrap: "anywhere",
    color: colors.foreground,
  },
  sentence: {
    margin: 0,
    maxWidth: "38ch",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textWrap: "pretty",
    color: colors.mutedForeground,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
    marginBlockStart: space[2],
  },
  // The picture: the stage fills it.
  pane: {
    position: "relative",
    isolation: "isolate",
    overflow: "clip",
    display: "flex",
    flexDirection: "column",
    minHeight: { default: "18.5rem", [STACKED]: "11rem" },
    padding: { default: space[5], [STACKED]: space[4] },
    order: { default: 0, [STACKED]: -1 },
    backgroundColor: colors.brandNight,
  },
  // The three starting points, along the foot of the same block.
  starters: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      [STACKED]: "minmax(0, 1fr)",
    },
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  starter: {
    display: "flex",
    alignItems: "flex-start",
    gap: space[3],
    minWidth: 0,
    paddingBlock: space[5],
    paddingInline: space[6],
    textDecoration: "none",
    color: "inherit",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.muted,
    },
    transitionProperty: "background-color",
    transitionDuration: {
      default: duration.ui,
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    transitionTimingFunction: duration.ease,
    outlineWidth: { default: 0, ":focus-visible": 2 },
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineColor: { default: "transparent", ":focus-visible": colors.ring },
    outlineOffset: "-2px",
  },
  // The tile rises a pixel as its starting point is pointed at or focused.
  starterTile: {
    display: "inline-flex",
    flexShrink: 0,
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover")]: "translateY(-1px)",
      [stylex.when.ancestor(":focus-visible")]: "translateY(-1px)",
    },
    transitionProperty: "transform",
    transitionDuration: {
      default: duration.ui,
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  starterDivider: {
    borderInlineStartWidth: { default: 1, [STACKED]: 0 },
    borderInlineStartStyle: { default: "solid", [STACKED]: "none" },
    borderInlineStartColor: colors.border,
    borderBlockStartWidth: { default: 0, [STACKED]: 1 },
    borderBlockStartStyle: { default: "none", [STACKED]: "solid" },
    borderBlockStartColor: colors.border,
  },
  starterWords: {
    display: "flex",
    flexDirection: "column",
    gap: space[1],
    minWidth: 0,
  },
  starterTitle: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  starterDescription: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textWrap: "pretty",
    color: colors.mutedForeground,
  },
});

/** The starting points along the foot for `scope`, in its order. */
const startersFor = (scope: AgentStartScope): AgentTemplate[] =>
  startersOf[scope].flatMap((key) => {
    const found = agentTemplates.find((template) => template.key === key);
    return found === undefined ? [] : [found];
  });

/** Three starting points along the foot of the block, each opening New agent's chat with its job sent. */
const StarterStrip = ({ scope }: { scope: AgentStartScope }) => {
  const { t, i18n } = useLingui();
  return (
    <div aria-label={t`Starting points`} {...stylex.props(styles.starters)}>
      {startersFor(scope).map((template, index) => (
        <Link
          key={template.key}
          search={{ template: template.key }}
          to="/agents/new"
          {...stylex.props(
            styles.starter,
            index > 0 && styles.starterDivider,
            stylex.defaultMarker()
          )}
        >
          <span {...stylex.props(styles.starterTile)}>
            <IconTile icon={template.icon} size="sm" />
          </span>
          <span {...stylex.props(styles.starterWords)}>
            <span {...stylex.props(styles.starterTitle)}>
              {i18n._(template.label)}
            </span>
            <span {...stylex.props(styles.starterDescription)}>
              {i18n._(template.description)}
            </span>
          </span>
        </Link>
      ))}
    </div>
  );
};

/**
 * The empty Agents page's centred start for who may make one: the lead on
 * the left, the picture on the right, and three starting points along its
 * foot. `own` makes one only the person sees; `company`, one for the team.
 */
export const AgentStart = ({ scope }: { scope: AgentStartScope }) => {
  const id = useId();
  return (
    <div {...stylex.props(styles.room)}>
      <section aria-labelledby={id} {...stylex.props(styles.card)}>
        <div {...stylex.props(styles.top)}>
          <div {...stylex.props(styles.copy)}>
            <h2 id={id} {...stylex.props(styles.heading)}>
              {scope === "own" ? (
                <Trans>Set up your first agent</Trans>
              ) : (
                <Trans>Create your first agent</Trans>
              )}
            </h2>
            <p {...stylex.props(styles.sentence)}>
              {scope === "own" ? (
                <Trans>
                  Give it a name, a job and what it should know — only you see
                  it.
                </Trans>
              ) : (
                <Trans>
                  Give it a name, a job and what it should know, ready for your
                  team.
                </Trans>
              )}
            </p>
            <div {...stylex.props(styles.actions)}>
              <Button asChild>
                <Link to="/agents/new">
                  <Icon icon={PlusIcon} />
                  <Trans>New agent</Trans>
                </Link>
              </Button>
            </div>
          </div>
          <div {...stylex.props(styles.pane)}>
            <AgentStartStage />
          </div>
        </div>
        <StarterStrip scope={scope} />
      </section>
    </div>
  );
};
