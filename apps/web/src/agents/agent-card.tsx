import { CardLink, Card } from "@grasp-os/ui/components/card";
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
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { agentCardMarker } from "./agent-card.stylex.ts";
import { AgentFigure } from "./figure/agent-figure.tsx";
import type {
  FigureState as AgentFigureState,
  OrbMotion,
} from "./figure/body.ts";
import { paletteColours } from "./figure/look.ts";
import type { AgentFigureLook } from "./figure/look.ts";

// One agent as a compact desk card, on the rhythm of the Apps and Skills
// grids: its words at the start (its name with how it stands, its job in
// two lines, then whom it answers and when it works on its own, quiet) and
// at the end its orb, the onboarding's living orb without an eye, in the
// agent's own palette and turning in a way of its own (figure/). Paused,
// the orb slows and drains to grey. The whole card is one link; resting on
// it or reaching it with the keys, a few facts take the words' place,
// beside the orb.

/** The desk card's boxes, shared by the card and PageSkeletonAgents' placeholder. */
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
  // New agent and its loading placeholder share a footprint.
  make: {
    boxSizing: "border-box",
    minHeight: "8rem",
    borderRadius: radius.base,
    cornerShape: radius.shape,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
  },
  // The card's inside: its words, then its orb at the end, centred on each other.
  desk: {
    position: "relative",
    boxSizing: "border-box",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["4"],
    minHeight: "7.5rem",
    height: "100%",
    paddingBlock: space["4"],
    paddingInlineStart: space["5"],
    paddingInlineEnd: space["4"],
  },
  // The name, its job and its quiet line, one under the other.
  words: {
    display: "grid",
    alignContent: "center",
    gap: space["1"],
    minWidth: 0,
  },
  // The orb's place: a square a little larger than the orb, its soft light behind it.
  orb: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: "4.5rem",
    height: "4.5rem",
  },
  // The quiet line under the job: whom it answers, when it works on its own.
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    marginBlockStart: space["1"],
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    letterSpacing: font.trackingUi,
    color: colors.mutedForeground,
  },
});

const styles = stylex.create({
  // The marker's box: the card's own, so its hover is the card's.
  host: { display: "grid", minWidth: 0, height: "100%" },
  link: { height: "100%" },
  // The name and how it stands, on one line while they fit.
  top: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    minWidth: 0,
  },
  name: { minWidth: 0 },
  status: { display: "inline-flex", flexWrap: "wrap", gap: space["1"] },
  // The job, as CardDescription draws a card's sentence, kept to two lines; the whole of it is
  // still said with the card. Its own element, as CardDescription takes no id.
  job: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    letterSpacing: font.trackingUi,
    color: colors.mutedForeground,
  },
  // A dot between whom it answers and when it works.
  dot: {
    width: "3px",
    height: "3px",
    borderRadius: "50%",
    backgroundColor: colors.borderStrongColor,
  },
  // Its words while the facts stand in their place.
  wordsAway: {
    opacity: {
      default: 1,
      [stylex.when.ancestor(":hover", agentCardMarker)]: {
        default: 1,
        [media.hover]: 0,
      },
      [stylex.when.ancestor(":has(:focus-visible)", agentCardMarker)]: 0,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // The details: the facts in the words' place, beside the orb, on the card's own ground. At rest
  // they are not there; rested on or focused by the keys they fade in.
  details: {
    position: "absolute",
    insetBlock: 0,
    insetInlineStart: 0,
    // Clear of the orb: its place and the gap before it.
    insetInlineEnd: `calc(4.5rem + ${space["4"]} + ${space["4"]})`,
    zIndex: 1,
    display: "grid",
    alignContent: "center",
    gap: space["1"],
    margin: 0,
    paddingInlineStart: space["5"],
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
  value: {
    margin: 0,
    color: colors.foreground,
    textAlign: "end",
    overflowWrap: "anywhere",
  },
  // The orb's own soft light, behind it and inside its place only.
  halo: (light: string) => ({
    position: "absolute",
    inset: 0,
    borderRadius: "50%",
    backgroundImage: `radial-gradient(closest-side, color-mix(in oklch, ${light} 28%, transparent), transparent)`,
    pointerEvents: "none",
  }),
  haloResting: { opacity: 0.45 },
  make: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: space["4"],
    paddingBlock: space["4"],
    paddingInline: space["5"],
    backgroundColor: {
      default: colors.muted,
      ":hover": { default: colors.muted, [media.hover]: colors.card },
      ":focus-visible": colors.card,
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
      [stylex.when.ancestor(":hover", agentCardMarker)]: {
        default: colors.mutedForeground,
        [media.hover]: colors.foreground,
      },
      [stylex.when.ancestor(":focus-visible", agentCardMarker)]:
        colors.foreground,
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
    {...stylex.props(
      agentCardMarker,
      agentCardStyles.make,
      styles.make,
      focusRing
    )}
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
  /** Its palette (`lookOf(agent)`): on the card it is always an orb, whatever shape it keeps. */
  look: AgentFigureLook;
  /** How its orb's surface moves: `motionOf(agent.id)`. */
  motion: OrbMotion;
  /** Whom it answers, on the quiet line: "Just for me", "Everyone", or a team's name. Left out, nothing. */
  audience?: string;
  /** When it works on its own, beside whom it answers ("Only when asked", its next run). Left out, nothing. */
  cadence?: string;
  /** Paused: the orb asleep, greyed and slowed. Say so in words too (a `status` badge). */
  paused?: boolean;
  /** How it stands, beside its name: the host's own Badge ("Paused", "Last run failed"). */
  status?: ReactNode;
  /**
   * Two or three facts that take the words' place while the card is rested on or focused by the
   * keys, and are said with it to a screen reader. Left out, the card shows nothing more on hover.
   */
  details?: readonly AgentCardFact[];
  /** Where the whole card leads: the agent's page, by its ID. */
  opens?: { page: string };
  /** The name's level in the page's outline. @default 2 */
  headingLevel?: 2 | 3 | 4;
}

/** The orb's pose: asleep while paused, listening while the card is rested on or focused. */
const usePose = (paused: boolean) => {
  const reduced = useReducedMotion();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  let state: AgentFigureState = "idle";
  if (paused) {
    state = "asleep";
  } else if (!reduced && (hovered || focused)) {
    state = "listening";
  }
  return {
    state,
    still: reduced || paused,
    near: {
      onPointerEnter: () => {
        setHovered(true);
      },
      onPointerLeave: () => {
        setHovered(false);
      },
      onFocus: () => {
        setFocused(true);
      },
      onBlur: () => {
        setFocused(false);
      },
    },
  };
};

/** The details, in the words' place: a list of facts, said with the card. */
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

/** The quiet line under the job: whom it answers, then when it works on its own. */
const Meta = ({
  id,
  audience,
  cadence,
}: {
  id: string;
  audience: string | undefined;
  cadence: string | undefined;
}) => (
  <span
    data-slot="agent-card-foot"
    id={id}
    {...stylex.props(agentCardStyles.meta)}
  >
    {said(audience) ? <span>{audience}</span> : null}
    {said(audience) && said(cadence) ? (
      <span aria-hidden="true" {...stylex.props(styles.dot)} />
    ) : null}
    {said(cadence) ? <span>{cadence}</span> : null}
  </span>
);

/** One agent as a desk card: its words at the start, its living orb at the end, its details on hover and focus. */
export const AgentCard = ({
  name,
  job,
  look,
  motion,
  audience,
  cadence,
  paused = false,
  status,
  details,
  opens,
  headingLevel = 2,
}: AgentCardProps) => {
  const id = useId();
  const { state, still, near } = usePose(paused);
  const facts = details ?? [];
  const hasMeta = said(audience) || said(cadence);
  const ids = {
    status: `${id}-status`,
    job: `${id}-job`,
    foot: `${id}-foot`,
    details: `${id}-details`,
  };
  const described = [
    status === undefined ? "" : ids.status,
    said(job) ? ids.job : "",
    hasMeta ? ids.foot : "",
    facts.length > 0 ? ids.details : "",
  ]
    .filter((each) => each !== "")
    .join(" ");
  const orb: AgentFigureLook = { shape: "orb", palette: look.palette };
  const desk = (
    <span {...stylex.props(agentCardStyles.desk)}>
      <span
        data-slot="agent-card-words"
        {...stylex.props(
          agentCardStyles.words,
          facts.length > 0 && styles.wordsAway
        )}
      >
        <span {...stylex.props(styles.top)}>
          <Heading level={headingLevel} size="xs" style={styles.name}>
            {name}
          </Heading>
          {status === undefined ? null : (
            <span id={ids.status} {...stylex.props(styles.status)}>
              {status}
            </span>
          )}
        </span>
        {said(job) ? (
          <span id={ids.job} {...stylex.props(styles.job)}>
            {job}
          </span>
        ) : null}
        {hasMeta ? (
          <Meta audience={audience} cadence={cadence} id={ids.foot} />
        ) : null}
      </span>
      <span data-slot="agent-card-orb" {...stylex.props(agentCardStyles.orb)}>
        <span
          aria-hidden="true"
          {...stylex.props(
            styles.halo(paletteColours(look.palette)[3] ?? colors.mint),
            paused && styles.haloResting
          )}
        />
        <AgentFigure
          alive
          follow={false}
          look={orb}
          motion={motion}
          size="card"
          state={state}
          still={still}
        />
      </span>
      {facts.length > 0 ? <Details facts={facts} id={ids.details} /> : null}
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
        <Card padding="none" style={styles.link}>
          {desk}
        </Card>
      ) : (
        <CardLink
          asChild
          padding="none"
          style={styles.link}
          aria-label={name}
          {...(described === "" ? {} : { "aria-describedby": described })}
        >
          <Link params={{ agent: opens.page }} to="/agents/$agent">
            {desk}
          </Link>
        </CardLink>
      )}
    </span>
  );
};
