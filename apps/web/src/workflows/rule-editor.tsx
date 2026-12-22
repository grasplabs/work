import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { HashIcon, Icon, TagIcon, TextIcon } from "@grasp-os/ui/lib/icons";
import { font, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { useFocusLanding } from "../focus-landing.ts";
import {
  choicesOf,
  comparable,
  conditionText,
  firstValue,
  opsOf,
  pairOf,
  ruleOf,
  takesValue,
} from "./conditions.ts";
import type { Condition, Rule, RuleOp, RuleValue } from "./conditions.ts";
import { AddButton, RemoveButton } from "./field-parts.tsx";
import { DataPicker } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import { NumberWord } from "./number-box.tsx";
import { reach } from "./reach.styles.ts";
import {
  ChoiceWord,
  PlainWord,
  Sentence,
  TypedWord,
  Word,
  WordPair,
} from "./sentence.tsx";

// A condition as its rules, each a sentence to change where it stands: "Order
// total is more than 500". What it asks about and how are pressed, what it
// asks for is typed; other data that can hold the same is a press away, under
// the mark data has everywhere, where there is any. Where data comes from shows only where its name alone
// could be another's. From two rules on, the word that joins them settles
// whether all must hold or any one. A rule Grasp wrote that no sentence here
// says stays as it is, its formula shown, and can only be taken out.

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: space["2"],
    minWidth: 0,
  },
  // No rule yet: what comes of none and what adds one, on one line.
  none: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["3"],
    rowGap: space["1"],
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  rule: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "start",
    columnGap: space["2"],
  },
  // In the middle of the rule's first line.
  remove: {
    minHeight: {
      default: size.controlXs,
      [media.pointerCoarse]: size.tapTarget,
    },
  },
  formula: {
    minWidth: 0,
    fontFamily: font.mono,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    overflowWrap: "anywhere",
  },
});

/** How each op reads between what it asks about and what with. */
const useOpWords = (): Record<RuleOp, string> => {
  const { t } = useLingui();
  return {
    yes: t({ message: "is yes", context: "a rule about a yes or no" }),
    no: t({ message: "is no", context: "a rule about a yes or no" }),
    is: t({ message: "is", context: "a rule: something is a value" }),
    isNot: t({ message: "is not", context: "a rule: something isn't a value" }),
    contains: t({ message: "contains", context: "a rule about text" }),
    notContains: t({
      message: "doesn't contain",
      context: "a rule about text",
    }),
    over: t({ message: "is more than", context: "a rule about a number" }),
    atLeast: t({ message: "is at least", context: "a rule about a number" }),
    under: t({ message: "is less than", context: "a rule about a number" }),
    atMost: t({ message: "is at most", context: "a rule about a number" }),
    filled: t({ message: "is filled in", context: "a rule about a value" }),
    empty: t({ message: "is empty", context: "a rule about a value" }),
    approved: t({ message: "is approved", context: "a rule about an answer" }),
    declined: t({ message: "is declined", context: "a rule about an answer" }),
    unanswered: t({
      message: "didn't come in time",
      context: "a rule about an answer or a reply",
    }),
    answered: t({
      message: "came in time",
      context: "a rule about a reply",
    }),
  };
};

/** `item` as a sentence names it: with where it comes from only where another of `data` is called the same. */
export const namedIn = (item: ShownData, data: readonly ShownData[]): string =>
  data.some(
    (each) => each.expression !== item.expression && each.label === item.label
  )
    ? `${item.label} · ${item.from}`
    : item.label;

/** A value a rule compares with: a number or words to type, or one of a few. */
const Compared = ({
  item,
  label,
  value,
  focused,
  after,
  locked,
  onValue,
  onLeave,
}: {
  item: ShownData;
  label: string;
  value: RuleValue;
  /** The way to other data in its place, if there is any. */
  after: ReactNode;
  focused: boolean;
  locked: boolean;
  onValue: (value: RuleValue, now: boolean) => void;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  const choices = choicesOf(item);
  if (item.kind === "number") {
    return (
      <NumberWord
        after={after}
        focused={focused}
        label={label}
        locked={locked}
        onValue={onValue}
        value={value}
      />
    );
  }
  if (choices.length > 0) {
    const held = String(value);
    return (
      <WordPair after={after}>
        <ChoiceWord
          choices={(choices.includes(held) ? choices : [held, ...choices]).map(
            (each) => ({ value: each, label: each })
          )}
          label={label}
          locked={locked}
          onChoice={(next) => {
            onValue(next, true);
          }}
          strong
          value={held}
        />
      </WordPair>
    );
  }
  return (
    <WordPair after={after}>
      <TypedWord
        aria-label={label}
        focused={focused}
        onBlur={onLeave}
        onChange={(event) => {
          onValue(event.target.value, false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onLeave();
          }
        }}
        placeholder={t`Type a value`}
        readOnly={locked}
        value={String(value)}
      />
    </WordPair>
  );
};

/** What a rule compares with: a value, or `other` data picked in its place. */
const Against = ({
  item,
  op,
  value,
  other,
  data,
  fresh,
  locked,
  onRule,
  onLeave,
}: {
  item: ShownData;
  op: RuleOp;
  value: RuleValue | undefined;
  other: ShownData | undefined;
  data: readonly ShownData[];
  /** Its rule was just added. */
  fresh: boolean;
  locked: boolean;
  onRule: (rule: Rule<ShownData>, now: boolean) => void;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  // A new rule's value, or one just asked for in place of data, is there to
  // be typed: until other data is picked, or the rule is about something
  // else (its key).
  const [asked, setAsked] = useState(fresh);
  const { label: about, kind = "string" } = item;
  const label = t`Compare ${about} with`;
  const choose = t`Choose data`;
  const others = data.filter((each) => comparable(item, op, each));
  const picker =
    others.length === 0 || (locked && other === undefined) ? null : (
      <DataPicker
        align={other === undefined ? "end" : "start"}
        data={others}
        literals={
          other === undefined
            ? []
            : [
                {
                  key: kind,
                  label: t`Type a value`,
                  icon: kind === "number" ? HashIcon : TextIcon,
                },
              ]
        }
        locked={locked}
        onLiteral={() => {
          setAsked(true);
          onRule(ruleOf(item, op), true);
        }}
        onPick={(picked) => {
          setAsked(false);
          onRule(pairOf(item, op, picked), true);
        }}
        trigger={
          other === undefined ? (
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
              aria-label={`${label}: ${other.label}`}
              disabled={locked}
              strong
            >
              {namedIn(other, data)}
            </Word>
          )
        }
      />
    );
  return value === undefined ? (
    picker
  ) : (
    <Compared
      after={picker}
      focused={asked}
      item={item}
      label={label}
      locked={locked}
      onLeave={onLeave}
      onValue={(next, now) => {
        onRule(ruleOf(item, op, next), now);
      }}
      value={value}
    />
  );
};

/** One rule, as a sentence; and out with it. `joined` is the word that joins it to the one before. */
const RuleRow = ({
  rule,
  joined,
  data,
  fresh,
  locked,
  onRule,
  onRemove,
  onLeave,
}: {
  rule: Rule<ShownData>;
  joined: ReactNode;
  data: readonly ShownData[];
  /** It was just added. */
  fresh: boolean;
  locked: boolean;
  onRule: (rule: Rule<ShownData>, now: boolean) => void;
  onRemove: () => void;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  const words = useOpWords();
  const asks = rule.pair ?? rule.read;
  const other = rule.pair?.other;
  const value = rule.read?.value;
  let says: ReactNode;
  if (asks === undefined) {
    says =
      rule.source === "false" ? (
        <PlainWord>{t`Never`}</PlainWord>
      ) : (
        <span {...stylex.props(styles.stack)}>
          <span {...stylex.props(styles.formula)}>{rule.source}</span>
          <Text as="span" color="muted" size="sm">
            {t`A formula. Grasp can change it for you in the chat.`}
          </Text>
        </span>
      );
  } else {
    const { item, op } = asks;
    const { label: about } = item;
    const name = namedIn(item, data);
    says = (
      <>
        {data.length === 1 ? (
          <PlainWord>{name}</PlainWord>
        ) : (
          <DataPicker
            align="start"
            data={data}
            locked={locked}
            onPick={(picked) => {
              const [first = "filled"] = opsOf(picked);
              if (picked.expression !== item.expression) {
                onRule(ruleOf(picked, first), true);
              }
            }}
            trigger={
              <Word
                aria-label={`${t`Rule about`}: ${about}`}
                disabled={locked}
                strong
              >
                {name}
              </Word>
            }
          />
        )}
        <ChoiceWord
          choices={opsOf(item).map((each) => ({
            value: each,
            label: words[each],
          }))}
          label={t`How ${about} is compared`}
          locked={locked}
          onChoice={(next) => {
            onRule(
              other !== undefined && comparable(item, next, other)
                ? pairOf(item, next, other)
                : ruleOf(
                    item,
                    next,
                    takesValue(next)
                      ? (value ?? firstValue(item, next))
                      : undefined
                  ),
              true
            );
          }}
          value={op}
        />
        {takesValue(op) ? (
          <Against
            data={data}
            fresh={fresh}
            item={item}
            key={item.expression}
            locked={locked}
            onLeave={onLeave}
            onRule={onRule}
            op={op}
            other={other}
            value={value}
          />
        ) : null}
      </>
    );
  }
  return (
    <li {...stylex.props(styles.rule, stylex.defaultMarker())}>
      <Sentence>
        {joined}
        {says}
      </Sentence>
      <span {...stylex.props(reach.tool, styles.remove)}>
        <RemoveButton
          label={t`Remove this rule`}
          locked={locked}
          onRemove={onRemove}
        />
      </span>
    </li>
  );
};

/**
 * A condition's rules to change, add and take out; `always` says what comes
 * of none. Written as the expression a run evaluates (`conditionText`),
 * empty for none.
 */
export const RuleEditor = ({
  condition,
  data: given,
  always,
  locked,
  onText,
  onCommit,
  onLeave,
}: {
  condition: Condition<ShownData>;
  data: readonly ShownData[];
  always: string;
  locked: boolean;
  onText: (text: string) => void;
  onCommit: (text: string) => void;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  const data = given.filter(({ only }) => only !== "value");
  const { join, rules } = condition;
  // The rule just added, by its place, until anything else changes.
  const [added, setAdded] = useState<number>();
  // With one taken out, focus stays among them: on what adds one.
  const [removed, setRemoved] = useState<number>();
  const adds = useRef<HTMLButtonElement>(null);
  useFocusLanding(removed, () => adds.current);
  const write = (next: Condition<ShownData>, now: boolean) => {
    setAdded(undefined);
    (now ? onCommit : onText)(conditionText(next));
  };
  /** What joins rule `index` to the one before: the first such word settles them all. */
  const joinedBy = (index: number): ReactNode => {
    if (index === 0) {
      return null;
    }
    const word =
      join === "any"
        ? t({ message: "or", context: "between two rules" })
        : t({ message: "and", context: "between two rules" });
    return index > 1 ? (
      <PlainWord quiet>{word}</PlainWord>
    ) : (
      <ChoiceWord
        choices={[
          { value: "all", label: t`All of these are true` },
          { value: "any", label: t`Any of these is true` },
        ]}
        label={t`How the rules count`}
        locked={locked}
        onChoice={(next: Condition["join"]) => {
          write({ join: next, rules }, true);
        }}
        shown={word}
        value={join}
      />
    );
  };
  return (
    <div {...stylex.props(styles.stack, rules.length === 0 && styles.none)}>
      {rules.length === 0 ? (
        <Text color="muted" size="sm">
          {always}
        </Text>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {rules.map((rule, index) => (
            <RuleRow
              data={data}
              fresh={index === added}
              joined={joinedBy(index)}
              key={index}
              locked={locked}
              onLeave={onLeave}
              onRemove={() => {
                setRemoved((removed ?? 0) + 1);
                write({ join, rules: rules.toSpliced(index, 1) }, true);
              }}
              onRule={(next, now) => {
                write({ join, rules: rules.with(index, next) }, now);
              }}
              rule={rule}
            />
          ))}
        </ul>
      )}
      {data.length === 0 ? (
        <Text color="muted" size="sm">
          {t`There is nothing to ask about yet. Add information to the trigger, or a step before this one.`}
        </Text>
      ) : (
        <DataPicker
          align="start"
          data={data}
          locked={locked}
          onPick={(item) => {
            const [first = "filled"] = opsOf(item);
            write({ join, rules: [...rules, ruleOf(item, first)] }, true);
            setAdded(rules.length);
          }}
          trigger={
            <AddButton disabled={locked} inline={rules.length === 0} ref={adds}>
              {t`Add rule`}
            </AddButton>
          }
        />
      )}
    </div>
  );
};
