import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { face } from "../interview/face.stylex.ts";
import { fits } from "../interview/talk.stylex.ts";
import { pane } from "./pane.ts";
import { dayAt } from "./plan.ts";
import { mondayOf, weeksFrom, weeksOffered, workingWeek } from "./send-plan.ts";
import type { SendChoice } from "./send-plan.ts";

// When the links go out, and to whom: the working days of one week as
// tiles, the weeks turned with an arrow, and under them the chosen day in
// words with its hour. Every team goes unless the admin takes one out,
// behind a quiet press of its own: a team taken out waits, unplanned.
// Leads get theirs at that moment; everyone else once their lead talked.

const styles = stylex.create({
  stack: { display: "grid", gap: "10px" },
  week: { display: "flex", alignItems: "center", gap: space["1"] },
  month: { flexGrow: 1 },
  days: {
    display: "grid",
    gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
    gap: { default: space["2"], [fits.narrow]: "5px" },
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  day: {
    display: "grid",
    justifyItems: "center",
    gap: "1px",
    minHeight: 0,
    paddingBlock: "11px 12px",
    paddingInline: 0,
    textAlign: "center",
  },
  // A day that is over can't be picked, and steps back.
  over: { opacity: 0.45 },
  on: {
    color: { default: "#ffffff", [media.forcedColors]: "HighlightText" },
    backgroundColor: {
      default: face.pill,
      [media.forcedColors]: "Highlight",
    },
  },
  name: { color: "inherit", fontSize: "0.90625rem", opacity: 0.8 },
  number: {
    fontFamily: font.serif,
    fontSize: { default: "2rem", [fits.narrow]: "1.75rem" },
    lineHeight: 1.1,
  },
  when: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: "10px",
    rowGap: space["1"],
  },
  hour: { width: "7rem" },
  pills: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    margin: 0,
    padding: 0,
    borderWidth: 0,
    minWidth: 0,
  },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    width: "auto",
    minHeight: "44px",
    paddingBlock: space["1"],
    paddingInline: "10px 16px",
    borderRadius: radius.full,
    fontSize: "0.96875rem",
  },
  waits: { color: face.soft },
  tick: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: "24px",
    height: "24px",
    borderRadius: "50%",
    color: { default: "#ffffff", [media.forcedColors]: "HighlightText" },
    backgroundColor: {
      default: face.pill,
      [media.forcedColors]: "Highlight",
    },
  },
  tickOff: {
    color: "transparent",
    backgroundColor: "transparent",
    boxShadow: "inset 0 0 0 1.5px rgb(30 30 110 / 0.3)",
  },
});

/** A team as the choice lists it. */
interface SendTeam {
  id: string;
  name: string;
}

/** An ISO day in words, "Monday, January 11", with its year when that isn't this one: in the page's language. */
export const useDayWords = (today: string): ((day: string) => string) => {
  const { i18n } = useLingui();
  return (day) =>
    new Intl.DateTimeFormat(i18n.locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
      timeZone: "UTC",
    }).format(dayAt(day));
};

/** This device's time zone, by its name: the one a time on this screen is read in. */
const deviceZone = (): string =>
  new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Words that start a line: a day some languages write small gets a capital there. */
const asStart = (words: string, locale: string): string =>
  `${words.slice(0, 1).toLocaleUpperCase(locale)}${words.slice(1)}`;

/** The working days of one week, and the way to the weeks around it. */
const Days = ({
  today,
  chosen,
  onPick,
}: {
  today: string;
  chosen: string;
  onPick: (day: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const words = useDayWords(today);
  const monthId = useId();
  const offered = weeksOffered(today);
  // The week of the day set so far; a day long gone is out of the offer.
  const [monday, setMonday] = useState(() => {
    const of = mondayOf(chosen);
    return of < offered.first ? offered.first : of;
  });
  const week = workingWeek(monday);
  const month = new Intl.DateTimeFormat(i18n.locale, {
    month: "long",
    ...(monday.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
    timeZone: "UTC",
  });
  const weekday = new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    timeZone: "UTC",
  });
  const turn = (weeks: number) => () => {
    setMonday(weeksFrom(monday, weeks));
  };
  return (
    <>
      <div {...stylex.props(styles.week)}>
        <span aria-live="polite" id={monthId} {...stylex.props(styles.month)}>
          <Text as="span" weight="medium">
            {asStart(month.format(dayAt(monday)), i18n.locale)}
          </Text>
        </span>
        <Button
          aria-label={t`A week earlier`}
          disabled={monday <= offered.first}
          onClick={turn(-1)}
          size="icon-lg"
          variant="ghost"
        >
          <Icon icon={ChevronLeftIcon} />
        </Button>
        <Button
          aria-label={t`A week later`}
          disabled={monday >= offered.last}
          onClick={turn(1)}
          size="icon-lg"
          variant="ghost"
        >
          <Icon icon={ChevronRightIcon} />
        </Button>
      </div>
      <fieldset aria-labelledby={monthId} {...stylex.props(styles.days)}>
        {week.map((day) => {
          const on = day === chosen;
          const over = day < today;
          return (
            <button
              aria-label={words(day)}
              aria-pressed={on}
              disabled={over}
              key={day}
              onClick={() => {
                onPick(day);
              }}
              type="button"
              {...stylex.props(
                pane.tile,
                pane.lifts,
                styles.day,
                over && styles.over,
                on && styles.on,
                focusRing
              )}
            >
              <span {...stylex.props(styles.name)}>
                {weekday.format(dayAt(day))}
              </span>
              <span {...stylex.props(styles.number)}>
                {dayAt(day).getUTCDate()}
              </span>
            </button>
          );
        })}
      </fieldset>
    </>
  );
};

/** The teams that get their links on the day, each one to take out or back in. */
const Teams = ({
  teams,
  held,
  onHeld,
}: {
  teams: SendTeam[];
  held: readonly string[];
  onHeld: (held: string[]) => void;
}) => {
  const { t } = useLingui();
  return (
    <fieldset
      aria-label={t({
        message: "Teams",
        context: "the teams that get links",
      })}
      {...stylex.props(styles.pills)}
    >
      {teams.map((team) => {
        const on = !held.includes(team.id);
        return (
          <button
            aria-pressed={on}
            key={team.id}
            onClick={() => {
              onHeld(
                on ? [...held, team.id] : held.filter((id) => id !== team.id)
              );
            }}
            type="button"
            {...stylex.props(
              pane.tile,
              pane.lifts,
              styles.pill,
              !on && styles.waits,
              focusRing
            )}
          >
            <span {...stylex.props(styles.tick, !on && styles.tickOff)}>
              <Icon icon={CheckIcon} />
            </span>
            {team.name}
          </button>
        );
      })}
    </fieldset>
  );
};

export const SendPlanForm = ({
  today,
  teams,
  choice,
  onChange,
  summary,
}: {
  today: string;
  teams: SendTeam[];
  choice: SendChoice;
  onChange: (choice: SendChoice) => void;
  /** Who gets their link when, as the plan stands. */
  summary: string;
}) => {
  const { t, i18n } = useLingui();
  const words = useDayWords(today);
  // The time zone the time is read in: this device's (people asked whether it was UTC).
  const zone = deviceZone();
  // All at once is the usual; taking a team out is a press away.
  const [byTeam, setByTeam] = useState(choice.held.length > 0);
  return (
    <div {...stylex.props(styles.stack)}>
      <Days
        chosen={choice.day}
        onPick={(day) => {
          onChange({ ...choice, day });
        }}
        today={today}
      />
      <div {...stylex.props(styles.when)}>
        <span>{asStart(words(choice.day), i18n.locale)}</span>
        <Input
          aria-label={t({
            message: "Time",
            context: "the hour the links go out",
          })}
          onValueChange={(time) => {
            onChange({ ...choice, time });
          }}
          style={styles.hour}
          type="time"
          value={choice.time}
        />
        <Text as="span" color="muted" size="sm">
          {t`Your time (${zone})`}
        </Text>
      </div>
      {byTeam ? (
        <Teams
          held={choice.held}
          onHeld={(held) => {
            onChange({ ...choice, held });
          }}
          teams={teams}
        />
      ) : null}
      <output aria-live="polite">
        <Text as="span" color="muted" size="sm">
          {summary}
        </Text>
      </output>
      {teams.length > 1 && !byTeam ? (
        <span {...stylex.props(pane.aside)}>
          <Button
            onClick={() => {
              setByTeam(true);
            }}
            size="sm"
            variant="link"
          >
            {t`Start with some of the teams`}
          </Button>
        </span>
      ) : null}
    </div>
  );
};
