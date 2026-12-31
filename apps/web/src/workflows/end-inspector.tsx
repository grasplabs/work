import { CheckIcon } from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { Unsaved, useAutosave } from "./autosave.tsx";
import type { Outcome } from "./autosave.tsx";
import { documentOrEmpty } from "./draft-document.ts";
import { givenFields } from "./early-ends.ts";
import {
  EndingEditsContext,
  RETURNS,
  endChangeIn,
  endingEdits,
  returnsOnward,
  returnsText,
  useReturnNothing,
} from "./ending-field.tsx";
import type { SaveEnd } from "./ending-field.tsx";
import { useStepData } from "./insert-data.tsx";
import { outputRowsIn, useRowWords } from "./output-fields.tsx";
import {
  InspectorFrame,
  PanelHead,
  PanelTitle,
  Problems,
} from "./panel-frame.tsx";
import type { Problem } from "./panel-frame.tsx";
import { panelStyles } from "./panel.styles.ts";
import { useWritten } from "./parts-form.tsx";
import { FieldEditor, jsonOf, jsonText, recordOf } from "./step-fields.tsx";
import type { FieldOf } from "./step-fields.tsx";
import type { Called } from "./test-calls.ts";
import { sameValue, typedInstead } from "./typed-instead.ts";

// The panel of the canvas's End, and what a workflow returns.

/** What the End says it returns, on its card and under its panel's title: how many fields, or that it finishes. */
export const useEndingWords = (): ((source: string) => string) => {
  const { t } = useLingui();
  return (source) => {
    const document = documentOrEmpty(source);
    const returns = recordOf(document.returns);
    if (typeof returns?.kind !== "string") {
      return t`Workflow finishes`;
    }
    const fields = givenFields(returns);
    if (fields === undefined) {
      return t`Returns a value`;
    }
    const count = Object.keys(fields).length;
    return plural(count, {
      one: "Returns # field",
      other: "Returns # fields",
    });
  };
};

/** What `text` holds as End's result: none for blank, which leaves it out. */
const parsedOf = (text: string): { value: unknown } | undefined =>
  text.trim() === "" ? { value: undefined } : jsonOf(text);

/**
 * The panel of the End: a value for each field the workflow returns, and
 * behind Edit fields the fields themselves, as at a Finish step; or that
 * it returns nothing, and Return data.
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
  onSave: SaveEnd;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  const rowWords = useRowWords();
  const endingOf = useEndingWords();
  const dataAt = useStepData();
  const document = documentOrEmpty(source);
  const data = dataAt(source, null, false, calls).filter(
    ({ only }) => only !== "rule"
  );
  const held = document.result;
  const returnsHeld = returnsText(document);
  const autosave = useAutosave({
    at: revision,
    held: { result: jsonText(held), [RETURNS]: returnsHeld },
    locked,
    place: "/result",
    onward: returnsOnward,
    has: (key, text) => {
      if (key === RETURNS) {
        return endChangeIn(text, document) === undefined;
      }
      const parsed = parsedOf(text);
      return parsed !== undefined && sameValue(parsed.value, held);
    },
    write: async (texts): Promise<Outcome> => {
      // No fields left, it returns nothing, and End no result: whatever
      // its result holds as typed, which then goes with it.
      const rows = texts[RETURNS];
      if (
        rows !== undefined &&
        document.returns !== undefined &&
        (outputRowsIn(rows) ?? []).length === 0
      ) {
        return (await onSave({ returns: undefined, result: undefined }))
          ? "saved"
          : "failed";
      }
      const parsed =
        texts.result === undefined ? { value: held } : parsedOf(texts.result);
      // The fields it returns change with what it returns as typed.
      const ending =
        texts[RETURNS] === undefined || parsed === undefined
          ? undefined
          : endChangeIn(texts[RETURNS], { ...document, result: parsed.value });
      const invalid = {
        ...(parsed === undefined ? { result: t`This isn't valid JSON.` } : {}),
        ...(ending !== undefined && "problem" in ending
          ? { [RETURNS]: rowWords(ending.problem) }
          : {}),
      };
      if (Object.keys(invalid).length > 0 || parsed === undefined) {
        return { invalid };
      }
      if (ending !== undefined && "fields" in ending) {
        return (await onSave(ending.fields, ending.renames))
          ? "saved"
          : "failed";
      }
      if (sameValue(parsed.value, held)) {
        return "saved";
      }
      return (await onSave({ result: parsed.value })) ? "saved" : "failed";
    },
  });
  const typed = autosave.edits.result;
  const asText = useWritten();
  const returnNothing = useReturnNothing();
  const result: FieldOf = {
    key: "result",
    label: t`What it returns`,
    look: "ending",
    read: () => jsonText(held),
    write: () => ({ fields: {} }),
  };
  const title = t({ message: "End", context: "where a workflow's run ends" });
  return (
    <EndingEditsContext value={endingEdits(autosave, returnsHeld, true)}>
      <InspectorFrame
        alerts={
          <>
            <Unsaved
              autosave={autosave}
              locked={locked}
              nameOf={(key) =>
                key === RETURNS ? t`Fields it returns` : result.label
              }
              typedIn={(key, text) =>
                key === RETURNS
                  ? undefined
                  : typedInstead(
                      result,
                      result.read({}),
                      text,
                      data,
                      i18n.locale
                    )
              }
            />
            <Problems problems={problems} />
          </>
        }
        head={
          <PanelHead
            actions={
              document.returns === undefined
                ? undefined
                : [
                    asText.items([result]),
                    returnNothing(autosave, document, asText.show),
                  ]
            }
            kind={{ icon: CheckIcon, label: endingOf(source), tone: "start" }}
            onClose={onClose}
            title={<PanelTitle title={title} />}
          />
        }
        label={title}
      >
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
            locked={autosave.held}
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
      </InspectorFrame>
    </EndingEditsContext>
  );
};
