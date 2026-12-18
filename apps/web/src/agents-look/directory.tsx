import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { CheckIcon, Icon, PlusIcon, SearchIcon } from "@grasp-os/ui/lib/icons";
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

import { hueStyles } from "./character-hues.ts";
import { hueVars } from "./character.stylex.ts";
import { Company } from "./company-view.tsx";
import { firstNameOf } from "./drafting.ts";
import { look } from "./look-styles.ts";
import { pane } from "./pane-styles.ts";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import { teams } from "./teammates.ts";
import type { Listing, Person, Team, TeammatesPage } from "./teammates.ts";

// The directory: the teammates colleagues share and what is suggested for
// this company, by department, each one press away from working for whoever
// looks; and the company's people with who works for them.

const styles = stylex.create({
  // The page's column, with the room its parts stand apart by.
  column: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "62rem",
    marginInline: "auto",
    gap: space["6"],
    paddingInline: { default: space["6"], [media.maxSm]: space["4"] },
    paddingBlockEnd: space["12"],
  },
  head: { gap: space["4"] },
  filters: { alignSelf: "flex-start", maxWidth: "100%" },
  title: { minHeight: "3.5rem", paddingBlockStart: space["2"] },
  featured: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(4, minmax(0, 1fr))",
      "@container agents (width < 62rem)": "repeat(2, minmax(0, 1fr))",
    },
    gap: space["3"],
  },
  hero: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space["4"],
    width: "100%",
    height: "100%",
    minHeight: "13rem",
    padding: space["4"],
    textAlign: "center",
    backgroundColor: hueVars.ground,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: hueVars.body },
      [media.forcedColors]: "CanvasText",
    },
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    transitionProperty: "border-color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  heroWords: { alignItems: "center", gap: space["1"] },
  heroName: { color: hueVars.ink },
  section: { gap: space["2"] },
  pairs: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      "@container agents (width < 56rem)": "minmax(0, 1fr)",
    },
    columnGap: space["8"],
  },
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
});

type Filter = "All" | "People" | "Suggested" | Team;

/** The pills, in the order people look for them. */
const filters: readonly Filter[] = [
  "All",
  "People",
  "Suggested",
  ...teams.filter((team) => team !== "Leadership"),
];

/** What a listing does for the person: opens its thread, or becomes theirs. */
interface Ways {
  onOpen: (teammate: string) => void;
  onAdd: (listing: string) => void;
}

const bySays = (people: readonly Person[], id: string): string =>
  `by ${firstNameOf(people.find((person) => person.id === id)?.name ?? "")}`;

const Featured = ({
  listings,
  people,
  onOpen,
  onAdd,
}: {
  listings: readonly Listing[];
  people: readonly Person[];
} & Ways) =>
  listings.length === 0 ? null : (
    <ul {...stylex.props(look.list, styles.featured)}>
      {listings.map(({ id, name, look: drawn, by, teammate }) => (
        <li key={id}>
          <button
            onClick={() => {
              if (teammate === undefined) {
                onAdd(id);
              } else {
                onOpen(teammate);
              }
            }}
            type="button"
            {...stylex.props(
              hueStyles[drawn.hue],
              look.press,
              look.gives,
              styles.hero,
              focusRing
            )}
          >
            <TeammateAvatar
              look={drawn}
              owner={people.find((person) => person.id === by)}
              size="xl"
            />
            <span {...stylex.props(look.stack, styles.heroWords)}>
              <span {...stylex.props(look.medium, styles.heroName)}>
                {name}
              </span>
              <span {...stylex.props(look.tiny, look.muted)}>
                {bySays(people, by)}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );

const Item = ({
  listing: { id, name, look: drawn, line, by, added },
  you,
  people,
  onOpen,
  onAdd,
}: {
  listing: Listing;
  you: string;
  people: readonly Person[];
} & Ways) => (
  <li {...stylex.props(styles.item)}>
    <TeammateAvatar look={drawn} />
    <span {...stylex.props(look.stack, look.grow, styles.words)}>
      <span {...stylex.props(look.row)}>
        <span {...stylex.props(look.line, look.small, look.medium)}>
          {name}
        </span>
        {by === you ? null : (
          <span {...stylex.props(look.tiny, look.muted, styles.by)}>
            {bySays(people, by)}
          </span>
        )}
      </span>
      <span {...stylex.props(look.tiny, look.muted)}>{line}</span>
    </span>
    {added === undefined ? (
      <Button
        aria-label={`Add ${name}`}
        onClick={() => {
          onAdd(id);
        }}
        size="sm"
        variant="outline"
      >
        <Icon icon={PlusIcon} />
        Add
      </Button>
    ) : (
      <Button
        aria-label={`${name}, added. Open it`}
        onClick={() => {
          onOpen(added);
        }}
        size="sm"
        variant="ghost"
      >
        <Icon icon={CheckIcon} />
        Added
      </Button>
    )}
  </li>
);

const Section = ({
  name,
  listings,
  ...rest
}: {
  name: string;
  listings: readonly Listing[];
  you: string;
  people: readonly Person[];
} & Ways) =>
  listings.length === 0 ? null : (
    <section aria-label={name} {...stylex.props(look.stack, styles.section)}>
      <Heading level={3} size="xs">
        {name}
      </Heading>
      <ul {...stylex.props(look.list, styles.pairs)}>
        {listings.map((listing) => (
          <Item key={listing.id} listing={listing} {...rest} />
        ))}
      </ul>
    </section>
  );

/** The listings as they stand under `filter`: the row at the top, what is suggested, then each department. */
const Listings = ({
  page: { you, people, listings },
  filter,
  words,
  ...ways
}: {
  page: TeammatesPage;
  filter: Filter;
  words: string;
} & Ways) => {
  const found = listings.filter(
    ({ name, line, team, suggested }) =>
      `${name} ${line} ${team}`.toLowerCase().includes(words) &&
      (filter === "All" || filter === "Suggested" ? true : team === filter) &&
      (filter !== "Suggested" || suggested)
  );
  // Looked for, or in a department, everything is a row: the large ones are the way in.
  const front = filter === "All" && words === "";
  const rows = front ? found.filter(({ featured }) => !featured) : found;
  if (found.length === 0) {
    return (
      <Text color="muted" size="sm">
        {`Nothing for “${words}”. Make your own with the plus in the list.`}
      </Text>
    );
  }
  return (
    <>
      {front ? (
        <Featured
          listings={found.filter(({ featured }) => featured)}
          people={people}
          {...ways}
        />
      ) : null}
      <Section
        listings={rows.filter(({ suggested }) => suggested)}
        name="Suggested for Acme"
        people={people}
        you={you}
        {...ways}
      />
      {teams.map((team) => (
        <Section
          key={team}
          listings={rows.filter(
            (listing) => listing.team === team && !listing.suggested
          )}
          name={team}
          people={people}
          you={you}
          {...ways}
        />
      ))}
    </>
  );
};

export const Directory = ({
  page,
  people: showsPeople,
  onPeople,
  onNewFor,
  onOpen,
  onAdd,
}: {
  page: TeammatesPage;
  /** It stands on the company's people, rather than on what can be added. */
  people: boolean;
  onPeople: (people: boolean) => void;
  /** Makes a teammate for a person. */
  onNewFor: (person: string) => void;
} & Ways) => {
  const [team, setTeam] = useState<Exclude<Filter, "People">>("All");
  const [sought, setSought] = useState("");
  const words = sought.trim().toLowerCase();
  const filter = showsPeople ? "People" : team;
  return (
    <div {...stylex.props(pane.scroll)}>
      <div {...stylex.props(look.stack, styles.column)}>
        <header {...stylex.props(look.stack, styles.head)}>
          <div {...stylex.props(look.row, styles.title)}>
            <Heading level={2} size="lg">
              {showsPeople ? "Company" : "Directory"}
            </Heading>
          </div>
          <ToggleGroup
            aria-label="Show"
            onValueChange={([next]) => {
              const to = filters.find((each) => each === next);
              if (to === "People") {
                onPeople(true);
              } else if (to !== undefined) {
                setTeam(to);
                onPeople(false);
              }
            }}
            size="sm"
            style={styles.filters}
            value={[filter]}
          >
            {filters.map((each) => (
              <ToggleGroupItem key={each} value={each}>
                {each}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <InputGroup>
            <InputGroupAddon>
              <Icon icon={SearchIcon} />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Search teammates, people, or suggestions"
              onValueChange={setSought}
              placeholder="Search teammates, people, or suggestions"
              type="search"
              value={sought}
            />
          </InputGroup>
        </header>
        {showsPeople ? (
          <Company
            onAddFor={onNewFor}
            onOpen={onOpen}
            page={page}
            words={words}
          />
        ) : (
          <Listings
            filter={filter}
            onAdd={onAdd}
            onOpen={onOpen}
            page={page}
            words={words}
          />
        )}
      </div>
    </div>
  );
};
