/**
 * An organization's maintenance window on its Setup's Releases tab
 * (src/admin/setup.tsx), read first as one sentence: when it takes new
 * releases and when its window next opens. Then one action: set it, or
 * change or remove it, the common choices first and days and times only
 * for a window of its own, with a sentence saying what was chosen as it's
 * chosen. A release waiting for the window says so right there, with the
 * one thing to do about it: deploy it now anyway, confirmed and recorded
 * (apps/deployer/src/rollout/windows.ts, apps/deployer/src/rollout/channels.ts).
 */
import type { ClientSetup } from "@grasp-os/shared/deployer/organizations";
import type { MaintenanceWindow } from "@grasp-os/shared/deployer/rollout";
import { minutesOf } from "@grasp-os/shared/deployer/rollout";
import { weekdays } from "@grasp-os/shared/deployer/weekdays";
import type { Weekday } from "@grasp-os/shared/deployer/weekdays";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox, CheckboxGroup } from "@grasp-os/ui/components/checkbox";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";
import { Text } from "@grasp-os/ui/components/text";
import { useState } from "react";

import { thenRefresh } from "../use-action.ts";
import { deployOutsideWindowFn, setWindowFn } from "./deployer-acts.ts";
import type { Refresh } from "./setup-actions.tsx";
import { Actions, Failure, FormStack, Group } from "./setup-parts.tsx";
import { useMinute } from "./use-minute.ts";
import { useRolloutAction } from "./use-rollout-action.ts";

const dayWords: Readonly<Record<Weekday, string>> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

const weeknightDays: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri"];
const weekendDays: readonly Weekday[] = ["sat", "sun"];

/** The common windows, offered first: what most companies ask for. */
const presets = {
  weeknights: { days: weeknightDays, from: "22:00", to: "02:00" },
  weekends: { days: weekendDays, from: "06:00", to: "12:00" },
} as const;

type Choice = "any" | keyof typeof presets | "custom";

/** Which choice `window` is: a preset it matches, or its own. */
const choiceOf = (window: MaintenanceWindow | null): Choice => {
  if (window === null) {
    return "any";
  }
  for (const [name, preset] of Object.entries(presets)) {
    if (
      preset.from === window.from &&
      preset.to === window.to &&
      preset.days.join(",") ===
        weekdays.filter((day) => window.days.includes(day)).join(",")
    ) {
      return name === "weeknights" ? "weeknights" : "weekends";
    }
  }
  return "custom";
};

/** A time zone as people say it: "Amsterdam time", "New York time", "UTC". */
export const zoneWords = (timeZone: string): string =>
  timeZone === "UTC"
    ? "UTC"
    : `${(timeZone.split("/").at(-1) ?? timeZone).replaceAll("_", " ")} time`;

/** Its days in a few words: "every day", "weeknights", "weekends", or each one. */
const daysWords = (days: readonly Weekday[]): string => {
  const chosen = weekdays.filter((day) => days.includes(day));
  if (chosen.length === weekdays.length) {
    return "every day";
  }
  if (chosen.join(",") === weeknightDays.join(",")) {
    return "Monday to Friday";
  }
  if (chosen.join(",") === weekendDays.join(",")) {
    return "Saturday and Sunday";
  }
  return chosen.map((day) => dayWords[day]).join(", ");
};

/** What `window` is, in a phrase: "Monday to Friday, from 22:00 to 02:00 the next morning, Amsterdam time". */
export const windowWords = ({
  days,
  from,
  to,
  timeZone,
}: MaintenanceWindow): string =>
  `${daysWords(days)}, from ${from} to ${to}${to <= from ? " the next morning" : ""}, ${zoneWords(timeZone)}`;

/** How long until `at` from `now`, in words: "in 3 hours", "in 2 days", "in 20 minutes". */
const untilWords = (at: Date, now: Date): string => {
  const minutes = Math.max(
    1,
    Math.round((at.getTime() - now.getTime()) / 60_000)
  );
  if (minutes < 60) {
    return `in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 36) {
    return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  const days = Math.round(hours / 24);
  return `in ${days} days`;
};

/** `at` in `timeZone`'s own clock, with its weekday: "Monday at 22:00". */
const localWords = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(at)
    .replace(" ", " at ");

/** `at` on `timeZone`'s own clock: "04:00". */
const clockWords = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);

/**
 * When it takes new releases, as one sentence a person reads at once. The
 * closing time is when this window really closes (`closesAt`), by its own
 * clock: on the night the clocks change, an hour off the one staff set.
 */
export const takesWords = (
  maintenance: ClientSetup["maintenance"],
  now: Date
): string => {
  const { window, open, opensAt, closesAt } = maintenance;
  if (window === null) {
    return "Deploys new releases at any time.";
  }
  const takes = `Deploys new releases ${windowWords(window)}.`;
  const until =
    closesAt === null ? window.to : clockWords(closesAt, window.timeZone);
  if (open) {
    return `${takes} The window is open now, until ${until}.`;
  }
  return opensAt === null
    ? takes
    : `${takes} Next window opens ${localWords(opensAt, window.timeZone)} (${untilWords(opensAt, now)}), until ${until}.`;
};

/** The window `choice` makes: a preset's, `custom`'s own, or none. */
const chosenWindow = (
  choice: Choice,
  custom: MaintenanceWindow
): MaintenanceWindow | null => {
  if (choice === "any") {
    return null;
  }
  return choice === "custom"
    ? custom
    : {
        ...presets[choice],
        days: [...presets[choice].days],
        timeZone: custom.timeZone,
      };
};

/**
 * Whether `window` is open at least an hour, as the admin requires
 * (apps/deployer/src/rollout/windows.ts, `minWindowMs`): a shorter one is easily missed
 * every week. A `to` at or before `from` ends the next day.
 */
const longEnough = ({ from, to }: MaintenanceWindow): boolean =>
  (((minutesOf(to) - minutesOf(from)) % 1440) + 1440) % 1440 >= 60;

/** Whether the choice so far can be saved: a day or more, and an hour or more. */
const savable = (chosen: MaintenanceWindow | null): boolean =>
  chosen === null || (chosen.days.length > 0 && longEnough(chosen));

/** What the choice so far does, in a sentence under the form. */
const previewWords = (chosen: MaintenanceWindow | null): string => {
  if (chosen === null) {
    return "New releases deploy in turn at any time.";
  }
  if (chosen.days.length === 0) {
    return "Choose at least one day.";
  }
  return longEnough(chosen)
    ? `New releases deploy ${windowWords(chosen)} and wait for the window outside those hours. Other organizations are not delayed.`
    : "A maintenance window must stay open for at least one hour so releases can deploy each week. Make the window longer.";
};

/** The time zones the browser knows, its own first. */
const timeZones = (): string[] => {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return [
    own,
    ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== own),
  ];
};

/**
 * The time zones as a list to search, `current` among them even when the
 * browser doesn't know it: each said as people say it ("Amsterdam time"),
 * its region and full name ("Europe/Amsterdam") under it and found by.
 */
const zoneItems = (current: string) =>
  [...(timeZones().includes(current) ? [] : [current]), ...timeZones()].map(
    (zone) => ({
      value: zone,
      label: zoneWords(zone),
      description: zone,
      keywords: [zone, ...zone.split(/[/_]/u)],
    })
  );

/**
 * Setting its maintenance window, or taking it away: any time, weeknights,
 * weekend mornings, or days and times of its own; and the time zone, its
 * people's. A sentence under the choices says what was chosen.
 */
export const MaintenanceWindowChange = ({
  clientId,
  window,
  refresh,
  onDone,
}: {
  clientId: string;
  window: MaintenanceWindow | null;
  refresh: Refresh;
  /** Once it's saved, or left as it was. */
  onDone: () => void;
}) => {
  const { busy, failure, run } = useRolloutAction();
  const [choice, setChoice] = useState<Choice>(choiceOf(window));
  const [days, setDays] = useState<Weekday[]>(
    window?.days ?? [...weeknightDays]
  );
  const [from, setFrom] = useState(window?.from ?? "22:00");
  const [to, setTo] = useState(window?.to ?? "02:00");
  const [timeZone, setTimeZone] = useState(
    window?.timeZone ?? timeZones()[0] ?? "UTC"
  );
  const chosen = chosenWindow(choice, { days, from, to, timeZone });
  const save = () => {
    void run(
      async () =>
        await thenRefresh(async () => {
          const answer = await setWindowFn({
            data: { clientId, window: chosen },
          });
          if (answer.done) {
            onDone();
          }
          return answer;
        }, refresh)
    );
  };
  return (
    <FormStack
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <FieldGroup>
        <Field>
          {/* The part's title names the choice: said once, here for screen readers. */}
          <RadioGroup
            aria-label="Maintenance window schedule"
            onValueChange={(value) => {
              if (
                value === "any" ||
                value === "weeknights" ||
                value === "weekends" ||
                value === "custom"
              ) {
                setChoice(value);
              }
            }}
            value={choice}
          >
            <Field orientation="horizontal">
              <RadioGroupItem value="any" />
              <FieldLabel>At any time</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <RadioGroupItem value="weeknights" />
              <FieldLabel>Weeknights, 22:00 to 02:00</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <RadioGroupItem value="weekends" />
              <FieldLabel>Weekend mornings, 06:00 to 12:00</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <RadioGroupItem value="custom" />
              <FieldLabel>Custom days and times</FieldLabel>
            </Field>
          </RadioGroup>
        </Field>
        {choice === "custom" ? (
          <>
            <Field>
              <FieldLabel>Days</FieldLabel>
              <CheckboxGroup
                onValueChange={(value) => {
                  setDays(weekdays.filter((day) => value.includes(day)));
                }}
                value={days}
              >
                {weekdays.map((day) => (
                  <Field key={day} orientation="horizontal">
                    <Checkbox value={day} />
                    <FieldLabel>{dayWords[day]}</FieldLabel>
                  </Field>
                ))}
              </CheckboxGroup>
            </Field>
            <Field>
              <FieldLabel>Opens at</FieldLabel>
              <Input
                onChange={(event) => {
                  setFrom(event.currentTarget.value);
                }}
                required
                type="time"
                value={from}
              />
            </Field>
            <Field>
              <FieldLabel>Closes at</FieldLabel>
              <Input
                onChange={(event) => {
                  setTo(event.currentTarget.value);
                }}
                required
                type="time"
                value={to}
              />
              <FieldDescription>
                If earlier than the opening time, the window closes the next
                morning.
              </FieldDescription>
            </Field>
          </>
        ) : null}
        {choice === "any" ? null : (
          <Field>
            <FieldLabel>Time zone</FieldLabel>
            <Combobox
              items={zoneItems(timeZone)}
              onValueChange={(value) => {
                // Emptied while searching, it keeps the zone it had.
                if (value !== null) {
                  setTimeZone(value);
                }
              }}
              placeholder="Search by city or region"
              triggerLabel="Show time zones"
              value={timeZone}
            >
              <ComboboxEmpty>No matching time zone</ComboboxEmpty>
            </Combobox>
            <FieldDescription>
              Organization&apos;s local time zone, chosen by city.
            </FieldDescription>
          </Field>
        )}
      </FieldGroup>
      <Text size="sm">{previewWords(chosen)}</Text>
      <Actions>
        <Button disabled={busy || !savable(chosen)} size="sm" type="submit">
          Save
        </Button>
        <Button onClick={onDone} size="sm" type="button" variant="ghost">
          Cancel
        </Button>
        <Failure failure={failure} />
      </Actions>
    </FormStack>
  );
};

/**
 * A release that waits for its window, said where the window is, with the
 * one thing to do: deploy it now anyway. It asks first, saying exactly
 * what goes out to whom, and that it's recorded.
 */
export const WaitingForWindow = ({
  clientId,
  name,
  releaseId,
  secretsOnly,
  refresh,
}: {
  clientId: string;
  name: string;
  releaseId: string;
  /** It runs `releaseId` already: only new shared secrets wait. */
  secretsOnly: boolean;
  refresh: Refresh;
}) => {
  const { busy, failure, run } = useRolloutAction();
  const what = secretsOnly ? `new shared secrets for ${releaseId}` : releaseId;
  return (
    <Alert>
      <AlertDescription>
        {secretsOnly
          ? `New shared secrets for ${releaseId} are waiting for this maintenance window.`
          : `Release ${releaseId} is waiting for this maintenance window.`}
      </AlertDescription>
      <AlertAction>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button disabled={busy} size="xs" variant="outline">
              Deploy outside window
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{`Deploy ${what} to ${name} now?`}</AlertDialogTitle>
              <AlertDialogDescription>
                {`${name} will receive ${what} right away, outside its maintenance window, while members may be working. Your name will be recorded in the audit log. Later releases will still wait for the window.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  void run(
                    async () =>
                      await thenRefresh(
                        async () =>
                          await deployOutsideWindowFn({
                            // The release confirmed: refused if no longer its target.
                            data: { clientId, releaseId },
                          }),
                        refresh
                      )
                  );
                }}
              >
                Deploy now
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </AlertAction>
      <Failure failure={failure} />
    </Alert>
  );
};

/**
 * When it takes new releases, on its Setup: the sentence, a release that
 * waits for the window and the one thing to do about it, and Set a
 * window, or Change and Remove, which asks first.
 */
export const WhenItTakesReleases = ({
  clientId,
  setup,
  runs,
  refresh,
}: {
  clientId: string;
  setup: ClientSetup;
  /** The release it runs now; null when it runs none. */
  runs: string | null;
  refresh: Refresh;
}) => {
  const { maintenance, target } = setup;
  const name = setup.provisioning.client?.name ?? clientId;
  const [editing, setEditing] = useState(false);
  const { busy, failure, run } = useRolloutAction();
  const now = useMinute();
  // A deploy is due: another release, or new shared secrets for this one.
  const due = target !== null && (target !== runs || maintenance.secretsBehind);
  const letThrough =
    due &&
    maintenance.outsideWindowReleaseId !== null &&
    maintenance.outsideWindowReleaseId === target;
  const waits = !maintenance.open && due && !letThrough;
  return (
    <Group
      actions={
        editing ? undefined : (
          <>
            <Button
              onClick={() => {
                setEditing(true);
              }}
              size="xs"
              variant="outline"
            >
              {maintenance.window === null ? "Set a window" : "Change"}
            </Button>
            {maintenance.window === null ? null : (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button disabled={busy} size="xs" variant="ghost">
                    Remove
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{`Remove maintenance window for ${name}?`}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {`${name} will deploy new releases at any time, including during work hours. Currently it deploys ${windowWords(maintenance.window)}.`}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep window</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => {
                        void run(
                          async () =>
                            await thenRefresh(
                              async () =>
                                await setWindowFn({
                                  data: { clientId, window: null },
                                }),
                              refresh
                            )
                        );
                      }}
                    >
                      Remove window
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </>
        )
      }
      id="window"
      title="Maintenance window"
    >
      <Text size="sm">{takesWords(maintenance, now)}</Text>
      {letThrough ? (
        <Text color="muted" size="sm">
          {`${target} is cleared to deploy now outside the maintenance window.`}
        </Text>
      ) : null}
      {waits ? (
        <WaitingForWindow
          clientId={clientId}
          name={name}
          refresh={refresh}
          releaseId={target}
          secretsOnly={target === runs}
        />
      ) : null}
      {editing ? (
        <MaintenanceWindowChange
          clientId={clientId}
          onDone={() => {
            setEditing(false);
          }}
          refresh={refresh}
          window={maintenance.window}
        />
      ) : null}
      <Failure failure={failure} />
    </Group>
  );
};
