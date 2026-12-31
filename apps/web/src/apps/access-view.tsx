import {
  accessAfter,
  changeAnswer,
  changeChoices,
  choiceKey,
  choicesFor,
  enforcedChange,
  seeAnswer,
  whoSees,
  withAccess,
} from "@grasp-os/shared/access-choices";
import type { AccessChoice, Answer } from "@grasp-os/shared/access-choices";
import type {
  DataModelRule,
  DataModelTable,
} from "@grasp-os/shared/data-model";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Field, FieldGroup, FieldLabel } from "@grasp-os/ui/components/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";
import { Switch } from "@grasp-os/ui/components/switch";
import { CircleUserIcon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatList } from "../format.ts";
import { SettingRow } from "../settings/section.tsx";
import type { ModelOperation } from "./data-model-changes.tsx";

// A table's access in an App's Data view, as two questions with one
// answer each, who can see its records and who can change them, each
// answer said as what it means for one person, Sam; and whether every
// look at its records is recorded. Answers map exactly onto the
// definition's access (@grasp-os/shared/access-choices), saved with `setAccess`, which
// is reviewed before it's made.

/** An answer, in a few words. */
const useChoiceLabel = () => {
  const { t } = useLingui();
  return (choice: AccessChoice): string => {
    switch (choice.kind) {
      case "everyone": {
        return t`Everyone who uses the App`;
      }
      case "added": {
        return t`Only the person who added the record`;
      }
      case "person": {
        const { field } = choice;
        return t`The person in ${field}`;
      }
      case "team": {
        const { field } = choice;
        return t`The team in ${field}`;
      }
      case "builders": {
        return t`Only the App's builders`;
      }
      case "nobody": {
        return t`Nobody`;
      }
      case "code": {
        return t`As the App's code sets it`;
      }
      default: {
        return "";
      }
    }
  };
};

/** Who a rule reaches, in a few words. */
const useRuleWords = () => {
  const { t } = useLingui();
  return (rule: DataModelRule): string => {
    switch (rule.kind) {
      case "owner": {
        return t`the person who added it`;
      }
      case "person": {
        const { field } = rule;
        return t`the person in ${field}`;
      }
      case "team": {
        const { field } = rule;
        return t`the team in ${field}`;
      }
      case "role": {
        return rule.role === "builder"
          ? t`the App's builders`
          : t`everyone who uses the App`;
      }
      default: {
        return "";
      }
    }
  };
};

/** What an answer means for one person, Sam, seeing records of `table`. */
const useSeeSentence = () => {
  const { t } = useLingui();
  const ruleWords = useRuleWords();
  return (choice: AccessChoice, table: string, rules: DataModelRule[]) => {
    switch (choice.kind) {
      case "everyone": {
        return t`Sam, like everyone who uses the App, sees every record in ${table}.`;
      }
      case "added": {
        return t`Sam sees only the records in ${table} that Sam added.`;
      }
      case "person": {
        const { field } = choice;
        return t`Sam sees only the records in ${table} whose ${field} is Sam.`;
      }
      case "team": {
        const { field } = choice;
        return t`Sam sees only the records in ${table} whose ${field} is one of Sam's teams.`;
      }
      case "builders": {
        return t`Sam sees the records in ${table} only as one of the App's builders.`;
      }
      case "nobody": {
        return t`Nobody sees the records in ${table}, Sam included.`;
      }
      case "code": {
        const who = formatList(rules.map(ruleWords));
        return t`Sam sees a record in ${table} as one of these: ${who}.`;
      }
      default: {
        return "";
      }
    }
  };
};

/** What an answer means for one person, Sam, changing records of `table`. */
const useChangeSentence = () => {
  const { t } = useLingui();
  const ruleWords = useRuleWords();
  return (
    choice: AccessChoice,
    table: string,
    conditions: DataModelRule[][]
  ) => {
    switch (choice.kind) {
      case "everyone": {
        return t`Sam, like everyone who uses the App, can change any record in ${table}.`;
      }
      case "added": {
        return t`Sam can change only the records in ${table} that Sam added.`;
      }
      case "person": {
        const { field } = choice;
        return t`Sam can change only the records in ${table} whose ${field} is Sam.`;
      }
      case "team": {
        const { field } = choice;
        return t`Sam can change only the records in ${table} whose ${field} is one of Sam's teams.`;
      }
      case "builders": {
        return t`Sam can change the records in ${table} only as one of the App's builders.`;
      }
      case "nobody": {
        return t`Nobody changes the records in ${table}, Sam included.`;
      }
      case "code": {
        const [first = [], second] = conditions;
        const who = formatList(first.map(ruleWords));
        if (second === undefined) {
          return t`Sam can change a record in ${table} as one of these: ${who}.`;
        }
        const also = formatList(second.map(ruleWords));
        return t`Sam can change a record in ${table} only as one of these: ${who}; and also one of these: ${also}.`;
      }
      default: {
        return "";
      }
    }
  };
};

const styles = stylex.create({
  scroll: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  // A column of cards a form's width at most, in the middle of the pane,
  // as a Settings page stands.
  form: {
    display: "grid",
    gap: space[6],
    width: "100%",
    maxWidth: size.formWidth,
    marginInline: "auto",
    paddingBlock: space[6],
    paddingInline: space[4],
    boxSizing: "border-box",
  },
  answers: {
    display: "grid",
    gap: space[4],
  },
  foot: { display: "flex", justifyContent: "flex-end" },
});

/** One question on a card of its own: its answers to pick one of, and what the one picked means. */
const Question = ({
  legend,
  answers,
  picked,
  sentence,
  disabled,
  onPick,
}: {
  legend: string;
  answers: Answer[];
  picked: AccessChoice;
  sentence: string;
  disabled: boolean;
  onPick: (answer: Answer) => void;
}) => {
  const label = useChoiceLabel();
  const offered = (choice: AccessChoice): boolean =>
    answers.some((answer) => choiceKey(answer) === choiceKey(choice));
  // What it is now, shown though it isn't offered: the App's code's, or
  // one wider than the other question's answer allows.
  const shown: AccessChoice[] = offered(picked)
    ? answers
    : [...answers, picked];
  return (
    <Card asChild size="sm">
      <section>
        <CardHeader>
          <CardTitle level={2}>{legend}</CardTitle>
        </CardHeader>
        <CardContent>
          <div {...stylex.props(styles.answers)}>
            <RadioGroup
              aria-label={legend}
              disabled={disabled}
              onValueChange={(next) => {
                const answer = answers.find((each) => choiceKey(each) === next);
                if (answer !== undefined) {
                  onPick(answer);
                }
              }}
              value={choiceKey(picked)}
            >
              {shown.map((choice) => {
                const key = choiceKey(choice);
                return (
                  <Field key={key} orientation="horizontal">
                    <RadioGroupItem disabled={!offered(choice)} value={key} />
                    <FieldLabel>{label(choice)}</FieldLabel>
                  </Field>
                );
              })}
            </RadioGroup>
            <Alert icon={CircleUserIcon}>
              <AlertDescription>{sentence}</AlertDescription>
            </Alert>
          </div>
        </CardContent>
      </section>
    </Card>
  );
};

/** Who can see and change a table's records, and whether every look is recorded. */
export const AccessView = ({
  table,
  disabled,
  onChange,
}: {
  table: DataModelTable;
  disabled: boolean;
  onChange: (operation: ModelOperation) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const seeSentence = useSeeSentence();
  const changeSentence = useChangeSentence();
  const [read, setRead] = useState<Answer>();
  const [write, setWrite] = useState<Answer>();
  const [sensitive, setSensitive] = useState(table.sensitive);
  const answers = choicesFor(table);
  const { name } = table;
  const access = accessAfter(table, {
    ...(read === undefined ? {} : { read }),
    ...(write === undefined ? {} : { write }),
  });
  // Shown as saved would read it, and as the store enforces it: an answer
  // for who sees narrows who changes with it.
  const after = withAccess(table, access);
  const seen = whoSees(after);
  const see = seeAnswer(seen);
  const changed = enforcedChange(after);
  const change = changeAnswer(changed);
  const dirty =
    read !== undefined || write !== undefined || sensitive !== table.sensitive;
  return (
    <div {...stylex.props(styles.scroll)}>
      <form
        aria-label={t`Access to ${name}`}
        onSubmit={(event) => {
          event.preventDefault();
          void onChange({
            op: "setAccess",
            table: name,
            access,
            ...(sensitive ? { sensitive: true } : {}),
          });
        }}
        {...stylex.props(styles.form)}
      >
        <Question
          answers={answers}
          disabled={disabled}
          legend={t`Who can see records in ${name}?`}
          onPick={setRead}
          picked={see}
          sentence={seeSentence(see, name, seen.rules)}
        />
        <Question
          answers={changeChoices(after, see)}
          disabled={disabled}
          legend={t`Who can change them?`}
          onPick={setWrite}
          picked={change}
          sentence={changeSentence(change, name, changed.conditions)}
        />
        <Card size="sm">
          <CardContent flush>
            <FieldGroup controls="fit">
              <SettingRow
                help={
                  table.sensitive
                    ? t`Every look at these records is recorded. It stays on, as no past values were kept.`
                    : t`Record every time someone looks at these records, and keep no past values`
                }
                label={t`Sensitive records`}
              >
                <Switch
                  aria-label={t`Sensitive records`}
                  checked={sensitive}
                  // A table stays sensitive once it is: its history kept no values.
                  disabled={disabled || table.sensitive}
                  onCheckedChange={setSensitive}
                />
              </SettingRow>
            </FieldGroup>
          </CardContent>
        </Card>
        <div {...stylex.props(styles.foot)}>
          <Button
            disabled={disabled || !dirty}
            size="sm"
            type="submit"
            variant="default"
          >
            {t`Save access`}
          </Button>
        </div>
      </form>
    </div>
  );
};
