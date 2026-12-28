import { isRecord } from "@grasp-os/shared/json";
import { Button } from "@grasp-os/ui/components/button";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { z } from "zod";

import { fieldLabel } from "../components/json-fields.tsx";
import { formatDateTime } from "../format.ts";
import { moneyText } from "./sample-values.ts";
import { numberText } from "./typed-number.ts";

// What a run or a test returned, as a person reads it: each field under its
// name in words, a list's items one under the other, what is nested set in
// under what it is of; yes and no, money and moments in words. Never the
// JSON it came as.

const styles = stylex.create({
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  items: {
    display: "grid",
    rowGap: space["3"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  nested: {
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
});

/** How many of a list's items show before the rest are asked for. */
const firstItems = 20;

/** A moment as core writes one: a day alone, one no calendar has, or other text stays as it is. */
const momentSchema = z.iso.datetime({ offset: true });

/** The name of whom a key (`person:<id>`) names, where it is known. */
type NameOf = (key: string) => string | undefined;

const Items = ({
  values,
  nameOf,
}: {
  values: readonly unknown[];
  nameOf: NameOf | undefined;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const shown = all ? values : values.slice(0, firstItems);
  const more = values.length - shown.length;
  return (
    <>
      <ul {...stylex.props(styles.items)}>
        {shown.map((value, at) => (
          <li key={at} {...stylex.props(isRecord(value) && styles.nested)}>
            {/* oxlint-disable-next-line no-use-before-define -- the two recurse */}
            <ResultValue nameOf={nameOf} value={value} />
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <Button
          onClick={() => {
            setAll(true);
          }}
          size="sm"
          variant="ghost"
        >
          {t`${plural(more, { one: "Show # more item", other: "Show # more items" })}`}
        </Button>
      ) : null}
    </>
  );
};

/** `value`, a JSON value a run returned, in words; whom it names by name, where `nameOf` knows them. */
export const ResultValue = ({
  value,
  nameOf,
}: {
  value: unknown;
  nameOf?: NameOf | undefined;
}) => {
  const { t, i18n } = useLingui();
  const money = moneyText(value);
  if (Array.isArray(value) && value.length > 0) {
    return <Items nameOf={nameOf} values={value} />;
  }
  if (isRecord(value) && money === undefined && Object.keys(value).length > 0) {
    return (
      <KeyValueList
        items={Object.entries(value).map(([name, held]) => ({
          id: name,
          label: fieldLabel(name),
          value: isRecord(held) ? (
            <div
              {...stylex.props(moneyText(held) === undefined && styles.nested)}
            >
              <ResultValue nameOf={nameOf} value={held} />
            </div>
          ) : (
            <ResultValue nameOf={nameOf} value={held} />
          ),
        }))}
      />
    );
  }
  let text: string | undefined = money;
  if (typeof value === "string" && value !== "") {
    text = momentSchema.safeParse(value).success
      ? formatDateTime(value)
      : (nameOf?.(value) ?? value);
  } else if (typeof value === "number") {
    text = numberText(value, i18n.locale);
  } else if (typeof value === "boolean") {
    text = value ? t`Yes` : t`No`;
  }
  return text === undefined ? (
    <Text as="span" color="muted" size="sm">
      {t({ message: "Empty", context: "a value a run returned" })}
    </Text>
  ) : (
    <span {...stylex.props(styles.text)}>{text}</span>
  );
};
