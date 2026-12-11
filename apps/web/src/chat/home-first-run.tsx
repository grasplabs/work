import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouteContext } from "@tanstack/react-router";

import { useCoreRead } from "../apps/use-core-read.ts";
import type { Session } from "../core.ts";
import { homeStartersOf, pickTopOpportunity } from "./home-starters.ts";
import type { HomeFacts, HomeStarter } from "./home-starters.ts";

// Under the box on Chat's start, for someone who has never chatted:
// up to four quiet starting points, chosen from what Grasp knows of them
// (home-starters.ts). One that asks fills the box for them to change and
// send, never sending itself; one that leads opens its page. Read only
// while it shows (chat-start.tsx mounts it for a first chat alone), each
// read on its own: one refused only leaves its starter as if nothing
// were known. The Brain is read through `brain.thinking`, which reads no
// Knowledge, so nothing is audited for a look at the start page.

const styles = stylex.create({
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [media.maxSm]: "minmax(0, 1fr)",
    },
    gap: space["3"],
    width: "100%",
    maxWidth: "48rem",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  item: { display: "flex", minWidth: 0 },
  card: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    width: "100%",
    minWidth: 0,
    margin: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": `color-mix(in oklab, ${colors.foreground} 18%, ${colors.border})`,
    },
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: `color-mix(in oklab, ${colors.card} 86%, transparent)`,
      ":hover": colors.card,
    },
    backdropFilter: "blur(12px)",
    color: "inherit",
    fontFamily: font.sans,
    textAlign: "start",
    textDecoration: "none",
    cursor: "pointer",
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: duration.ui,
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    transitionTimingFunction: duration.ease,
    outlineWidth: { default: 0, ":focus-visible": 2 },
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineColor: { default: "transparent", ":focus-visible": colors.ring },
    outlineOffset: "2px",
  },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
  },
  title: {
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  description: {
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textWrap: "pretty",
    color: colors.mutedForeground,
  },
});

/** Whether a connection is the person's own working mail and calendar: Google's or Microsoft's suite. */
const isMail = ({
  source,
  provider,
  status,
}: {
  source: string;
  provider: string;
  status: string;
}): boolean =>
  source === "native" &&
  (provider === "google" || provider === "microsoft") &&
  status === "active";

/** What the starters are chosen from, each read on its own; nothing known where one is refused. */
const readFacts = async (
  session: Session,
  role: string
): Promise<HomeFacts> => {
  const builds = canBuild(role);
  const [brain, connections, opportunities, apps] = await Promise.allSettled([
    session.brain.thinking(),
    session.connections.list(),
    isAdmin(role) ? session.opportunities.list() : Promise.resolve([]),
    builds ? session.apps.overview() : Promise.resolve([]),
  ]);
  return {
    brainNotes:
      brain.status === "fulfilled" ? brain.value.statements.length : 0,
    brainTeams: brain.status === "fulfilled" ? brain.value.teams.length : 0,
    topOpportunity:
      opportunities.status === "fulfilled"
        ? pickTopOpportunity(opportunities.value)
        : undefined,
    hasMail:
      connections.status === "fulfilled" && connections.value.some(isMail),
    canBuild: builds,
    appCount: apps.status === "fulfilled" ? apps.value.length : 0,
  };
};

/** One starter's inside: its tile, its title and its line. */
const StarterWords = ({ starter }: { starter: HomeStarter }) => {
  const { i18n } = useLingui();
  return (
    <>
      <IconTile icon={starter.icon} size="sm" variant="tinted" />
      <span {...stylex.props(styles.words)}>
        <span {...stylex.props(styles.title)}>{i18n._(starter.title)}</span>
        <span {...stylex.props(styles.description)}>
          {i18n._(starter.description)}
        </span>
      </span>
    </>
  );
};

/** One starter: a button that fills the box, or a link to its page. */
const Starter = ({
  starter,
  onPick,
}: {
  starter: HomeStarter;
  onPick: (text: string) => void;
}) => {
  const { i18n } = useLingui();
  if (starter.kind === "prompt") {
    const { prompt } = starter;
    return (
      <button
        onClick={() => {
          onPick(i18n._(prompt));
        }}
        type="button"
        {...stylex.props(styles.card)}
      >
        <StarterWords starter={starter} />
      </button>
    );
  }
  if (starter.to === "/") {
    return (
      <Link search={starter.search} to="/" {...stylex.props(styles.card)}>
        <StarterWords starter={starter} />
      </Link>
    );
  }
  return (
    <Link to={starter.to} {...stylex.props(styles.card)}>
      <StarterWords starter={starter} />
    </Link>
  );
};

/** The starters, once what they are chosen from is known. */
const Starters = ({
  facts,
  onPick,
}: {
  facts: HomeFacts;
  onPick: (text: string) => void;
}) => {
  const { t, i18n } = useLingui();
  return (
    <ul aria-label={t`Ways to start`} {...stylex.props(styles.grid)}>
      {homeStartersOf(facts, i18n.locale).map((starter) => (
        <li key={starter.key} {...stylex.props(styles.item)}>
          <Starter onPick={onPick} starter={starter} />
        </li>
      ))}
    </ul>
  );
};

/** The starters read from core for the person signed in. */
const ReadStarters = ({ onPick }: { onPick: (text: string) => void }) => {
  const { identity } = useRouteContext({ from: "/_shell" });
  const read = useCoreRead(
    `home-first-run/${identity.role}`,
    async (session) => await readFacts(session, identity.role)
  );
  return read?.state === "ready" ? (
    <Starters facts={read.data} onPick={onPick} />
  ) : null;
};

/**
 * The starting points under the box on someone's first time on Chat's
 * start: from `facts` where given (a preview's, a test's), else read.
 */
export const HomeFirstRun = ({
  facts,
  onPick,
}: {
  facts?: HomeFacts | undefined;
  onPick: (text: string) => void;
}) =>
  facts === undefined ? (
    <ReadStarters onPick={onPick} />
  ) : (
    <Starters facts={facts} onPick={onPick} />
  );
