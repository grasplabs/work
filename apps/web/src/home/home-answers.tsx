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
import { useState } from "react";

import type { Target } from "../inbox/target-link.tsx";
import { TargetLink } from "../inbox/target-link.tsx";
import { cardStyles } from "./home-card-styles.ts";

// A card's answers, in one row at its foot, its next step last: a press
// that goes to core, one asked once more where it can't be taken back,
// or the way to where it is done. An answer that waits says why, and
// stays a Tab stop that says so.

/** One of a card's answers. */
export interface Answer {
  label: string;
  /** Its name, when the word alone doesn't say what it acts on. */
  name?: string;
  /** The card's own next step: filled; the rest quiet. */
  primary?: boolean;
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

const variantOf = ({ primary }: Answer) =>
  primary === true ? "default" : "outline";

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
          size="sm"
          variant={variantOf(answer)}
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
      <Button asChild size="sm" variant={variantOf(answer)}>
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
      size="sm"
      variant={variantOf(answer)}
    >
      {answer.label}
    </Button>
  );
};

/** A card's answers, in one row; off while something of the card's is on its way. */
export const HomeAnswers = ({
  answers,
  busy,
}: {
  answers: readonly Answer[];
  busy: boolean;
}) => (
  <div {...stylex.props(cardStyles.foot)}>
    {answers.map((answer) => (
      <AnswerButton answer={answer} busy={busy} key={answer.label} />
    ))}
  </div>
);
