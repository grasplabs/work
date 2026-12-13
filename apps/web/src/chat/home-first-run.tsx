import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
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
import { offeredSuites, personalSuite } from "../connections/personal-suite.ts";
import type { Session } from "../core.ts";
import { homeStartersOf } from "./home-starters.ts";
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
  // Reserve two rows under the box, four on phones, through both reads.
  room: {
    width: "100%",
    maxWidth: "38rem",
    minHeight: { default: "12rem", [media.maxSm]: "24.75rem" },
    alignContent: "start",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [media.maxSm]: "minmax(0, 1fr)",
    },
    gap: space["3"],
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
    color: "inherit",
    fontFamily: font.sans,
    textAlign: "start",
    textDecoration: "none",
    cursor: { default: "pointer", ":disabled": "default" },
    opacity: { default: 1, ":disabled": 0.6 },
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: duration.ui,
      [media.reducedMotion]: "0s",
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

const mailFor = async (session: Session): Promise<HomeFacts["mail"]> => {
  const suite = await personalSuite(session);
  if (suite === "active") {
    return "active";
  }
  const suites = suite === "none" ? await offeredSuites(session) : [];
  return suites.length > 0 ? "offered" : "unavailable";
};

/** Only opening Opportunities should ask core to retry unfinished proposals. */
const readFacts = async (
  session: Session,
  { role, staff }: Identity
): Promise<HomeFacts> => {
  const builds = canBuild(role);
  const [brain, mail, apps] = await Promise.allSettled([
    session.brain.thinking(),
    staff ? undefined : mailFor(session),
    builds ? session.apps.overview() : undefined,
  ]);
  return {
    brainNotes:
      brain.status === "fulfilled" ? brain.value.statements.length : 0,
    brainTeams: brain.status === "fulfilled" ? brain.value.teams.length : 0,
    admin: isAdmin(role),
    mail:
      mail.status === "fulfilled"
        ? (mail.value ?? "unavailable")
        : "unavailable",
    canBuild: builds,
    appCount: apps.status === "fulfilled" ? apps.value?.length : undefined,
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
  onPick: ((text: string) => void) | undefined;
}) => {
  const { i18n } = useLingui();
  if (starter.kind === "prompt") {
    const { prompt } = starter;
    return (
      <button
        disabled={onPick === undefined}
        onClick={() => {
          onPick?.(i18n._(prompt));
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
    <Link preload={false} to={starter.to} {...stylex.props(styles.card)}>
      <StarterWords starter={starter} />
    </Link>
  );
};

export const StartersPending = () => (
  <div aria-hidden="true" {...stylex.props(styles.room)} />
);

/** Only mounted for an empty chat history, outside Make and opportunity drafts. */
export const HomeFirstRun = ({
  onPick,
}: {
  onPick: ((text: string) => void) | undefined;
}) => {
  const { t } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const read = useCoreRead(
    `home-first-run/${identity.userId}/${identity.role}`,
    async (session) => await readFacts(session, identity)
  );
  if (read?.state !== "ready") {
    return <StartersPending />;
  }
  return (
    <ul
      aria-label={t`Ways to start`}
      {...stylex.props(styles.room, styles.grid)}
    >
      {homeStartersOf(read.data).map((starter) => (
        <li key={starter.key} {...stylex.props(styles.item)}>
          <Starter onPick={onPick} starter={starter} />
        </li>
      ))}
    </ul>
  );
};
