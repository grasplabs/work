import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { ArrowUpRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { useState } from "react";

import type { Target } from "../inbox/target-link.tsx";
import { TargetLink } from "../inbox/target-link.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";

// A card's foot, in one row: its answers, its next step first, each quiet
// and outlined (a press that goes to core, one asked once more where it
// can't be taken back, or the way to where it is done); then the card's
// own tools as icons (ask in chat, remind me later, mark done); then, at
// the row's end, why an answer waits or why core refused it. An answer
// that waits says why, and stays a Tab stop that says so.

/** One of a card's answers. */
export interface Answer {
  label: string;
  /** Its name, when the word alone doesn't say what it acts on. */
  name?: string;
  /** The card's own next step: first in the row. */
  primary?: boolean;
  /** Filled primary button (used sparingly, e.g. Confirm on an approval card). */
  filled?: boolean;
  onPress?: () => void;
  /** Done on its own page: the button leads there. */
  to?: Target;
  disabled?: boolean;
  /** The id of the line that says why it waits, while it does. */
  describedBy?: string;
  /** Asked once more before it is done. */
  confirm?: {
    title: string;
    description: string;
    /** Destructive unless saying so is not. */
    variant?: "default" | "destructive";
  };
}

/** An answer asked once more, in an alert dialog that closes once it is given. */
const ConfirmedAnswer = ({
  answer,
  confirm,
  disabled,
}: {
  answer: Answer;
  confirm: NonNullable<Answer["confirm"]>;
  disabled: boolean;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog onOpenChange={setOpen} open={open}>
      <AlertDialogTrigger asChild>
        <Button
          aria-describedby={disabled ? answer.describedBy : undefined}
          aria-label={answer.name}
          disabled={disabled}
          focusableWhenDisabled={disabled && answer.describedBy !== undefined}
          variant={answer.filled === true ? "default" : "outline"}
        >
          {answer.label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
          <AlertDialogDescription>{confirm.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <Button
            onClick={() => {
              answer.onPress?.();
              setOpen(false);
            }}
            variant={confirm.variant ?? "destructive"}
          >
            {answer.label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** One answer's button. */
const AnswerButton = ({ answer, busy }: { answer: Answer; busy: boolean }) => {
  if (answer.to !== undefined) {
    return (
      <Button asChild variant="outline">
        <TargetLink aria-label={answer.name} destination={answer.to}>
          {answer.label}
          <Icon icon={ArrowUpRightIcon} />
        </TargetLink>
      </Button>
    );
  }
  const disabled = busy || answer.disabled === true;
  if (answer.confirm !== undefined) {
    return (
      <ConfirmedAnswer
        answer={answer}
        confirm={answer.confirm}
        disabled={disabled}
      />
    );
  }
  const why = disabled ? answer.describedBy : undefined;
  return (
    <Button
      aria-describedby={why}
      aria-label={answer.name}
      disabled={disabled}
      focusableWhenDisabled={why !== undefined}
      onClick={() => {
        answer.onPress?.();
      }}
      variant={answer.filled === true ? "default" : "outline"}
    >
      {answer.label}
    </Button>
  );
};

/**
 * What the foot says after its buttons: why an answer waits (`held`, the
 * line that answer names as its description), for as long as it waits,
 * and why core refused what was asked, said at once to a screen reader.
 * A narrow card puts the reason for waiting above the buttons.
 */
const FootNote = ({
  problem,
  held,
}: {
  problem: string | undefined;
  held: { id: string; text: ReactNode } | undefined;
}) => (
  <>
    {held === undefined ? null : (
      <p id={held.id} {...stylex.props(cardStyles.note, cardStyles.held)}>
        {held.text}
      </p>
    )}
    {problem === undefined ? null : (
      <p role="alert" {...stylex.props(cardStyles.note, cardStyles.problem)}>
        {problem}
      </p>
    )}
  </>
);

/**
 * A card's foot: its answers, the next step first, then its tools, then
 * its note; off while something of the card's is on its way.
 */
export const HomeAnswers = ({
  answers,
  act,
  held,
}: {
  answers: readonly Answer[];
  act: Pick<CardAct, "busy" | "problem" | "tools">;
  /** Why an answer waits, while one does. */
  held?: { id: string; text: ReactNode } | undefined;
}) => (
  <div {...stylex.props(cardStyles.foot)}>
    {[
      ...answers.filter(({ primary }) => primary === true),
      ...answers.filter(({ primary }) => primary !== true),
    ].map((answer) => (
      <AnswerButton answer={answer} busy={act.busy} key={answer.label} />
    ))}
    {act.tools}
    <FootNote held={held} problem={act.problem} />
  </div>
);
