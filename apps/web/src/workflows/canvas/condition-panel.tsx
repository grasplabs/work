import { Button } from "@grasp-os/ui/components/button";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, PlusIcon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import type { SampleRule, RuleOp } from "./sample-lab.ts";

// A condition step's panel sections (concept/workflow-canvas only): its
// rule in plain words, as a field, a comparison and a value, and its
// ways, each named, with a way to add another.
//
// Nothing here is reused from the app: its workflow editor changes a
// condition only as the definition's JSON (definition-editor.tsx), and
// grasp-workflow/2's `if` holds one expression and two lists (`then`,
// `else`). A rule of field, comparison and value would be written to
// that expression; a third way has no place in the format (a `switch`
// would hold it), so the canvas keeps it in its own state.

const styles = stylex.create({
  // A way's name and its menu on one line.
  row: { display: "flex", alignItems: "center", gap: space["2"] },
  grow: { flexGrow: 1, minWidth: 0 },
});

/** One way out of the condition: its name as the line says it. */
export interface Way {
  name: string;
  /** Otherwise stays: every other way may go. */
  removable: boolean;
}

/** What the condition's panel shows and changes. */
export interface ConditionProps {
  rule: SampleRule;
  /** The fields a rule can read, in the page's language. */
  fields: readonly string[];
  ways: readonly Way[];
  onRule: (rule: SampleRule) => void;
  onWayName: (index: number, name: string) => void;
  onAddWay: () => void;
  onRemoveWay: (index: number) => void;
}

/** What each comparison is called, and whether it takes a value. */
export const useOps = () => {
  const { t } = useLingui();
  const ops: Readonly<Record<RuleOp, { label: string; value: boolean }>> = {
    found: { label: t`is found`, value: false },
    notFound: { label: t`is not found`, value: false },
    is: { label: t`is`, value: true },
    over: { label: t`is more than`, value: true },
    under: { label: t`is less than`, value: true },
    contains: { label: t`contains`, value: true },
    yes: { label: t`is yes`, value: false },
  };
  return ops;
};

const opNames: readonly RuleOp[] = [
  "found",
  "notFound",
  "is",
  "over",
  "under",
  "contains",
  "yes",
];

/** The comparison `value` names, if any. */
const opOf = (value: string): RuleOp | undefined =>
  opNames.find((each) => each === value);

/** A field's name inside a sentence: lower case, unless it starts with letters all capital (KvK, VAT). */
const inSentence = (field: string): string =>
  /^\p{Lu}\p{Ll}/u.test(field)
    ? `${field.charAt(0).toLocaleLowerCase()}${field.slice(1)}`
    : field;

/** The rule as one sentence, whole for each comparison. */
export const useRuleSentence = () => {
  const { t } = useLingui();
  return (rule: SampleRule): string => {
    const field = inSentence(rule.field);
    const value = rule.value ?? "";
    const sentences: Readonly<Record<RuleOp, string>> = {
      found: t`When ${field} is found`,
      notFound: t`When ${field} is not found`,
      is: t`When ${field} is ${value}`,
      over: t`When ${field} is more than ${value}`,
      under: t`When ${field} is less than ${value}`,
      contains: t`When ${field} contains ${value}`,
      yes: t`When ${field} is yes`,
    };
    return sentences[rule.op];
  };
};

/** The rule, to change or, in a run looked at, to read. */
export const RuleSection = ({
  condition,
  flat,
  readOnly,
}: {
  condition: ConditionProps;
  flat: boolean;
  readOnly: boolean;
}) => {
  const { t } = useLingui();
  const ops = useOps();
  const sentence = useRuleSentence();
  const { rule, fields, onRule } = condition;
  const op = ops[rule.op];
  const said = (
    <Text size="sm" weight="medium">
      {sentence(rule)}
    </Text>
  );
  if (readOnly) {
    return (
      <SidePanelSection flat={flat} title={t`Rule`}>
        {said}
        <KeyValueList
          items={[
            { id: "field", label: t`Field`, value: rule.field },
            { id: "op", label: t`Comparison`, value: op.label },
            ...(op.value
              ? [{ id: "value", label: t`Value`, value: rule.value ?? "" }]
              : []),
          ]}
          orientation="vertical"
        />
      </SidePanelSection>
    );
  }
  return (
    <SidePanelSection flat={flat} title={t`Rule`}>
      <FieldGroup>
        {said}
        <Field name="field">
          <FieldLabel>{t`Field`}</FieldLabel>
          <Select
            items={fields.map((each) => ({ value: each, label: each }))}
            onValueChange={(next) => {
              if (next !== null) {
                onRule({ ...rule, field: next });
              }
            }}
            value={rule.field}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
        </Field>
        <Field name="op">
          <FieldLabel>{t`Comparison`}</FieldLabel>
          <Select
            items={opNames.map((each) => ({
              value: each,
              label: ops[each].label,
            }))}
            onValueChange={(next) => {
              const picked = next === null ? undefined : opOf(next);
              if (picked !== undefined) {
                onRule({ ...rule, op: picked });
              }
            }}
            value={rule.op}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
        </Field>
        {op.value ? (
          <Field name="value">
            <FieldLabel>{t`Value`}</FieldLabel>
            <Input
              onValueChange={(next) => {
                onRule({ ...rule, value: next });
              }}
              value={rule.value ?? ""}
            />
          </Field>
        ) : null}
      </FieldGroup>
    </SidePanelSection>
  );
};

/** Why a way's name may not be kept: none, a blank one, or one another way has. */
const useWayProblem = () => {
  const { t } = useLingui();
  return (name: string, others: readonly string[]): string | undefined => {
    const trimmed = name.trim();
    if (trimmed === "") {
      return t`Give this way a name.`;
    }
    if (others.some((other) => other.trim() === trimmed)) {
      return t`Another way has this name.`;
    }
    return undefined;
  };
};

/** The ways out, each named as its line says it, one more to add, and every way but Otherwise to remove. */
export const WaysSection = ({
  condition,
  flat,
  readOnly,
}: {
  condition: ConditionProps;
  flat: boolean;
  readOnly: boolean;
}) => {
  const { t } = useLingui();
  const problemOf = useWayProblem();
  const { ways, onWayName, onAddWay, onRemoveWay } = condition;
  // What is typed, kept while it may not be saved, so the field never loses it.
  const [drafts, setDrafts] = useState<Readonly<Record<number, string>>>({});
  if (readOnly) {
    return (
      <SidePanelSection flat={flat} title={t`Ways`}>
        <KeyValueList
          items={ways.map((way, index) => {
            const number = index + 1;
            return {
              id: String(index),
              label: t`Way ${number}`,
              value: way.name,
            };
          })}
          orientation="horizontal"
        />
      </SidePanelSection>
    );
  }
  return (
    <SidePanelSection
      action={
        <Button onClick={onAddWay} size="sm" variant="ghost">
          <Icon icon={PlusIcon} />
          {t`Add a way`}
        </Button>
      }
      flat={flat}
      title={t`Ways`}
    >
      <FieldGroup>
        {ways.map((way, index) => {
          const number = index + 1;
          const shown = drafts[index] ?? way.name;
          const problem = problemOf(
            shown,
            ways.filter((_, at) => at !== index).map((other) => other.name)
          );
          return (
            // The ways have no id of their own: their place is it.
            <Field
              data-invalid={problem !== undefined}
              key={index}
              name={`way${String(index)}`}
            >
              <FieldLabel>{t`Way ${number}`}</FieldLabel>
              <span {...stylex.props(styles.row)}>
                <Input
                  onValueChange={(next) => {
                    setDrafts({ ...drafts, [index]: next });
                    const others = ways
                      .filter((_, at) => at !== index)
                      .map((other) => other.name);
                    if (problemOf(next, others) === undefined) {
                      onWayName(index, next.trim());
                    }
                  }}
                  style={styles.grow}
                  value={shown}
                />
                {way.removable ? (
                  <DropdownMenuMore
                    aria-label={t`More for this way`}
                    items={[
                      {
                        label: t`Remove way`,
                        icon: TrashIcon,
                        variant: "destructive",
                        onSelect: () => {
                          setDrafts({});
                          onRemoveWay(index);
                        },
                      },
                    ]}
                  />
                ) : null}
              </span>
              {problem === undefined ? null : (
                <FieldError match>{problem}</FieldError>
              )}
            </Field>
          );
        })}
      </FieldGroup>
    </SidePanelSection>
  );
};
