import type { LabDetail } from "@grasp-os/shared/interview-lab";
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
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, MessageSquareIcon } from "@grasp-os/ui/lib/icons";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { ConfirmDialog } from "./confirm-dialog.tsx";
import { requestLab } from "./manage.ts";

const styles = stylex.create({
  figure: { fontVariantNumeric: "tabular-nums" },
});

/** The longest note Research keeps. */
const noteLength = 2000;

export interface DetailProps {
  interview: LabDetail;
  refresh: () => void;
}

/** Revokes the participant's link, once staff confirm. */
export const RevokeLink = ({ interview, refresh }: DetailProps) => (
  <ConfirmDialog
    trigger={
      <Button size="sm" variant="outline">
        Revoke link
      </Button>
    }
    title={`Revoke link for ${interview.name}?`}
    description="The participant loses access to continue immediately, audio training stops, and no anonymous statistics will be kept. Staff can still read the interview until it is deleted or expires."
    confirm="Revoke link"
    command={{ action: "revoke", id: interview.id }}
    done={refresh}
  />
);

/** Deletes the interview, once staff confirm, and returns to the list. */
export const DeleteInterview = ({
  interview,
}: Pick<DetailProps, "interview">) => {
  const navigate = useNavigate();
  return (
    <ConfirmDialog
      trigger={
        <Button size="sm" variant="ghost">
          Delete interview
        </Button>
      }
      title={`Delete interview with ${interview.name}?`}
      description="Permanently deletes the link, recordings, transcript, facts, feedback, reviews, and staff notes. No anonymous statistics will be kept. This can’t be undone."
      confirm="Delete interview"
      command={{ action: "delete", id: interview.id }}
      done={async () => {
        await navigate({ to: "/research/interviews", replace: true });
      }}
    />
  );
};

/**
 * Sends an email invitation again, while nobody has used it yet. The
 * service refuses once the link was opened, revoked or expired.
 */
export const Resend = ({ interview, refresh }: DetailProps) => {
  const [error, setError] = useState<string | null>(null);
  const resend = async () => {
    setError(null);
    const result = await requestLab({ action: "resend", id: interview.id });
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
            {line === null
              ? "About the whole interview. Private to Grasp staff — participants never see staff notes."
              : "Shown under the line in the transcript. Private to Grasp staff — participants never see staff notes."}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel>Note</FieldLabel>
            <Textarea
              rows={4}
              maxLength={noteLength}
              value={text}
              disabled={busy}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
            <FieldDescription>
              <span {...stylex.props(styles.figure)}>
                {`${text.length} of ${noteLength} characters`}
              </span>
            </FieldDescription>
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
