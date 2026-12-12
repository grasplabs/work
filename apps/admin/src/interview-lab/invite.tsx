import {
  labInviteDays,
  labInviteSchema,
  labRetentionDays,
} from "@grasp-os/shared/interview-lab";
import { interviewLocales } from "@grasp-os/shared/onboarding";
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
  FieldLabel,
  FieldDescription,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { NumberField } from "@grasp-os/ui/components/number-field";
import { Icon, PlusIcon, CopyIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { requestLab } from "./manage.ts";

const styles = stylex.create({
  form: { display: "grid", gap: space["4"] },
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 10rem), 1fr))",
    gap: space["3"],
  },
});
export const languages = {
  en: "English",
  nl: "Dutch",
  de: "German",
  fr: "French",
  es: "Spanish",
};

const PersonalLink = ({ url, close }: { url: string; close: () => void }) => {
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setFailed(false);
    } catch {
      setFailed(true);
      throw new Error("Copy the link manually.");
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Personal link ready</DialogTitle>
        <DialogDescription>
          Copy this link before closing. You won’t see it again. Share it only
          with the participant.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Input
          aria-label="Personal link"
          autoComplete="off"
          readOnly
          value={url}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
        />
        {failed ? (
          <Alert variant="destructive">
            <AlertTitle>Select the link and copy it manually.</AlertTitle>
          </Alert>
        ) : null}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={close}>
          Done
        </Button>
        <Button
          aria-label="Copy link"
          onClick={copy}
          successText="Copied"
          errorText="Copy failed"
        >
          <Icon icon={CopyIcon} />
          Copy link
        </Button>
      </DialogFooter>
    </>
  );
};

export const NewInvite = ({
  versions,
  refresh,
}: {
  versions: string[];
  refresh: () => void;
}) => {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (next: boolean) => {
    if (busy) {
      return;
    }
    setOpen(next);
    setUrl(null);
    setError(null);
  };
  const create = async (form: FormData) => {
    const invite = labInviteSchema.safeParse({
      ...Object.fromEntries(form),
      retentionDays: Number(form.get("retentionDays")),
    });
    if (!invite.success) {
      setError(
        `Enter a name and choose a version and a retention period of 1 to ${labRetentionDays} days.`
      );
      return;
    }
    setError(null);
    setBusy(true);
    const result = await requestLab({ action: "create", invite: invite.data });
    setBusy(false);
    if (result.type === "created") {
      setUrl(result.url);
    } else {
      setError(
        result.type === "error"
          ? result.message
          : "Couldn’t create the link. Try again."
      );
    }
  };
  const done = () => {
    change(false);
    refresh();
  };
  return (
    <Dialog
      open={open}
      dismissible={!busy && url === null}
      onOpenChange={change}
    >
      <DialogTrigger asChild>
        <Button disabled={versions.length === 0}>
          <Icon icon={PlusIcon} />
          New invite
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!busy && url === null}>
        {url === null ? (
          <>
            <DialogHeader>
              <DialogTitle>New invite</DialogTitle>
              <DialogDescription>
                Create a personal link for a test interview. Only the name is
                required.
              </DialogDescription>
            </DialogHeader>
            <form
              autoComplete="off"
              onSubmit={(event) => {
                event.preventDefault();
                if (!busy) {
                  void create(new FormData(event.currentTarget));
                }
              }}
            >
              <DialogBody>
                <div {...stylex.props(styles.form)}>
                  <Field>
                    <FieldLabel>Participant name</FieldLabel>
                    <Input name="name" required maxLength={80} />
                  </Field>
                  <div {...stylex.props(styles.pair)}>
                    <Field>
                      <FieldLabel>Company</FieldLabel>
                      <Input name="company" maxLength={80} />
                    </Field>
                    <Field>
                      <FieldLabel>Team</FieldLabel>
                      <Input name="team" maxLength={80} />
                    </Field>
                    <Field>
                      <FieldLabel>Job title</FieldLabel>
                      <Input name="title" maxLength={80} />
                    </Field>
                    <Field>
                      <FieldLabel>Interview focus</FieldLabel>
                      <NativeSelect name="kind" defaultValue="own">
                        <NativeSelectOption value="own">
                          Own work
                        </NativeSelectOption>
                        <NativeSelectOption value="lead">
                          Team lead
                        </NativeSelectOption>
                      </NativeSelect>
                    </Field>
                    <Field>
                      <FieldLabel>Language</FieldLabel>
                      <NativeSelect name="locale" defaultValue="en">
                        {interviewLocales.map((locale) => (
                          <NativeSelectOption key={locale} value={locale}>
                            {languages[locale]}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </Field>
                    <Field>
                      <FieldLabel>Version</FieldLabel>
                      <NativeSelect name="version" defaultValue={versions[0]}>
                        {versions.map((version) => (
                          <NativeSelectOption key={version} value={version}>
                            {version}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel>Keep interview for (days)</FieldLabel>
                    <NumberField
                      min={1}
                      max={labRetentionDays}
                      required
                      name="retentionDays"
                      defaultValue={labRetentionDays}
                    />
                    <FieldDescription>
                      Count from today. Use a full year only for annual
                      comparisons. Choose a shorter period when possible.
                      Without consent, the invite expires within {labInviteDays}{" "}
                      days.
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
                  disabled={busy}
                  variant="outline"
                  onClick={() => {
                    change(false);
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                  Create link
                </Button>
              </DialogFooter>
            </form>
          </>
        ) : (
          <PersonalLink close={done} url={url} />
        )}
      </DialogContent>
    </Dialog>
  );
};
