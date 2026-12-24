import type { WorkflowActionInput } from "@grasp-os/shared/workflow-actions";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";

import { formatList } from "../format.ts";
import { LoadingLines } from "../frame/page-states.tsx";
import {
  actionFieldsOf,
  filesIn,
  itemsOf,
  missingIn,
  showAll,
  valueAt,
  withValueAt,
  wrapped,
} from "./action-fields.ts";
import type { ActionField } from "./action-fields.ts";
import { AppFunctionAccess } from "./app-function-access.tsx";
import { humanized } from "./canvas/step-words.ts";
import { AddButton, FieldParts, RemoveButton } from "./field-parts.tsx";
import { DataPicker, InsertData } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import { NumberBox } from "./number-box.tsx";
import { unfinishedIn } from "./typed-number.ts";
import { DataButton, ValueEditor } from "./value-editor.tsx";
import type { OnValue } from "./value-editor.tsx";
import { appAliasOf, settled, useActions } from "./workflow-actions.ts";
import type { WorkflowActionCall } from "./workflow-actions.ts";

// What a step gives an app's action, the run's files or a Grasp App's
// function: a field for each thing it asks for (action-fields.ts), by its
// name and of its kind, those it needs first and the others added when
// wanted. Anything a draft holds that the fields wouldn't show (Grasp's
// chat may write any request) shows as plain values instead, so nothing in
// it is hidden or lost.

const styles = stylex.create({
  fields: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["1"],
  },
});

interface ActionFieldsProps {
  /** What the step calls (`callOf`): its fields come from it. */
  call: WorkflowActionCall | undefined;
  /** The workflow, where it may ask for access to an App's function. */
  workflow?: string | undefined;
  /** What it is given now, as the draft holds it. */
  value: unknown;
  /** Its name, where it shows as plain values. */
  label: string;
  data: readonly ShownData[];
  document: Readonly<Record<string, unknown>>;
  locked: boolean;
  onValue: OnValue;
  onLeave: () => void;
}

/** What every field's control takes. */
interface ControlProps {
  field: ActionField;
  value: unknown;
  data: readonly ShownData[];
  /** The run's files, each read by its ID. */
  files: readonly ShownData[];
  locked: boolean;
  onValue: OnValue;
  onLeave: () => void;
}

/** What a file is saved as, in words; any other choice as its app writes it, made readable. */
const useChoiceWords = (): ((value: string) => string) => {
  const { t } = useLingui();
  const words = new Map([
    ["text/plain", t`Plain text`],
    ["text/csv", "CSV"],
    ["text/markdown", "Markdown"],
    ["application/json", "JSON"],
  ]);
  return (value) => words.get(value) ?? humanized(value);
};

/** One of a few values, or none where the action can do without. */
const ChoiceField = ({ field, value, locked, onValue }: ControlProps) => {
  const { t } = useLingui();
  const wordsOf = useChoiceWords();
  const yes = field.kind === "yes";
  const options = yes
    ? [
        { value: "true", label: t({ message: "Yes", context: "an answer" }) },
        { value: "false", label: t({ message: "No", context: "an answer" }) },
      ]
    : field.values.map((each) => ({ value: each, label: wordsOf(each) }));
  return (
    <FieldParts description={field.about} label={field.label}>
      <NativeSelect
        aria-label={field.label}
        disabled={locked}
        onChange={(event) => {
          const next = event.target.value;
          const chosen = yes ? next === "true" : next;
          onValue(next === "" ? undefined : chosen, true);
        }}
        value={
          typeof value === "string" || typeof value === "boolean"
            ? String(value)
            : ""
        }
      >
        {value === undefined || !field.required ? (
          <NativeSelectOption value="">
            {field.required ? t`Choose…` : t`Not set`}
          </NativeSelectOption>
        ) : null}
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </FieldParts>
  );
};

const NumberField = ({ field, value, data, locked, onValue }: ControlProps) => (
  <FieldParts description={field.about} label={field.label}>
    <NumberBox
      label={field.label}
      locked={locked}
      onValue={(next, now) => {
        // Emptied, it is no number half typed but none.
        onValue(unfinishedIn(next) === "" ? undefined : next, now);
      }}
      value={
        typeof value === "number" || typeof value === "string" ? value : ""
      }
    />
    <span>
      <InsertData
        data={data.filter(({ only }) => only !== "rule")}
        field={() => null}
        label={field.label}
        locked={locked}
        onPick={(item) => {
          onValue({ $expr: item.expression }, true);
        }}
      />
    </span>
  </FieldParts>
);

/** That the run has no file to give, and what to do. */
const NoFiles = () => {
  const { t } = useLingui();
  return (
    <Text color="muted" size="sm">
      {t`No file to use yet. Add a file to what starts the workflow, or a step before this one that gets or saves one.`}
    </Text>
  );
};

const fileOf = (
  files: readonly ShownData[],
  value: unknown
): ShownData | undefined =>
  files.find(({ expression }) => valueAt(value, ["$expr"]) === expression);

/** A file the run has by then. */
const FileField = ({ field, value, files, locked, onValue }: ControlProps) => {
  const { t } = useLingui();
  return (
    <FieldParts description={field.about} label={field.label}>
      {files.length === 0 ? (
        <NoFiles />
      ) : (
        <DataButton
          data={files}
          item={fileOf(files, value)}
          label={field.label}
          locked={locked}
          onPick={(item) => {
            onValue({ $expr: item.expression }, true);
          }}
          placeholder={t`Choose a file`}
        />
      )}
    </FieldParts>
  );
};

/** Files of the run, one by one. */
const FilesField = ({ field, value, files, locked, onValue }: ControlProps) => {
  const { t } = useLingui();
  const items = itemsOf(value, field.wrap) ?? [];
  const put = (next: readonly unknown[]) => {
    onValue(next.length === 0 ? undefined : wrapped(next, field.wrap), true);
  };
  return (
    <FieldParts description={field.about} label={field.label}>
      {items.map((item, index) => {
        const file = fileOf(files, item);
        const position = index + 1;
        const name = file?.label ?? t`File ${position}`;
        return (
          <div key={index} {...stylex.props(styles.row)}>
            <DataButton
              data={files}
              item={file}
              label={field.label}
              locked={locked}
              onPick={(picked) => {
                put(items.with(index, { $expr: picked.expression }));
              }}
              placeholder={t`A file that isn't there now`}
            />
            <RemoveButton
              label={t`Remove ${name}`}
              locked={locked}
              onRemove={() => {
                put(items.toSpliced(index, 1));
              }}
            />
          </div>
        );
      })}
      {files.length === 0 ? (
        <NoFiles />
      ) : (
        <DataPicker
          align="start"
          data={files}
          locked={locked}
          onPick={(picked) => {
            put([...items, { $expr: picked.expression }]);
          }}
          trigger={<AddButton disabled={locked}>{t`Add a file`}</AddButton>}
        />
      )}
    </FieldParts>
  );
};

/** Values one after another, each out of what wraps it. */
const ListField = ({
  field,
  value,
  data,
  locked,
  onValue,
  onLeave,
}: ControlProps) => {
  // One it can't do without starts with a first to fill in.
  const items =
    value === undefined && field.required && field.item === "text"
      ? [""]
      : itemsOf(value ?? [], field.wrap);
  return (
    <FieldParts description={field.about} label={field.label}>
      <ValueEditor
        data={data}
        label={field.label}
        locked={locked}
        onLeave={onLeave}
        onValue={(next, now) => {
          onValue(
            items !== undefined && Array.isArray(next)
              ? wrapped(next, field.wrap)
              : next,
            now
          );
        }}
        value={items ?? value}
      />
    </FieldParts>
  );
};

/** Words, or what no other control shows: its value as it is. */
const PlainField = ({
  field,
  value,
  data,
  locked,
  onValue,
  onLeave,
}: ControlProps) => {
  const empty = field.kind === "text" ? "" : undefined;
  return (
    <div>
      <ValueEditor
        data={data}
        label={field.label}
        locked={locked}
        onLeave={onLeave}
        onValue={(next, now) => {
          onValue(next === "" ? undefined : next, now);
        }}
        value={value ?? empty}
      />
      {field.about === undefined ? null : (
        <Text color="muted" size="sm">
          {field.about}
        </Text>
      )}
    </div>
  );
};

/** The control of a field: its kind's while it shows what the field holds, else the value as it is. */
const Control = (props: ControlProps) => {
  const { field, value, files } = props;
  const unset = value === undefined;
  if (field.kind === "file" && (unset || fileOf(files, value) !== undefined)) {
    return <FileField {...props} />;
  }
  if (
    field.kind === "files" &&
    (unset || itemsOf(value, field.wrap) !== undefined)
  ) {
    return <FilesField {...props} />;
  }
  if (field.kind === "list") {
    return <ListField {...props} />;
  }
  if (
    (field.kind === "yes" && (unset || typeof value === "boolean")) ||
    (field.kind === "choice" &&
      (unset || (typeof value === "string" && field.values.includes(value))))
  ) {
    return <ChoiceField {...props} />;
  }
  if (
    field.kind === "number" &&
    (unset || typeof value === "number" || unfinishedIn(value) !== undefined)
  ) {
    return <NumberField {...props} />;
  }
  return <PlainField {...props} />;
};

/** What a field is known by among the others. */
const keyOf = ({ path }: ActionField): string => path.join("/");

/** What a step can't do without and isn't given yet, by name. */
export const Missing = ({ labels }: { labels: readonly string[] }) => {
  const { t } = useLingui();
  const names = formatList([...labels]);
  return labels.length === 0 ? null : (
    <Text color="muted" size="sm">
      {t`Still needed before it can run: ${names}.`}
    </Text>
  );
};

const Fields = ({
  fields,
  value,
  data,
  document,
  locked,
  onValue,
  onLeave,
}: Omit<ActionFieldsProps, "call" | "label" | "workflow"> & {
  fields: readonly ActionField[];
}) => {
  const { t } = useLingui();
  // Once shown, a field stays while the panel is open, emptied or not.
  const [asked, setAsked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        fields
          .filter(({ path }) => valueAt(value, path) !== undefined)
          .map(keyOf)
      )
  );
  const isShown = (field: ActionField) =>
    field.required ||
    asked.has(keyOf(field)) ||
    valueAt(value, field.path) !== undefined;
  const files = filesIn(data, document);
  const rest = fields.filter((field) => !isShown(field));
  return (
    <div {...stylex.props(styles.fields)}>
      {fields.length === 0 ? (
        <Text color="muted" size="sm">
          {t`It needs nothing filled in.`}
        </Text>
      ) : null}
      {fields.filter(isShown).map((field) => (
        <Control
          data={data}
          field={field}
          files={files}
          key={keyOf(field)}
          locked={locked}
          onLeave={onLeave}
          onValue={(next, now) => {
            setAsked((before) => new Set(before).add(keyOf(field)));
            onValue(withValueAt(value, field.path, next), now);
          }}
          value={valueAt(value, field.path)}
        />
      ))}
      <Missing labels={missingIn(fields, value).map(({ label }) => label)} />
      {rest.length === 0 ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={locked}>
            <AddButton>{t`Add detail`}</AddButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {rest.map((field) => (
              <DropdownMenuItem
                key={keyOf(field)}
                onSelect={() => {
                  setAsked((before) => new Set(before).add(keyOf(field)));
                }}
              >
                {field.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
};

/** What `call` asks for, read as its panel opens; none before it came. */
const useInput = (
  call: WorkflowActionCall | undefined
): WorkflowActionInput | "failed" | undefined => {
  const actions = useActions();
  // By what it says: a step's call is made anew each time the panel draws.
  const key = call === undefined ? undefined : JSON.stringify(call);
  const [read, setRead] = useState<{
    key: string;
    input: WorkflowActionInput | "failed";
  }>();
  const onRead = useEffectEvent(
    async (): Promise<WorkflowActionInput | "failed"> => {
      if (actions === undefined || call === undefined) {
        return "failed";
      }
      const answer = await settled(async () => await actions.input(call));
      return "error" in answer ? "failed" : answer.value;
    }
  );
  useEffect(() => {
    let left = false;
    const load = async (): Promise<void> => {
      if (key === undefined) {
        return;
      }
      const input = await onRead();
      if (!left) {
        setRead({ key, input });
      }
    };
    void load();
    return () => {
      left = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- both say when to read again
  }, [actions, key]);
  if (actions === undefined || call === undefined) {
    return "failed";
  }
  return read?.key === key ? read?.input : undefined;
};

/**
 * What a step gives what it calls, a field each. Plain values where what it
 * asks for can't be read, or where the fields wouldn't show all it is given.
 */
export const ActionFields = ({
  call,
  workflow,
  ...props
}: ActionFieldsProps) => {
  const { t } = useLingui();
  const actions = useActions();
  const input = useInput(call);
  if (input === undefined) {
    return <LoadingLines lines={3} />;
  }
  const fields = input === "failed" ? undefined : actionFieldsOf(input.input);
  // Only for a function whose inputs this person may read, as they'd ask for it.
  const access =
    input === "failed" ||
    call === undefined ||
    !("app" in call) ||
    workflow === undefined ? null : (
      <AppFunctionAccess
        called={call}
        // Another function's access is asked for anew.
        key={`${call.app} ${call.function}`}
        locked={props.locked}
        name={appAliasOf(call.app, props.document)}
        workflow={workflow}
      />
    );
  if (fields !== undefined && showAll(fields, props.value)) {
    return (
      <>
        <Fields {...props} fields={fields} />
        {access}
      </>
    );
  }
  const { document: _document, value, ...plain } = props;
  let why: ReactNode = null;
  if (input === "failed" && actions !== undefined && call !== undefined) {
    why = (
      <Alert appearance="subtle" variant="warning">
        <AlertDescription>
          {t`What this action asks for couldn't be read. Check that its app is still connected, then open this step again.`}
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <>
      {why}
      <ValueEditor {...plain} value={value ?? {}} />
      {fields === undefined ? null : (
        <Missing labels={missingIn(fields, value).map(({ label }) => label)} />
      )}
      {access}
    </>
  );
};
