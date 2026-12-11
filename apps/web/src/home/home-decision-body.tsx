import type {
  BindingApprovalItem,
  OpenQuestionItem,
} from "@grasp-os/shared/waiting";
import type { WorkflowBindingTarget } from "@grasp-os/shared/workflow-resources";
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@grasp-os/ui/components/questionnaire";
import type { QuestionnaireAnswer } from "@grasp-os/ui/components/questionnaire";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { ConflictBody } from "../inbox/conflict-detail.tsx";
import { DecisionCard } from "../inbox/decision-card.tsx";
import { PendingBindingList } from "../workflows/binding-approvals.tsx";
import { HomeAnswers } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { ItemFacts } from "./home-notice-body.tsx";
import { EveryonesBody, OutcomeBody } from "./home-outcome-body.tsx";

// The body of something to decide or answer: whether a change whose
// answer was lost happened, a workflow's decision, a question the Brain
// asked, the bindings of a workflow's version, a sign-in or a skill to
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
  const { question } = notification;
  const answer = (answers: Record<string, QuestionnaireAnswer>) => {
    const text = answers.answer?.text.trim() ?? "";
    void act.settle(
      async (session) => await session.brain.answerGap(notification.gap, text),
      t`Answered: ${question}`
    );
  };
  return (
    <Questionnaire aria-label={t`Question`} onSubmit={answer}>
      <QuestionnaireItem name="answer" required>
        <QuestionnaireTitle>{question}</QuestionnaireTitle>
        <QuestionnaireInput />
        <QuestionnaireError />
      </QuestionnaireItem>
      <QuestionnaireActions>
        <QuestionnaireSubmit
          disabled={act.busy}
        >{t`Answer`}</QuestionnaireSubmit>
      </QuestionnaireActions>
    </Questionnaire>
  );
};

/** A workflow version's bindings, each approved for the version shown; the card stays while one still waits. */
const BindingsBody = ({
  act,
  subject,
}: {
  act: CardAct;
  subject: BindingApprovalItem;
}) => {
  const { t } = useLingui();
  const { workflow, version, bindings } = subject.pending;
  const { name } = workflow;
  const approve = async (alias: string, target: WorkflowBindingTarget) => {
    await act.settle(
      async (session) => {
        await session.workflowResources.approveBinding(workflow.id, {
          alias,
          target,
          reviewed: { version },
        });
      },
      t`Approved: ${alias} of ${name}.`,
      bindings.length > 1
    );
  };
  return (
    <PendingBindingList
      bindings={bindings}
      busy={act.busy}
      elsewhere={workflow.id}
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
          act.settled(said);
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
        onSettled={(said) => {
          act.settled(said);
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
