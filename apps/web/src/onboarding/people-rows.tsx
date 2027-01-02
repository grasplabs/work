import type { RosterPerson, RosterTeam } from "@grasp-os/shared/onboarding";
import { leadsOfTeam } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import {
  CheckIcon,
  ChevronRightIcon,
  Icon,
  MinusIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactElement } from "react";

import { formatList } from "../format.ts";
import { face } from "../interview/face.stylex.ts";
import { LeadStar } from "./lead-star.tsx";
import { pane } from "./pane.ts";
import { leads, takesPart, withLead, withTaking } from "./people-picks.ts";
import type { Picks } from "./people-picks.ts";
import { teamLight } from "./team-colours.ts";

// The rows of who Stephen talks to (leads-step.tsx): a team, with a round
// box that takes the whole of it in or out, its leads and how many take
// part; and a person, with their own box and the star that marks them as
// their team's lead. The boxes are filled with the team's own colour.

/** The most people one list shows before a press shows the rest. */
const rowsShown = 150;

/** A row of the setup's lists, every one of the same height, type and ink. */
export const rows = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    minHeight: "48px",
    borderRadius: "12px",
    color: face.ink,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseTightLine,
  },
  /** One with nothing to press. */
  plain: { paddingInline: "12px" },
  /** That someone leads the team: the star and its words, as on the button that marks them. */
  lead: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    fontSize: font.textSm,
  },
});

const styles = stylex.create({
  box: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: "44px",
    height: "44px",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "50%",
    backgroundColor: "transparent",
    cursor: "pointer",
    touchAction: "manipulation",
  },
  mark: {
    display: "grid",
    placeItems: "center",
    width: "22px",
    height: "22px",
    borderRadius: "50%",
    fontSize: "14px",
    color: { default: "#ffffff", [media.forcedColors]: "HighlightText" },
  },
  on: (full: string, deep: string) => ({
    backgroundColor: {
      default: full,
      [media.forcedColors]: "Highlight",
    },
    backgroundImage: {
      default: `linear-gradient(150deg, ${full}, ${deep})`,
      [media.forcedColors]: "none",
    },
  }),
  off: {
    color: "transparent",
    backgroundColor: { default: "#ffffff", [media.forcedColors]: "Canvas" },
    boxShadow: "inset 0 0 0 1.5px rgb(30 30 110 / 0.35)",
    outline: {
      default: null,
      [media.forcedColors]: "1px solid CanvasText",
    },
  },
  // Its name opens the team: the whole rest of the row.
  opens: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexGrow: 1,
    minWidth: 0,
    minHeight: "48px",
    margin: 0,
    paddingBlock: 0,
    paddingInline: "6px 12px",
    borderWidth: 0,
    borderRadius: "12px",
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    fontSize: "inherit",
    lineHeight: "inherit",
    textAlign: "start",
    touchAction: "manipulation",
  },
  first: { paddingInlineStart: "12px" },
  pressed: {
    cursor: "pointer",
    backgroundColor: {
      default: "transparent",
      [media.hover]: { default: null, ":hover": face.touch },
    },
  },
  lead: { display: "flex", alignItems: "center", gap: "4px", minWidth: 0 },
  starMark: { display: "flex", flexShrink: 0, [iconVars.size]: "14px" },
  count: {
    flexShrink: 0,
    color: face.soft,
    fontVariantNumeric: "tabular-nums",
  },
  chevron: { flexShrink: 0, color: face.soft },
  // The whole name ticks the box.
  person: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexGrow: 1,
    minWidth: 0,
    cursor: "pointer",
  },
  star: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    minWidth: "44px",
    minHeight: "44px",
    justifyContent: "center",
    margin: 0,
    paddingBlock: 0,
    paddingInline: "12px",
    borderWidth: 0,
    borderRadius: "12px",
    backgroundColor: {
      default: "transparent",
      [media.hover]: { default: null, ":hover": face.touch },
    },
    color: face.ink,
    fontFamily: font.sans,
    fontSize: font.textSm,
    cursor: "pointer",
    touchAction: "manipulation",
  },
  more: { display: "flex", justifyContent: "center", padding: space["2"] },
});

/** Whether a box holds everyone it stands for, some of them, or nobody. */
export type Ticked = boolean | "mixed";

/** What a box for `taking` of `all` people shows. */
export const tickedOf = (taking: number, all: number): Ticked => {
  if (taking === 0) {
    return false;
  }
  return taking === all ? true : "mixed";
};

/** A round box in a team's colour: ticked, a dash when some do, or empty. A press on some of them takes in all. */
export const RoundBox = ({
  ticked,
  place,
  label,
  id,
  onTicked,
}: {
  ticked: Ticked;
  /** The team's place among the teams, which gives its colour. */
  place: number;
  /** Its name, where no label around it gives one. */
  label?: string;
  /** What the label that names it points to. */
  id?: string;
  onTicked: (on: boolean) => void;
}) => {
  const { full, deep } = teamLight(place);
  return (
    <button
      id={id}
      aria-checked={ticked}
      {...(label !== undefined && { "aria-label": label })}
      onClick={() => {
        onTicked(ticked !== true);
      }}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- "some of them" is a state an <input> only takes from script
      role="checkbox"
      type="button"
      {...stylex.props(styles.box, focusRing)}
    >
      <span
        {...stylex.props(
          styles.mark,
          ticked === false ? styles.off : styles.on(full, deep)
        )}
      >
        <Icon icon={ticked === "mixed" ? MinusIcon : CheckIcon} />
      </span>
    </button>
  );
};

/** How many of a team's leads are named under it: two fit on its line, the rest is counted. */
const leadsNamed = 2;

/** What stands under a team's name: who leads it, by name, the first first; empty while nobody does. */
export const ledByNames = (
  team: RosterTeam,
  people: readonly RosterPerson[]
): string => {
  const names = leadsOfTeam(team).flatMap((id) => {
    const lead = people.find((person) => person.id === id);
    return lead === undefined || lead.name === "" ? [] : [lead.name];
  });
  const more = names.length - leadsNamed;
  return more > 0
    ? formatList([
        ...names.slice(0, leadsNamed),
        plural(more, { one: "# more", other: "# more" }),
      ])
    : formatList(names);
};

/** A team by its name, its leads and how many are in it: a press opens it, where it can be opened. */
export const TeamLine = ({
  id,
  name,
  under,
  count,
  boxed = false,
  onOpen,
}: {
  id: string;
  name: string;
  /** Its leads, by name. */
  under: string;
  count: number | string;
  /** A box stands before it. */
  boxed?: boolean;
  onOpen?: (() => void) | undefined;
}) => {
  const line = (
    <>
      <span {...stylex.props(pane.words, pane.grow)}>
        <span {...stylex.props(pane.cut)}>{name}</span>
        {under === "" ? null : (
          <span {...stylex.props(pane.small, styles.lead)}>
            <span {...stylex.props(styles.starMark)}>
              <LeadStar on />
            </span>
            <span {...stylex.props(pane.cut)}>{under}</span>
          </span>
        )}
      </span>
      <span {...stylex.props(styles.count)}>{count}</span>
    </>
  );
  return onOpen === undefined ? (
    <span {...stylex.props(styles.opens, styles.first)}>{line}</span>
  ) : (
    <button
      data-team={id}
      onClick={onOpen}
      type="button"
      {...stylex.props(
        styles.opens,
        !boxed && styles.first,
        styles.pressed,
        focusRing
      )}
    >
      {line}
      <span {...stylex.props(styles.chevron)}>
        <Icon icon={ChevronRightIcon} />
      </span>
    </button>
  );
};

/** One team: its box takes everyone in it in or out, its name opens it. */
export const TeamRow = ({
  team,
  people,
  place,
  picks,
  onOpen,
  onPicks,
}: {
  team: RosterTeam;
  people: RosterPerson[];
  place: number;
  picks: Picks;
  onOpen: () => void;
  onPicks: (picks: Picks) => void;
}) => {
  const { t } = useLingui();
  const count = people.length;
  const taking = people.filter((person) => takesPart(picks, person)).length;
  const { name } = team;
  return (
    <li {...stylex.props(rows.row)}>
      <RoundBox
        label={t`Everyone in ${name}`}
        onTicked={(on) => {
          onPicks(withTaking(picks, new Set(people.map(({ id }) => id)), on));
        }}
        place={place}
        ticked={tickedOf(taking, count)}
      />
      <TeamLine
        boxed
        count={taking === count ? count : t`${taking} of ${count}`}
        id={team.id}
        name={name}
        onOpen={onOpen}
        under={ledByNames(team, people)}
      />
    </li>
  );
};

/** What stands under a person's name: what they do there, and their address, whole as far as it fits. */
export const AboutPerson = ({
  person: { title, email },
  team = null,
}: {
  person: Pick<RosterPerson, "email" | "title">;
  /** Their team, while people of more than one stand together. */
  team?: string | null;
}) => {
  const first = team ?? title;
  return first === "" && email === "" ? null : (
    <span {...stylex.props(pane.small, pane.about)}>
      {first === "" ? null : <span {...stylex.props(pane.cut)}>{first}</span>}
      {first === "" || email === "" ? null : <span aria-hidden="true">·</span>}
      {email === "" ? null : <span {...stylex.props(pane.whole)}>{email}</span>}
    </span>
  );
};

/** One person: their box takes them in or out, the star marks them as their team's lead. */
const PersonRow = ({
  person,
  place,
  picks,
  teamName,
  onPicks,
}: {
  person: RosterPerson;
  place: number;
  picks: Picks;
  /** Their team, while people of more than one stand together. */
  teamName: string | null;
  onPicks: (picks: Picks) => void;
}) => {
  const { t } = useLingui();
  const box = useId();
  const taking = takesPart(picks, person);
  const lead = leads(picks, person);
  const name = person.name === "" ? t`Erased` : person.name;
  return (
    <li {...stylex.props(rows.row)}>
      <label htmlFor={box} {...stylex.props(styles.person)}>
        <RoundBox
          id={box}
          onTicked={(on) => {
            onPicks(withTaking(picks, new Set([person.id]), on));
          }}
          place={place}
          ticked={taking}
        />
        <span {...stylex.props(pane.words, pane.grow)}>
          <span {...stylex.props(pane.cut)}>{name}</span>
          <AboutPerson person={person} team={teamName} />
        </span>
      </label>
      <button
        aria-label={t`${name} leads the team`}
        aria-pressed={lead}
        data-lead=""
        onClick={() => {
          onPicks(withLead(picks, person.id, !lead));
        }}
        type="button"
        {...stylex.props(styles.star, focusRing)}
      >
        <LeadStar on={lead} />
        {lead ? t`Team lead` : null}
      </button>
    </li>
  );
};

/** Rows of a list, the first of them until a press shows the rest. */
export const Capped = <Item,>({
  items,
  children,
}: {
  items: readonly Item[];
  children: (item: Item) => ReactElement;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const count = items.length;
  const shown = all ? items : items.slice(0, rowsShown);
  return (
    <>
      {shown.map(children)}
      {shown.length < count ? (
        <li {...stylex.props(styles.more)}>
          <Button
            onClick={() => {
              setAll(true);
            }}
            size="sm"
            variant="ghost"
          >
            {t`Show all ${count}`}
          </Button>
        </li>
      ) : null}
    </>
  );
};

/** People under each other, each with their box and star. */
export const PersonRows = ({
  people,
  picks,
  placeOf,
  teamNameOf,
  onPicks,
}: {
  people: readonly RosterPerson[];
  picks: Picks;
  /** A team's place among the teams, by its id. */
  placeOf: (team: string) => number;
  /** A person's team by its name, where that isn't said over the list. */
  teamNameOf: (person: RosterPerson) => string | null;
  onPicks: (picks: Picks) => void;
}) => (
  <Capped items={people}>
    {(person) => (
      <PersonRow
        key={person.id}
        onPicks={onPicks}
        person={person}
        picks={picks}
        place={placeOf(person.team)}
        teamName={teamNameOf(person)}
      />
    )}
  </Capped>
);
