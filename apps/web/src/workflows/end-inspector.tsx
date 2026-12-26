import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import {
  CheckIcon,
  Icon,
  PlusIcon,
  SettingsIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { Unsaved, useAutosave } from "./autosave.tsx";
import type { Outcome } from "./autosave.tsx";
import { documentOrEmpty, expressionOf } from "./draft-document.ts";
import { DataPicker, useStepData } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import { namesIn } from "./kind-parts.tsx";
import { endsBefore } from "./never-runs.ts";
import {
  InspectorFrame,
  PanelHead,
  PanelTitle,
  Problems,
} from "./panel-frame.tsx";
import type { Problem } from "./panel-frame.tsx";
import { panelStyles } from "./panel.styles.ts";
import { useWritten } from "./parts-form.tsx";
import { givenType } from "./step-data.ts";
import {
  ownKind,
  FieldEditor,
  jsonOf,
  jsonText,
  recordOf,
} from "./step-fields.tsx";
import type { FieldOf } from "./step-fields.tsx";
import type { Called } from "./test-calls.ts";
import { sameValue, typedInstead } from "./typed-instead.ts";
import { isDetails } from "./value-editor.tsx";

// The panel of the canvas's End, and what a workflow gives back.

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
});

/** What the End says it gives back: its fields by name, else its result's kind. */
export const useEndingWords = (): ((source: string) => string) => {
  const { t } = useLingui();
  return (source) => {
    const document = documentOrEmpty(source);
    const returns = recordOf(document.returns);
    if (typeof returns?.kind !== "string") {
      return endsBefore(document) ? t`Nothing yet.` : t`Workflow finishes`;
    }
    if (returns.kind === "object") {
      const names = namesIn(Object.keys(recordOf(returns.fields) ?? {}));
      if (names !== "") {
        return t`Gives back ${names}`;
      }
    }
    const kinds: Record<string, string> = {
      string: t`Gives back text`,
      number: t`Gives back a number`,
      integer: t`Gives back a number`,
      boolean: t`Gives back yes or no`,
      object: t`Gives back fields`,
      array: t`Gives back a list`,
      null: t`Workflow finishes`,
    };
    return ownKind(kinds, returns.kind) ?? t`Gives back a result`;
  };
};

/** What the End's panel saves: the result and what it says it gives back, together (none removes both). */
export interface EndFields {
  result?: unknown;
  returns?: unknown;
}

/** What `value` is, as the workflow says it gives it back. */
const typeOfValue = (
  value: unknown,
  data: readonly ShownData[]
): Record<string, unknown> => {
  const source = expressionOf(value);
  if (source !== undefined) {
    return givenType(data.find((item) => item.expression === source));
  }
  const kind = typeof value;
  return kind === "string" || kind === "number" || kind === "boolean"
    ? { kind }
    : { kind: "json" };
};

/** Whether two values are of one form, so what is said of one holds for the other. */
const sameForm = (one: unknown, other: unknown): boolean =>
  expressionOf(one) === undefined &&
  expressionOf(other) === undefined &&
  typeof one === typeof other &&
  typeof one !== "object";

/**
 * What the workflow says it gives back once its result is `next`: what it
 * said of each field stays while its value does, or changes to one of the
 * same form.
 */
const returnsFor = (
  next: unknown,
  was: { result: unknown; returns: unknown },
  data: readonly ShownData[]
): Record<string, unknown> => {
  if (!isDetails(next)) {
    return typeOfValue(next, data);
  }
  const before = recordOf(was.returns);
  const said = before?.kind === "object" ? (recordOf(before.fields) ?? {}) : {};
  const held = isDetails(was.result) ? was.result : {};
  return {
    ...(before?.kind === "object" ? before : {}),
    kind: "object",
    fields: Object.fromEntries(
      Object.entries(next).map(([name, value]) => {
        const kept =
          Object.hasOwn(said, name) &&
          Object.hasOwn(held, name) &&
          (JSON.stringify(held[name]) === JSON.stringify(value) ||
            sameForm(held[name], value));
        return [name, kept ? said[name] : typeOfValue(value, data)];
      })
    ),
  };
};

/**
 * The panel of the End: what the workflow gives back, picked from what its
 * steps gave or filled in, each by its name; or that it gives nothing.
 */
export const EndInspector = ({
  source,
  calls,
  problems,
  locked,
  revision,
  onSave,
  onClose,
}: {
  source: string;
  /** What the draft's calls answer, once read. */
  calls?: Called;
  problems: readonly Problem[];
  locked: boolean;
  /** The draft's revision: at the next, a field whose value it changed shows the draft's again. */
  revision: number;
  /** Saves these top fields of the workflow: whether it went through. */
  onSave: (fields: EndFields) => Promise<boolean>;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  const endingOf = useEndingWords();
  const dataAt = useStepData();
  const document = documentOrEmpty(source);
  const data = dataAt(source, null, false, calls).filter(
    ({ only }) => only !== "rule"
  );
  const held = { result: document.result, returns: document.returns };
  const gives = held.returns !== undefined;
  const autosave = useAutosave({
    at: revision,
    held: { result: jsonText(held.result) },
    locked,
    place: "/result",
    has: (_key, text) => {
      const parsed = jsonOf(text);
      return parsed !== undefined && sameValue(parsed.value, held.result);
    },
    write: async (texts): Promise<Outcome> => {
      const parsed = jsonOf(texts.result ?? "");
      if (parsed === undefined) {
        return { invalid: { result: t`This isn't valid JSON.` } };
      }
      if (sameValue(parsed.value, held.result)) {
        return "saved";
      }
      const next = { result: parsed.value };
      const returns = returnsFor(parsed.value, held, data);
      const saved = await onSave(
        sameValue(returns, held.returns) ? next : { ...next, returns }
      );
      return saved ? "saved" : "failed";
    },
  });
  const typed = autosave.edits.result;
  const asText = useWritten();
  // An answer nobody chose yet reads as one still to choose.
  const empty = expressionOf(held.result)?.trim() === "";
  const result: FieldOf = {
    key: "result",
    label: t`What it gives back`,
    add: t`Add information`,
    empty: t`Nothing yet.`,
    look: "value",
    read: () => jsonText(empty ? null : held.result),
    write: () => ({ fields: {} }),
  };
  // No run comes to it: only what the steps that finish one give back.
  const isApart = endsBefore(document);
  const title = isApart
    ? t`What it gives back`
    : t({ message: "End", context: "where a workflow's run ends" });
  return (
    <InspectorFrame
      alerts={
        <>
          <Unsaved
            autosave={autosave}
            locked={locked}
            nameOf={() => result.label}
            typedIn={(_key, text) =>
              typedInstead(result, result.read({}), text, data, i18n.locale)
            }
          />
          <Problems problems={problems} />
        </>
      }
      head={
        <PanelHead
          actions={
            gives
              ? [
                  ...asText.items([result]),
                  {
                    label: t`Give nothing back`,
                    icon: TrashIcon,
                    disabled: locked,
                    onSelect: () => {
                      autosave.discard();
                      void onSave({ result: undefined, returns: undefined });
                    },
                  },
                ]
              : undefined
          }
          kind={{
            icon: isApart ? SettingsIcon : CheckIcon,
            label: endingOf(source),
            tone: isApart ? "skipped" : "start",
          }}
          onClose={onClose}
          title={<PanelTitle title={title} />}
        />
      }
      label={title}
    >
      {gives ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void autosave.save();
          }}
          {...stylex.props(panelStyles.form)}
        >
          <FieldEditor
            data={data}
            document={document}
            field={result}
            invalid={autosave.invalid.result}
            locked={locked}
            onCommit={(text) => {
              autosave.type({ result: text });
              void autosave.save({ result: text });
            }}
            onLeave={autosave.handleLeave}
            onText={(text) => {
              autosave.type({ result: text });
            }}
            onWritten={(asked) => {
              asText.show(result.key, asked);
            }}
            text={typed ?? result.read({})}
            workflow={undefined}
            written={asText.keys.has(result.key)}
          />
        </form>
      ) : (
        <div {...stylex.props(styles.stack)}>
          <Text size="sm">
            {t`The workflow finishes here and gives nothing back.`}
          </Text>
          <span>
            <DataPicker
              align="start"
              data={data}
              locked={locked}
              onPick={(item) => {
                const name = item.name ?? item.known ?? "result";
                const next = { [name]: { $expr: item.expression } };
                void onSave({
                  result: next,
                  returns: returnsFor(next, held, data),
                });
              }}
              trigger={
                <Button disabled={locked} size="sm" variant="outline">
                  <Icon icon={PlusIcon} />
                  {t`Give something back`}
                </Button>
              }
            />
          </span>
        </div>
      )}
    </InspectorFrame>
  );
};
