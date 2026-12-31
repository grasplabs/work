import { isRecord } from "@grasp-os/shared/json";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ComponentType, ReactNode } from "react";

import { CutLine } from "../drafts/cut-line.tsx";
import { formatList } from "../format.ts";
import { humanized } from "../humanized.ts";
import type { PeopleAndTeams } from "../people/people-teams-picker.tsx";
import { kindIconOf, Mark, toneOf } from "./canvas/step-mark.tsx";
import { stepName } from "./canvas/step-words.ts";
import { isSubjectKey, useSubjectNames, useUnnamed } from "./people-names.ts";
import { ResultValue } from "./run-result.tsx";
import { SampleFields } from "./sample-fields.tsx";
import { moneyText, sampleOf } from "./sample-values.ts";
import type { SampleDraft, SampleFault } from "./sample-values.ts";
import { isCertain } from "./test-paths.ts";
import { approvalAnswers, asks, eventAnswers } from "./test-samples.ts";
import type {
  ApprovalAnswer,
  EventAnswer,
  TestDrafts,
  TestPart,
  TypedParts,
} from "./test-samples.ts";
import { numberText } from "./typed-number.ts";

// The sample answers of a draft's test (test-draft.tsx), for each step that
// would reach outside. Before a test they are one line, which says only
// what every test uses, and opens to a row for each, opened in turn to
// change it; after one, those the test used say what was simulated, each a
// press away from being changed.

const styles = stylex.create({
  list: { margin: 0, padding: 0, listStyle: "none" },
  box: {
    minWidth: 0,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  // The line that opens the answers, as a step's panel has its rows: what
  // it says at the start, whole, and what they hold at its end.
  summed: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    minWidth: 0,
  },
  // Whole, on more lines where a narrow window has no room for it on one.
  whole: { flexShrink: 0, maxWidth: `calc(100% - ${space["3"]})` },
  opened: { display: "grid", rowGap: space["2"], minWidth: 0 },
  // Room round a row, within the list's edge.
  row: {
    minWidth: 0,
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  // What holds a line that is cut to its room.
  cut: { minWidth: 0 },
  names: { display: "grid", flexGrow: 1, flexBasis: 0, minWidth: 0 },
  fields: { display: "grid", rowGap: space["3"], paddingBlock: space["2"] },
});

/** The plain values in `value`, for a line that says what a part holds. */
const wordsIn = (
  value: unknown,
  words: {
    yesNo: (value: boolean) => string;
    number: (value: number) => string;
    whom: (key: string) => string;
  }
): string[] => {
  if (typeof value === "boolean") {
    return [words.yesNo(value)];
  }
  if (typeof value === "string" && isSubjectKey(value)) {
    return [words.whom(value)];
  }
  if (typeof value === "number") {
    return [words.number(value)];
  }
  if (typeof value === "string") {
    return value.trim() === "" ? [] : [value];
  }
  const money = moneyText(value);
  if (money !== undefined) {
    return [money];
  }
  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap((each: unknown) => wordsIn(each, words))
    : [];
};

/** The names of the fields of `part` that take any words: these seldom say which way a run goes. */
const wordyFields = ({ shape }: TestPart): ReadonlySet<string> =>
  new Set(
    shape.kind === "group"
      ? shape.fields.flatMap((field) =>
          field.shape.kind === "text" ? [field.name] : []
        )
      : []
  );

/** Whether an event comes, in words: a reply to the run's own mail, or another. */
const useEventWords = () => {
  const { t } = useLingui();
  return ({ kind }: TestPart): Record<EventAnswer, string> =>
    kind === "reply"
      ? {
          received: t({
            message: "Reply received",
            context: "a sample answer in a test",
          }),
          none: t({
            message: "No reply",
            context: "a sample answer in a test",
          }),
        }
      : {
          received: t({
            message: "Event received",
            context: "a sample answer in a test",
          }),
          none: t({
            message: "No event in time",
            context: "a sample answer in a test",
          }),
        };
};

/** What an approval came to, in words. */
export const useApprovalWords = (): Record<ApprovalAnswer, string> => {
  const { t } = useLingui();
  return {
    approved: t({ message: "Approved", context: "a sample answer in a test" }),
    declined: t({ message: "Declined", context: "a sample answer in a test" }),
    unanswered: t({
      message: "No answer in time",
      context: "a sample answer in a test",
    }),
  };
};

/** What a part holds in one line, each value by its field's name; none where it holds no details. */
const useGlance = (people: PeopleAndTeams | null) => {
  const { t, i18n } = useLingui();
  const nameOf = useSubjectNames(people);
  const unnamed = useUnnamed();
  const eventWords = useEventWords();
  const answers = useApprovalWords();
  const words = (held: unknown): string =>
    formatList(
      wordsIn(held, {
        yesNo: (yes) => (yes ? t`Yes` : t`No`),
        number: (number) => numberText(number, i18n.locale),
        whom: (key) => nameOf(key) ?? unnamed(key),
      })
    );
  return (part: TestPart, draft: SampleDraft): string | undefined => {
    const read = sampleOf(part.shape, draft);
    if (!read.ok) {
      return t`Needs a look`;
    }
    const { value } = read;
    if (
      isRecord(value) &&
      (part.kind === "approval" ||
        part.kind === "event" ||
        part.kind === "reply")
    ) {
      const answer = {
        ...answers,
        ...eventWords(part),
      }[String(value.answer)];
      // What came with it: a comment, or the reply itself.
      const said =
        value.answer === "unanswered" || value.answer === "none"
          ? undefined
          : (value.comment ?? value.message);
      return [answer, said]
        .filter(
          (each): each is string => typeof each === "string" && each !== ""
        )
        .join(" · ");
    }
    let line = words(value);
    if (isRecord(value) && moneyText(value) === undefined) {
      // What decides a path comes first: a long text would push it out of sight.
      const wordy = wordyFields(part);
      const fields = Object.entries(value).toSorted(
        ([one], [other]) => Number(wordy.has(one)) - Number(wordy.has(other))
      );
      line = fields
        .flatMap(([name, held]) => {
          const said = words(held);
          return said === "" ? [] : [`${humanized(name)}: ${said}`];
        })
        .join(" · ");
    }
    return line === "" ? undefined : line;
  };
};

/** What a part is called: its step's name, or what else a test is given. */
const usePartName = () => {
  const { t } = useLingui();
  return ({ step, kind }: TestPart): string => {
    if (step !== undefined) {
      return stepName(step);
    }
    return kind === "start"
      ? t`What it starts with`
      : t({ message: "Settings", context: "a workflow's settings" });
  };
};

/** A name, and a line about it. */
const Named = ({ name, line }: { name: string; line?: string | undefined }) => (
  <span {...stylex.props(styles.names)}>
    <Text
      as="span"
      color="default"
      size="sm"
      style={styles.cut}
      weight="medium"
    >
      <CutLine>{name}</CutLine>
    </Text>
    {line === undefined ? null : (
      <Text as="span" color="muted" size="xs" style={styles.cut}>
        <CutLine>{line}</CutLine>
      </Text>
    )}
  </span>
);

/** A part's name with its step's mark, never its app's as nothing reaches that, and a line about it. */
const PartHead = ({
  part,
  line,
}: {
  part: TestPart;
  line?: string | undefined;
}) => {
  const { step } = part;
  const nameOf = usePartName();
  return (
    <span {...stylex.props(styles.head)}>
      {step === undefined ? null : (
        <Mark icon={kindIconOf(step)} tone={toneOf(step)} />
      )}
      <Named line={line} name={nameOf(part)} />
    </span>
  );
};

/** One of a few ways a step's sample goes, picked at a press. */
const Pick = <Value extends string>({
  part,
  values,
  words,
  value,
  onPick,
}: {
  part: TestPart;
  values: readonly Value[];
  words: Readonly<Record<Value, string>>;
  value: SampleDraft | undefined;
  onPick: (value: Value) => void;
}) => {
  const { t } = useLingui();
  const nameOf = usePartName();
  const name = nameOf(part);
  return (
    <ToggleGroup
      aria-label={t`Answer to ${name}`}
      fullWidth
      onValueChange={([picked]) => {
        // One of them always stays pressed.
        const next = values.find((each) => each === picked);
        if (next !== undefined) {
          onPick(next);
        }
      }}
      value={typeof value === "string" ? [value] : []}
    >
      {values.map((each) => (
        <ToggleGroupItem key={each} value={each}>
          {words[each]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};

/** A line of text a sample holds. */
const Words = ({
  label,
  value,
  onChange,
}: {
  label: string;
  value: SampleDraft | undefined;
  onChange: (value: string) => void;
}) => (
  <Field>
    <FieldLabel>{label}</FieldLabel>
    <Input
      onValueChange={onChange}
      value={typeof value === "string" ? value : ""}
    />
  </Field>
);

interface AnswerProps {
  part: TestPart;
  draft: SampleDraft;
  fault: SampleFault | undefined;
  onChange: (draft: SampleDraft) => void;
}

/** What is typed in the fields of an answer, and what changes some of them. */
const typedIn = ({ draft, onChange }: AnswerProps) => {
  const fields =
    typeof draft === "object" && draft.kind === "group" ? draft.fields : {};
  return {
    fields,
    change: (some: Readonly<Record<string, SampleDraft>>): void => {
      onChange({ kind: "group", fields: { ...fields, ...some } });
    },
  };
};

/** How a person's answer goes at an approval, and what they say with it. */
const Approval = (props: AnswerProps) => {
  const { t } = useLingui();
  const { fields, change } = typedIn(props);
  const { answer, comment } = fields;
  return (
    <>
      <Pick
        onPick={(next) => {
          change({ answer: next });
        }}
        part={props.part}
        value={answer}
        values={approvalAnswers}
        words={{
          approved: t({
            message: "Approve",
            context: "a sample answer in a test",
          }),
          declined: t({
            message: "Decline",
            context: "a sample answer in a test",
          }),
          unanswered: t({
            message: "No answer in time",
            context: "a sample answer in a test",
          }),
        }}
      />
      {typeof comment === "string" && answer !== "unanswered" ? (
        <Words
          label={t`Comment (optional)`}
          onChange={(typed) => {
            change({ comment: typed });
          }}
          value={comment}
        />
      ) : null}
    </>
  );
};

/** Details of an event nobody described yet. */
const noDetails: SampleDraft = {
  kind: "any",
  as: "group",
  draft: { kind: "list", rows: [] },
};

/** Whether the event a step waits for comes, and what it holds. */
const EventAnswerFields = (props: AnswerProps) => {
  const { t } = useLingui();
  const words = useEventWords();
  const { part, draft, fault, onChange } = props;
  const { shape } = part;
  const { fields, change } = typedIn(props);
  return (
    <>
      <Pick
        onPick={(answer) => {
          // What an event holds goes with it: hidden, it could still stop a test.
          const { details: _gone, ...kept } = fields;
          onChange({
            kind: "group",
            fields: {
              ...kept,
              answer,
              ...(part.kind === "event" && answer === "received"
                ? { details: noDetails }
                : {}),
            },
          });
        }}
        part={part}
        value={fields.answer}
        values={eventAnswers}
        words={words(part)}
      />
      {fields.answer === "received" && part.kind === "reply" ? (
        <>
          <Words
            label={t({ message: "From", context: "who sent a sample reply" })}
            onChange={(from) => {
              change({ from });
            }}
            value={fields.from}
          />
          <Words
            label={t({ message: "Subject", context: "of a sample reply" })}
            onChange={(subject) => {
              change({ subject });
            }}
            value={fields.subject}
          />
          <Words
            label={t({ message: "Message", context: "of a sample reply" })}
            onChange={(message) => {
              change({ message });
            }}
            value={fields.message}
          />
        </>
      ) : null}
      {fields.answer === "received" &&
      part.kind === "event" &&
      shape.kind === "group" ? (
        <>
          <Text color="muted" size="xs">
            {t`Add the details this event brings. Leave out the one that says which event the run waits for: Grasp fills that in.`}
          </Text>
          <SampleFields
            draft={draft}
            examples
            fault={fault}
            name=""
            onChange={onChange}
            shape={{
              kind: "group",
              fields: shape.fields.filter(({ name }) => name !== "answer"),
            }}
          />
        </>
      ) : null}
    </>
  );
};

/** What a part is called in its field, where it is one field with no name of its own. */
export const useFieldName = () => {
  const { t } = useLingui();
  return ({ kind }: TestPart): string => {
    switch (kind) {
      case "file": {
        return t`What the file says`;
      }
      case "brain": {
        return t`What the Brain finds`;
      }
      case "start": {
        return t`What it starts with`;
      }
      case "ai":
      case "app":
      case "teammate":
      case "approval":
      case "event":
      case "reply":
      case "settings": {
        return t({ message: "Answer", context: "a sample answer in a test" });
      }
      default: {
        return kind satisfies never;
      }
    }
  };
};

/** The fields of the answers that go one of a few ways. */
const answerFields: Readonly<
  Partial<Record<TestPart["kind"], ComponentType<AnswerProps>>>
> = {
  approval: Approval,
  event: EventAnswerFields,
  reply: EventAnswerFields,
};

/** Whether `value` fits beside its name: one short line. */
const isShort = (value: unknown): boolean =>
  typeof value === "string"
    ? value.length <= 40 && !value.includes("\n")
    : typeof value !== "object" ||
      value === null ||
      moneyText(value) !== undefined;

/** Fields a test made, each beside its name where all are short, else as a run's result shows them. */
export const ShortValue = ({ value }: { value: unknown }) =>
  isRecord(value) &&
  moneyText(value) === undefined &&
  Object.keys(value).length > 0 &&
  Object.values(value).every(isShort) ? (
    <KeyValueList
      items={Object.entries(value).map(([name, held]) => ({
        id: name,
        label: humanized(name),
        value: <ResultValue value={held} />,
      }))}
      orientation="horizontal"
    />
  ) : (
    <ResultValue value={value} />
  );

/** What a live run would reach, and a test doesn't. */
const liveKinds: ReadonlySet<TestPart["kind"]> = new Set([
  "app",
  "file",
  "brain",
  "teammate",
]);

interface PartListProps {
  parts: readonly TestPart[];
  drafts: TestDrafts;
  /** The part open now. */
  open: string | undefined;
  fault: { key: string; fault: SampleFault } | undefined;
  /** Whom a sample that takes a person may name, once read. */
  people: PeopleAndTeams | null;
  label: string;
  onOpen: (key: string | undefined) => void;
  onChange: (key: string, draft: SampleDraft) => void;
}

/** A row for each part: what it holds, opened to change it. */
const PartList = ({
  parts,
  drafts,
  open,
  fault,
  people,
  label,
  onOpen,
  onChange,
}: PartListProps) => {
  const { t } = useLingui();
  const glance = useGlance(people);
  const fieldName = useFieldName();
  return (
    <ul aria-label={label} {...stylex.props(styles.list, styles.box)}>
      {parts.map((part) => {
        const { key } = part;
        const draft = drafts[key] ?? "";
        const wrong = fault?.key === key ? fault.fault : undefined;
        const Answer = answerFields[part.kind];
        const change = (next: SampleDraft): void => {
          onChange(key, next);
        };
        return (
          <li key={key} {...stylex.props(styles.row)}>
            <Collapsible
              onOpenChange={(opened) => {
                onOpen(opened ? key : undefined);
              }}
              open={open === key}
            >
              <CollapsibleTrigger>
                <PartHead
                  line={
                    open === key
                      ? undefined
                      : (glance(part, draft) ?? t`Answers with no details`)
                  }
                  part={part}
                />
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div {...stylex.props(styles.fields)}>
                  {Answer === undefined ? (
                    <SampleFields
                      draft={draft}
                      examples
                      fault={wrong}
                      name={fieldName(part)}
                      onChange={change}
                      people={people}
                      shape={part.shape}
                    />
                  ) : (
                    <Answer
                      draft={draft}
                      fault={wrong}
                      onChange={change}
                      part={part}
                    />
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>
          </li>
        );
      })}
    </ul>
  );
};

/** A line that opens: its name, and at its end what it holds, which it says itself once open. */
const SummedRow = ({
  label,
  line,
  shown,
  onShow,
  children,
}: {
  label: string;
  line: string;
  shown: boolean;
  onShow: (shown: boolean) => void;
  children: ReactNode;
}) => (
  // Plain words that open, as a line of the window's own: no fill strip
  // across it while it is open or pointed at.
  <Collapsible onOpenChange={onShow} open={shown} variant="plain">
    <CollapsibleTrigger weight={shown ? "medium" : "normal"}>
      <span {...stylex.props(styles.summed)}>
        <span {...stylex.props(styles.whole)}>{label}</span>
        {shown ? null : (
          <Text as="span" color="muted" size="sm" style={styles.cut}>
            <CutLine>{line}</CutLine>
          </Text>
        )}
      </span>
    </CollapsibleTrigger>
    <CollapsibleContent>
      <div {...stylex.props(styles.opened)}>{children}</div>
    </CollapsibleContent>
  </Collapsible>
);

/** What a test starts with in one line, opened to change it. */
export const StartRow = ({
  part,
  draft,
  people,
  ...row
}: {
  part: TestPart;
  draft: SampleDraft;
  people: PeopleAndTeams | null;
  shown: boolean;
  onShow: (shown: boolean) => void;
  /** Its fields, and what else it may start on. */
  children: ReactNode;
}) => {
  const glance = useGlance(people);
  const nameOf = usePartName();
  return (
    <SummedRow label={nameOf(part)} line={glance(part, draft) ?? ""} {...row} />
  );
};

/** Every sample answer in one line, opened to see and change each. */
export const SampleAnswers = ({
  tasks,
  shown,
  onShow,
  ...list
}: Omit<PartListProps, "label"> & {
  tasks: readonly DiagramTask[];
  /** Whether each shows. */
  shown: boolean;
  onShow: (shown: boolean) => void;
}) => {
  const { t } = useLingui();
  const glance = useGlance(list.people);
  const { parts, drafts } = list;
  const label = t`Sample answers`;
  const lines = parts.flatMap((part) =>
    part.step === undefined || isCertain(tasks, part.step)
      ? (glance(part, drafts[part.key] ?? "") ?? [])
      : []
  );
  let line = lines.join(" · ");
  if (parts.some(({ key, shape }) => !sampleOf(shape, drafts[key] ?? "").ok)) {
    line = t`Needs a look`;
  } else if (line === "") {
    line = t`Used by the steps this test reaches`;
  }
  return (
    <SummedRow label={label} line={line} onShow={onShow} shown={shown}>
      <Text color="muted" size="xs">
        {t`Only the steps this test reaches use theirs.`}
      </Text>
      <PartList {...list} label={label} />
    </SummedRow>
  );
};

/**
 * What a test was given in `parts`, each opened to change it for the next
 * one, with what `sentTo` says a call that changes something would have
 * been given.
 */
export const Simulated = ({
  parts,
  given,
  people,
  label,
  sentTo,
  onOpen,
}: {
  /** Those it used. */
  parts: readonly TestPart[];
  /** What it was given, whatever was typed since. */
  given: TypedParts;
  people: PeopleAndTeams | null;
  label: string;
  sentTo: (part: TestPart) => unknown;
  onOpen: (key: string) => void;
}) => {
  const { t } = useLingui();
  const glance = useGlance(people);
  const nameOf = usePartName();
  const lineOf = (part: TestPart): string => {
    const answer = asks(part)
      ? glance(part, given.drafts[part.key] ?? "")
      : undefined;
    if (liveKinds.has(part.kind)) {
      return answer === undefined
        ? t`Would run live. Not called in this test.`
        : t`Would run live. Not called in this test. Sample answer: ${answer}`;
    }
    return answer ?? t`Answers with no details`;
  };
  return (
    <ul aria-label={label} {...stylex.props(styles.list, styles.box)}>
      {parts.map((part) => {
        const name = nameOf(part);
        const sent = sentTo(part);
        return (
          <li key={part.key} {...stylex.props(styles.row)}>
            <div {...stylex.props(styles.head)}>
              <span {...stylex.props(styles.names)}>
                <PartHead line={lineOf(part)} part={part} />
              </span>
              {asks(part) ? (
                <Button
                  aria-label={t`Change ${name}`}
                  onClick={() => {
                    onOpen(part.key);
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t({
                    message: "Change",
                    context: "a sample answer in a test",
                  })}
                </Button>
              ) : null}
            </div>
            {isRecord(sent) && Object.keys(sent).length > 0 ? (
              <div {...stylex.props(styles.fields)}>
                <Text
                  color="muted"
                  size="xs"
                >{t`A live run would give it:`}</Text>
                <ShortValue value={sent} />
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
};
