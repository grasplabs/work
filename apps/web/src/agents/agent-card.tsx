import { Badge } from "@grasp-os/ui/components/badge";
import { Card, CardLink } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { agentCardMarker } from "./agent-card.stylex.ts";
import { AgentFigure } from "./figure/agent-figure.tsx";
import type { FigureState as AgentFigureState } from "./figure/body.ts";
import type { AgentFigureLook } from "./figure/palettes.ts";

// One agent as a card the height of New agent, so a grid of saved agents,
// templates and the New agent tile has no holes: its name with its job
// under it in at most two lines, whom it answers at its foot, and its
// figure small in a column of its own at the end, never under the words.
// Resting on it or reaching it with the keys darkens its job and, where it
// has facts, shows them in its place; nothing moves. The whole card is one
// link.

/** The card's boxes, shared by the card and PageSkeletonAgents' placeholder. */
export const agentCardStyles = stylex.create({
  // The page: its header, then the grid, as the product's Page lays them.
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    width: "100%",
  },
  // Columns of at least 17.5rem (the whole width when narrower), sharing what is left: three or
  // four side by side in the page's width.
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 17.5rem), 1fr))",
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // The card's inside: the words over the foot, the figure beside both; at least New agent's height.
  portrait: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    gridTemplateRows: "1fr auto",
    columnGap: space["3"],
    rowGap: space["2"],
    minHeight: "9rem",
    paddingBlock: space["4"],
    paddingInline: space["5"],
    borderRadius: "inherit",
    cornerShape: radius.shape,
  },
  // The figure, centred in its own column at the end.
  figure: {
    gridColumn: 2,
    gridRow: "1 / 3",
    alignSelf: "center",
    display: "flex",
  },
  // The name and the job, from the top.
  words: {
    gridColumn: 1,
    gridRow: 1,
    display: "grid",
    alignContent: "start",
    gap: space["1"],
    overflowWrap: "anywhere",
  },
  // The foot: its pills side by side, wrapping only when they do not fit.
  foot: {
    gridColumn: 1,
    gridRow: 2,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
  },
});

const styles = stylex.create({
  // The marker's box: the card's own, so its hover is the card's.
  host: { display: "grid", minWidth: 0 },
  // The facts: at rest not there; rested on or focused by the keys they fade in over the card's
  // words, in its own corners.
  details: {
    position: "absolute",
    inset: 0,
    zIndex: 2,
    display: "grid",
    alignContent: "center",
    gap: space["2"],
    margin: 0,
    padding: space["5"],
    backgroundColor: colors.card,
    borderRadius: "inherit",
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", agentCardMarker)]: {
        default: 0,
        [media.hover]: 1,
      },
      [stylex.when.ancestor(":has(:focus-visible)", agentCardMarker)]: 1,
    },
    visibility: {
      default: "hidden",
      [stylex.when.ancestor(":hover", agentCardMarker)]: {
        default: "hidden",
        [media.hover]: "visible",
      },
      [stylex.when.ancestor(":has(:focus-visible)", agentCardMarker)]:
        "visible",
    },
    transitionProperty: "opacity, visibility",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
    pointerEvents: "none",
  },
  // One fact: its name quiet at the start, its value in the ink at the end, on one line each.
  fact: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "baseline",
    columnGap: space["3"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    letterSpacing: font.trackingUi,
  },
  key: { margin: 0, color: colors.mutedForeground },
  // The job, as CardDescription draws a card's sentence: its own element,
  // as CardDescription takes no id and the card's link is described by it
  // (registry gap of 25 Nov 2026).
  job: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    margin: 0,
    fontSize: font.textBase,
    lineHeight: font.textBaseTightLine,
    letterSpacing: font.trackingUi,
    color: {
      default: colors.mutedForeground,
      [stylex.when.ancestor(
        ":is(:hover, :has(:focus-visible))",
        agentCardMarker
      )]: colors.foreground,
    },
  },
  value: {
    margin: 0,
    color: colors.foreground,
    textAlign: "end",
    overflowWrap: "anywhere",
  },
  make: {
    boxSizing: "border-box",
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: space["4"],
    minHeight: "9rem",
    paddingBlock: space["4"],
    paddingInline: space["5"],
    borderRadius: radius.base,
    cornerShape: radius.shape,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
    backgroundColor: {
      default: colors.muted,
      ":hover": { default: colors.muted, [media.hover]: colors.card },
    },
    color: colors.foreground,
    fontFamily: font.sans,
    textDecorationLine: "none",
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // The plus in a quiet circle.
  makeBadge: {
    display: "grid",
    placeItems: "center",
    width: "2.5rem",
    height: "2.5rem",
    borderRadius: "50%",
    backgroundColor: colors.card,
    boxShadow: `inset 0 0 0 1px ${colors.border}`,
    color: colors.foreground,
  },
  makeLine: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: {
      default: colors.mutedForeground,
      [stylex.when.ancestor(":is(:hover, :focus-visible)")]: colors.foreground,
    },
  },
  makeWords: { display: "grid", gap: space["1"], minWidth: 0 },
  makeTitle: {
    fontSize: font.textBase,
    lineHeight: font.textBaseTightLine,
    fontWeight: font.weightMedium,
    letterSpacing: font.trackingUi,
  },
});

/**
 * New agent as the grid's first card: a dashed, quiet card with a plus, leading to /agents/new. The
 * host puts it in its own list item and passes its words.
 */
export const NewAgentCard = ({
  title,
  line,
}: {
  /** Its name: "New agent". */
  title: string;
  /** One calm line under it. */
  line: string;
}) => (
  <Link
    data-slot="agent-card-new"
    to="/agents/new"
    {...stylex.props(styles.make, stylex.defaultMarker(), focusRing)}
  >
    <span aria-hidden="true" {...stylex.props(styles.makeBadge)}>
      <Icon icon={PlusIcon} />
    </span>
    <span {...stylex.props(styles.makeWords)}>
      <span {...stylex.props(styles.makeTitle)}>{title}</span>
      <span {...stylex.props(styles.makeLine)}>{line}</span>
    </span>
  </Link>
);

/** One of the facts a card's details show. */
export interface AgentCardFact {
  /** What it is, in a word or two ("On its own", "Model", "This month"). */
  key: string;
  /** What it says of this agent ("Only when asked", "Claude Sonnet 5.5", "$4.20"). */
  value: ReactNode;
}

/** Every prop an AgentCard takes. */
export interface AgentCardProps {
  /** The agent's name, the card's heading. */
  name: string;
  /** What it is for, in up to two lines under the name. */
  job?: string;
  /** Its shape and palette: `agentFigureOf(agent.id)`, or `stephensLook` for the main agent. */
  look: AgentFigureLook;
  /**
   * Whom it answers, as a pill at the card's foot: "Just for me", "Everyone", or a team's name.
   * Left out, no pill.
   */
  audience?: string;
  /** Paused: the figure asleep and its light dimmed. Say so in words too (a `status` badge). */
  paused?: boolean;
  /** How it stands, above the audience pill: the host's own Badge ("Paused", "Last run failed"). */
  status?: ReactNode;
  /**
   * Two or three facts that grow up inside the card while it is rested on or focused by the keys,
   * and are said with it to a screen reader. Left out, the card shows nothing more on hover.
   */
  details?: readonly AgentCardFact[];
  /** Open an existing agent by ID or start a new one from a template key. */
  opens?: { page: string } | { template: string };
  /** The name's level in the page's outline. @default 2 */
  headingLevel?: 2 | 3 | 4;
}

/** The figure's pose: asleep while paused, listening while the card is rested on or focused. */
const usePose = (paused: boolean) => {
  const [near, setNear] = useState(false);
  let state: AgentFigureState = "idle";
  if (paused) {
    state = "asleep";
  } else if (near) {
    state = "listening";
  }
  const come = () => {
    setNear(true);
  };
  const go = () => {
    setNear(false);
  };
  return {
    state,
    near: {
      onPointerEnter: come,
      onPointerLeave: go,
      onFocus: come,
      onBlur: go,
    },
  };
};

/** The details, grown in place: a list of facts, said with the card. */
const Details = ({
  id,
  facts,
}: {
  id: string;
  facts: readonly AgentCardFact[];
}) => (
  <dl id={id} data-slot="agent-card-details" {...stylex.props(styles.details)}>
    {facts.map((fact) => (
      <div key={fact.key} {...stylex.props(styles.fact)}>
        <dt {...stylex.props(styles.key)}>{fact.key}</dt>
        <dd {...stylex.props(styles.value)}>{fact.value}</dd>
      </div>
    ))}
  </dl>
);

/** Whether a line was given: undefined and empty both say nothing. */
const said = (line: string | undefined): line is string =>
  line !== undefined && line !== "";

/** The card's foot: its status, then whom it answers as a pill. */
const Foot = ({
  id,
  status,
  audience,
}: {
  id: string;
  status: ReactNode;
  audience: string | undefined;
}) => (
  <span
    data-slot="agent-card-foot"
    id={id}
    {...stylex.props(agentCardStyles.foot)}
  >
    {status}
    {audience === undefined ? null : <Badge size="sm">{audience}</Badge>}
  </span>
);

/** One agent as a card: its name, job and audience at rest, its details on hover and focus. */
export const AgentCard = ({
  name,
  job,
  look,
  audience,
  paused = false,
  status,
  details,
  opens,
  headingLevel = 2,
}: AgentCardProps) => {
  const id = useId();
  const { state, near } = usePose(paused);
  const facts = details ?? [];
  const hasFoot = status !== undefined || audience !== undefined;
  const ids = {
    job: `${id}-job`,
    foot: `${id}-foot`,
    details: `${id}-details`,
  };
  const described = [
    said(job) ? ids.job : "",
    hasFoot ? ids.foot : "",
    facts.length > 0 ? ids.details : "",
  ]
    .filter((each) => each !== "")
    .join(" ");
  const portrait = (
    <span {...stylex.props(agentCardStyles.portrait)}>
      <span {...stylex.props(agentCardStyles.figure)}>
        <AgentFigure look={look} size="md" state={state} />
      </span>
      <span
        data-slot="agent-card-words"
        {...stylex.props(agentCardStyles.words)}
      >
        <Heading level={headingLevel} size="xs">
          {name}
        </Heading>
        {said(job) ? (
          <span id={ids.job} {...stylex.props(styles.job)}>
            {job}
          </span>
        ) : null}
      </span>
      {hasFoot ? (
        <Foot id={ids.foot} status={status} audience={audience} />
      ) : null}
      {facts.length > 0 ? <Details id={ids.details} facts={facts} /> : null}
    </span>
  );
  return (
    <span
      data-slot="agent-card"
      data-paused={paused ? "" : undefined}
      {...near}
      {...stylex.props(agentCardMarker, styles.host)}
    >
      {opens === undefined ? (
        <Card padding="none">{portrait}</Card>
      ) : (
        <CardLink
          asChild
          padding="none"
          aria-label={name}
          {...(described === "" ? {} : { "aria-describedby": described })}
        >
          {"template" in opens ? (
            <Link
              search={{ way: "chat", template: opens.template }}
              to="/agents/new"
            >
              {portrait}
            </Link>
          ) : (
            <Link params={{ agent: opens.page }} to="/agents/$agent">
              {portrait}
            </Link>
          )}
        </CardLink>
      )}
    </span>
  );
};
