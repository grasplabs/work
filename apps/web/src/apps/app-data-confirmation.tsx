import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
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
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import { useAction } from "@grasp-os/ui/hooks/use-action";
import { Icon, RefreshCwIcon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import { changeFailureText } from "../core/core-dropped-error.ts";
import { useCore } from "../core/use-core.ts";

/** Both actions require an exact name. Only a removal event can offer erasure. */
export const AppDataConfirmation = ({
  app,
  action,
}: {
  app: { id: string; name: string };
  action: "reset" | "eraseRemoved";
}) => {
  const { t } = useLingui();
  const core = useCore();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const formId = useId();
  // A single-line input strips line breaks. Show those names quoted
  // with visible escapes and send the exact stored name after a match.
  const name = /[\r\n]/u.test(app.name) ? JSON.stringify(app.name) : app.name;
  const erasing = action === "eraseRemoved";
  const change = useAction(
    async () => {
      await core.withSession(async (session) => {
        await (erasing
          ? session.apps.eraseRemovedData(app.id, app.name)
          : session.apps.resetData(app.id, app.name));
      });
      setOpen(false);
      await router.invalidate({ sync: true });
    },
    erasing
      ? {
          loadingText: t`Erasing…`,
          successText: t`Erased`,
          errorText: t`Could not erase`,
        }
      : {
          loadingText: t`Resetting`,
          successText: t`Reset`,
          errorText: t`Could not reset`,
        }
  );
  const failure =
    change.error === undefined ? undefined : changeFailureText(change.error);
  return (
    <Dialog
      onOpenChange={(next) => {
        setOpen(next);
        setTyped("");
      }}
      open={open}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Icon icon={erasing ? TrashIcon : RefreshCwIcon} />
          {erasing ? t`Erase retained data` : t`Reset data`}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {erasing
              ? t`Erase ${name}’s retained data?`
              : t`Reset ${name}’s data?`}
          </DialogTitle>
          <DialogDescription>
            {erasing ? (
              t`This permanently erases the removed App’s records, their files and what its code remembered in the Brain. The audit trail stays.`
            ) : (
              <>
                {t`Every record it holds and every file in them is gone for good, and its current version runs again with no records. Its pages, versions, members and history stay.`}{" "}
                {t`This also erases what the App saved in the Brain. Actions already running can no longer change those memories.`}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (typed === name) {
                void change.run();
              }
            }}
          >
            <Field data-invalid={failure !== undefined}>
              <FieldLabel>{t`Type ${name} to confirm`}</FieldLabel>
              <Input
                autoComplete="off"
                onValueChange={setTyped}
                value={typed}
              />
              <FieldDescription>{t`Exactly as it’s written here.`}</FieldDescription>
              {failure === undefined ? null : (
                <FieldError match>{failure}</FieldError>
              )}
            </Field>
          </Form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            disabled={typed !== name}
            form={formId}
            type="submit"
            variant="destructive"
            errorText={change.labels.error}
            loadingText={change.labels.loading}
            status={change.status}
            successText={change.labels.success}
          >
            {erasing ? t`Erase for good` : t`Reset for good`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
