import type { LabDetail } from "@grasp-os/shared/interview-lab";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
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
import { requestLab, sendLab } from "./manage.ts";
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
    "Audio training stops, and the interview no longer counts toward anonymous statistics.";
  return completedAt === null
    ? `The participant can no longer continue; from the browser they used, they can only withdraw or delete the interview. ${after} Staff can read it until it’s deleted by ${until}.`
    : `The results stay: staff can read them until they’re deleted by ${until}. The participant can then only withdraw or delete the interview, from the browser they used. ${after}`;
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
 * what sending needs is missing, which this says before staff try.
 */
export const Resend = ({
  interview,
  refresh,
  sending,
}: DetailProps & { sending: Sending | null }) => {
  const [error, setError] = useState<string | null>(null);
  const inactive = inactiveAssignment(sending, interview);
  const blocked = inactive ?? resendBlock(sending);
  const resend = async () => {
    setError(null);
    if (Date.now() >= interview.expiresAt) {
      const message =
        "This invitation expired. Create a new invitation instead.";
      setError(message);
      throw new Error(message);
    }
    const result = await sendLab({ action: "resend", id: interview.id });
    if (result.type === "unconfirmed") {
      const message =
        "We couldn’t confirm the resend. Refresh this interview and check the email status before trying again.";
      setError(message);
      throw new Error(message);
    }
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
        disabled={blocked !== null}
        onClick={resend}
        successText="Sent"
        errorText="Check status"
      >
        Resend invitation
      </Button>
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
