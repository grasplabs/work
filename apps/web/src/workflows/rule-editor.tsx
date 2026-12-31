import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { HashIcon, TextIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  choicesOf,
  comparable,
  conditionText,
  firstValue,
  isCustom,
  opsOf,
  pairOf,
  ruleOf,
  takesValue,
} from "./conditions.ts";
import type { Condition, Rule, RuleOp, RuleValue } from "./conditions.ts";
import { corners } from "./corners.stylex.ts";
import {
  AddButton,
  InfoMark,
  RemoveButton,
  useInfoNote,
} from "./field-parts.tsx";
import { useFocusLanding } from "./focus-landing.ts";
import { HighlightedExpression } from "./highlighted-expression.tsx";
import { DataPicker } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import { NumberWord } from "./number-box.tsx";
import {
  ChoiceWord,
  ChooseDataWord,
  PlainWord,
  Sentence,
  TypedWord,
  Word,
  WordPair,
} from "./sentence.tsx";

// A condition as its rules, each a sentence to change where it stands: "Order
// total is more than 500". What it asks about and how are pressed, what it
// asks for is typed; other data that can hold the same is a press away, under
// the mark data has everywhere, where there is any. Where data comes from
// shows only where its name alone could be another's. From two rules on, the
// word that joins them settles whether all must hold or any one. A rule Grasp
// wrote that no sentence here says shows as it is written, a custom rule:
// changed as a formula, or taken out.

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: space["2"],
    minWidth: 0,
  },
  // No rule yet: what comes of none and what adds one, on one line, the
  // keyboard's ring round Add rule clear of the words before it.
  none: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["4"],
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
  // Each rule a row of its own, framed: its words a space-1 in from its
  // edge, its corner theirs plus that room, so the two run round one middle.
  rule: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "start",
    columnGap: space["2"],
    padding: space["1"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: `calc(${corners.field} + ${space["1"]})`,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
  },
  // A custom rule's own words, beside the word that joins them on whatever
  // is left of the line, and on in it over as many as they need.
  source: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: "12ch",
    // Its first line as high as a word in the frame, so both stand level.
    paddingBlock: {
      default: `calc((${size.controlXs} - ${font.textSmLine}) / 2)`,
      [media.pointerCoarse]: `calc((${size.tapTarget} - ${font.textSmLine}) / 2 - ${space["1"]})`,
    },
    fontFamily: font.mono,
    fontSize: { default: font.textXs, [media.pointerCoarse]: font.textSm },
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    fontVariantLigatures: "none",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  // First in its frame, as far in from its edge as any rule's first word.
  starts: { paddingInlineStart: space["2"] },
  // What more there is to know of a custom rule, on a touch screen: under
  // its words, in line with them.
  note: {
    gridColumn: "1 / -1",
    paddingInline: space["2"],
    paddingBlockEnd: space["1"],
  },
  // What is done with a rule, at the end of its first line: as tall as the
  // words in the frame, which on a touch screen is 44px. The cross reaches
  // past its place to stand flush with a field's edge: here it stays a
  // space-1 inside the frame's.
  tools: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    paddingInlineEnd: `calc((${size.controlXs} - ${size.iconSm}) / 2)`,
    minHeight: {
      default: size.controlXs,
      [media.pointerCoarse]: `calc(${size.tapTarget} - 2 * ${space["1"]})`,
    },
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
            <ChooseDataWord disabled={locked} label={label} />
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

/** One rule, as a sentence; and out with it, given `onRemove`. `joined` is the word that joins it to the one before. */
const RuleRow = ({
  rule,
  joined,
  data,
  fresh,
  locked,
  onRule,
  onEditFormula,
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
  /** Shows the condition as its formula, to change a custom rule there. */
  onEditFormula?: () => void;
  onRemove?: () => void;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  const words = useOpWords();
  const { source } = rule;
  const asks = rule.pair ?? rule.read;
  const other = rule.pair?.other;
  const value = rule.read?.value;
  const custom = isCustom(rule);
  const editsFormula = custom && onEditFormula !== undefined;
  const said =
    editsFormula && !locked
      ? t`Written as a formula. Edit it directly or ask Grasp in the chat.`
      : t`Written as a formula, as it says more than a simple rule can.`;
  const { note, shown } = useInfoNote(said);
  const starts = joined === null;
  let says: ReactNode;
  if (custom) {
    says = (
      <code {...stylex.props(styles.source, starts && styles.starts)}>
        <HighlightedExpression source={source} />
      </code>
    );
  } else if (asks === undefined) {
    says = <PlainWord starts={starts}>{t`Never`}</PlainWord>;
  } else {
    const { item, op } = asks;
    const { label: about } = item;
    const name = namedIn(item, data);
    says = (
      <>
        {data.length === 1 ? (
          <PlainWord starts={starts}>{name}</PlainWord>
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
                aria-label={t`Rule about: ${about}`}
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
    <li {...stylex.props(styles.rule)}>
      <Sentence inWell>
        {joined}
        {says}
      </Sentence>
      {custom || onRemove !== undefined ? (
        <span {...stylex.props(styles.tools)}>
          {custom ? (
            <InfoMark about={note} label={t`More about this rule`}>
              {said}
            </InfoMark>
          ) : null}
          {editsFormula ? (
            <Button
              aria-label={t`Edit custom rule: ${source}`}
              disabled={locked}
              onClick={onEditFormula}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t`Edit`}
            </Button>
          ) : null}
          {onRemove === undefined ? null : (
            <RemoveButton
              label={t`Remove this rule`}
              locked={locked}
              onRemove={onRemove}
            />
          )}
        </span>
      ) : null}
      {custom && shown !== null ? (
        <div {...stylex.props(styles.note)}>{shown}</div>
      ) : null}
    </li>
  );
};

/**
 * A condition's rules to change, add and take out; `always` says what comes
 * of none (nothing for ""). Written as the expression a run evaluates
 * (`conditionText`), empty for none; one that `keepsOne` has no way to take
 * out its last.
 */
export const RuleEditor = ({
  condition,
  data: given,
  always,
  keepsOne = false,
  locked,
  onEditFormula,
  onText,
  onCommit,
  onLeave,
}: {
  condition: Condition<ShownData>;
  data: readonly ShownData[];
  always: string;
  keepsOne?: boolean;
  locked: boolean;
  /** Shows the condition as its formula, to change a custom rule there. */
  onEditFormula?: () => void;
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
      <PlainWord quiet starts>
        {word}
      </PlainWord>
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
      {rules.length === 0 && always !== "" ? (
        <Text color="muted" size="sm">
          {always}
        </Text>
      ) : null}
      {rules.length === 0 ? null : (
        <ul {...stylex.props(styles.list)}>
          {rules.map((rule, index) => (
            <RuleRow
              data={data}
              fresh={index === added}
              joined={joinedBy(index)}
              key={index}
              locked={locked}
              onEditFormula={onEditFormula}
              onLeave={onLeave}
              onRemove={
                keepsOne && rules.length === 1
                  ? undefined
                  : () => {
                      setRemoved((removed ?? 0) + 1);
                      write({ join, rules: rules.toSpliced(index, 1) }, true);
                    }
              }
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
