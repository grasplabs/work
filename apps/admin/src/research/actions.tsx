import type { LabDetail } from "@grasp-os/shared/interview-lab";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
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
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, MessageSquareIcon } from "@grasp-os/ui/lib/icons";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { requestLab } from "./manage.ts";

export interface DetailProps {
  interview: LabDetail;
  refresh: () => void;
}

export const ConfirmAction = ({
  interview,
  action,
  refresh,
}: DetailProps & { action: "delete" | "revoke" }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const deleting = action === "delete";
  const label = deleting ? "Delete interview" : "Revoke link";
  const confirm = async () => {
    setBusy(true);
    const response = await requestLab({ action, id: interview.id });
    setBusy(false);
    if (response.type === "error") {
      setError(response.message);
      return;
    }
    setOpen(false);
    if (deleting) {
      await navigate({ to: "/research/interviews", replace: true });
    } else {
      refresh();
    }
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
          setError(null);
        }
      }}
    >
      <AlertDialogTrigger asChild>
        <Button size="sm" variant={deleting ? "ghost" : "outline"}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {deleting
              ? `Delete the interview with ${interview.name}?`
              : `Revoke the link for ${interview.name}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {deleting
              ? "This permanently removes the link, transcript, facts, feedback, review and staff notes. This can’t be undone."
              : "The participant will lose access immediately. Staff can still read the interview until it is deleted."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error === null ? null : (
          <Alert variant="destructive">
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel
            disabled={busy}
            onClick={() => {
              setOpen(false);
            }}
          >
            Cancel
          </AlertDialogCancel>
          <Button
            disabled={busy}
            variant="destructive"
            onClick={() => {
              void confirm();
            }}
          >
            {label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/**
 * Sends an email invitation again, while nobody has used it yet. The
 * service refuses once the link was opened, revoked or expired.
 */
export const Resend = ({ interview, refresh }: DetailProps) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resend = async () => {
    setBusy(true);
    setError(null);
    const result = await requestLab({ action: "resend", id: interview.id });
    setBusy(false);
    if (result.type === "error") {
      setError(result.message);
      throw new Error(result.message);
    }
    refresh();
  };
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={resend}
        successText="Sent"
        errorText="Not sent"
      >
        Resend invitation
      </Button>
      {error === null ? null : (
        <Alert variant="destructive">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
    </>
  );
};

export const AddNote = ({
  id,
  line,
  refresh,
}: {
  id: string;
  line: number | null;
  refresh: () => void;
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const save = async () => {
    setBusy(true);
    const result = await requestLab({ action: "note", id, line, text });
    setBusy(false);
    if (result.type === "error") {
      setError(result.message);
      return;
    }
    setOpen(false);
    setText("");
    setError(null);
    refresh();
  };
  return (
    <Dialog
      open={open}
      dismissible={!busy}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
          setError(null);
          setText("");
        }
      }}
    >
      <DialogTrigger asChild>
        {line === null ? (
          <Button size="sm" variant="outline">
            Add note
          </Button>
        ) : (
          <Button
            aria-label={`Add note to line ${line + 1}`}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={MessageSquareIcon} />
          </Button>
        )}
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {line === null
              ? "Add interview note"
              : `Add note to line ${line + 1}`}
          </DialogTitle>
          <DialogDescription>
            Only Grasp staff can read this note.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel>Note</FieldLabel>
            <Textarea
              rows={4}
              maxLength={2000}
              value={text}
              disabled={busy}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </Field>
          {error === null ? null : (
            <Alert variant="destructive">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setOpen(false);
            }}
          >
            Cancel
          </Button>
          <Button
            disabled={busy || !text.trim()}
            onClick={() => {
              void save();
            }}
          >
            Save note
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
