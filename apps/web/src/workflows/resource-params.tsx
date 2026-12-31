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
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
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
// says to reload. A sensitive value is never shown, only replaced.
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
  parts: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  part: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  // A currency's three letters need no more room than this.
  currency: { flexGrow: 0, width: size.controlLg, flexShrink: 0 },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  invalid: {
    margin: 0,
    color: colors.destructive,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
});

/** Where a parameter's row stands: saving, just saved, or at rest. */
const statusOf = (busy: boolean, saved: boolean): FieldStatusValue => {
  if (busy) {
    return "loading";
  }
  return saved ? "success" : "idle";
};

/** What saving one parameter sends: a value, or back to its default. */
type Change = { value: unknown } | { reset: true };

/** What a field shows of `param` read at `revision`: never a sensitive value. */
const baseOf = (
  kind: ParamKind,
  param: WorkflowParamSetting,
  revision: number
): FieldBase => ({
  text: param.set && !param.sensitive ? paramText(kind, param.value) : "",
  checked: !param.sensitive && param.value === true,
  revision,
});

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
      : t`That isn't a value this parameter takes.`;
  };
};

/** Money's field: an input for its amount and one for its currency. */
const MoneyInput = ({
  editable,
  text,
  errorId,
  onText,
}: {
  editable: boolean;
  text: string;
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
    paramText("money", { minorUnits: 500_000, currency: "EUR" })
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
    replacing ?? (kind === "json" ? t`A JSON value` : undefined);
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
  named,
  failure,
  status,
  children,
}: {
  label: string;
  named: RowName;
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
      <FieldContent>
        <FieldLabel>{label}</FieldLabel>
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

/** What a builder does with a parameter's field, and what it is. */
const ParamActions = ({
  param,
  editable,
  busy,
  ready,
  onReset,
}: {
  param: WorkflowParamSetting;
  editable: boolean;
  busy: boolean;
  /** Its field holds a value to save. */
  ready: boolean;
  onReset: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.actions)}>
      {editable ? (
        <>
          <Button disabled={busy || !ready} size="sm" type="submit">
            {t`Save`}
          </Button>
          {param.set ? (
            <Button
              disabled={busy}
              onClick={onReset}
              size="sm"
              type="button"
              variant="outline"
            >
              {t`Use the default`}
            </Button>
          ) : null}
        </>
      ) : null}
      {param.sensitive ? (
        <Badge size="sm" variant="warning">{t`Sensitive`}</Badge>
      ) : null}
      {param.set ? null : <Badge size="sm">{t`Default`}</Badge>}
    </div>
  );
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
  if (fresh.revision !== base.revision) {
    const next = nextFieldBase(base, fresh, {
      edited:
        text !== base.text ||
        checked !== base.checked ||
        toggled ||
        draft !== undefined,
      sensitive: param.sensitive,
    });
    // Kept as it is, it isn't set again: an update made while rendering
    // renders again, and would for as long as the revisions differ.
    if (next.base !== base) {
      setBase(next.base);
    }
    if (next.refill) {
      setText(fresh.text);
      setChecked(fresh.checked);
    }
  }
  const [saved, setSaved] = useState(false);
  // Whether anything was typed since the save on its way was sent: that
  // stays, still to be saved.
  const typedSince = useRef(false);
  const edited = (): void => {
    typedSince.current = true;
    setSaved(false);
  };
  const id = `param-${param.name}`;
  // Text still to be saved stays where it was typed, though the value saved
  // before it would now fit ordinary fields.
  const fields =
    draft === undefined && text !== base.text
      ? undefined
      : paramFieldsOf(param, base.text);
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
    typedSince.current = false;
    const updated = await run(
      async (session) =>
        await session.workflowResources.setParams(
          workflow,
          changeInput(param.name, base.revision, change)
        )
    );
    if (updated === undefined) {
      return;
    }
    onSaved(updated);
    // Shows what was saved, as read back (a sensitive value never is), at
    // the revision the save made.
    const savedParam = updated.params.find(({ name }) => name === param.name);
    const after =
      savedParam === undefined
        ? { ...base, revision: updated.revision }
        : baseOf(kind, savedParam, updated.revision);
    setBase(after);
    if (typedSince.current) {
      return;
    }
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
  return (
    <ParamRow
      failure={failure}
      label={param.label}
      named={named}
      status={status}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (read !== undefined) {
            void save(read);
          }
        }}
        {...stylex.props(styles.control)}
      >
        {fields === undefined ? (
          <ParamInput
            checked={checked}
            editable={editable}
            errorId={wrong === undefined ? undefined : `${id}-error`}
            kind={kind}
            onChecked={(next) => {
              setChecked(next);
              setToggled(true);
              edited();
            }}
            onText={(next) => {
              setText(next);
              edited();
            }}
            param={param}
            text={text}
          />
        ) : (
          <SampleFields
            disabled={!editable}
            draft={draft ?? fields.start}
            fault={filled?.fault}
            name={param.label}
            onChange={(next) => {
              setDraft(next);
              edited();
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
          editable={editable}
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
        ? t`Publish it to set its parameters.`
        : t`It isn't published yet.`;
    }
    return editable
      ? t`None yet. Ask Grasp in its chat to add one.`
      : t`Its live version has no parameters.`;
  })();
  return (
    <SettingsGroup
      flush
      info={
        editable
          ? t`Values its builders set once for every run. A change applies to runs that start after it.`
          : t`Values its builders set once for every run. Only they can change them.`
      }
      title={t`Parameters`}
    >
      {params.params.length === 0 ? (
        <GroupLine>{empty}</GroupLine>
      ) : (
        <FieldGroup>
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
