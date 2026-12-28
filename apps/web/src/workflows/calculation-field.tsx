import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { HashIcon, Icon, TagIcon } from "@grasp-os/ui/lib/icons";
import { media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { ErrorText } from "../errors/error-text.tsx";
import { sums } from "./calculations.ts";
import type { Amount, Calculation, Digits, Sum } from "./calculations.ts";
import { AddButton, RemoveButton } from "./field-parts.tsx";
import { DataPicker } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import { NumberWord } from "./number-box.tsx";
import { reach } from "./reach.styles.ts";
import { namedIn } from "./rule-editor.tsx";
import { ChoiceWord, Sentence, Word } from "./sentence.tsx";

// A calculation as lines to change where they stand, done from the top down:
// "Amount", "plus Shipping", "times 1.21", "Rounded to 2 decimals". Each
// amount is a number to type, or data a press away under the mark data has
// everywhere, as in a rule (rule-editor.tsx).

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  line: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "start",
    columnGap: space["2"],
  },
  remove: {
    minHeight: {
      default: size.controlXs,
      [media.pointerCoarse]: size.tapTarget,
    },
  },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
});

/** An amount: a number to type, or data picked in its place. */
const AmountWord = ({
  amount,
  label,
  data,
  locked,
  onAmount,
}: {
  amount: Amount<ShownData>;
  label: string;
  data: readonly ShownData[];
  locked: boolean;
  onAmount: (amount: Amount<ShownData>, now: boolean) => void;
}) => {
  const { t } = useLingui();
  // A number just asked for in place of data is there to be typed.
  const [asked, setAsked] = useState(false);
  const item = "item" in amount ? amount.item : undefined;
  const choose = t`Choose data`;
  const picker =
    data.length === 0 || (locked && item === undefined) ? null : (
      <DataPicker
        align={item === undefined ? "end" : "start"}
        data={data}
        literals={
          item === undefined
            ? []
            : [{ key: "number", label: t`Type a number`, icon: HashIcon }]
        }
        locked={locked}
        onLiteral={() => {
          setAsked(true);
          onAmount({ number: 0 }, true);
        }}
        onPick={(picked) => {
          setAsked(false);
          onAmount({ item: picked }, true);
        }}
        trigger={
          item === undefined ? (
            <Button
              aria-label={`${label}: ${choose}`}
              size="icon-xs"
              tooltip={choose}
              type="button"
              variant="ghost"
            >
              <Icon icon={TagIcon} />
            </Button>
          ) : (
            <Word
              aria-label={`${label}: ${item.label}`}
              disabled={locked}
              strong
            >
              {namedIn(item, data)}
            </Word>
          )
        }
      />
    );
  return "number" in amount ? (
    <NumberWord
      after={picker}
      focused={asked}
      label={label}
      locked={locked}
      onValue={(number, now) => {
        onAmount({ number }, now);
      }}
      value={amount.number}
    />
  ) : (
    picker
  );
};

/** `amount` for `sum`: what changes nothing under one sum is what changes nothing under another. */
const amountFor = (sum: Sum, amount: Amount<ShownData>): Amount<ShownData> => {
  const scales = sum === "times" || sum === "over";
  return "number" in amount && amount.number === (scales ? 0 : 1)
    ? { number: scales ? 1 : 0 }
    : amount;
};

export const CalculationField = ({
  calculation,
  label,
  data: given,
  locked,
  onCalculation,
}: {
  calculation: Calculation<ShownData>;
  /** What it works out, as people read it. */
  label: string;
  data: readonly ShownData[];
  locked: boolean;
  /** Writes it: kept while a number is typed, or saved at once (`now`). */
  onCalculation: (calculation: Calculation<ShownData>, now: boolean) => void;
}) => {
  const { t } = useLingui();
  const data = given.filter(
    ({ kind, only }) => kind === "number" && only !== "rule"
  );
  const { first, steps, digits } = calculation;
  const words: Record<Sum, string> = {
    plus: t({ message: "plus", context: "in a calculation" }),
    minus: t({ message: "minus", context: "in a calculation" }),
    times: t({ message: "times", context: "in a calculation" }),
    over: t({ message: "divided by", context: "in a calculation" }),
  };
  const amounts = [first, ...steps.map(({ amount }) => amount)];
  const maybe = amounts.some((each) => "item" in each && each.item.maybe);
  const byNothing = steps.some(
    ({ sum, amount }) =>
      sum === "over" && "number" in amount && amount.number === 0
  );
  return (
    <div {...stylex.props(styles.stack)}>
      <ul aria-label={label} {...stylex.props(styles.list)}>
        <li>
          <Sentence>
            <AmountWord
              amount={first}
              data={data}
              label={t`Starts with`}
              locked={locked}
              onAmount={(next, now) => {
                onCalculation({ ...calculation, first: next }, now);
              }}
            />
          </Sentence>
        </li>
        {steps.map(({ sum, amount }, index) => {
          const number = index + 2;
          const put = (
            next: { sum: Sum; amount: Amount<ShownData> },
            now: boolean
          ) => {
            onCalculation(
              { ...calculation, steps: steps.with(index, next) },
              now
            );
          };
          return (
            <li
              key={index}
              {...stylex.props(styles.line, stylex.defaultMarker())}
            >
              <Sentence>
                <ChoiceWord
                  choices={sums.map((each) => ({
                    value: each,
                    label: words[each],
                  }))}
                  label={t`What is done with amount ${number}`}
                  locked={locked}
                  onChoice={(next) => {
                    put({ sum: next, amount: amountFor(next, amount) }, true);
                  }}
                  value={sum}
                />
                <AmountWord
                  amount={amount}
                  data={data}
                  label={t`Amount ${number}`}
                  locked={locked}
                  onAmount={(next, now) => {
                    put({ sum, amount: next }, now);
                  }}
                />
              </Sentence>
              {/* With nothing done to an amount there is no calculation. */}
              {steps.length === 1 ? null : (
                <span {...stylex.props(reach.tool, styles.remove)}>
                  <RemoveButton
                    label={t`Remove amount ${number}`}
                    locked={locked}
                    onRemove={() => {
                      onCalculation(
                        { ...calculation, steps: steps.toSpliced(index, 1) },
                        true
                      );
                    }}
                  />
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <div {...stylex.props(styles.foot)}>
        <AddButton
          disabled={locked}
          onClick={() => {
            onCalculation(
              {
                ...calculation,
                steps: [...steps, { sum: "plus", amount: { number: 0 } }],
              },
              true
            );
          }}
        >
          {t`Add an amount`}
        </AddButton>
        <Sentence>
          <ChoiceWord
            choices={[
              { value: "none", label: t`Not rounded` },
              { value: "0", label: t`Rounded to a whole number` },
              { value: "2", label: t`Rounded to 2 decimals` },
            ]}
            label={t`Rounding`}
            locked={locked}
            onChoice={(next) => {
              const places: Record<string, Digits> = { "0": 0, "2": 2 };
              onCalculation({ ...calculation, digits: places[next] }, true);
            }}
            value={digits === undefined ? "none" : String(digits)}
          />
        </Sentence>
      </div>
      <ErrorText>
        {byNothing
          ? t`Nothing can be divided by 0. Change that amount.`
          : undefined}
      </ErrorText>
      {maybe ? (
        <Text color="muted" size="sm">
          {t`An amount that's missing counts as 0.`}
        </Text>
      ) : null}
    </div>
  );
};
