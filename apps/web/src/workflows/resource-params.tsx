import { canonicalText, isRecord } from "@grasp-os/shared/json";
import type {
  WorkflowParamSetting,
  WorkflowParams,
} from "@grasp-os/shared/workflow-resources";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldContent,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldStatus,
} from "@grasp-os/ui/components/field";
import type { FieldStatusValue } from "@grasp-os/ui/components/field";
import { Input, SecretInput } from "@grasp-os/ui/components/input";
import { Switch } from "@grasp-os/ui/components/switch";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { GroupLine, SettingsGroup } from "../settings/section.tsx";
import { FieldParts } from "./field-parts.tsx";
import {
  fieldValueOf,
  isBlank,
  nextFieldBase,
  paramKindOf,
  paramParts,
  paramText,
  partsOf,
  withPart,
} from "./param-values.ts";
import type { FieldBase, ParamKind } from "./param-values.ts";
import { SampleFields } from "./sample-fields.tsx";
import { draftOf, sampleOf, shapeOfSchema } from "./sample-values.ts";
import type {
  SampleDraft,
  SampleFault,
  SampleResult,
  SampleShape,
} from "./sample-values.ts";
import { ScheduleFields } from "./schedule-fields.tsx";
import { blankOf } from "./trigger-inputs.ts";

// An independent workflow's parameters, as its current version declares
// them (GRA-674): for anyone with a role, each with whether a value is
// set and, unless it is sensitive, the value; for its builders, a field
// each to set it, or put it back to its default. Each save names the
// configuration revision it read, so a change someone else made since
// is never overwritten: core refuses it (`workflow.params_conflict`) and
// says to reload. At rest a row is its name and its value; Save comes with
// a change to save. With none set a row shows its default, marked so, or
// that it is required where it has none; core refuses to put that one back.
// A sensitive value is never shown, nor its default, only replaced.
// A list, a group and any other value of parts is filled in with ordinary
// fields (sample-fields.tsx), never as JSON, but for a sensitive one, whose
// parts would show what is typed, and one those fields can't show whole.

const styles = stylex.create({
  // A field, and under it why its text isn't a value and what to do with it.
  control: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    width: "100%",
    minWidth: 0,
  },
  // Beside its name, as wide as every row's control; a switch as wide as it is.
  column: {
    width: {
      default: `min(${size.fieldControlColumn}, 50cqi)`,
      [media.maxSm]: "100%",
    },
    maxWidth: "100%",
  },
  // The name's room: what its control leaves, or a line of its own over it on
  // a phone, where a switch still stands beside it.
  words: { flexBasis: { default: 0, [media.maxSm]: "100%" } },
  wordsBySwitch: { flexBasis: 0 },
  switched: {
    width: "auto",
    alignItems: "flex-end",
    marginInlineStart: "auto",
  },
  // The name with what it is beside it, which goes under it only where the
  // two don't fit.
  named: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    minWidth: 0,
  },
  parts: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  part: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  // A currency's three letters need no more room than this.
  currency: { flexGrow: 0, width: size.controlLg, flexShrink: 0 },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
  },
  invalid: {
    margin: 0,
    color: colors.destructive,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
});

/** What a parameter's field is filled in with. */
const control =
  "input:not([type=hidden]), textarea, select, [role=switch], [role=combobox]";

/** Where a parameter's row stands: saving, just saved, or at rest. */
const statusOf = (busy: boolean, saved: boolean): FieldStatusValue => {
  if (busy) {
    return "loading";
  }
  return saved ? "success" : "idle";
};

/** What saving one parameter sends: a value, or back to its default. */
type Change = { value: unknown } | { reset: true };

/** Whether `param` runs on its default, which the page may show. */
const showsDefault = ({
  set,
  hasDefault,
  sensitive,
}: WorkflowParamSetting): boolean => !set && hasDefault && !sensitive;

/** The kinds typed as text, whose default is their placeholder. */
const typedKinds: ReadonlySet<ParamKind> = new Set([
  "string",
  "number",
  "money",
]);

/**
 * What a field shows of `param` read at `revision`: never a sensitive
 * value. With none set, one that isn't typed as text (a switch, a choice, a
 * list, a schedule) shows its default as its value, as it has no
 * placeholder to say it.
 */
const baseOf = (
  kind: ParamKind,
  param: WorkflowParamSetting,
  revision: number
): FieldBase => {
  const { set, sensitive, value, defaultValue } = param;
  const asValue = showsDefault(param) && !typedKinds.has(kind);
  const shown = asValue ? defaultValue : value;
  return {
    text: (set && !sensitive) || asValue ? paramText(kind, shown) : "",
    checked: !sensitive && shown === true,
    set,
    revision,
  };
};

/** The default of `param` as its field's text, where that is what an empty field stands for. */
const defaultTextOf = (
  kind: ParamKind,
  param: WorkflowParamSetting
): string | undefined =>
  showsDefault(param) && typedKinds.has(kind)
    ? paramText(kind, param.defaultValue)
    : undefined;

/** A parameter's ordinary fields: what they ask for, what they start with, and the value they make. */
interface ParamFields {
  shape: SampleShape;
  start: SampleDraft;
  read: (draft: SampleDraft) => SampleResult;
}

/**
 * The ordinary fields that fill in `param`, holding the value whose JSON is
 * `text`, or empty without one. None for one a single control takes
 * (`paramKindOf`), a sensitive one, or one with nothing to fill in; nor for
 * a value the fields wouldn't give back as it is (one of an earlier
 * version, a moment with a timezone offset), so that a save never loses a part of
 * it nobody saw: that one stays JSON.
 */
const paramFieldsOf = (
  param: WorkflowParamSetting,
  text: string
): ParamFields | undefined => {
  if (param.sensitive || paramKindOf(param.schema) !== "json") {
    return undefined;
  }
  const asked = shapeOfSchema(param.schema);
  if (asked.kind === "fixed") {
    return undefined;
  }
  // One that may be empty is a group's only part, which a person takes out
  // and puts back.
  const wrapped = asked.spare === "null";
  const shape: SampleShape = wrapped
    ? { kind: "group", fields: [{ name: param.name, shape: asked }] }
    : asked;
  const read = (draft: SampleDraft): SampleResult => {
    const made = sampleOf(shape, draft);
    return wrapped && made.ok && isRecord(made.value)
      ? { ok: true, value: made.value[param.name] }
      : made;
  };
  if (text === "") {
    return { shape, start: blankOf(shape), read };
  }
  const value: unknown = JSON.parse(text);
  const start = draftOf(shape, wrapped ? { [param.name]: value } : value);
  const made = start === undefined ? undefined : read(start);
  return start !== undefined &&
    made?.ok === true &&
    canonicalText(made.value) === canonicalText(value)
    ? { shape, start, read }
    : undefined;
};

/** What `setParams` takes for `change` of parameter `name`, read at `revision`. */
const changeInput = (name: string, revision: number, change: Change) =>
  "reset" in change
    ? { expectedRevision: revision, values: {}, reset: [name] }
    : { expectedRevision: revision, values: { [name]: change.value } };

/** Why what is typed in a field is no value, in words that say what to type. */
const useInvalidWords = (): ((kind: ParamKind) => string) => {
  const { t } = useLingui();
  return (kind) => {
    if (kind === "number") {
      return t`Type a number.`;
    }
    return kind === "money"
      ? t`Type an amount, such as 100.00, and a currency, such as EUR.`
      : t`That isn't a value this setting takes.`;
  };
};

/** Money's field: an input for its amount and one for its currency. */
const MoneyInput = ({
  editable,
  text,
  defaultText,
  errorId,
  onText,
}: {
  editable: boolean;
  text: string;
  /** Its default's parts, which show while it is empty; an example without one. */
  defaultText: string | undefined;
  errorId: string | undefined;
  onText: (text: string) => void;
}) => {
  const { t } = useLingui();
  const parts = partsOf(text);
  const labels: Record<string, string> = {
    amount: t`Amount`,
    currency: t`Currency`,
  };
  const example = partsOf(
    defaultText ?? paramText("money", { minorUnits: 500_000, currency: "EUR" })
  );
  return (
    <div {...stylex.props(styles.parts)}>
      {paramParts.money.map((part) => (
        <Input
          aria-describedby={errorId}
          aria-invalid={errorId !== undefined}
          aria-label={labels[part]}
          disabled={!editable}
          inputMode={part === "amount" ? "decimal" : undefined}
          key={part}
          style={part === "currency" ? styles.currency : styles.part}
          onValueChange={(value) => {
            onText(withPart(text, part, value));
          }}
          placeholder={example[part]}
          value={parts[part] ?? ""}
        />
      ))}
    </div>
  );
};

/** A parameter's field, as its kind takes a value. */
const ParamInput = ({
  kind,
  param,
  editable,
  text,
  checked,
  errorId,
  onText,
  onChecked,
}: {
  kind: ParamKind;
  param: WorkflowParamSetting;
  editable: boolean;
  text: string;
  checked: boolean;
  /** The error's element, while the text isn't a value. */
  errorId: string | undefined;
  onText: (text: string) => void;
  onChecked: (checked: boolean) => void;
}) => {
  const { t } = useLingui();
  const defaultText = defaultTextOf(kind, param);
  const replacing =
    param.sensitive && param.set
      ? t`Set. Type a new value to replace it.`
      : undefined;
  if (kind === "schedule") {
    const { cron = "", timeZone = "" } = partsOf(text);
    return (
      <ScheduleFields
        disabled={!editable}
        onChange={(next) => {
          onText(
            withPart(
              withPart(text, "cron", next.cron),
              "timeZone",
              next.timeZone
            )
          );
        }}
        value={{ cron, timeZone }}
      />
    );
  }
  if (kind === "money") {
    return (
      <MoneyInput
        defaultText={defaultText}
        editable={editable}
        errorId={errorId}
        onText={onText}
        text={text}
      />
    );
  }
  if (kind === "boolean") {
    return (
      <Switch
        checked={checked}
        disabled={!editable}
        aria-label={param.label}
        onCheckedChange={(next) => {
          onChecked(next);
        }}
      />
    );
  }
  // A sensitive value is masked whatever its kind, JSON included: what a
  // builder types to replace it is never shown.
  if (kind === "json" && !param.sensitive) {
    return (
      <Textarea
        aria-describedby={errorId}
        aria-invalid={errorId !== undefined}
        disabled={!editable}
        onValueChange={onText}
        placeholder={replacing ?? t`A JSON value`}
        value={text}
      />
    );
  }
  const placeholder =
    replacing ?? (kind === "json" ? t`A JSON value` : defaultText);
  // A sensitive value is a secret: masked, never offered to a password
  // manager, never read back by an agent.
  if (param.sensitive) {
    return (
      <SecretInput
        aria-describedby={errorId}
        aria-invalid={errorId !== undefined}
        disabled={!editable}
        inputMode={kind === "number" ? "decimal" : undefined}
        onValueChange={onText}
        placeholder={placeholder}
        value={text}
      />
    );
  }
  return (
    <Input
      aria-describedby={errorId}
      aria-invalid={errorId !== undefined}
      disabled={!editable}
      inputMode={kind === "number" ? "decimal" : undefined}
      onValueChange={onText}
      placeholder={placeholder}
      value={text}
    />
  );
};

/** How a parameter's row says its name: beside its one control, over its parts, or in its fields themselves. */
type RowName = "beside" | "over" | "inside";

/**
 * A parameter's row: its name and its form. One of several inputs is a
 * group of its name, as each has a name of its own, unless its fields say
 * it (`inside`); its form says why core refused them, where a Field would.
 */
const ParamRow = ({
  label,
  marks,
  named,
  switched,
  failure,
  status,
  children,
}: {
  label: string;
  /** What it is, beside its name. */
  marks: ReactNode;
  named: RowName;
  /** Whether its control is a switch. */
  switched: boolean;
  failure: string | undefined;
  status: FieldStatusValue;
  children: ReactNode;
}) => {
  if (named === "inside") {
    return (
      <div {...stylex.props(styles.control)}>
        {children}
        <FieldStatus status={status} />
      </div>
    );
  }
  return named === "over" ? (
    <FieldParts label={label}>
      {children}
      <FieldStatus status={status} />
    </FieldParts>
  ) : (
    <Field
      orientation="responsive"
      {...(failure === undefined ? {} : { "data-invalid": true })}
    >
      <FieldContent style={switched ? styles.wordsBySwitch : styles.words}>
        <span {...stylex.props(styles.named)}>
          <FieldLabel>{label}</FieldLabel>
          {marks}
        </span>
        {failure === undefined ? null : <FieldError>{failure}</FieldError>}
      </FieldContent>
      {children}
      <FieldStatus status={status} />
    </Field>
  );
};

/** Where the row of a parameter of kind `kind`, filled in with `fields` if any, says its name. */
const rowNameOf = (
  kind: ParamKind,
  fields: ParamFields | undefined
): RowName => {
  if (fields === undefined) {
    return kind === "money" ? "over" : "beside";
  }
  // A group's parts are named each by itself; any other says its own name.
  return fields.shape.kind === "group" ? "over" : "inside";
};

/** What a parameter is, in a word: a value nobody is shown, one still to be set, or at its default; one that is set says so by its value. */
const ParamMarks = ({ param }: { param: WorkflowParamSetting }) => {
  const { t } = useLingui();
  return (
    <>
      {param.sensitive ? (
        <Badge size="sm" variant="warning">{t`Sensitive`}</Badge>
      ) : null}
      {param.set || param.hasDefault ? null : (
        <Badge size="sm" variant="warning">
          {t`Required`}
        </Badge>
      )}
      {!param.set && param.hasDefault ? (
        <Badge size="sm" variant="secondary">{t`Default`}</Badge>
      ) : null}
    </>
  );
};

/** What stands beside a parameter's name; null for one with nothing to say. */
const marksOf = (param: WorkflowParamSetting): ReactNode =>
  param.sensitive || !param.set ? <ParamMarks param={param} /> : null;

/** What a builder can do with a parameter's field now: save what they changed, or put it back to its default, where it has one; nothing at rest on its default. */
const ParamActions = ({
  param,
  editable,
  edited,
  busy,
  ready,
  marks,
  onReset,
}: {
  param: WorkflowParamSetting;
  editable: boolean;
  /** Whether its field was changed since it was read. */
  edited: boolean;
  busy: boolean;
  /** Its field holds a value to save. */
  ready: boolean;
  /** What it is, where its name has no room for that. */
  marks: ReactNode;
  onReset: () => void;
}) => {
  const { t } = useLingui();
  const saves = editable && edited;
  const resets = editable && param.set && param.hasDefault;
  return saves || resets || marks !== null ? (
    <div {...stylex.props(styles.actions)}>
      {marks}
      {resets ? (
        <Button
          disabled={busy}
          onClick={onReset}
          size="xs"
          type="button"
          variant="ghost"
        >
          {t`Use the default`}
        </Button>
      ) : null}
      {saves ? (
        <Button disabled={busy || !ready} size="xs" type="submit">
          {t`Save`}
        </Button>
      ) : null}
    </div>
  ) : null;
};

/** What a parameter's own field holds, and whether what is typed is no value. */
const typedIn = (
  kind: ParamKind,
  held: Parameters<typeof fieldValueOf>[1]
): { read: { value: unknown } | undefined; invalid: boolean } => {
  const read = fieldValueOf(kind, held);
  return {
    read,
    // A schedule's own fields say what is still to be chosen.
    invalid:
      read === undefined && kind !== "schedule" && !isBlank(kind, held.text),
  };
};

/** What a parameter's ordinary fields hold once something is filled in, and the one that can't be sent. */
const filledIn = (
  fields: ParamFields,
  draft: SampleDraft | undefined
): {
  read: { value: unknown } | undefined;
  fault: SampleFault | undefined;
} => {
  const made = draft === undefined ? undefined : fields.read(draft);
  return {
    read: made?.ok === true ? { value: made.value } : undefined,
    fault: made?.ok === false ? made : undefined,
  };
};

/**
 * The ordinary fields of a parameter that fits them. Text still to be saved
 * stays where it was typed, though the value saved before it would now fit;
 * fields being filled in stay those they started as (`text`), whatever
 * default a version published since brings.
 */
const fieldsNow = (
  param: WorkflowParamSetting,
  base: FieldBase,
  { text, draft }: { text: string; draft: SampleDraft | undefined }
): ParamFields | undefined =>
  draft === undefined && text !== base.text
    ? undefined
    : paramFieldsOf(param, text);

/** Whether a field that started as `base` was typed in or switched since, back again too. */
const isTouched = (
  base: FieldBase,
  held: { text: string; checked: boolean; toggled: boolean }
): boolean =>
  held.text !== base.text || held.checked !== base.checked || held.toggled;

/** What parameter `name` holds once `updated` was saved, `base` before that. */
const savedBase = (
  kind: ParamKind,
  name: string,
  base: FieldBase,
  updated: WorkflowParams
): FieldBase => {
  const saved = updated.params.find((each) => each.name === name);
  return saved === undefined
    ? { ...base, revision: updated.revision }
    : baseOf(kind, saved, updated.revision);
};

/**
 * Puts focus back in `form` once what was asked `from` there settled: on
 * that very control, or, where it went or is out of use, on what the
 * parameter is filled in with, or, with no field left (a list put back to
 * an empty one), on the first button there is: Add item. Only while focus is still in the form, or
 * nowhere since the controls were out of use: never taken from where the
 * person went meanwhile.
 */
const returnFocus = (
  form: HTMLFormElement | null,
  from: HTMLElement | null
): void => {
  const { activeElement, body } = document;
  if (
    form === null ||
    from === null ||
    !(
      activeElement === null ||
      activeElement === body ||
      form.contains(activeElement)
    )
  ) {
    return;
  }
  const to =
    form.contains(from) && !from.matches(":disabled")
      ? from
      : (form.querySelector<HTMLElement>(control) ??
        form.querySelector<HTMLElement>("button:not(:disabled)"));
  to?.focus();
};

const ParamField = ({
  workflow,
  revision,
  param,
  editable,
  onSaved,
}: {
  workflow: string;
  revision: number;
  param: WorkflowParamSetting;
  editable: boolean;
  onSaved: (params: WorkflowParams) => void;
}) => {
  const { busy, failure, run } = useCoreAction();
  const form = useRef<HTMLFormElement>(null);
  const invalidWords = useInvalidWords();
  const kind = paramKindOf(param.schema, param.sensitive);
  const fresh = baseOf(kind, param, revision);
  // What the field shows came from, its revision the one its save names.
  const [base, setBase] = useState(fresh);
  const [text, setText] = useState(fresh.text);
  const [checked, setChecked] = useState(fresh.checked);
  const [toggled, setToggled] = useState(false);
  // What is filled in in its ordinary fields, once something is.
  const [draft, setDraft] = useState<SampleDraft>();
  const edited =
    isTouched(base, { text, checked, toggled }) || draft !== undefined;
  const taken = nextFieldBase(base, fresh, {
    edited,
    sensitive: param.sensitive,
  });
  // Kept as it is, it isn't set again: an update made while rendering
  // renders again, and would for as long as the two differ.
  if (taken.base !== base) {
    setBase(taken.base);
  }
  if (taken.refill) {
    setText(fresh.text);
    setChecked(fresh.checked);
  }
  const [saved, setSaved] = useState(false);
  // What had focus in the row as its save or reset was asked for, and how
  // many of them settled: focus goes back once the row can be used again.
  const askedFrom = useRef<HTMLElement>(null);
  const [settled, setSettled] = useState(0);
  const returned = useEffectEvent(() => {
    returnFocus(form.current, askedFrom.current);
  });
  useEffect(() => {
    if (settled > 0) {
      returned();
    }
  }, [settled]);
  const id = `param-${param.name}`;
  const fields = fieldsNow(param, base, { text, draft });
  const filled = fields === undefined ? undefined : filledIn(fields, draft);
  const typed = typedIn(kind, {
    text,
    checked,
    toggled,
    sensitive: param.sensitive,
  });
  const read = filled === undefined ? typed.read : filled.read;
  // Ordinary fields say themselves which of them can't be sent.
  const invalid = filled === undefined && typed.invalid;
  const save = async (change: Change): Promise<void> => {
    setSaved(false);
    const { activeElement } = document;
    askedFrom.current =
      activeElement instanceof HTMLElement &&
      form.current?.contains(activeElement) === true
        ? activeElement
        : null;
    const updated = await run(
      async (session) =>
        await session.workflowResources.setParams(
          workflow,
          changeInput(param.name, base.revision, change)
        )
    );
    setSettled((before) => before + 1);
    if (updated === undefined) {
      return;
    }
    onSaved(updated);
    // Shows what was saved, as read back (a sensitive value never is), at
    // the revision the save made.
    const after = savedBase(kind, param.name, base, updated);
    setBase(after);
    setSaved(true);
    setText(after.text);
    setChecked(after.checked);
    setToggled(false);
    setDraft(undefined);
  };
  const status = statusOf(busy, saved);
  const named = rowNameOf(kind, fields);
  const refusal = named === "beside" ? undefined : failure;
  const wrong = invalid ? invalidWords(kind) : refusal;
  const beside = named === "beside";
  // Out of use while a save of it is under way: what core answers takes the
  // place of what the row holds, so nothing newer may be typed meanwhile.
  const usable = editable && !busy;
  const marks = marksOf(param);
  return (
    <ParamRow
      failure={failure}
      label={param.label}
      marks={marks}
      named={named}
      switched={kind === "boolean"}
      status={status}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          // Enter saves only what Save would: an untouched field holds
          // nothing to set, not an empty value.
          if (usable && edited && read !== undefined) {
            void save(read);
          }
        }}
        ref={form}
        {...stylex.props(
          styles.control,
          beside && styles.column,
          kind === "boolean" && styles.switched
        )}
      >
        {fields === undefined ? (
          <ParamInput
            checked={checked}
            editable={usable}
            errorId={wrong === undefined ? undefined : `${id}-error`}
            kind={kind}
            onChecked={(next) => {
              setChecked(next);
              setToggled(true);
              setSaved(false);
            }}
            onText={(next) => {
              setText(next);
              setSaved(false);
            }}
            param={param}
            text={text}
          />
        ) : (
          <SampleFields
            disabled={!usable}
            draft={draft ?? fields.start}
            fault={filled?.fault}
            name={param.label}
            onChange={(next) => {
              setDraft(next);
              setSaved(false);
            }}
            shape={fields.shape}
          />
        )}
        {wrong === undefined ? null : (
          <p
            id={`${id}-error`}
            role={invalid ? undefined : "alert"}
            {...stylex.props(styles.invalid)}
          >
            {wrong}
          </p>
        )}
        <ParamActions
          busy={busy}
          edited={edited}
          editable={editable}
          marks={beside ? null : marks}
          onReset={() => {
            void save({ reset: true });
          }}
          param={param}
          ready={read !== undefined}
        />
      </form>
    </ParamRow>
  );
};

/**
 * A parameter's row keeps what is typed in it as the page reads it again,
 * but for ordinary fields once a version asks for something else there:
 * what was filled in no longer fits.
 */
const rowKeyOf = ({ name, schema, sensitive }: WorkflowParamSetting): string =>
  paramKindOf(schema, sensitive) === "json"
    ? `${name} ${JSON.stringify(schema)}`
    : name;

export const ResourceParams = ({
  workflow,
  loaded,
  live,
  editable,
}: {
  workflow: string;
  loaded: WorkflowParams;
  /** Its live version; null before the first, which declares its parameters. */
  live: number | null;
  editable: boolean;
}) => {
  const { t } = useLingui();
  // What core returned for the last save here, or what the page loaded,
  // whichever is newer: its revision is the one the next save names. The
  // page loads again once a version is published, which may declare other
  // parameters: taken as it comes, unless a save here is newer. Each field
  // keeps what is typed in it.
  const [params, setParams] = useState(loaded);
  const [seen, setSeen] = useState(loaded);
  if (loaded !== seen) {
    setSeen(loaded);
    if (loaded.revision >= params.revision) {
      setParams(loaded);
    }
  }
  // Where parameters come from, in one line: its definition declares
  // them, which its builders change by asking Grasp in its chat.
  const empty = (() => {
    if (live === null) {
      return editable
        ? t`Publish it to change these settings.`
        : t`It isn't published yet.`;
    }
    return editable
      ? t`None yet. Ask Grasp in its chat to add one.`
      : t`Its live version has no settings.`;
  })();
  return (
    <SettingsGroup
      flush
      headOnEdge
      info={
        editable
          ? t`Values its builders set once for every run. A change applies to runs that start after it.`
          : t`Values its builders set once for every run. Only they can change them.`
      }
      title={t`Set for every run`}
    >
      {params.params.length === 0 ? (
        <GroupLine>{empty}</GroupLine>
      ) : (
        <FieldGroup controls="fit">
          {params.params.map((param) => (
            <ParamField
              editable={editable}
              key={rowKeyOf(param)}
              onSaved={setParams}
              param={param}
              revision={params.revision}
              workflow={workflow}
            />
          ))}
        </FieldGroup>
      )}
    </SettingsGroup>
  );
};
