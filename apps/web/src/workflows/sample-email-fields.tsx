import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { useLingui } from "@lingui/react/macro";

import { fieldLabel } from "../components/json-fields.tsx";
import { formatList } from "../format.ts";
import { readsAttachment } from "./sample-email.ts";
import type { EmailArgs, EmailStart, SampleEmail } from "./sample-email.ts";

// The sample email a test starts on (sample-email.ts), in the test's window
// (test-draft.tsx): what it says, and which of the workflow's fields it
// fills in, or the one that keeps it from starting a run.

/** Which of the workflow's fields the email fills in, or why it would start nothing. */
const Filled = ({ given }: { given: EmailArgs }) => {
  const { t } = useLingui();
  if (given.ok) {
    const names = formatList(Object.keys(given.args).map(fieldLabel));
    return names === "" ? null : (
      <Text color="muted" size="xs">
        {t`This email fills in: ${names}.`}
      </Text>
    );
  }
  const field = fieldLabel(given.field);
  const words: Record<typeof given.why, string> = {
    missing: t`The workflow needs ${field}, and this email doesn't fill it in. Change the email, or what fills it in under Start.`,
    unfit: t`${field} can't take what this email puts there. Change the email, or what fills it in under Start.`,
    surplus: t`This email fills in ${field}, which the draft doesn't ask for. Change what the email fills in under Start.`,
  };
  return (
    <Alert variant="warning">
      <AlertTitle>{t`This email wouldn't start the workflow`}</AlertTitle>
      <AlertDescription>{words[given.why]}</AlertDescription>
    </Alert>
  );
};

/** What a sample email says, and which of the workflow's email starts it comes in at. */
export const SampleEmailFields = ({
  email,
  start,
  starts,
  given,
  onChange,
  onPick,
}: {
  email: SampleEmail;
  /** The one it comes in at. */
  start: EmailStart;
  /** Every one there is: picked from where there are more. */
  starts: readonly EmailStart[];
  /** What it gives a run to start with. */
  given: EmailArgs;
  onChange: (email: SampleEmail) => void;
  onPick: (start: EmailStart) => void;
}) => {
  const { t } = useLingui();
  const items = starts.map(({ id, name }, index) => {
    const position = index + 1;
    return { value: id, label: name ?? t`Email address ${position}` };
  });
  return (
    <>
      {items.length > 1 ? (
        <Field>
          <FieldLabel>{t`Sent to`}</FieldLabel>
          <Select
            items={items}
            onValueChange={(id) => {
              const picked = starts.find((each) => each.id === id);
              if (picked !== undefined) {
                onPick(picked);
              }
            }}
            value={start.id}
          >
            <SelectTrigger truncate>
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
        </Field>
      ) : null}
      <Field>
        <FieldLabel>{t`Sender’s email address`}</FieldLabel>
        <Input
          onValueChange={(from) => {
            onChange({ ...email, from });
          }}
          type="email"
          value={email.from}
        />
      </Field>
      <Field>
        <FieldLabel>{t`Subject`}</FieldLabel>
        <Input
          onValueChange={(subject) => {
            onChange({ ...email, subject });
          }}
          value={email.subject}
        />
      </Field>
      <Field>
        <FieldLabel>{t`Message text`}</FieldLabel>
        <Textarea
          onValueChange={(message) => {
            onChange({ ...email, message });
          }}
          rows={1}
          value={email.message}
        />
      </Field>
      {readsAttachment(start.mapping) ? (
        <Field orientation="horizontal">
          <Checkbox
            checked={email.attachment}
            onCheckedChange={(checked) => {
              onChange({ ...email, attachment: checked === true });
            }}
          />
          <FieldLabel>{t`With an attachment`}</FieldLabel>
        </Field>
      ) : null}
      <Filled given={given} />
    </>
  );
};
