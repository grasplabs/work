import type { WorkflowStartPeople } from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";

import { ErrorText } from "../errors/error-text.tsx";
import { formatList } from "../format.ts";
import { humanized } from "../humanized.ts";
import { useFocusLanding } from "./focus-landing.ts";
import type { WorkflowPeople } from "./people-names.ts";
import { PeopleUnread, PersonField } from "./person-field.tsx";
import { SampleFields } from "./sample-fields.tsx";
import type { SampleDraft, SampleFault } from "./sample-values.ts";
import {
  asksOf,
  blankOf,
  firstSource,
  fixedShapeOf,
  matchOf,
  valuesFor,
} from "./trigger-inputs.ts";
import type {
  Ask,
  EventValue,
  FixedInput,
  Source,
  Sources,
} from "./trigger-inputs.ts";

// What a new trigger's runs start with (trigger-inputs.ts): for a schedule,
// the workflow's own fields, filled in once; for an event or an email, a
// row for each of them saying which value of it goes there. The ones whose
// names say so are filled in already and stand folded under their names, so
// only what is still to be chosen asks for anything.

const styles = stylex.create({
  group: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["4"],
    outline: "none",
  },
  head: { display: "grid", rowGap: space["1"] },
  // The heading, and at its end the way to change which fields there are.
  titled: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  // What is filled in already, as far apart as the fields themselves.
  matched: {
    display: "grid",
    rowGap: space["4"],
    paddingBlockStart: space["2"],
  },
});

/** The fields under one quiet heading that says what they are, and why no names are there to pick, where they couldn't be read. */
const Group = ({
  title,
  about,
  names,
  onEditFields,
  children,
}: {
  title: string;
  /** What there is to say of them, if anything. */
  about?: string | undefined;
  /** Goes to where the workflow's fields themselves are changed; none where that isn't here. */
  onEditFields?: (() => void) | undefined;
  names: WorkflowPeople;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const shown = useRef<HTMLElement>(null);
  // Try again goes with the names it brought.
  useFocusLanding(names.regained, () => shown.current);
  return (
    <section
      aria-label={title}
      ref={shown}
      tabIndex={-1}
      {...stylex.props(styles.group)}
    >
      <div {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.titled)}>
          <Text size="sm" weight="medium">
            {title}
          </Text>
          {onEditFields === undefined ? null : (
            <Button
              onClick={onEditFields}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t`Edit fields`}
            </Button>
          )}
        </div>
        {about === undefined ? null : (
          <Text color="muted" size="sm">
            {about}
          </Text>
        )}
      </div>
      <PeopleUnread names={names} />
      {children}
    </section>
  );
};

/** Whether `args` ask for nothing, so there is nothing to fill in. */
const asksNothing = (asks: readonly Ask[] | undefined): boolean =>
  asks?.length === 0;

/** Everything `args` ask for, filled in: the values, then whom each field that takes a person names. */
export const InputFields = ({
  args,
  value,
  name,
  people,
  fault,
  disabled = false,
  onChange,
}: {
  args: Record<string, unknown> | null;
  value: FixedInput;
  /** What it is called where it has no named fields. */
  name: string;
  people: WorkflowStartPeople | null;
  fault: SampleFault | undefined;
  disabled?: boolean;
  onChange: (value: FixedInput) => void;
}) => (
  <>
    <SampleFields
      disabled={disabled}
      draft={value.draft}
      fault={fault}
      name={name}
      onChange={(draft) => {
        onChange({ ...value, draft });
      }}
      people={people}
      shape={fixedShapeOf(args)}
    />
    {asksOf(args)
      ?.filter(({ person }) => person)
      .map((ask) => (
        <PersonField
          ask={ask}
          disabled={disabled}
          fault={fault}
          key={ask.name}
          onChange={(picked) => {
            onChange({
              ...value,
              people: { ...value.people, [ask.name]: picked },
            });
          }}
          people={people}
          value={value.people[ask.name] ?? ""}
        />
      ))}
  </>
);

/** What every run of a schedule starts with. */
export const FixedInputFields = ({
  names,
  about,
  onEditFields,
  ...input
}: Omit<ComponentProps<typeof InputFields>, "name" | "people"> & {
  names: WorkflowPeople;
  /** Which of the workflow's fields these are, where that needs saying. */
  about?: string | undefined;
  onEditFields?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  if (asksNothing(asksOf(input.args))) {
    return null;
  }
  return (
    <Group
      about={about}
      names={names}
      onEditFields={onEditFields}
      title={t`What each run starts with`}
    >
      <InputFields
        {...input}
        name={t`What each run starts with`}
        people={names.people}
      />
    </Group>
  );
};

/** What a source is in its list: a value by its pointer, any other by its kind. */
const keyOf = (source: Source | undefined): string | null => {
  if (source === undefined) {
    return null;
  }
  return source.from === "value" ? source.pointer : source.from;
};

interface SourceProps {
  ask: Ask;
  people: WorkflowStartPeople | null;
  /** Why this field can't be sent, if it can't. */
  fault: SampleFault | undefined;
  onChange: (source: Source) => void;
}

/** A value by its name in the event, for one nobody lists. */
const NamedValue = ({
  ask,
  name,
  fault,
  onChange,
}: Omit<SourceProps, "people"> & { name: string }) => {
  const { t } = useLingui();
  const label = humanized(ask.name);
  return (
    <Field {...(fault === undefined ? {} : { "data-invalid": true })}>
      <FieldLabel>{t`Name of the value for ${label}`}</FieldLabel>
      <Input
        onValueChange={(next) => {
          onChange({ from: "named", name: next });
        }}
        placeholder="customer.email"
        spellCheck={false}
        value={name}
      />
      <FieldDescription>
        {t`As the app names it. Put a dot before a value inside another.`}
      </FieldDescription>
      {fault === undefined ? null : (
        <ErrorText>{t`Enter the value's name.`}</ErrorText>
      )}
    </Field>
  );
};

/** A value that is the same for every run, filled in here. */
const FixedValue = ({
  ask,
  draft,
  people,
  fault,
  onChange,
}: SourceProps & { draft: SampleDraft }) => {
  const { t } = useLingui();
  const label = humanized(ask.name);
  return (
    <SampleFields
      draft={draft}
      fault={
        fault === undefined
          ? undefined
          : { path: fault.path.slice(1), problem: fault.problem }
      }
      name={t`Value for ${label}`}
      onChange={(next) => {
        onChange({ from: "fixed", draft: next });
      }}
      people={people}
      shape={ask.shape}
    />
  );
};

/** The source picked from the list by `key` (`keyOf`), with nothing filled in yet. */
const sourceOf = (key: string, ask: Ask): Source => {
  if (key === "named") {
    return { from: "named", name: "" };
  }
  if (key === "fixed") {
    return { from: "fixed", draft: blankOf(ask.shape) };
  }
  return key === "nothing"
    ? { from: "nothing" }
    : { from: "value", pointer: key };
};

/** Which value of what arrives one of the workflow's fields takes. */
const SourceField = ({
  ask,
  values,
  source,
  people,
  fault,
  onChange,
}: SourceProps & {
  values: readonly EventValue[];
  source: Source | undefined;
}) => {
  const { t, i18n } = useLingui();
  const label = humanized(ask.name);
  const mine = fault?.path[0] === ask.name ? fault : undefined;
  const items = [
    ...valuesFor(ask, values).map((value) => ({
      value: value.pointer,
      label: i18n._(value.label),
    })),
    { value: "named", label: t`Another value, by its name` },
    { value: "fixed", label: t`The same for every run` },
    ...(ask.required ? [] : [{ value: "nothing", label: t`Leave it empty` }]),
  ];
  const unpicked = mine !== undefined && source === undefined;
  return (
    <>
      <Field {...(unpicked ? { "data-invalid": true } : {})}>
        <FieldLabel>{ask.required ? label : t`${label} (optional)`}</FieldLabel>
        <Select
          items={items}
          onValueChange={(key) => {
            if (key !== null && key !== keyOf(source)) {
              onChange(sourceOf(key, ask));
            }
          }}
          value={keyOf(source)}
        >
          <SelectTrigger truncate>
            <SelectValue placeholder={t`Choose what goes here`} />
          </SelectTrigger>
          <SelectContent />
        </Select>
        {unpicked ? <ErrorText>{t`Choose what goes here.`}</ErrorText> : null}
      </Field>
      {source?.from === "named" ? (
        <NamedValue
          ask={ask}
          fault={mine}
          name={source.name}
          onChange={onChange}
        />
      ) : null}
      {source?.from === "fixed" ? (
        <FixedValue
          ask={ask}
          draft={source.draft}
          fault={mine}
          onChange={onChange}
          people={people}
        />
      ) : null}
    </>
  );
};

/**
 * What each run takes from what arrives, a row for each of the workflow's
 * fields: those its values are already the match of fold under one line
 * that names them, open while one can't be sent.
 */
export const MappingFields = ({
  args,
  values,
  sources,
  names,
  fault,
  about,
  onChange,
  onEditFields,
}: {
  args: Record<string, unknown> | null;
  /** The values it is known to hold; none for a connector's own event. */
  values: readonly EventValue[];
  sources: Sources;
  names: WorkflowPeople;
  fault: SampleFault | undefined;
  /** Which of the workflow's fields these are, where that needs saying. */
  about?: string | undefined;
  onChange: (sources: Sources) => void;
  /** Goes to where the workflow's fields themselves are changed; none where that isn't here. */
  onEditFields?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  // What was chosen otherwise before this showed stands among the others:
  // not what is changed in the fold, which stays under the reader's hand.
  // oxlint-disable-next-line react/hook-use-state -- as it was when this showed, never set
  const [chosen] = useState(
    () =>
      new Set(
        Object.entries(sources)
          .filter(([, { from }]) => from !== "value")
          .map(([name]) => name)
      )
  );
  const asks = asksOf(args);
  if (asksNothing(asks)) {
    return onEditFields === undefined ? null : (
      <Group
        about={t`Nothing yet, so its steps can't read what arrives.`}
        names={names}
        onEditFields={onEditFields}
        title={t`What each run starts with`}
      >
        {null}
      </Group>
    );
  }
  const isMatched = (ask: Ask): boolean =>
    matchOf(ask, values) !== undefined && !chosen.has(ask.name);
  const row = (ask: Ask): ReactNode => (
    <SourceField
      ask={ask}
      fault={fault}
      key={ask.name}
      onChange={(source) => {
        onChange({ ...sources, [ask.name]: source });
      }}
      people={names.people}
      source={sources[ask.name] ?? firstSource(ask, values)}
      values={values}
    />
  );
  const matched = asks?.filter(isMatched) ?? [];
  const filled = formatList(matched.map(({ name }) => humanized(name)));
  const faulty = matched.some(({ name }) => name === fault?.path[0]);
  return (
    <Group
      about={about}
      names={names}
      onEditFields={onEditFields}
      title={t`What each run starts with`}
    >
      {asks === undefined ? (
        <Text color="muted" size="sm">
          {t`This workflow's starting information has no named parts, so nothing can fill it in. Ask Grasp in the chat to name what it needs.`}
        </Text>
      ) : (
        asks.filter((ask) => !isMatched(ask)).map(row)
      )}
      {matched.length === 0 ? null : (
        <Collapsible
          onOpenChange={setOpen}
          open={open || faulty}
          variant="plain"
        >
          <CollapsibleTrigger>{t`Filled in for you: ${filled}`}</CollapsibleTrigger>
          <CollapsibleContent>
            <div {...stylex.props(styles.matched)}>{matched.map(row)}</div>
          </CollapsibleContent>
        </Collapsible>
      )}
    </Group>
  );
};
