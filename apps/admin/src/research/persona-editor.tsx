/**
 * Creating a persona, or saving a new revision of one. A revision is never
 * changed once saved: editing writes the next revision, and invites keep
 * the revision they were created with.
 */
import { personaInputSchema } from "@grasp-os/shared/interview-lab";
import type { PersonaVersion } from "@grasp-os/shared/interview-lab";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, PencilIcon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { requestLab } from "./manage.ts";
import { kindWords, textOf } from "./words.ts";

const styles = stylex.create({
  form: { display: "grid", gap: space["5"] },
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
    gap: space["4"],
  },
});

/** Facts as typed: one per line, blank lines ignored. */
export const factsOf = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export const PersonaEditor = ({
  persona,
  saved,
}: {
  /** The revision to start from; none for a new persona. */
  persona?: PersonaVersion;
  saved: (id: string | undefined) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (next: boolean) => {
    if (!busy) {
      setOpen(next);
      setError(null);
    }
  };
  const save = async (form: FormData) => {
    const fields = Object.fromEntries(form);
    const input = personaInputSchema.safeParse({
      ...fields,
      facts: factsOf(textOf(fields.facts)),
    });
    if (!input.success) {
      setError("Enter a name, a background and at least one fact.");
      return;
    }
    setError(null);
    setBusy(true);
    const result = await requestLab(
      persona === undefined
        ? { action: "savePersona", persona: input.data }
        : {
            action: "savePersona",
            id: persona.id,
            version: persona.version,
            persona: input.data,
          }
    );
    setBusy(false);
    if (result.type === "error") {
      setError(result.message);
      return;
    }
    setOpen(false);
    saved(persona?.id);
  };
  return (
    <Dialog open={open} dismissible={!busy} onOpenChange={change}>
      <DialogTrigger asChild>
        {persona === undefined ? (
          <Button>
            <Icon icon={PlusIcon} />
            New persona
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <Icon icon={PencilIcon} />
            Edit persona
          </Button>
        )}
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {persona === undefined ? "New persona" : `Edit ${persona.name}`}
          </DialogTitle>
          <DialogDescription>
            {persona === undefined
              ? "Describe someone a participant can play. The same data is used for the open, reserved and distracted variants."
              : `Saving creates revision ${persona.version + 1}. Revision ${persona.version} and the interviews that used it stay as they are.`}
          </DialogDescription>
        </DialogHeader>
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) {
              void save(new FormData(event.currentTarget));
            }
          }}
        >
          <DialogBody>
            <div {...stylex.props(styles.form)}>
              <div {...stylex.props(styles.pair)}>
                <Field>
                  <FieldLabel>Name</FieldLabel>
                  <Input
                    name="name"
                    required
                    maxLength={80}
                    defaultValue={persona?.name}
                  />
                </Field>
                <Field>
                  <FieldLabel>Job title</FieldLabel>
                  <Input
                    name="title"
                    maxLength={80}
                    defaultValue={persona?.title}
                  />
                </Field>
                <Field>
                  <FieldLabel>Company</FieldLabel>
                  <Input
                    name="company"
                    maxLength={80}
                    defaultValue={persona?.company}
                  />
                </Field>
                <Field>
                  <FieldLabel>Team</FieldLabel>
                  <Input
                    name="team"
                    maxLength={80}
                    defaultValue={persona?.team}
                  />
                </Field>
                <Field>
                  <FieldLabel>Interview focus</FieldLabel>
                  <NativeSelect
                    name="kind"
                    defaultValue={persona?.kind ?? "own"}
                  >
                    <NativeSelectOption value="own">
                      {kindWords.own}
                    </NativeSelectOption>
                    <NativeSelectOption value="lead">
                      {kindWords.lead}
                    </NativeSelectOption>
                  </NativeSelect>
                </Field>
              </div>
              <Field>
                <FieldLabel>Background</FieldLabel>
                <Textarea
                  name="background"
                  required
                  rows={4}
                  defaultValue={persona?.background}
                />
                <FieldDescription>
                  What the participant needs to know to play this person. The
                  interviewer never sees it.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel>Facts</FieldLabel>
                <Textarea
                  name="facts"
                  required
                  rows={6}
                  defaultValue={persona?.facts.join("\n")}
                />
                <FieldDescription>
                  One fact per line, in plain words. Results show which facts
                  the interviewer uncovered.
                </FieldDescription>
              </Field>
              {error === null ? null : (
                <Alert variant="destructive">
                  <AlertTitle>{error}</AlertTitle>
                </Alert>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                change(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {persona === undefined ? "Create persona" : "Save new revision"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
