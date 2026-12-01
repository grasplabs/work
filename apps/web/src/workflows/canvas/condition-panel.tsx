import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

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

/** One way out of the condition: its name as the line says it. */
export interface Way {
  name: string;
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
}

/** What each comparison is called, and whether it takes a value. */
const useOps = () => {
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
  const { rule, fields, onRule } = condition;
  const op = ops[rule.op];
  if (readOnly) {
    return (
      <SidePanelSection flat={flat} title={t`Rule`}>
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

/** The ways out, each named as its line says it, and one more to add. */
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
  const { ways, onWayName, onAddWay } = condition;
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
          return (
            // The ways have no id of their own: their place is it.
            <Field key={index} name={`way${String(index)}`}>
              <FieldLabel>{t`Way ${number}`}</FieldLabel>
              <Input
                onValueChange={(next) => {
                  onWayName(index, next);
                }}
                value={way.name}
              />
            </Field>
          );
        })}
      </FieldGroup>
    </SidePanelSection>
  );
};
