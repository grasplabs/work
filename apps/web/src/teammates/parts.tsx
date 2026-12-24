import type { Public as Teammate } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import { AvatarFallback, Avatar } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { SoulFigure } from "../souls/soul-figure.tsx";
import { SoulHead } from "../souls/soul-head.tsx";
import { useJobs } from "./jobs.ts";
import { look } from "./look-styles.ts";
import type { Mood } from "./look.ts";

// The small parts the pages about teammates are made of: the three
// characters to begin with, a teammate as a row of a list, and why
// something was refused.

const NARROW = "@container agents (width < 44rem)";

const styles = stylex.create({
  failed: { margin: 0, color: colors.destructive },
  heroes: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      [NARROW]: "minmax(0, 1fr)",
    },
    gap: space["3"],
    width: "100%",
  },
  // A card where there is room, and on a phone a row: the face, then its job.
  hero: {
    display: "flex",
    flexDirection: { default: "column", [NARROW]: "row" },
    alignItems: "center",
    justifyContent: { default: "center", [NARROW]: "flex-start" },
    gap: space["4"],
    width: "100%",
    height: "100%",
    minHeight: { default: "15rem", [NARROW]: "7rem" },
    paddingBlock: space["4"],
    paddingInline: { default: space["4"], [NARROW]: space["6"] },
    textAlign: { default: "center", [NARROW]: "start" },
    textDecorationLine: "none",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.borderStrongColor },
      [media.forcedColors]: "CanvasText",
    },
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    transitionProperty: "border-color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // Its own colours, the same in light and dark, deepest under the words.
  stage: (light: string, middle: string, deep: string) => ({
    backgroundColor: deep,
    // Under its unseen border too, rather than begun again there.
    backgroundOrigin: "border-box",
    backgroundImage: {
      default: `linear-gradient(transparent 56%, color-mix(in oklch, ${deep}, #1d0a33 34%) 104%), radial-gradient(80% 48% at 50% 34%, color-mix(in oklab, ${light} 45%, #fff), transparent), linear-gradient(172deg, ${light}, ${middle} 62%, ${deep})`,
      [NARROW]: `linear-gradient(100deg, transparent 30%, color-mix(in oklch, ${deep}, #1d0a33 34%) 84%), linear-gradient(172deg, ${light}, ${middle} 62%, ${deep})`,
      [media.forcedColors]: "none",
    },
  }),
  heroWords: {
    color: { default: "#fff", [media.forcedColors]: "CanvasText" },
    alignItems: { default: "center", [NARROW]: "flex-start" },
    gap: space["1"],
  },
  section: { gap: space["2"] },
  item: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["3"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  words: { gap: "0.125rem" },
  by: { flexShrink: 0 },
  who: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    flexGrow: 1,
    flexBasis: 0,
    textDecorationLine: "none",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  // Whose it is, small, after its name.
  pairs: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      "@container agents (width < 56rem)": "minmax(0, 1fr)",
    },
    columnGap: space["8"],
  },
});

/** Why something asked for was refused, under what asked for it. */
export const Failed = ({ why }: { why: string | undefined }) =>
  why === undefined ? null : (
    <p role="alert" {...stylex.props(look.small, styles.failed)}>
      {why}
    </p>
  );

/** The three characters, each with its job: a press meets it. */
export const Heroes = ({ owner }: { owner?: string | undefined }) => (
  <ul
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
    role="list"
    {...stylex.props(look.list, styles.heroes)}
  >
    {useJobs().map(({ starter, name, about, look: drawn }) => {
      const design = designOf(drawn);
      const [, light, middle, deep] = design.colours;
      return (
        <li key={starter}>
          <Link
            search={{
              view: "new",
              from: starter,
              ...(owner === undefined ? {} : { for: owner }),
            }}
            to="/teammates"
            {...stylex.props(
              look.press,
              look.gives,
              styles.hero,
              styles.stage(light, middle, deep),
              focusRing
            )}
          >
            <SoulFigure design={design} size="card" />
            <span {...stylex.props(look.stack, styles.heroWords)}>
              <span {...stylex.props(look.medium)}>{name}</span>
              <span {...stylex.props(look.small)}>{about}</span>
            </span>
          </Link>
        </li>
      );
    })}
  </ul>
);

/** A titled part of a page. */
export const Section = ({
  name,
  action,
  children,
}: {
  name: string;
  action?: ReactNode;
  children: ReactNode;
}) => (
  <section aria-label={name} {...stylex.props(look.stack, styles.section)}>
    <span {...stylex.props(look.row)}>
      <Heading level={2} size="xs">
        {name}
      </Heading>
      {action}
    </span>
    {children}
  </section>
);

/** Whose a teammate is, in the words a row has room for. */
export const useWhose = (): ((teammate: Teammate) => string) => {
  const { t } = useLingui();
  return ({ ownerName }) =>
    ownerName === null ? t`No owner` : t`by ${ownerName}`;
};

/** Teammates as rows, two beside each other where there is room. */
export const TeammateRows = ({
  teammates,
  you,
  moodOf,
}: {
  teammates: readonly Teammate[];
  /** The person's own ID: their own teammates don't say whose they are. */
  you: string;
  moodOf: (teammate: Teammate) => Mood;
}) => {
  const { t } = useLingui();
  const whose = useWhose();
  return (
    <ul
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
      role="list"
      {...stylex.props(look.list, styles.pairs)}
    >
      {teammates.map((teammate) => {
        const { teammateId, name, role, ownerId, state } = teammate;
        return (
          <li key={teammateId} {...stylex.props(styles.item)}>
            <Link
              search={{ item: teammateId }}
              to="/teammates"
              {...stylex.props(look.press, styles.who, focusRing)}
            >
              <SoulHead look={teammate} mood={moodOf(teammate)} />
              <span {...stylex.props(look.stack, look.grow, styles.words)}>
                <span {...stylex.props(look.row)}>
                  <span {...stylex.props(look.line, look.small, look.medium)}>
                    {name}
                  </span>
                  {ownerId === you ? null : (
                    <span {...stylex.props(look.tiny, look.muted, styles.by)}>
                      {whose(teammate)}
                    </span>
                  )}
                </span>
                <span {...stylex.props(look.line, look.tiny, look.muted)}>
                  {role}
                </span>
              </span>
            </Link>
            {state === "active" && ownerId !== null ? (
              <Button asChild size="sm" variant="outline">
                <Link
                  aria-label={t`Give ${name} work`}
                  search={{ item: teammateId }}
                  to="/teammates"
                >
                  <Trans>Give work</Trans>
                </Link>
              </Button>
            ) : null}
            {state === "paused" ? (
              <span {...stylex.props(look.tiny, look.muted)}>
                <Trans>Paused</Trans>
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
};

/** A person's face, small. */
export const Face = ({ name }: { name: string }) => (
  <Avatar decorative name={name} size="sm">
    <AvatarFallback />
  </Avatar>
);

/** What a price list has to look like for its prices to be found, beside where one is added. */
export const PriceColumns = () => (
  <Text as="p" color="muted" size="sm">
    <Trans>
      Each line of a price list has a product, its currency and its price, in
      that order. Such as: Oak desk, EUR, 450.00. In Excel, save it as CSV
      UTF-8.
    </Trans>
  </Text>
);

/** Says that what was looked through is the first part of a longer list. */
export const NotAll = ({ count }: { count: number }) => (
  <Text as="p" color="muted" size="sm">
    <Trans>Searched the first {count}. Show more to look further.</Trans>
  </Text>
);
