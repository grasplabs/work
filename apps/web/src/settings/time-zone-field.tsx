import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { SettingRow, useSaveWords } from "./section.tsx";
import { controlStyles } from "./styles.ts";
import { useOrganizationChange } from "./use-organization-change.ts";

// Settings › Workspace's time zone, the one Grasp works in: its admins
// change it, saved as it is chosen.

/** The time zones to pick from, each by a city in the reader's language. */
const zones: { value: string; label: MessageDescriptor }[] = [
  { value: "UTC", label: msg({ message: "UTC", comment: "A time zone" }) },
  {
    value: "Europe/London",
    label: msg({ message: "London", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Dublin",
    label: msg({ message: "Dublin", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Lisbon",
    label: msg({ message: "Lisbon", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Amsterdam",
    label: msg({ message: "Amsterdam", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Brussels",
    label: msg({ message: "Brussels", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Paris",
    label: msg({ message: "Paris", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Berlin",
    label: msg({ message: "Berlin", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Zurich",
    label: msg({ message: "Zurich", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Vienna",
    label: msg({ message: "Vienna", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Madrid",
    label: msg({ message: "Madrid", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Rome",
    label: msg({ message: "Rome", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Copenhagen",
    label: msg({ message: "Copenhagen", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Stockholm",
    label: msg({ message: "Stockholm", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Oslo",
    label: msg({ message: "Oslo", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Warsaw",
    label: msg({ message: "Warsaw", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Prague",
    label: msg({ message: "Prague", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Helsinki",
    label: msg({ message: "Helsinki", comment: "A time zone, by its city" }),
  },
  {
    value: "Europe/Athens",
    label: msg({ message: "Athens", comment: "A time zone, by its city" }),
  },
];
/** `timeZone`'s offset from UTC now, such as "GMT+2", in the reader's language. */
const offsetOf = (timeZone: string, locale: string): string =>
  new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "shortOffset" })
    .formatToParts(new Date())
    .find((part) => part.type === "timeZoneName")?.value ?? "";

/** The time zone Grasp works in, saved as it is chosen, and free to change again at once. */
export const TimeZoneField = ({
  timeZone,
  canChange,
}: {
  timeZone: string;
  canChange: boolean;
}) => {
  const { t, i18n } = useLingui();
  const words = useSaveWords();
  const { busy, failure, status, change, idle } = useOrganizationChange();
  // What core last took: the page's read catches up behind it.
  const [saved, setSaved] = useState(timeZone);
  // The zone a failed save tried, kept for Try again.
  const [tried, setTried] = useState<string>();
  const send = (value: string): void => {
    setTried(value);
    change(
      async (api) => await api.update({ timeZone: value }),
      (organization) => {
        setSaved(organization.timeZone);
        setTried(undefined);
      }
    );
  };
  const known = zones.some((zone) => zone.value === saved);
  const items = [
    ...zones.map((zone) => {
      const offset = offsetOf(zone.value, i18n.locale);
      return {
        value: zone.value,
        label:
          zone.value === "UTC"
            ? i18n._(zone.label)
            : `${i18n._(zone.label)} (${offset})`,
        keywords: [zone.value, offset],
      };
    }),
    // A zone set some other way is shown as it is named.
    ...(known ? [] : [{ value: saved, label: saved, keywords: [] }]),
  ];
  return (
    <SettingRow
      {...words}
      {...(failure === undefined ? {} : { error: failure })}
      help={t`For schedules and the times Grasp shows`}
      label={t`Time zone`}
      onRetry={() => {
        if (tried !== undefined) {
          send(tried);
        }
      }}
      status={status}
    >
      <Combobox
        items={items}
        style={controlStyles.fill}
        onValueChange={(value) => {
          idle();
          if (value !== null && value !== saved) {
            send(value);
          }
        }}
        placeholder={t`Search time zones`}
        // Read-only while its own save runs, not disabled: a disabled field drops the keyboard's focus.
        readOnly={!canChange || busy}
        size="sm"
        triggerLabel={t`Show the time zones`}
        value={saved}
      >
        <ComboboxEmpty>{t`No time zone by that name`}</ComboboxEmpty>
      </Combobox>
    </SettingRow>
  );
};
