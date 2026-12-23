import type { Json } from "@grasp-os/shared/json";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatList } from "../format.ts";

// What a decision is about, as its run passed it, read as labelled fields
// rather than as JSON: an object's short facts side by side, then its longer
// fields across the whole width, each named in words, and a list of plain
// values as bullets.

const styles = stylex.create({
  // Two columns where both fit, else one.
  fields: {
    display: "grid",
    gridTemplateColumns:
      "repeat(auto-fit, minmax(min(100%, max(10rem, 40%)), 1fr))",
    columnGap: space["4"],
    rowGap: space["3"],
    minWidth: 0,
    margin: 0,
  },
  field: { minWidth: 0 },
  wide: { gridColumn: "1 / -1" },
  value: {
    minWidth: 0,
    marginBlockStart: space["1"],
    marginBlockEnd: 0,
    marginInline: 0,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "pre-wrap",
  },
  bullets: {
    display: "grid",
    rowGap: space["1"],
    margin: 0,
    paddingBlock: 0,
    paddingInlineStart: space["5"],
    paddingInlineEnd: 0,
    listStyleType: "disc",
  },
});

/** The longest text, of one line, that still stands beside another field. */
const shortText = 36;

const camelBreak = /(?<before>[a-z0-9])(?<after>[A-Z])/gu;
const separators = /[_-]+/gu;

/** A field's name in words: "invoiceNumber", "invoice_number" and "invoice-number" read "Invoice number". */
export const fieldLabel = (key: string): string => {
  const words = key
    .replaceAll(camelBreak, "$<before> $<after>")
    .replaceAll(separators, " ")
    .trim()
    .split(" ")
    .map((word) => (word === word.toUpperCase() ? word : word.toLowerCase()))
    .join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

type Fields = Readonly<Record<string, Json | undefined>>;

const isObject = (value: Json): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A list with something in it. */
const isList = (value: Json): value is readonly Json[] =>
  Array.isArray(value) && value.length > 0;

/** An object's fields that hold a value. */
const fieldsOf = (value: Fields): [string, Json][] =>
  Object.entries(value).flatMap(([key, each]) =>
    each === undefined ? [] : [[key, each]]
  );

/** Whether a value is a fact read at a glance, which shares its line with another. */
const isShort = (value: Json): boolean =>
  typeof value === "string"
    ? value.length <= shortText && !value.includes("\n")
    : value === null ||
      typeof value !== "object" ||
      Object.keys(value).length === 0;

/** A value as text: yes or no, a number, words, what is nested on one line, a dash where there is nothing. */
const useValueText = () => {
  const { t } = useLingui();
  const text = (value: Json): string => {
    if (value === null) {
      return "–";
    }
    if (typeof value === "string") {
      return value.trim() === "" ? "–" : value;
    }
    if (typeof value === "number") {
      return String(value);
    }
    if (typeof value === "boolean") {
      return value ? t`Yes` : t`No`;
    }
    if (isObject(value)) {
      const fields = fieldsOf(value);
      return fields.length === 0
        ? "–"
        : fields
            .map(([key, each]) => `${fieldLabel(key)}: ${text(each)}`)
            .join("; ");
    }
    return value.length === 0 ? "–" : formatList(value.map(text));
  };
  return text;
};

/** A value as it is read: a list as bullets, anything else as text. */
const Value = ({ value }: { value: Json }) => {
  const text = useValueText();
  return (
    <Text as="div" color="default" size="sm" wrap="anywhere">
      {isList(value) ? (
        <ul {...stylex.props(styles.bullets)}>
          {value.map((each, at) => (
            <li key={at}>{text(each)}</li>
          ))}
        </ul>
      ) : (
        text(value)
      )}
    </Text>
  );
};

/** `value` as labelled fields, the short ones first; anything but an object as its value alone. */
export const JsonFields = ({ value }: { value: Json }) => {
  if (!isObject(value)) {
    return <Value value={value} />;
  }
  const fields = fieldsOf(value);
  if (fields.length === 0) {
    return <Value value={null} />;
  }
  const short = fields.filter(([, each]) => isShort(each));
  const long = fields.filter(([, each]) => !isShort(each));
  return (
    <dl {...stylex.props(styles.fields)}>
      {[...short, ...long].map(([key, each]) => (
        <div
          key={key}
          {...stylex.props(styles.field, !isShort(each) && styles.wide)}
        >
          <dt>
            <Text as="div" color="muted" size="xs" weight="medium">
              {fieldLabel(key)}
            </Text>
          </dt>
          <dd {...stylex.props(styles.value)}>
            <Value value={each} />
          </dd>
        </div>
      ))}
    </dl>
  );
};
