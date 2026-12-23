import { isRecord } from "@grasp-os/shared/json";
import { Text } from "@grasp-os/ui/components/text";
import { XIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatList } from "../format.ts";
import { humanized } from "./canvas/step-words.ts";
import { givenFields, isOptional, unchosenIn } from "./early-ends.ts";
import { AddButton } from "./field-parts.tsx";
import type { ShownData } from "./insert-data.tsx";
import { ValueEditor, isDetails } from "./value-editor.tsx";
import type { OnValue } from "./value-editor.tsx";

// What a step that finishes the run early gives back: the details the
// workflow's End names, each filled in here as End's own are, their names
// and number End's to change.

const styles = stylex.create({
  fields: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
  },
});

/** `details` with `value` as `name`, or without it for none. */
const withGiven = (
  details: Readonly<Record<string, unknown>>,
  name: string,
  value: unknown
): Record<string, unknown> => {
  const next = { ...details, [name]: value };
  if (value === undefined) {
    Reflect.deleteProperty(next, name);
  }
  return next;
};

/** One value given back. Text left blank gives nothing, and nothing is given back only as someone says so. */
const GivenValue = ({
  value,
  type,
  label,
  data,
  locked,
  onGive,
  onLeave,
}: {
  value: unknown;
  /** What the workflow says it is. */
  type: unknown;
  label: string;
  data: readonly ShownData[];
  locked: boolean;
  /** Writes it; undefined leaves it out. */
  onGive: OnValue;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  // Text just asked for has its field, though it holds nothing yet.
  const [isAsked, setIsAsked] = useState(false);
  const declared = isRecord(type) ? type : {};
  const isText = declared.kind === "string" || isAsked;
  const nothing = declared.nullable === true ? null : undefined;
  return (
    <div {...stylex.props(styles.field)}>
      <ValueEditor
        data={data}
        label={label}
        locked={locked}
        onLeave={onLeave}
        onValue={(next, now) => {
          setIsAsked(next === "" || isAsked);
          onGive(next === "" ? undefined : next, now);
        }}
        value={value === undefined && isText ? "" : value}
      />
      {(nothing === null || isOptional(type)) && value !== nothing ? (
        <AddButton
          aria-label={t`Leave ${label} empty`}
          disabled={locked}
          icon={XIcon}
          onClick={() => {
            setIsAsked(false);
            onGive(nothing, true);
          }}
        >
          {t`Leave empty`}
        </AddButton>
      ) : null}
    </div>
  );
};

export const EarlyEndField = ({
  result,
  returns,
  isEndApart,
  label,
  data,
  locked,
  onValue,
  onLeave,
}: {
  result: unknown;
  /** What the workflow says it gives back; none where that is nothing. */
  returns: unknown;
  /** Whether no run comes to End, which is then called What it gives back (`endsBefore`). */
  isEndApart: boolean;
  /** What it is called, where it shows as one value. */
  label: string;
  data: readonly ShownData[];
  locked: boolean;
  onValue: OnValue;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  if (returns === undefined) {
    return (
      <Text size="sm">
        {isEndApart
          ? t`The run finishes here and gives nothing back. To give something back, set it in “What it gives back” first.`
          : t`The run finishes here and gives nothing back. To give something back, set it in End first.`}
      </Text>
    );
  }
  const shared = { data, locked, onLeave };
  const fields = givenFields(returns);
  const missing = unchosenIn(result, returns);
  const names = formatList(
    missing.map((name) => (name === "" ? label : humanized(name)))
  );
  const needed =
    missing.length === 0 ? null : (
      <Text color="muted" size="sm">
        {t`Still needed before it can run: ${names}.`}
      </Text>
    );
  const details = isDetails(result) ? result : {};
  // One value, or one Grasp wrote that these details wouldn't show whole.
  if (
    fields === undefined ||
    (result !== undefined && !isDetails(result)) ||
    Object.keys(details).some((name) => !Object.hasOwn(fields, name))
  ) {
    return (
      <>
        <GivenValue
          {...shared}
          label={label}
          onGive={onValue}
          type={returns}
          value={result}
        />
        {needed}
      </>
    );
  }
  return (
    <div {...stylex.props(styles.fields)}>
      {Object.entries(fields).map(([name, type]) => (
        <GivenValue
          {...shared}
          key={name}
          label={humanized(name)}
          onGive={(next, now) => {
            onValue(withGiven(details, name, next), now);
          }}
          type={type}
          value={details[name]}
        />
      ))}
      {needed}
    </div>
  );
};
