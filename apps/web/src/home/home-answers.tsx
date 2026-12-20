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
import type { ReactNode } from "react";

import type { Target } from "../inbox/target-link.tsx";
import { TargetLink } from "../inbox/target-link.tsx";
import type { CardAct } from "./home-card.tsx";
import { layout } from "./home-mail-styles.ts";

// A card's foot, in one row: its answers, its next step first (a press that
// goes to core, one asked once more where it can't be taken back, or the way
// to where it is done), then at its end the card's own tools as quiet icons;
// under it why an answer waits or why core refused it. An answer that waits
// says why, and stays a Tab stop that says so.

const styles = stylex.create({
  // Two long answers on a phone take a row each.
  wrap: { flexWrap: "wrap" },
});

/** One of a card's answers. */
export interface Answer {
  label: string;
  /** Its name, when the word alone doesn't say what it acts on. */
  name?: string;
  /** The card's own next step: first in the row. */
  primary?: boolean;
  /** A yes: the one filled button a card has. */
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

/** How an answer is drawn: the yes filled, the next step outlined, any other quiet. */
const looksOf = ({ filled, primary }: Answer) => {
  if (filled === true) {
    return "default";
  }
  return primary === true ? "outline" : "ghost";
};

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
          variant={looksOf(answer)}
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
      <Button asChild size="sm" variant="outline">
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
      variant={looksOf(answer)}
    >
      {answer.label}
    </Button>
  );
};

/**
 * A card's foot: `children`, its answers, then its tools; and under them why
 * an answer waits (`held`, the line that answer names as its description)
 * and why core refused what was asked, said at once to a screen reader.
 */
export const CardFoot = ({
  act,
  held,
  ruled = true,
  children,
}: {
  act: Pick<CardAct, "problem" | "tools">;
  /** Why an answer waits, while one does. */
  held?: { id: string; text: string } | undefined;
  /** Set apart by a hairline, but under the tinted block of what goes out. */
  ruled?: boolean;
  children?: ReactNode;
}) => (
  <>
    <div
      data-home-acts=""
      {...stylex.props(layout.foot, styles.wrap, ruled && layout.ruled)}
    >
      {children}
      <div {...stylex.props(layout.end)}>{act.tools}</div>
    </div>
    {held === undefined ? null : (
      <p id={held.id} {...stylex.props(layout.under, layout.edge)}>
        {held.text}
      </p>
    )}
    {act.problem === undefined ? null : (
      <p
        role="alert"
        {...stylex.props(layout.under, layout.refused, layout.edge)}
      >
        {act.problem}
      </p>
    )}
  </>
);

/** A card's foot with `answers`, the next step first; off while something of the card's is on its way. */
export const HomeAnswers = ({
  answers,
  act,
  held,
  ruled,
}: {
  answers: readonly Answer[];
  act: Pick<CardAct, "busy" | "problem" | "tools">;
  held?: { id: string; text: string } | undefined;
  ruled?: boolean;
}) => (
  <CardFoot act={act} held={held} ruled={ruled}>
    {[
      ...answers.filter(({ primary }) => primary === true),
      ...answers.filter(({ primary }) => primary !== true),
    ].map((answer) => (
      <AnswerButton answer={answer} busy={act.busy} key={answer.label} />
    ))}
  </CardFoot>
);
