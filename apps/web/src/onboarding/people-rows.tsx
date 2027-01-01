import type { RosterPerson, RosterTeam } from "@grasp-os/shared/onboarding";
import { leadsOfTeam } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import {
  CheckIcon,
  ChevronRightIcon,
  Icon,
  MinusIcon,
  StarIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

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

const styles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    minHeight: "56px",
    paddingInlineStart: space["1"],
    borderRadius: "24px",
  },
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
    width: "26px",
    height: "26px",
    borderRadius: "50%",
    fontSize: "16px",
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
    minHeight: "56px",
    margin: 0,
    paddingBlock: 0,
    paddingInline: "6px 14px",
    borderWidth: 0,
    borderRadius: "24px",
    backgroundColor: {
      default: "transparent",
      [media.hover]: { default: null, ":hover": face.touch },
    },
    color: face.ink,
    fontFamily: font.sans,
    fontSize: "1rem",
    textAlign: "start",
    cursor: "pointer",
    touchAction: "manipulation",
  },
  lead: { display: "flex", alignItems: "center", gap: "4px", minWidth: 0 },
  starMark: { flexShrink: 0, fontSize: "13px", color: "#7a70e0" },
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
  out: { opacity: 0.55 },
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
    borderRadius: "22px",
    backgroundColor: {
      default: "transparent",
      [media.hover]: { default: null, ":hover": face.touch },
    },
    color: face.ink,
    fontFamily: font.sans,
    fontSize: "0.90625rem",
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
  onTicked,
}: {
  ticked: Ticked;
  /** The team's place among the teams, which gives its colour. */
  place: number;
  /** Its name, where no label around it gives one. */
  label?: string;
  onTicked: (on: boolean) => void;
}) => {
  const { full, deep } = teamLight(place);
  return (
    <button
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
  // Its leads by name, the first first.
  const ledBy = formatList(
    leadsOfTeam(team).flatMap((id) => {
      const lead = people.find((person) => person.id === id);
      return lead === undefined || lead.name === "" ? [] : [lead.name];
    })
  );
  const { name } = team;
  return (
    <li {...stylex.props(styles.row)}>
      <RoundBox
        label={t`Everyone in ${name}`}
        onTicked={(on) => {
          onPicks(withTaking(picks, new Set(people.map(({ id }) => id)), on));
        }}
        place={place}
        ticked={tickedOf(taking, count)}
      />
      <button
        data-team={team.id}
        onClick={onOpen}
        type="button"
        {...stylex.props(styles.opens, focusRing)}
      >
        <span
          {...stylex.props(pane.words, pane.grow, taking === 0 && styles.out)}
        >
          <span {...stylex.props(pane.cut)}>{name}</span>
          {ledBy === "" ? null : (
            <span {...stylex.props(pane.small, styles.lead)}>
              <span {...stylex.props(styles.starMark)}>
                <Icon icon={StarIcon} />
              </span>
              <span {...stylex.props(pane.cut)}>{ledBy}</span>
            </span>
          )}
        </span>
        <span {...stylex.props(styles.count)}>
          {taking === count ? count : t`${taking} of ${count}`}
        </span>
        <span {...stylex.props(styles.chevron)}>
          <Icon icon={ChevronRightIcon} />
        </span>
      </button>
    </li>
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
  const taking = takesPart(picks, person);
  const lead = leads(picks, person);
  const name = person.name === "" ? t`Erased` : person.name;
  const about = [person.title || person.email, teamName]
    .filter(Boolean)
    .join(" · ");
  return (
    <li {...stylex.props(styles.row)}>
      <label {...stylex.props(styles.person, !taking && styles.out)}>
        <RoundBox
          onTicked={(on) => {
            onPicks(withTaking(picks, new Set([person.id]), on));
          }}
          place={place}
          ticked={taking}
        />
        <span {...stylex.props(pane.words)}>
          <span {...stylex.props(pane.cut)}>{name}</span>
          {about === "" ? null : (
            <span {...stylex.props(pane.small, pane.cut)}>{about}</span>
          )}
        </span>
      </label>
      <button
        aria-label={t`${name} leads the team`}
        aria-pressed={lead}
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

/** People under each other, the first of them until a press shows the rest. */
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
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const count = people.length;
  const shown = all ? people : people.slice(0, rowsShown);
  return (
    <>
      {shown.map((person) => (
        <PersonRow
          key={person.id}
          onPicks={onPicks}
          person={person}
          picks={picks}
          place={placeOf(person.team)}
          teamName={teamNameOf(person)}
        />
      ))}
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
