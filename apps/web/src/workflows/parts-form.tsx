import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { CodeIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { AfterAnswer, AfterBranch, AnswerWays } from "./after-step.tsx";
import { humanized } from "./canvas/step-words.ts";
import { Missing } from "./field-parts.tsx";
import type { FormState } from "./form-state.ts";
import type { Part, ShapeRow } from "./kind-parts.tsx";
import { NamedRows, PanelRow } from "./panel-frame.tsx";
import { panelStyles } from "./panel.styles.ts";
import { SoulPicker } from "./soul-picker.tsx";
import { soulAsked } from "./step-bindings.ts";
import { FieldEditor, hasText } from "./step-fields.tsx";
import type { FieldOf } from "./step-fields.tsx";

// The parts of a step's panel (kind-parts.tsx) as a form that saves as a field
// is left, with what the Start's and the End's panels share of it: a value's
// shape, and which fields show as text.

/** The fields that show as text, by key, and what the head's menu offers to show so. */
export const useWritten = () => {
  const { t } = useLingui();
  const [keys, setKeys] = useState<ReadonlySet<string>>(new Set());
  const show = (key: string, written: boolean) => {
    setKeys((before) => {
      const next = new Set(before);
      if (written) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  };
  const items = (fields: readonly FieldOf[]): DropdownMenuMoreItem[] =>
    fields
      .filter((field) => hasText(field) && !keys.has(field.key))
      .map(({ key, label }) => ({
        label: t`Edit “${label}” as a formula`,
        icon: CodeIcon,
        onSelect: () => {
          show(key, true);
        },
      }));
  return { keys, show, items };
};

/** What a value holds: a field's name and its kind, a row each. */
export const Shape = ({ rows }: { rows: ShapeRow[] }) => {
  const { t } = useLingui();
  return rows.length === 0 ? (
    <Text color="muted" size="sm">
      {t`Nothing yet`}
    </Text>
  ) : (
    <NamedRows
      rows={rows.map(({ name, kind }) => ({
        name: humanized(name),
        says: kind,
      }))}
    />
  );
};

/** Whether `parts` are rows that open. */
const foldsIn = (parts: readonly Part[]): boolean =>
  parts.some(
    (part) =>
      part.part === "shape" ||
      part.part === "ways" ||
      (part.part === "field" && part.field.fold !== undefined)
  );

/** Parts, in a form that saves as a field is left or sent; those that fold, each in its row, the panel's `last` among them last. */
export const PartsForm = ({
  parts,
  state,
  last = false,
}: {
  parts: readonly Part[];
  state: FormState;
  last?: boolean;
}) => {
  const {
    step,
    edits,
    invalid,
    written,
    isShown,
    onEdit,
    onSave,
    onLeave,
    onKeep,
    onWritten,
    isRead,
    onBranch,
    onPartNoReply,
    soul,
    soulRefused,
    onSoul,
    after,
    ...shared
  } = state;
  const folded = foldsIn(parts);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
      {...stylex.props(folded ? panelStyles.rows : panelStyles.form)}
    >
      {parts.map((part, index) => {
        const isLast = last && index === parts.length - 1;
        switch (part.part) {
          case "facts": {
            return <KeyValueList items={part.items} key={part.id} />;
          }
          case "answer": {
            return (
              <AfterAnswer
                after={after}
                key={part.id}
                isRead={isRead}
                locked={shared.locked}
                onBranch={onBranch}
                timed={typeof step.timeout === "string"}
              />
            );
          }
          case "ways": {
            return (
              <AnswerWays
                key={part.id}
                last={isLast}
                locked={shared.locked}
                onPartNoReply={onPartNoReply}
                ways={after.ways}
              />
            );
          }
          case "after": {
            return (
              <AfterBranch after={after} key={part.id} locked={shared.locked} />
            );
          }
          case "soul": {
            return (
              <SoulPicker
                asked={soulAsked(step, shared.document)}
                key={part.id}
                known={soul}
                locked={shared.locked}
                onSoul={onSoul}
                refused={soulRefused}
              />
            );
          }
          case "missing": {
            return <Missing key={part.id} labels={part.labels} />;
          }
          case "shape": {
            return (
              <PanelRow
                key={part.id}
                label={part.label}
                last={isLast}
                summary={part.fold}
              >
                <Shape rows={part.rows} />
              </PanelRow>
            );
          }
          case "field": {
            const { field } = part;
            const editor = (
              <FieldEditor
                {...shared}
                field={field}
                invalid={
                  invalid[field.key] ??
                  (edits[field.key] === undefined ? field.wrong : undefined)
                }
                key={field.key}
                onCommit={(text) => {
                  onEdit(field.key, text);
                  onSave({ [field.key]: text });
                }}
                onKeep={(item, caret) => onKeep(field, item, caret)}
                onLeave={onLeave}
                onText={(text) => {
                  onEdit(field.key, text);
                }}
                onWritten={(asked) => {
                  onWritten(field.key, asked);
                }}
                text={edits[field.key] ?? field.read(step)}
                written={written.has(field.key)}
              />
            );
            return field.fold === undefined ? (
              editor
            ) : (
              <PanelRow
                flagged={invalid[field.key] !== undefined}
                key={field.key}
                label={field.label}
                last={isLast}
                opens={field.opens}
                shows={isShown(field.key) ? 1 : 0}
                summary={field.fold}
              >
                {editor}
              </PanelRow>
            );
          }
          default: {
            return part satisfies never;
          }
        }
      })}
    </form>
  );
};

/** The fields of a list of parts. */
export const fieldsIn = (parts: readonly Part[]): FieldOf[] =>
  parts.flatMap((part) => (part.part === "field" ? [part.field] : []));
