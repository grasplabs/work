import { roleSchema } from "@grasp-os/shared/roles";
import type { WorkflowStartPeople } from "@grasp-os/shared/workflow-resources";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import type { ComboboxItems } from "@grasp-os/ui/components/combobox";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { useLingui } from "@lingui/react/macro";

import { ErrorText } from "../errors/error-text.tsx";
import { humanized } from "../humanized.ts";
import { roleLabel } from "../labels.ts";
import { usePeopleApart } from "../people/people-apart.ts";
import type { PeopleApart } from "../people/people-apart.ts";
import { subjectKey } from "../people/people-teams-picker.tsx";
import { useSubjectNames, useUnnamed } from "./people-names.ts";
import type { WorkflowPeople } from "./people-names.ts";
import { RunReadFailed } from "./run-detail.tsx";
import type { SampleFault } from "./sample-values.ts";
import type { Ask } from "./trigger-inputs.ts";

// A field of a workflow's input that takes a person, a team or everyone
// with a role: found by name among those core gives for it
// (`workflowResources.startPeople`), never typed as an ID. Used where a run
// is started by hand (start-run.tsx) and where a trigger's input is set.

/**
 * Whom the field may name, as a search's items: the people (told apart
 * from a namesake), the teams, and everyone with a role, each under the
 * key a start's input names it by (`subjectKey`). A group with nobody in
 * it (an organization without teams) has no heading.
 */
const usePickable = () => {
  const { t } = useLingui();
  return (
    people: WorkflowStartPeople | null,
    apart: PeopleApart
  ): ComboboxItems =>
    [
      {
        type: "group" as const,
        label: t`People`,
        items: (people?.people ?? []).map((person) => ({
          value: subjectKey({ type: "person", id: person.id }),
          label: apart.named(person),
        })),
      },
      {
        type: "group" as const,
        label: t`Teams`,
        items: (people?.teams ?? []).map((team) => ({
          value: subjectKey({ type: "team", id: team.id }),
          label: team.name,
        })),
      },
      {
        type: "group" as const,
        label: t`Roles`,
        items: roleSchema.options.map((role) => {
          const name = roleLabel(role);
          return {
            value: subjectKey({ type: "role", id: role }),
            label: t`Everyone with the ${name} role`,
          };
        }),
      },
    ].filter((group) => group.items.length > 0);
};

/** Searches the company's people, teams and roles; `value` is the key of the one picked, "" for nobody yet. */
export const PersonPicker = ({
  value,
  people,
  disabled = false,
  onChange,
}: {
  value: string;
  /** Whom it may name, once read. */
  people: WorkflowStartPeople | null;
  disabled?: boolean;
  onChange: (value: string) => void;
}) => {
  const { t } = useLingui();
  const apart = usePeopleApart(people?.people ?? []);
  const pickable = usePickable();
  const unnamed = useUnnamed();
  const nameOf = useSubjectNames(people);
  // Whoever is picked but can't be named here (being read, not read, or no
  // longer offered) stays picked: the field says so until their name comes.
  const named = nameOf(value) !== undefined;
  return (
    // Emptying its words picks nobody again (the Combobox's own clearing).
    // Core checks the input again.
    <Combobox
      disabled={disabled}
      items={pickable(people, apart)}
      onValueChange={(chosen) => {
        onChange(chosen ?? "");
      }}
      placeholder={
        value === "" || named
          ? t`Search people, teams and roles`
          : unnamed(value)
      }
      value={named ? value : null}
    >
      <ComboboxEmpty>{t`Nobody has that name.`}</ComboboxEmpty>
    </Combobox>
  );
};

/** A field that takes a person, team or role; `value` is its key, "" for nobody yet. */
export const PersonField = ({
  ask,
  value,
  people,
  fault,
  disabled = false,
  onChange,
}: {
  ask: Pick<Ask, "name" | "required">;
  value: string;
  /** Whom it may name, once read. */
  people: WorkflowStartPeople | null;
  fault: SampleFault | undefined;
  disabled?: boolean;
  onChange: (value: string) => void;
}) => {
  const { t } = useLingui();
  const label = humanized(ask.name);
  const wrong = fault?.path[0] === ask.name;
  return (
    <Field disabled={disabled} {...(wrong ? { "data-invalid": true } : {})}>
      <FieldLabel>{ask.required ? label : t`${label} (optional)`}</FieldLabel>
      <PersonPicker
        disabled={disabled}
        onChange={onChange}
        people={people}
        value={value}
      />
      {wrong ? <ErrorText>{t`Choose a person or team.`}</ErrorText> : null}
    </Field>
  );
};

/** That people's names couldn't be read, and a press that reads them again; nothing once they were. */
export const PeopleUnread = ({
  names: { unread, again },
}: {
  names: WorkflowPeople;
}) => {
  const { t } = useLingui();
  return (
    <RunReadFailed
      failure={
        unread
          ? t`Grasp couldn't read people's names just now. You can still choose a role.`
          : undefined
      }
      retry={again}
    />
  );
};
