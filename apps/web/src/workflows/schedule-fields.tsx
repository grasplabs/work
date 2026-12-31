import { nextScheduledRun } from "@grasp-os/shared/workflows";
import type { CronSchedule } from "@grasp-os/shared/workflows";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { FormRow } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { Toggle } from "@grasp-os/ui/components/toggle";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatDateTime } from "../format.ts";
import { FieldHead } from "./field-parts.tsx";
import {
  cronOfParts,
  ownTimeZone,
  rhythms,
  schedulePartsOf,
  weekdayNames,
} from "./schedule.ts";
import type { Rhythm, ScheduleParts } from "./schedule.ts";

// When something comes round, picked rather than typed (schedule.ts): how
// often, on which days, at what time and in whose time zone, with the next
// time it falls under it. A schedule these can't say stays reachable as its
// cron, under Custom. For a schedule trigger and a schedule parameter alike.

const styles = stylex.create({
  fields: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["4"],
    width: "100%",
  },
  // The week's days, each pressed on its own and sharing the row: a day
  // picked fills in, one left out keeps only its line, in light as in dark.
  days: {
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    gap: space["1"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  day: { width: "100%" },
});

/** The days of the month, as a list to pick one from. */
const monthDays = Array.from({ length: 31 }, (_, at) => String(at + 1));

/** The last day every month has. */
const everyMonthHas = 28;

/** The time zones the browser knows, each by its place, with `held` among them. */
const zonesWith = (held: string) =>
  [...new Set([held, "UTC", ...Intl.supportedValuesOf("timeZone")])]
    .filter((zone) => zone !== "")
    .map((zone) => {
      const at = zone.lastIndexOf("/");
      const region = zone.slice(0, Math.max(at, 0)).replaceAll("_", " ");
      return {
        value: zone,
        label: zone.slice(at + 1).replaceAll("_", " "),
        ...(region === "" ? {} : { description: region }),
      };
    });

/** When `schedule` next starts a run: a time the clocks skip starts none, as for its trigger. */
const nextOf = (schedule: CronSchedule): Date | undefined =>
  nextScheduledRun(schedule, new Date(), "skip");

/** The next time `schedule` falls, or that it never does. */
const NextTime = ({ schedule }: { schedule: CronSchedule }) => {
  const { t } = useLingui();
  const next = nextOf(schedule);
  const when = next === undefined ? undefined : formatDateTime(next);
  return (
    <output>
      <Text as="span" color="muted" size="sm">
        {when === undefined
          ? t`This schedule never comes round. Check it.`
          : t`Next run: ${when}`}
      </Text>
    </output>
  );
};

export const ScheduleFields = ({
  value,
  onChange,
  disabled = false,
}: {
  /** The schedule so far; its cron is "" while it isn't complete. */
  value: CronSchedule;
  onChange: (value: CronSchedule) => void;
  disabled?: boolean;
}) => {
  const { t, i18n } = useLingui();
  // What is picked, kept while it is not a schedule yet (no day chosen), and
  // read afresh once the schedule is another than the one made here.
  const [held, setHeld] = useState(() => ({
    cron: value.cron,
    parts: schedulePartsOf(value.cron),
  }));
  if (held.cron !== value.cron) {
    setHeld({ cron: value.cron, parts: schedulePartsOf(value.cron) });
  }
  const { parts } = held;
  const timeZone = value.timeZone === "" ? ownTimeZone() : value.timeZone;
  const update = (next: ScheduleParts): void => {
    const cron = cronOfParts(next);
    setHeld({ cron, parts: next });
    onChange({ cron, timeZone });
  };
  const rhythmLabels: Record<Rhythm, string> = {
    week: t`Every week`,
    month: t`Every month`,
    hour: t`Every hour`,
    custom: t({ message: "Custom", context: "how often a schedule runs" }),
  };
  const letters = weekdayNames(i18n.locale, "narrow");
  const names = weekdayNames(i18n.locale, "long");
  const repeats = (
    <Field disabled={disabled}>
      <FieldLabel>{t`Repeats`}</FieldLabel>
      <Select
        items={rhythms.map((each) => ({
          value: each,
          label: rhythmLabels[each],
        }))}
        onValueChange={(chosen) => {
          const rhythm = rhythms.find((each) => each === chosen);
          if (rhythm === undefined) {
            return;
          }
          const from = parts ?? schedulePartsOf("0 9 * * 1-5");
          if (from !== undefined) {
            // Custom starts from what was picked, as its cron.
            update({
              ...from,
              rhythm,
              cron: from.rhythm === "custom" ? from.cron : cronOfParts(from),
            });
          }
        }}
        value={parts?.rhythm ?? null}
      >
        <SelectTrigger>
          <SelectValue placeholder={t`Choose…`} />
        </SelectTrigger>
        <SelectContent />
      </Select>
    </Field>
  );
  if (parts === undefined) {
    return repeats;
  }
  const timed = parts.rhythm === "week" || parts.rhythm === "month";
  return (
    <div {...stylex.props(styles.fields)}>
      <FormRow>
        {repeats}
        {timed ? (
          <Field disabled={disabled}>
            <FieldLabel>{t`Time`}</FieldLabel>
            <Input
              onValueChange={(time) => {
                update({ ...parts, time });
              }}
              type="time"
              value={parts.time}
            />
          </Field>
        ) : null}
      </FormRow>
      {parts.rhythm === "week" ? (
        <Field disabled={disabled}>
          <FieldHead label={t`Days it runs`} />
          <fieldset aria-label={t`Days it runs`} {...stylex.props(styles.days)}>
            {names.map((name, at) => (
              <Toggle
                aria-label={name}
                disabled={disabled}
                key={name}
                onPressedChange={(pressed) => {
                  update({
                    ...parts,
                    days: names.map((_, each) =>
                      each === at ? pressed : parts.days[each] === true
                    ),
                  });
                }}
                pressed={parts.days[at] === true}
                size="sm"
                style={styles.day}
                tooltip={name}
                variant="outline"
              >
                {letters[at]}
              </Toggle>
            ))}
          </fieldset>
        </Field>
      ) : null}
      {parts.rhythm === "month" ? (
        <Field disabled={disabled}>
          <FieldLabel>{t`Day of the month`}</FieldLabel>
          <Select
            items={monthDays}
            onValueChange={(day) => {
              update({ ...parts, monthDay: Number(day ?? parts.monthDay) });
            }}
            value={String(parts.monthDay)}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
          {parts.monthDay > everyMonthHas ? (
            <FieldDescription>{t`Months without this day are skipped.`}</FieldDescription>
          ) : null}
        </Field>
      ) : null}
      {parts.rhythm === "custom" ? (
        <Field disabled={disabled}>
          <FieldHead
            info={t`Minute, hour, day of the month, month and day of the week.`}
            label={t`Cron expression`}
          >
            <FieldLabel>{t`Cron expression`}</FieldLabel>
          </FieldHead>
          <Input
            mono
            onValueChange={(cron) => {
              update({ ...parts, cron });
            }}
            placeholder="0 9 * * 1-5"
            spellCheck={false}
            value={parts.cron}
          />
        </Field>
      ) : null}
      <Field disabled={disabled}>
        <FieldLabel>{t`Time zone`}</FieldLabel>
        <Combobox
          items={zonesWith(timeZone)}
          onValueChange={(zone) => {
            // Emptied while searching: the zone stays until another is picked.
            if (zone !== null) {
              onChange({ cron: value.cron, timeZone: zone });
            }
          }}
          value={timeZone}
        >
          <ComboboxEmpty>{t`No time zone has that name.`}</ComboboxEmpty>
        </Combobox>
      </Field>
      {held.cron === "" ? (
        <Text color="muted" size="sm">
          {parts.rhythm === "week" && !parts.days.includes(true)
            ? t`Choose at least one day.`
            : t`Choose a time.`}
        </Text>
      ) : (
        <NextTime schedule={{ cron: held.cron, timeZone }} />
      )}
    </div>
  );
};
