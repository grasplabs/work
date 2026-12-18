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

import { look } from "./look-styles.ts";
import { lineOf, moodSays } from "./parts.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import { teams } from "./teammates.ts";
import type { Mood, Person, Teammate, TeammatesPage } from "./teammates.ts";

// The company at a glance: its people by team, and beside each the
// teammates that work for them, as characters one press from their thread.

const styles = stylex.create({
  root: { gap: space["6"] },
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
  watching: { backgroundColor: colors.success },
  happy: { backgroundColor: colors.success },
  working: { backgroundColor: colors.info },
  needs_yes: { backgroundColor: colors.warning },
  paused: { backgroundColor: colors.mutedForeground },
}) satisfies Record<Mood, unknown>;

const Chip = ({
  teammate,
  onOpen,
}: {
  teammate: Teammate;
  onOpen: () => void;
}) => {
  const { name, look: drawn, mood } = teammate;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={`${name}: ${moodSays[mood]}`}
          onClick={onOpen}
          type="button"
          {...stylex.props(look.press, look.gives, styles.chip, focusRing)}
        >
          <TeammateAvatar look={drawn} mood={mood} size="sm" />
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
  onAdd: () => void;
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
      {theirs.length === 0 ? (
        <>
          <Button
            aria-label={`Add teammate for ${name}`}
            onClick={onAdd}
            size="sm"
            variant="ghost"
          >
            <Icon icon={PlusIcon} />
            Add teammate
          </Button>
          {fit === undefined ? null : (
            <span {...stylex.props(look.tiny, look.muted)}>
              {`${fit} would fit`}
            </span>
          )}
        </>
      ) : (
        <Button
          aria-label={`Add teammate for ${name}`}
          onClick={onAdd}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={PlusIcon} />
        </Button>
      )}
    </div>
  </li>
);

export const Company = ({
  page: { people, teammates, listings },
  words,
  onOpen,
  onAddFor,
}: {
  page: TeammatesPage;
  /** What is looked for, in lower case; empty for everyone. */
  words: string;
  onOpen: (teammate: string) => void;
  onAddFor: (person: string) => void;
}) => {
  const of = (person: string) =>
    teammates.filter(({ owner }) => owner === person);
  const found = people.filter((person) =>
    [
      person.name,
      person.role,
      person.team,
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
  return (
    <div {...stylex.props(look.stack, styles.root)}>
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
          {`Nobody found for “${words}”.`}
        </Text>
      ) : null}
      {teams.map((team) => {
        const members = found.filter((person) => person.team === team);
        return members.length === 0 ? null : (
          <section
            aria-label={team}
            key={team}
            {...stylex.props(look.stack, styles.team)}
          >
            <Heading level={3} size="xs">
              {team}
            </Heading>
            <ul {...stylex.props(look.list)}>
              {members.map((person) => (
                <PersonRow
                  fit={listings.find(({ fits }) => fits === person.id)?.name}
                  key={person.id}
                  onAdd={() => {
                    onAddFor(person.id);
                  }}
                  onOpen={onOpen}
                  person={person}
                  theirs={of(person.id)}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
};
