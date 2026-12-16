import { agentJobMax } from "@grasp-os/shared/agents";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
} from "@grasp-os/ui/components/select";
import { useLingui } from "@lingui/react/macro";

import { modelName } from "../chat/composer.tsx";

export interface Typed {
  name: string;
  job: string;
  face: string;
  /** The model its turns use; null for the one its asker picks. */
  model: string | null;
}

/** The value of "the asker's own model" in the model's select. */
const askersOwn = "asker";

export const AgentForm = ({
  id,
  typed,
  setTyped,
  can,
  models,
  onSave,
}: {
  /** The form's id, which its submit button names. */
  id: string;
  typed: Typed;
  setTyped: (typed: Typed) => void;
  can: boolean;
  /** The models the organization chose, which an agent can be given. */
  models: readonly string[];
  onSave: (said: Partial<Typed>) => Promise<void>;
}) => {
  const { t } = useLingui();

  // Its own model stays offered while it has one the organization no longer chose.
  const offered = [
    ...models,
    ...(typed.model === null || models.includes(typed.model)
      ? []
      : [typed.model]),
  ];
  return (
    <Form
      id={id}
      onSubmit={(event) => {
        event.preventDefault();
        // Only this form's parts: another form may have saved the rest
        // since this one was shown, and what it holds of them is old.
        void onSave({ job: typed.job.trim(), model: typed.model });
      }}
    >
      <Field disabled={!can}>
        <FieldLabel>{t`What it is for`}</FieldLabel>
        <Input
          autoComplete="off"
          maxLength={agentJobMax}
          onValueChange={(job) => {
            setTyped({ ...typed, job });
          }}
          placeholder={t`Send reminders for overdue invoices.`}
          value={typed.job}
        />
        <FieldDescription>{t`Describe what it does in one sentence of 5–7 words.`}</FieldDescription>
      </Field>

      <Field disabled={!can}>
        <FieldLabel>{t`Model`}</FieldLabel>
        <Select
          disabled={!can}
          items={[
            { value: askersOwn, label: t`Picked in the chat` },
            ...offered.map((model) => ({
              value: model,
              label: modelName(model),
            })),
          ]}
          onValueChange={(value) => {
            setTyped({
              ...typed,
              model: value === null || value === askersOwn ? null : value,
            });
          }}
          value={typed.model ?? askersOwn}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent />
        </Select>
      </Field>
    </Form>
  );
};
