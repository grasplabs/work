import type { Public as Teammate } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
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
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { look } from "./look-styles.ts";
import type { Mood } from "./look.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { Face, NotAll } from "./parts.tsx";
import { SearchField } from "./search-field.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";

// The company at a glance: its people by team, and beside each the
// teammates that work for them, as characters one press from their page.

const styles = stylex.create({
  team: { gap: space["1"] },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["4"],
    rowGap: space["2"],
    paddingBlock: space["3"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  who: { gap: space["3"], flexBasis: "13rem" },
  // Beside the person on one edge for everyone, under them on a phone.
  theirs: {
    flexBasis: "20rem",
    flexGrow: 1,
    flexWrap: "wrap",
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    maxWidth: "100%",
    minHeight: size.controlDefault,
    paddingBlock: space["1"],
    paddingInlineStart: space["1"],
    paddingInlineEnd: space["3"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": { default: null, [media.hover]: colors.borderStrongColor },
    },
    borderRadius: radius.full,
    backgroundColor: colors.card,
    textDecorationLine: "none",
    transitionProperty: "border-color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
});

export interface Person {
  userId: string;
  name: string;
  /** What tells two of one name apart; none where this reader may not see it. */
  email: string | null;
  teamNames: string[];
}

const Chip = ({ teammate, mood }: { teammate: Teammate; mood: Mood }) => {
  const { name, role, state, teammateId } = teammate;
  return (
    <Link
      search={{ item: teammateId }}
      to="/teammates"
      {...stylex.props(look.press, look.gives, styles.chip, focusRing)}
    >
      <TeammateAvatar look={teammate} mood={mood} size="sm" />
      <span {...stylex.props(look.line, look.small)}>{name}</span>
      <span {...stylex.props(look.line, look.tiny, look.muted)}>
        {state === "paused" ? <Trans>Paused</Trans> : role}
      </span>
    </Link>
  );
};

/** Makes a teammate for a person: said in words beside someone who has none. */
const AddFor = ({
  addFor,
  name,
  first,
}: {
  addFor: string;
  name: string;
  first: boolean;
}) => {
  const { t } = useLingui();
  const link = (
    <Link
      aria-label={t`New teammate for ${name}`}
      search={{ view: "new", for: addFor }}
      to="/teammates"
    >
      <Icon icon={PlusIcon} />
      {first ? <Trans>Add teammate</Trans> : null}
    </Link>
  );
  return first ? (
    <Button asChild size="sm" variant="ghost">
      {link}
    </Button>
  ) : (
    <Button
      aria-label={t`New teammate for ${name}`}
      asChild
      size="icon-sm"
      variant="ghost"
    >
      {link}
    </Button>
  );
};

const PersonRow = ({
  name,
  theirs,
  addFor,
  moodOf,
}: {
  name: string;
  theirs: readonly Teammate[];
  /** Whom to make one for; none where the person can't. */
  addFor: string | undefined;
  moodOf: (teammate: Teammate) => Mood;
}) => (
  <li {...stylex.props(styles.row)}>
    <div {...stylex.props(look.row, styles.who)}>
      <Face name={name} />
      <span {...stylex.props(look.small, look.medium)}>{name}</span>
    </div>
    <div {...stylex.props(look.row, styles.theirs)}>
      {theirs.map((teammate) => (
        <Chip
          key={teammate.teammateId}
          mood={moodOf(teammate)}
          teammate={teammate}
        />
      ))}
      {addFor === undefined ? null : (
        <AddFor addFor={addFor} first={theirs.length === 0} name={name} />
      )}
    </div>
  </li>
);

const Team = ({ name, children }: { name: string; children: ReactNode }) => (
  <section aria-label={name} {...stylex.props(look.stack, styles.team)}>
    <Heading level={2} size="xs">
      {name}
    </Heading>
    <ul
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
      role="list"
      {...stylex.props(look.list)}
    >
      {children}
    </ul>
  </section>
);

/** The people known here: those read, and the owners among the teammates not read yet. */
const everyone = (
  people: readonly Person[],
  teammates: readonly Teammate[]
): Person[] => {
  const known = new Map(people.map((person) => [person.userId, person]));
  for (const { ownerId, ownerName } of teammates) {
    if (ownerId !== null && ownerName !== null && !known.has(ownerId)) {
      known.set(ownerId, {
        userId: ownerId,
        name: ownerName,
        email: null,
        teamNames: [],
      });
    }
  }
  return [...known.values()];
};

export const Company = ({
  people,
  whole,
  teammates,
  more,
  you,
  admin,
  canCreate,
  moodOf,
}: {
  people: readonly Person[];
  /** Everyone was read: only then is there a count of them. */
  whole: boolean;
  teammates: readonly Teammate[];
  more: ReactNode;
  you: string;
  admin: boolean;
  canCreate: boolean;
  moodOf: (teammate: Teammate) => Mood;
}) => {
  const { t } = useLingui();
  const [sought, setSought] = useState("");
  const words = sought.trim().toLowerCase();
  const of = (person: string) =>
    teammates.filter(({ ownerId }) => ownerId === person);
  const all = everyone(people, teammates);
  const found = all.filter(({ userId, name, teamNames }) =>
    [name, ...teamNames, ...of(userId).map((each) => each.name)]
      .join(" ")
      .toLowerCase()
      .includes(words)
  );
  const unowned = teammates.filter(
    ({ ownerId, name }) =>
      ownerId === null && name.toLowerCase().includes(words)
  );
  const teams = [
    ...new Set(found.flatMap(({ teamNames }) => teamNames[0] ?? [])),
  ];
  const rows = (members: readonly Person[]) =>
    members.map(({ userId, name }) => (
      <PersonRow
        addFor={canCreate && (admin || userId === you) ? userId : undefined}
        key={userId}
        moodOf={moodOf}
        name={name}
        theirs={of(userId)}
      />
    ));
  const teamless = found.filter(({ teamNames }) => teamNames.length === 0);
  const persons = plural(all.length, { one: "# person", other: "# people" });
  const working = plural(teammates.length, {
    one: "# teammate",
    other: "# teammates",
  });
  return (
    <>
      <PageBar title={t`Company`} />
      <div {...stylex.props(pageStyles.scroll)}>
        <div {...stylex.props(look.stack, pageStyles.wide)}>
          <SearchField
            label={t`Search people and teammates`}
            onSeek={setSought}
            sought={sought}
          />
          {whole && words === "" ? (
            <Text as="p" color="muted" size="sm">
              {`${persons} · ${working}`}
            </Text>
          ) : null}
          {found.length === 0 &&
          unowned.length === 0 &&
          (whole || all.length > 0) ? (
            <Text as="p" color="muted" size="sm">
              {whole ? (
                <Trans>Nobody fits. Try other words.</Trans>
              ) : (
                <Trans>None of these fits. Show more to look further.</Trans>
              )}
            </Text>
          ) : null}
          {whole ||
          words === "" ||
          found.length + unowned.length === 0 ? null : (
            <NotAll count={all.length} />
          )}
          {unowned.length === 0 ? null : (
            <Team name={t`No owner`}>
              <li {...stylex.props(styles.row)}>
                {unowned.map((teammate) => (
                  <Chip
                    key={teammate.teammateId}
                    mood={moodOf(teammate)}
                    teammate={teammate}
                  />
                ))}
              </li>
            </Team>
          )}
          {teams.map((team) => (
            <Team key={team} name={team}>
              {rows(found.filter(({ teamNames }) => teamNames[0] === team))}
            </Team>
          ))}
          {teamless.length === 0 ? null : (
            <Team name={t`People`}>{rows(teamless)}</Team>
          )}
          {more}
        </div>
      </div>
    </>
  );
};
