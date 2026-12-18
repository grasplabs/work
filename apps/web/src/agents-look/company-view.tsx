import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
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
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { look } from "./look-styles.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { TeammateMark, lineOf, moodSays } from "./parts.tsx";
import { SearchField } from "./search-field.tsx";
import { teams } from "./teammates.ts";
import type {
  Mood,
  Person,
  Teammate,
  TeammatesPage,
  TeammatesPort,
} from "./teammates.ts";

// The company at a glance: its people by team, and beside each the
// teammates that work for them, as characters one press from their thread.

const styles = stylex.create({
  root: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "62rem",
    marginInline: "auto",
    gap: space["6"],
    paddingInline: { default: space["6"], [media.maxSm]: space["4"] },
    paddingBlockStart: space["4"],
    paddingBlockEnd: space["12"],
  },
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
  words: { gap: "0.125rem" },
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
    transitionProperty: "border-color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // How it stands, beside its face; its tooltip and its name say it in words.
  dot: {
    flexShrink: 0,
    width: "0.375rem",
    height: "0.375rem",
    borderRadius: radius.circle,
  },
});

const dots = stylex.create({
  watching: {
    backgroundColor: {
      default: colors.success,
      [media.forcedColors]: "Highlight",
    },
  },
  happy: {
    backgroundColor: {
      default: colors.success,
      [media.forcedColors]: "Highlight",
    },
  },
  working: {
    backgroundColor: {
      default: colors.info,
      [media.forcedColors]: "Highlight",
    },
  },
  needs_yes: {
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "Highlight",
    },
  },
  paused: {
    backgroundColor: {
      default: colors.mutedForeground,
      [media.forcedColors]: "GrayText",
    },
  },
}) satisfies Record<Mood, unknown>;

const Chip = ({
  teammate,
  onOpen,
}: {
  teammate: Teammate;
  onOpen: () => void;
}) => {
  const { name, mood } = teammate;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={`${name}: ${moodSays[mood]}`}
          onClick={onOpen}
          type="button"
          {...stylex.props(look.press, look.gives, styles.chip, focusRing)}
        >
          <TeammateMark size="sm" teammate={teammate} />
          <span {...stylex.props(look.line, look.small)}>{name}</span>
          <span {...stylex.props(styles.dot, dots[mood])} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{`${moodSays[mood]}. ${lineOf(teammate)}`}</TooltipContent>
    </Tooltip>
  );
};

const count = (of: number, one: string, more: string): string =>
  `${of} ${of === 1 ? one : more}`;

const PersonRow = ({
  person: { id, name, role },
  theirs,
  fit,
  onOpen,
  onAdd,
}: {
  person: Person;
  theirs: readonly Teammate[];
  /** The teammate suggested for them, by name. */
  fit: string | undefined;
  onOpen: (teammate: string) => void;
  /** None where the person can't make one for them. */
  onAdd: (() => void) | undefined;
}) => (
  <li key={id} {...stylex.props(styles.row)}>
    <div {...stylex.props(look.row, styles.who)}>
      <Avatar decorative name={name} size="sm">
        <AvatarFallback />
      </Avatar>
      <span {...stylex.props(look.stack, styles.words)}>
        <span {...stylex.props(look.small, look.medium)}>{name}</span>
        <span {...stylex.props(look.tiny, look.muted)}>{role}</span>
      </span>
    </div>
    <div {...stylex.props(look.row, styles.theirs)}>
      {theirs.map((teammate) => (
        <Chip
          key={teammate.id}
          onOpen={() => {
            onOpen(teammate.id);
          }}
          teammate={teammate}
        />
      ))}
      {onAdd === undefined ? null : (
        <Button
          aria-label={`Add teammate for ${name}`}
          onClick={onAdd}
          size={theirs.length === 0 ? "sm" : "icon-sm"}
          variant="ghost"
        >
          <Icon icon={PlusIcon} />
          {theirs.length === 0 ? "Add teammate" : null}
        </Button>
      )}
      {theirs.length === 0 && fit !== undefined ? (
        <span {...stylex.props(look.tiny, look.muted)}>
          {`${fit} would fit`}
        </span>
      ) : null}
    </div>
  </li>
);

/** The people of one team; those without one stand under "People". */
const Team = ({
  name,
  members,
  page: { you, teammates, listings, can },
  onOpen,
  onNewFor,
}: {
  name: string;
  members: readonly Person[];
  page: TeammatesPage;
  onOpen: (teammate: string) => void;
  onNewFor: (person: string) => void;
}) =>
  members.length === 0 ? null : (
    <section aria-label={name} {...stylex.props(look.stack, styles.team)}>
      <Heading level={2} size="xs">
        {name}
      </Heading>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(look.list)}
      >
        {members.map((person) => (
          <PersonRow
            fit={listings.find(({ fits }) => fits === person.id)?.name}
            key={person.id}
            onAdd={
              can.assignOthers || person.id === you
                ? () => {
                    onNewFor(person.id);
                  }
                : undefined
            }
            onOpen={onOpen}
            person={person}
            theirs={teammates.filter(({ owner }) => owner === person.id)}
          />
        ))}
      </ul>
    </section>
  );

export const Company = ({
  page,
  port,
  onOpen,
  onNewFor,
  onBack,
}: {
  page: TeammatesPage;
  port: TeammatesPort;
  onOpen: (teammate: string) => void;
  /** Makes a teammate for a person. */
  onNewFor: (person: string) => void;
  onBack: () => void;
}) => {
  const [sought, setSought] = useState("");
  const words = sought.trim().toLowerCase();
  const { people, teammates, listings } = page;
  const of = (person: string) =>
    teammates.filter(({ owner }) => owner === person);
  const found = people.filter((person) =>
    [
      person.name,
      person.role,
      person.team ?? "",
      ...of(person.id).map(({ name }) => name),
    ]
      .join(" ")
      .toLowerCase()
      .includes(words)
  );
  // Suggested for someone nobody works for yet.
  const gaps = listings.filter(
    ({ fits }) => fits !== undefined && of(fits).length === 0
  ).length;
  const ways = { page, onOpen, onNewFor };
  return (
    <>
      <PageBar
        onBack={onBack}
        preview={port.mode === "preview"}
        title="Company"
      />
      <div {...stylex.props(pageStyles.scroll)}>
        <div {...stylex.props(look.stack, styles.root)}>
          <SearchField
            label="Search people and teammates"
            onSeek={setSought}
            sought={sought}
          />
          <Text as="p" color="muted" size="sm">
            {[
              count(people.length, "person", "people"),
              count(
                teammates.filter(({ mood }) => mood !== "paused").length,
                "active teammate",
                "active teammates"
              ),
              count(gaps, "suggested gap", "suggested gaps"),
            ].join(" · ")}
          </Text>
          {found.length === 0 ? (
            <Text color="muted" size="sm">
              Nobody matches your search. Try other words.
            </Text>
          ) : null}
          {teams.map((team) => (
            <Team
              key={team}
              members={found.filter((person) => person.team === team)}
              name={team}
              {...ways}
            />
          ))}
          <Team
            members={found.filter(({ team }) => team === undefined)}
            name="People"
            {...ways}
          />
        </div>
      </div>
    </>
  );
};
