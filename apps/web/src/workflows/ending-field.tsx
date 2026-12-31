import { isRecord } from "@grasp-os/shared/json";
import { Button } from "@grasp-os/ui/components/button";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { Text } from "@grasp-os/ui/components/text";
import {
  CheckIcon,
  Icon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";

import { formatList } from "../format.ts";
import type { Autosave } from "./autosave.tsx";
import { humanized } from "./canvas/step-words.ts";
import { stepRecordsOf } from "./draft-document.ts";
import {
  givenFields,
  isOptional,
  resultFor,
  unchosenIn,
} from "./early-ends.ts";
import type { Renames } from "./early-ends.ts";
import { AddButton, Section, toolInk } from "./field-parts.tsx";
import { useFocusLanding } from "./focus-landing.ts";
import { useValueKindWords } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import { endsBefore } from "./never-runs.ts";
import {
  OutputFields,
  fieldsOfRows,
  outputRowsIn,
  outputRowsOf,
  outputText,
  renamesIn,
  rowsOnward,
  withNewRow,
} from "./output-fields.tsx";
import type { RowProblem } from "./output-fields.tsx";
import { ValueEditor, isDetails } from "./value-editor.tsx";
import type { OnValue } from "./value-editor.tsx";

// What a run returns where it finishes: at a Finish step, or at End. The
// workflow says once which fields it returns (`returns`), and each place it
// finishes gives each of them a value of its own. Both are set where it
// finishes: its values, and behind Edit fields the fields themselves, the
// rows that say what an Ask AI step answers in. A change of the fields
// reaches End and every Finish step at once (`withEarlyEnds`), End's own
// values made to fit (`resultFor`), whether or not a run ever comes to End.

const styles = stylex.create({
  // Its values, each one's tools quiet (field-parts.tsx `toolInk`).
  fields: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  // What it finishes with while it returns nothing, and the one way on.
  empty: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["3"],
  },
});

/** What End's panel and a Finish step's save of the workflow: what it returns and End's result, together (none removes both). */
export interface EndFields {
  result?: unknown;
  returns?: unknown;
}

/**
 * Saves `fields` of the workflow, with the fields `renames` names renamed,
 * and at a Finish step its own fields `step` first, in one change of the
 * draft: whether it went through.
 */
export type SaveEnd = (
  fields: EndFields,
  renames?: Renames,
  step?: Readonly<Record<string, unknown>>
) => Promise<boolean>;

/**
 * How the panel round it changes the fields the workflow returns, kept by
 * its autosave (autosave.tsx) as the rows of `returns`; none where its
 * reader can't.
 */
export interface EndingEdits {
  /** It is End's own panel, not a Finish step's. */
  isEnd: boolean;
  /** The rows, as typed or as the draft has them (`outputText`). */
  text: string;
  /** They can't be saved as they are: each row that keeps them from it says why. */
  invalid: boolean;
  /** Someone else's change holds the draft. */
  locked: boolean;
  handleText: (text: string) => void;
  /** Writes them and saves them at once: a kind picked, a field added or removed. */
  handleCommit: (text: string) => void;
  handleLeave: () => void;
  /** Does `action` once what is typed is saved, `text` written in the rows first. */
  handleAfter: (action: () => void, text?: string) => void;
}

export const EndingEditsContext = createContext<EndingEdits | undefined>(
  undefined
);

/** The key the rows of the fields the workflow returns are kept by, in a panel's autosave: never a step's own field. */
export const RETURNS = "/returns";

/**
 * The rows of the fields the workflow `document` returns, as `outputText`
 * writes them: none where it returns nothing. What it returns that is no
 * fields (one value) is no rows either, but isn't nothing, so it reads
 * otherwise: a change between the two is a change of what it returns.
 */
export const returnsText = (
  document: Readonly<Record<string, unknown>>
): string => {
  const { returns } = document;
  const rows = outputRowsOf(returns);
  return rows === undefined && returns !== undefined
    ? JSON.stringify({ returns })
    : outputText(rows ?? []);
};

/** What is typed on in field `key` over `saved`, once that is saved (autosave.tsx `onward`): renames of rows go on from the names saved. */
export const returnsOnward = (
  key: string,
  text: string,
  saved: string
): string => (key === RETURNS ? rowsOnward(text, saved) : text);

/** How the panel's `autosave` keeps the rows of what the workflow returns, `held` as the draft has them. */
export const endingEdits = (
  autosave: Autosave,
  held: string,
  isEnd: boolean
): EndingEdits => ({
  isEnd,
  text: autosave.edits[RETURNS] ?? held,
  invalid: autosave.invalid[RETURNS] !== undefined,
  locked: autosave.held,
  handleText: (text) => {
    autosave.type({ [RETURNS]: text });
  },
  handleCommit: (text) => {
    autosave.type({ [RETURNS]: text });
    void autosave.save({ [RETURNS]: text });
  },
  handleLeave: autosave.handleLeave,
  handleAfter: (action, text) => {
    autosave.handleAfter(action, text === undefined ? {} : { [RETURNS]: text });
  },
});

/**
 * What the rows of `text` change of the workflow `was`: what it returns,
 * End's result made to fit, and the fields renamed; none where it returns
 * those already; or why they can't be saved. No rows return nothing.
 */
export const endChangeIn = (
  text: string,
  was: { readonly returns?: unknown; readonly result?: unknown }
):
  | { fields: EndFields; renames: Renames }
  | { problem: RowProblem }
  | undefined => {
  const rows = outputRowsIn(text) ?? [];
  const { returns } = was;
  if (rows.length === 0) {
    return returns === undefined
      ? undefined
      : {
          fields: { returns: undefined, result: undefined },
          renames: new Map(),
        };
  }
  const made = fieldsOfRows(rows);
  if ("problem" in made) {
    return made;
  }
  const before = givenFields(returns);
  // Rows keep each field's descriptor as the draft has it.
  if (
    before !== undefined &&
    JSON.stringify(made.fields) === JSON.stringify(before)
  ) {
    return undefined;
  }
  const said = before !== undefined && isRecord(returns) ? returns : {};
  const declared = { ...said, kind: "object", fields: made.fields };
  const renames = renamesIn(rows, before ?? {});
  return {
    fields: { returns: declared, result: resultFor(declared, was, renames) },
    renames,
  };
};

/** Whether `result` shows as one value, not a value for each field `returns` names: one Grasp wrote that these fields wouldn't show whole. */
export const showsWhole = (result: unknown, returns: unknown): boolean => {
  const fields = givenFields(returns);
  return (
    fields === undefined ||
    (result !== undefined && !isDetails(result)) ||
    Object.keys(isDetails(result) ? result : {}).some(
      (name) => !Object.hasOwn(fields, name)
    )
  );
};

/**
 * Return nothing, in the menu of the panel whose `autosave` keeps the
 * `result` a run returns, of what the workflow `returns`: for one value, or
 * what shows as one. Fields have it behind Edit fields, at their foot.
 */
export const useReturnNothing = (): ((
  autosave: Autosave,
  ending: { readonly returns?: unknown; readonly result?: unknown },
  /** Shows the result as its formula, or no longer. */
  onWritten: (key: string, asked: boolean) => void
) => DropdownMenuMoreItem[]) => {
  const { t } = useLingui();
  return (autosave, { returns, result }, onWritten) =>
    returns === undefined || !showsWhole(result, returns)
      ? []
      : [
          {
            label: t`Return nothing`,
            icon: TrashIcon,
            variant: "destructive",
            disabled: autosave.held,
            onSelect: () => {
              // As typed: what was typed in either is written over, and the
              // save goes in turn. Once it is through, there is no value to
              // edit as a formula: what returns data shows in its place.
              autosave.handleAfter(
                () => {
                  onWritten("result", false);
                },
                { result: "", [RETURNS]: outputText([]) }
              );
            },
          },
        ];
};

/** `details` with `value` as `name`, or without it for none. */
const withGiven = (
  details: Readonly<Record<string, unknown>>,
  name: string,
  value: unknown
): Record<string, unknown> => {
  const next = { ...details, [name]: value };
  if (value === undefined) {
    Reflect.deleteProperty(next, name);
  }
  return next;
};

/**
 * One value returned, by its name whatever it holds: a list's items and
 * details set in under it. Text left blank gives nothing, unless it may not
 * be left out where it must be given (`keepsBlank`), and nothing is
 * returned only as someone says so (Leave empty, on its name's line).
 */
const GivenValue = ({
  value,
  type,
  label,
  data,
  locked,
  keepsBlank,
  tools,
  onGive,
  onLeave,
}: {
  value: unknown;
  /** What the workflow says it is. */
  type: unknown;
  label: string;
  data: readonly ShownData[];
  locked: boolean;
  /** Text left blank stays, empty: End always gives what may not be left out. */
  keepsBlank: boolean;
  /** More on its name's line, after Leave empty. */
  tools?: ReactNode;
  /** Writes it; undefined leaves it out. */
  onGive: OnValue;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  // Text just asked for has its field, though it holds nothing yet.
  const [isAsked, setIsAsked] = useState(false);
  const declared = isRecord(type) ? type : {};
  const isText = declared.kind === "string" || isAsked;
  const nothing = declared.nullable === true ? null : undefined;
  const leave =
    (nothing === null || isOptional(type)) && value !== nothing ? (
      <AddButton
        aria-label={t`Leave ${label} empty`}
        compact
        disabled={locked}
        icon={XIcon}
        inline
        onClick={() => {
          setIsAsked(false);
          onGive(nothing, true);
        }}
      >
        {t`Leave empty`}
      </AddButton>
    ) : null;
  return (
    <ValueEditor
      data={data}
      label={label}
      locked={locked}
      named
      onLeave={onLeave}
      onValue={(next, now) => {
        setIsAsked(next === "" || isAsked);
        onGive(next === "" && !keepsBlank ? undefined : next, now);
      }}
      tools={
        tools === undefined ? (
          leave
        ) : (
          <>
            {leave}
            {tools}
          </>
        )
      }
      value={value === undefined && isText ? "" : value}
    />
  );
};

/** That End and the Finish steps share the fields, where more than one place returns them; none where only this one does. */
const useSharedWords = (): ((document: Record<string, unknown>) => string) => {
  const { t } = useLingui();
  return (document) => {
    const finishes = stepRecordsOf(document).filter(
      ({ type }) => type === "end"
    ).length;
    if (endsBefore(document)) {
      return finishes < 2
        ? ""
        : plural(finishes, {
            one: "Shared across # Finish step.",
            other: "Shared across all # Finish steps.",
          });
    }
    return finishes === 0
      ? ""
      : t`End and every Finish step return these fields.`;
  };
};

/**
 * The fields the workflow returns, as rows to rename, retype, add and
 * remove (`OutputFields`), kept by the panel's autosave (`edits`): each
 * change saved as it is made, a name as it is left. Done closes them once
 * that is saved; none left, they return nothing, and say so: Add field is
 * then the way to return data, and Return nothing, which would do what is
 * done already, isn't offered. `fresh` is a row added as they opened;
 * `done` is for focus to land on Done.
 */
const FieldsEditor = ({
  document,
  edits,
  fresh,
  done,
  onDone,
}: {
  document: Record<string, unknown>;
  edits: EndingEdits;
  fresh?: string;
  done: Ref<HTMLButtonElement>;
  onDone: () => void;
}) => {
  const { t } = useLingui();
  const kindOf = useValueKindWords();
  const sharedOf = useSharedWords();
  const shared = sharedOf(document);
  const returnsNothing =
    (outputRowsIn(edits.text) ?? []).length === 0 &&
    document.returns === undefined;
  return (
    <Section
      label={t`Fields it returns`}
      tools={
        <Button
          disabled={edits.locked}
          onClick={() => {
            edits.handleAfter(onDone);
          }}
          ref={done}
          size="xs"
          type="button"
          variant="secondary"
        >
          <Icon icon={CheckIcon} />
          {t`Done`}
        </Button>
      }
    >
      {shared === "" ? null : (
        <Text color="muted" size="sm">
          {shared}
        </Text>
      )}
      <OutputFields
        empty={t`It returns nothing. Add a field to return data.`}
        flagged={edits.invalid}
        // At the foot, far from Done, so a press meant for that never takes
        // every field away.
        foot={
          returnsNothing ? undefined : (
            <AddButton
              destructive
              disabled={edits.locked}
              icon={TrashIcon}
              onClick={() => {
                edits.handleAfter(onDone, outputText([]));
              }}
            >
              {t`Return nothing`}
            </AddButton>
          )
        }
        fresh={fresh}
        kindWords={kindOf}
        locked={edits.locked}
        onCommit={edits.handleCommit}
        onLeave={edits.handleLeave}
        onText={edits.handleText}
        text={edits.text}
      />
    </Section>
  );
};

/**
 * What the run returns where it finishes (a Finish step, or End): a value
 * for each field the workflow returns, filled in here (`result`), and
 * behind Edit fields the fields themselves. Returning nothing yet, the one
 * way on is Return data, which opens the fields with a first one to name.
 */
export const EndingField = ({
  result,
  document,
  label,
  data,
  locked,
  onValue,
  onLeave,
}: {
  result: unknown;
  /** The workflow: what it returns, End's result, its Finish steps. */
  document: Record<string, unknown>;
  /** What it is called, where it shows as one value. */
  label: string;
  data: readonly ShownData[];
  locked: boolean;
  onValue: OnValue;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  const edits = use(EndingEditsContext);
  const sharedOf = useSharedWords();
  // While the fields are edited: the one added as they opened, if any.
  const [editing, setEditing] = useState<{ fresh?: string }>();
  // Each time they open or close by a button, focus lands on what shows in
  // its place: Done, or what opens them again.
  const [turns, setTurns] = useState<number>();
  const tool = useRef<HTMLButtonElement>(null);
  useFocusLanding(turns, () => tool.current);
  const { returns } = document;
  if (edits !== undefined && editing !== undefined) {
    return (
      <FieldsEditor
        document={document}
        done={tool}
        edits={edits}
        fresh={editing.fresh}
        onDone={() => {
          setEditing(undefined);
          setTurns((turns ?? 0) + 1);
        }}
      />
    );
  }
  if (returns === undefined) {
    return (
      <div {...stylex.props(styles.empty)}>
        <Text color="muted" size="sm">
          {edits?.isEnd === true
            ? t`The workflow finishes here without returning data.`
            : t`This step finishes the workflow without returning data.`}
        </Text>
        {edits === undefined ? null : (
          <Button
            disabled={locked}
            onClick={() => {
              // Open once it returns a first field, there to be named.
              const made = withNewRow([]);
              edits.handleAfter(() => {
                setEditing({ fresh: made.key });
              }, outputText(made.rows));
            }}
            ref={tool}
            size="sm"
            type="button"
            variant="outline"
          >
            <Icon icon={PlusIcon} />
            {t`Return data`}
          </Button>
        )}
      </div>
    );
  }
  const shared = { data, locked, onLeave };
  const keepsBlank = (type: unknown): boolean =>
    edits?.isEnd === true && !isOptional(type);
  const fields = givenFields(returns);
  const missing = unchosenIn(result, returns);
  const names = formatList(
    missing.map((name) => (name === "" ? label : humanized(name)))
  );
  const needed =
    missing.length === 0 ? null : (
      <Text color="muted" size="sm">
        {t`Still needed before it can run: ${names}.`}
      </Text>
    );
  const editFields =
    edits === undefined || fields === undefined ? undefined : (
      <AddButton
        compact
        disabled={locked}
        icon={PencilIcon}
        inline
        onClick={() => {
          setEditing({});
          setTurns((turns ?? 0) + 1);
        }}
        ref={tool}
      >
        {t`Edit fields`}
      </AddButton>
    );
  // One value, or one Grasp wrote that these details wouldn't show whole:
  // its fields still to edit, where it has them.
  if (fields === undefined || showsWhole(result, returns)) {
    return (
      <>
        <GivenValue
          {...shared}
          keepsBlank={keepsBlank(returns)}
          label={label}
          onGive={onValue}
          tools={editFields}
          type={returns}
          value={result}
        />
        {needed}
      </>
    );
  }
  const details = isDetails(result) ? result : {};
  const note = edits?.isEnd === true ? sharedOf(document) : "";
  return (
    <Section label={label} tools={editFields}>
      {note === "" ? null : (
        <Text color="muted" size="sm">
          {note}
        </Text>
      )}
      <div {...stylex.props(toolInk.quiet, styles.fields)}>
        {Object.entries(fields).map(([name, type]) => (
          <GivenValue
            {...shared}
            keepsBlank={keepsBlank(type)}
            key={name}
            label={humanized(name)}
            onGive={(next, now) => {
              onValue(withGiven(details, name, next), now);
            }}
            type={type}
            value={details[name]}
          />
        ))}
        {needed}
      </div>
    </Section>
  );
};
