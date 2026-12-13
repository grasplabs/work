import type { WorkflowStartForm } from "@grasp-os/shared/workflow-resources";
import { FieldGroup } from "@grasp-os/ui/components/field";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { NotLoadedState } from "../frame/page-states.tsx";
import { FactRow } from "../frame/setting-row.tsx";
import { GroupLine, SettingsGroup } from "../frame/settings-group.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { startFieldsOf } from "./start-input.ts";
import type { StartField } from "./start-input.ts";

// What a run of a workflow is given as it starts, as its live version asks
// for it (`workflowResources.startForm`, the form Run fills in): a row each,
// its name and what it takes. Its parameters (resource-params.tsx) are
// another thing, values its builders set once for every run; a workflow
// with inputs and no parameters showed nothing at all where people looked
// for what it asks for, so both stand under What it asks for.

/** What each kind of input takes, in words. */
const kindWords: Record<StartField["kind"], MessageDescriptor> = {
  text: msg({ message: "Text", context: "what a workflow input takes" }),
  number: msg({ message: "A number", context: "what a workflow input takes" }),
  yes: msg({ message: "Yes or no", context: "what a workflow input takes" }),
  choice: msg({
    message: "One of a few choices",
    context: "what a workflow input takes",
  }),
  person: msg({
    message: "A person or team",
    context: "what a workflow input takes",
  }),
};

/** The rows of a live version's inputs, or one calm line. */
const InputRows = ({ form }: { form: WorkflowStartForm }) => {
  const { t, i18n } = useLingui();
  const { version, args } = form;
  const fields = args === null ? undefined : startFieldsOf(args);
  if (version === null) {
    return <GroupLine>{t`Publish it to see what a run asks for.`}</GroupLine>;
  }
  if (fields === undefined) {
    return <GroupLine>{t`A run starts with a JSON value.`}</GroupLine>;
  }
  if (fields.length === 0) {
    return <GroupLine>{t`A run asks for nothing to start.`}</GroupLine>;
  }
  return (
    <FieldGroup>
      {fields.map((field) => {
        const kind = i18n._(kindWords[field.kind]);
        return (
          <FactRow key={field.name} label={field.name}>
            {field.required ? kind : t`${kind} · optional`}
          </FactRow>
        );
      })}
    </FieldGroup>
  );
};

/** The inputs a run of the workflow's live version starts with. */
export const StartInputs = ({ form }: { form: Loaded<WorkflowStartForm> }) => {
  const { t } = useLingui();
  return (
    <SettingsGroup
      info={t`What a run is given as it starts, by hand or by a trigger, as its live version asks for it.`}
      title={t`Inputs`}
    >
      {form.state === "ready" ? (
        <InputRows form={form.data} />
      ) : (
        <NotLoadedState page={form} />
      )}
    </SettingsGroup>
  );
};
