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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ChevronDownIcon,
  TrashIcon,
  Icon,
  LinkIcon,
  MessageSquareIcon,
} from "@grasp-os/ui/lib/icons";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { formatTime } from "../admin/format.ts";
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

/** A time as the page shows it, in UTC. */
export const utc = (at: number) => `${formatTime(new Date(at))} UTC`;

/** What revoking the link does, said where staff confirm it. */
const revokeWords = ({
  name,
  consentAt,
  completedAt,
  expiresAt,
}: LabDetail): string => {
  const until = utc(expiresAt);
  if (consentAt === null) {
    return `${name} can no longer open the link. The invitation is deleted by ${until}.`;
  }
  const after =
    "Audio training stops, and the interview no longer counts toward anonymous statistics.";
  return completedAt === null
    ? `${name} can no longer continue; from the browser they used, they can only withdraw or delete the interview. ${after} Staff can read it until it’s deleted by ${until}.`
    : `The results stay: staff can read them until they’re deleted by ${until}. ${name} can then only withdraw or delete the interview, from the browser they used. ${after}`;
};

/**
 * What can't be undone, kept out of the way of reviewing: a menu that
 * revokes the link (while it works) or deletes the interview, each only
 * once staff confirm in a question that says what it does. The questions
 * sit outside the menu, so they stay once it closes.
 */
export const ManageInterview = ({ interview, refresh }: DetailProps) => {
  const navigate = useNavigate();
  const [asking, setAsking] = useState<"revoke" | "delete" | null>(null);
  const answer = (question: "revoke" | "delete") => (open: boolean) => {
    setAsking(open ? question : null);
  };
  const revocable = interview.status !== "revoked";
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">
            Manage
            <Icon icon={ChevronDownIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {revocable ? (
            <DropdownMenuItem
              icon={LinkIcon}
              variant="destructive"
              onSelect={() => {
                setAsking("revoke");
              }}
            >
              Revoke link
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            icon={TrashIcon}
            variant="destructive"
            onSelect={() => {
              setAsking("delete");
            }}
          >
            Delete interview
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {revocable ? (
        <ConfirmDialog
          open={asking === "revoke"}
          onOpenChange={answer("revoke")}
          title={`Revoke link for ${interview.name}?`}
          description={revokeWords(interview)}
          confirm="Revoke link"
          command={{ action: "revoke", id: interview.id }}
          done={refresh}
        />
      ) : null}
      <ConfirmDialog
        open={asking === "delete"}
        onOpenChange={answer("delete")}
        title={`Delete interview with ${interview.name}?`}
        description="Permanently deletes the link, recording, transcript, facts, feedback, reviews and staff notes. No anonymous statistics are kept. This can’t be undone."
        confirm="Delete interview"
        command={{ action: "delete", id: interview.id }}
        done={async () => {
          await navigate({ to: "/research/interviews", replace: true });
        }}
      />
    </>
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
