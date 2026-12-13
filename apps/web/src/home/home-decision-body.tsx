import type { BindingTarget } from "@grasp-os/shared/binding-approvals";
import { brainGapTextMaxLength } from "@grasp-os/shared/brain-records";
import type {
  BindingApprovalItem,
  OpenQuestionItem,
} from "@grasp-os/shared/waiting";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { PendingBindingList } from "../binding-approvals.tsx";
import { ConflictBody } from "../inbox/conflict-detail.tsx";
import { DecisionCard } from "../inbox/decision-card.tsx";
import { HomeAnswers } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { ItemFacts } from "./home-notice-body.tsx";
import { EveryonesBody, OutcomeBody } from "./home-outcome-body.tsx";

// The body of something to decide or answer: whether a change whose
// answer was lost happened, a workflow's decision, a question the Brain
// asked, the bindings of an App or workflow version, a sign-in or a skill to
// review on its own page, and someone else's lost answer, for an admin to
// follow up (the lost answers in home-outcome-body.tsx).

/** A question the Brain asked the person, answered in their own words. */
const QuestionBody = ({
  act,
  subject,
}: {
  act: CardAct;
  subject: OpenQuestionItem;
}) => {
  const { t } = useLingui();
  const { notification } = subject;
  const { question, owner } = notification;
  const [draft, setDraft] = useState("");
  const disabled = act.busy || act.closed;
  return (
    <div {...stylex.props(cardStyles.parts)}>
      <Field name={notification.gap}>
        <FieldLabel>{question}</FieldLabel>
        {/* Whom it was asked of: the role that can answer it, as the Brain names it. */}
        <FieldDescription>{t`Asked of ${owner}. Everyone in the company reads your answer, with your name.`}</FieldDescription>
        <Textarea
          disabled={disabled}
          maxLength={brainGapTextMaxLength}
          onValueChange={setDraft}
          value={draft}
          rows={3}
        />
      </Field>
      <div {...stylex.props(cardStyles.foot)}>
        <Button
          size="sm"
          disabled={disabled || draft.trim() === ""}
          onClick={() => {
            void act.settle(
              async (session) =>
                await session.brain.answerGap(notification.gap, draft.trim()),
              t`Answered: ${question}`,
              "answered"
            );
          }}
        >{t`Answer`}</Button>
      </div>
    </div>
  );
};

/** An App or workflow version's bindings, each approved for the version shown; the card stays while one still waits. */
const BindingsBody = ({
  act,
  subject,
}: {
  act: CardAct;
  subject: BindingApprovalItem;
}) => {
  const { t } = useLingui();
  const { pending } = subject;
  const { name, type, id } = pending.subject;
  const approve = async (alias: string, target: BindingTarget) => {
    await act.settle(
      async (session) => {
        await session.bindingApprovals.approve(
          { type, id },
          {
            alias,
            target,
            reviewed: { version: pending.version },
          }
        );
      },
      t`Approved: ${alias} of ${name}.`,
      "approved",
      pending.bindings.length > 1
    );
  };
  return (
    <PendingBindingList
      pending={pending}
      busy={act.busy}
      elsewhere
      onApprove={approve}
    />
  );
};

/** The body of something to decide or answer, by its kind. */
export const HomeDecisionBody = ({
  act,
  item,
}: {
  act: CardAct;
  item: HomeItem;
}) => {
  const { t } = useLingui();
  const { subject } = item;
  if (subject.kind === "unknownOutcome") {
    return <OutcomeBody act={act} item={item} subject={subject} />;
  }
  if (subject.kind === "decision") {
    return (
      <DecisionCard
        decision={subject.decision}
        held={act.busy}
        level={3}
        onAnswered={(said) => {
          act.settled(said, "answered");
        }}
      />
    );
  }
  if (subject.kind === "openQuestion") {
    return <QuestionBody act={act} subject={subject} />;
  }
  if (subject.kind === "bindingApproval") {
    return <BindingsBody act={act} subject={subject} />;
  }
  if (subject.kind === "everyonesOutcome") {
    return <EveryonesBody subject={subject} />;
  }
  if (subject.kind === "conflict") {
    return (
      <ConflictBody
        busy={act.busy}
        onChangedElsewhere={(said) => {
          act.reread(said);
        }}
        onSettled={(said) => {
          act.settled(said, "answered");
        }}
        subject={subject}
      />
    );
  }
  if (subject.kind !== "signInAgain" && subject.kind !== "skillShare") {
    return null;
  }
  const label = subject.kind === "signInAgain" ? t`Sign in again` : t`Review`;
  return (
    <div {...stylex.props(cardStyles.parts)}>
      <ItemFacts subject={subject} />
      <HomeAnswers
        act={act}
        answers={
          item.target === undefined
            ? []
            : [{ label, primary: true, to: item.target }]
        }
      />
    </div>
  );
};
