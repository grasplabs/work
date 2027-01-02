import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { ReactElement } from "react";

import { Unsaved, useAutosave } from "./autosave.tsx";
import type { Outcome } from "./autosave.tsx";
import { useStartWords } from "./canvas/edge-cards.tsx";
import { documentOrEmpty } from "./draft-document.ts";
import { useValueKindWords } from "./insert-data.tsx";
import { merged, namesIn, shapeOf } from "./kind-parts.tsx";
import {
  OutputFields,
  fieldsOfRows,
  outputRowsIn,
  outputRowsOf,
  outputText,
  startKinds,
  useRowWords,
} from "./output-fields.tsx";
import {
  InspectorFrame,
  PanelHead,
  PanelRow,
  PanelTitle,
} from "./panel-frame.tsx";
import { Shape } from "./parts-form.tsx";
import { sameValue } from "./typed-instead.ts";

// The panel of the canvas's Start.

/** The panel of the Start: how the workflow starts, and what it takes in. */
export const TriggerInspector = ({
  trigger,
  source,
  locked = false,
  renderStarts,
  onSave,
  onClose,
}: {
  trigger: TriggerKind | null | undefined;
  /** The draft's text, for what the workflow takes in (`args`). */
  source: string;
  locked?: boolean;
  /** Draws what starts it, to set here (workflow-triggers.tsx), saying when one is being set up; none where the reader can't. */
  renderStarts?: (
    onSettingUp: (settingUp: boolean) => void
  ) => ReactElement | null;
  onSave?: (args: unknown) => Promise<boolean>;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const kindOf = useValueKindWords();
  const rowWords = useRowWords();
  const startOf = useStartWords();
  const words = startOf(trigger);
  // One of its starts being set up has the panel: its fields wait, with what
  // is typed in them kept.
  const [settingUp, setSettingUp] = useState(false);
  const descriptor = documentOrEmpty(source).args;
  const args = shapeOf(descriptor, kindOf);
  const rows = descriptor === undefined ? [] : outputRowsOf(descriptor);
  const held = rows === undefined ? "" : outputText(rows);
  /** What `text` says a run starts with, or why it doesn't. */
  const argsOf = (text: string): { args: unknown } | { invalid: string } => {
    const made = fieldsOfRows(outputRowsIn(text) ?? []);
    if ("fields" in made) {
      return {
        args: merged(descriptor, { kind: "object", fields: made.fields }),
      };
    }
    return { invalid: rowWords(made.problem) };
  };
  const autosave = useAutosave({
    at: held,
    held: { args: held },
    locked,
    place: "/args",
    has: (_key, text) => {
      const made = argsOf(text);
      return "args" in made && sameValue(made.args, descriptor);
    },
    write: async (texts): Promise<Outcome> => {
      const made = argsOf(texts.args ?? "");
      if ("invalid" in made) {
        return { invalid: { args: made.invalid } };
      }
      if (onSave === undefined || sameValue(made.args, descriptor)) {
        return "saved";
      }
      return (await onSave(made.args)) ? "saved" : "failed";
    },
  });
  const label = t`Information it starts with`;
  const problem = autosave.invalid.args;
  const editable = onSave !== undefined && rows !== undefined;
  return (
    <InspectorFrame
      alerts={
        <Unsaved autosave={autosave} locked={locked} nameOf={() => label} />
      }
      head={
        <PanelHead
          kind={{
            icon: words.icon,
            label:
              renderStarts === undefined
                ? undefined
                : t`How should this start?`,
            tone: "start",
          }}
          onClose={onClose}
          title={
            <PanelTitle
              title={
                renderStarts === undefined
                  ? words.title
                  : t({
                      message: "Start",
                      context: "where a workflow's run starts",
                    })
              }
            />
          }
        />
      }
      label={t`What starts it`}
    >
      {renderStarts === undefined && words.hint !== undefined ? (
        <Text color="muted" size="sm">
          {words.hint}
        </Text>
      ) : null}
      {/* A row over the ways to start it, which fill a phone's panel. */}
      {settingUp || (!editable && args.length === 0) ? null : (
        <PanelRow
          flagged={problem !== undefined}
          label={label}
          // The ways to start it follow, where its reader sets them.
          last={renderStarts === undefined}
          opens={renderStarts === undefined}
          shows={autosave.overtaken.args === undefined ? 0 : 1}
          summary={
            namesIn((rows ?? args).map(({ name }) => name)) || t`Nothing yet`
          }
        >
          {editable ? (
            <OutputFields
              empty={t`Add what a run needs to start, such as an amount or a message.`}
              flagged={problem !== undefined}
              kindWords={kindOf}
              kinds={startKinds}
              locked={locked}
              onCommit={(text) => {
                autosave.type({ args: text });
                void autosave.save({ args: text });
              }}
              onLeave={autosave.handleLeave}
              onText={(text) => {
                autosave.type({ args: text });
              }}
              text={autosave.edits.args ?? held}
            />
          ) : (
            <Shape rows={args} />
          )}
        </PanelRow>
      )}
      {renderStarts?.(setSettingUp)}
    </InspectorFrame>
  );
};
