import type { LabDetail } from "@grasp-os/shared/interview-lab";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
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
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { formatTime } from "../admin/format.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { sendLab } from "./manage.ts";
import { needsWords, resendNeeds } from "./sending.ts";
import type { Sending } from "./sending.ts";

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

// The participant, never by the interview's name: a personal link's name
// is staff's own label, not who opens it.
/** What revoking the link does, said where staff confirm it. */
const revokeWords = ({
  consentAt,
  completedAt,
  expiresAt,
}: LabDetail): string => {
  const until = utc(expiresAt);
  if (consentAt === null) {
    return `The participant can no longer open the link. The invitation is deleted by ${until}.`;
  }
  const after =
    "Audio training stops and anonymous statistics exclude this interview.";
  return completedAt === null
    ? `The participant can’t continue, and can only withdraw or delete it from the browser they used. ${after} Staff can still read it until deletion by ${until}.`
    : `The participant can only withdraw or delete it from the browser they used. ${after} Results stay readable by staff until deletion by ${until}.`;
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
        title={`Delete interview “${interview.name}”?`}
        description="Permanently deletes the link, recording, transcript, read-back notes, feedback, reviews and staff notes. No anonymous statistics are kept. This can’t be undone."
        confirm="Delete interview"
        command={{ action: "delete", id: interview.id }}
        done={async () => {
          await navigate({ to: "/research/interviews", replace: true });
        }}
      />
    </>
  );
};

/** Whether the environment is ready to send an invitation again. */
const resendBlock = (sending: Sending | null): string | null => {
  if (sending === null) {
    return "Couldn’t check whether invitations can be sent. Refresh to check again.";
  }
  if (sending.paused) {
    return "Interviews are paused. Resume them in Settings to send this again.";
  }
  const needs = resendNeeds(sending.invitationSetup);
  return needs.length === 0
    ? null
    : `Sending it again needs ${needsWords(needs)}.`;
};

const inactiveAssignment = (
  sending: Sending | null,
  interview: LabDetail
): string | null => {
  if (!sending) {
    return null;
  }
  if (!sending.versions.includes(interview.version)) {
    return "This interviewer version is archived. Create a new invitation with an active version.";
  }
  const role = interview.persona;
  if (role) {
    const current = sending.personas.find((item) => item.id === role.id);
    if (!current || current.archived || current.version !== role.version) {
      return "This persona changed or was archived. Create a new invitation with a current persona.";
    }
  }
  return null;
};

/**
 * Sends an email invitation again, while nobody has used it yet. The
 * service refuses once the link was opened, revoked or expired, and while
 * what sending needs is missing. Confirm every replacement, even after
 * a failure, because an older link can still be valid.
 */
export const Resend = ({
  interview,
  refresh,
  sending,
}: DetailProps & { sending: Sending | null }) => {
  const [seen, setSeen] = useState(interview);
  // A later refusal says nothing about an earlier send with a lost reply.
  const [unresolved, setUnresolved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (seen !== interview) {
    setSeen(interview);
    setError(null);
    setUnresolved(false);
    setConfirming(false);
  }
  if (interview.status !== "invited" || interview.email === undefined) {
    return null;
  }
  const inactive = inactiveAssignment(sending, interview);
  const blocked = inactive ?? resendBlock(sending);
  const unconfirmed = interview.delivery === "unconfirmed" || unresolved;
  const sendOnce = async () => {
    setError(null);
    if (Date.now() >= interview.expiresAt) {
      setError("This invitation expired. Create a new invitation instead.");
      return;
    }
    setBusy(true);
    const result = await sendLab({ action: "resend", id: interview.id });
    setBusy(false);
    if (result.type === "unconfirmed") {
      setUnresolved(true);
      return;
    }
    if (result.type === "error") {
      setError(result.message);
      return;
    }
    if (result.type !== "done") {
      setError("Couldn’t resend the invitation. Refresh and check its status.");
      return;
    }
    setUnresolved(false);
    refresh();
  };
  const openConfirm = () => {
    if (Date.now() >= interview.expiresAt) {
      setError("This invitation expired. Create a new invitation instead.");
      return;
    }
    setConfirming(true);
  };
  const confirmDescription =
    unconfirmed || interview.delivery === "pending"
      ? `The earlier email may still arrive. Check with ${interview.email} first. Sending a new link makes the earlier one stop working.`
      : `Send a new link to ${interview.email}? Any earlier link will stop working.`;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={blocked !== null}
        onClick={openConfirm}
      >
        Resend invitation
      </Button>
      <AlertDialog
        open={confirming}
        dismissible={!busy}
        onOpenChange={(next) => {
          if (!busy) {
            setConfirming(next);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Resend invitation?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmDescription}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={busy}
              onClick={() => {
                setConfirming(false);
              }}
            >
              Cancel
            </AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                await sendOnce();
                setConfirming(false);
              }}
            >
              Send new link
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {blocked === null ? null : (
        <Alert variant="warning">
          <AlertTitle>Can’t resend the invitation</AlertTitle>
          <AlertDescription>
            {`${blocked} `}
            {inactive === null ? null : (
              <Link to="/research/interviews">All interviews</Link>
            )}
            {sending !== null && inactive === null && (
              <Link to="/research/settings">Open Settings</Link>
            )}
          </AlertDescription>
        </Alert>
      )}
      {unresolved ? (
        <Alert variant="warning">
          <AlertTitle>Resend not confirmed</AlertTitle>
          <AlertDescription>
            We couldn’t confirm whether the mail service accepted this email, so
            it may still have arrived. Refresh to check the status and confirm
            with the recipient before resending — resending invalidates the
            earlier link.
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={refresh}>
              Refresh status
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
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
  const [unconfirmed, setUnconfirmed] = useState(false);
  const close = () => {
    setOpen(false);
    setText("");
    setError(null);
    setUnconfirmed(false);
    if (unconfirmed) {
      refresh();
    }
  };
  const save = async () => {
    setBusy(true);
    const result = await sendLab({ action: "note", id, line, text });
    setBusy(false);
    if (result.type === "unconfirmed") {
      setError(null);
      setUnconfirmed(true);
      return;
    }
    if (result.type === "error") {
      setError(result.message);
      return;
    }
    close();
    refresh();
  };
  return (
    <Dialog
      open={open}
      dismissible={!busy}
      onOpenChange={(next) => {
        if (!busy) {
          if (next) {
            setOpen(true);
          } else {
            close();
          }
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
              readOnly={unconfirmed}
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
          {unconfirmed ? (
            <Alert variant="warning">
              <AlertTitle>Save not confirmed</AlertTitle>
              <AlertDescription>
                Your note may already be there. Copy the text above, then check
                the interview before adding it again.
              </AlertDescription>
            </Alert>
          ) : null}
          {error === null ? null : (
            <Alert variant="destructive">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          )}
        </DialogBody>
        <DialogFooter>
          {unconfirmed ? (
            <Button onClick={close}>Check interview</Button>
          ) : (
            <>
              <Button variant="outline" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button disabled={busy || !text.trim()} onClick={save}>
                Save note
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
