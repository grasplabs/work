import type { BindingTarget } from "@grasp-os/shared/binding-approvals";
import { brainGapTextMaxLength } from "@grasp-os/shared/brain-records";
import type {
  BindingApprovalItem,
  OpenQuestionItem,
} from "@grasp-os/shared/waiting";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { PendingBindingList } from "../decisions/binding-approvals.tsx";
import { DecisionCard } from "../decisions/decision-card.tsx";
import { CardFoot, HomeAnswers } from "./home-answers.tsx";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { ItemFacts } from "./home-notice-body.tsx";
import { OutcomeBody } from "./home-outcome-body.tsx";
import { layout } from "./tray-styles.ts";

// The body of something to decide or answer: whether a change whose
// answer was lost happened (home-outcome-body.tsx), a workflow's
// decision, a question the Brain asked, the bindings of an App or workflow
// version, and a sign-in or a skill to review on its own page.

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
    <>
      <div {...stylex.props(layout.section, layout.ruled, layout.edge)}>
        <Field name={notification.gap}>
          {/* The card's own title asks it already. */}
          <span {...stylex.props(visuallyHidden)}>
            <FieldLabel>{question}</FieldLabel>
          </span>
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
      </div>
      <HomeAnswers
        act={act}
        answers={[
          {
            label: t`Answer`,
            primary: true,
            filled: true,
            disabled: act.closed || draft.trim() === "",
            onPress: () => {
              void act.settle(
                async (session) =>
                  await session.brain.answerGap(notification.gap, draft.trim()),
                t`Answered: ${question}`,
                "answered"
              );
            },
          },
        ]}
      />
    </>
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
    const refused = await act.settle(
      async (session) => {
        await session.bindingApprovals.approve(
          { type, id },
          {
            alias,
            target,
            // Nothing served it as this was listed.
            reviewed: { version: pending.version, approval: null },
          }
        );
      },
      t`Approved: ${alias} of ${name}.`,
      "approved",
      pending.bindings.length > 1
    );
    if (refused === "binding.conflict") {
      act.reread(
        t`Someone else changed this at the same time. Check how it is now before you approve it again.`
      );
    }
  };
  return (
    <>
      <div
        data-home-acts=""
        {...stylex.props(layout.section, layout.ruled, layout.edge)}
      >
        <PendingBindingList
          pending={pending}
          busy={act.busy}
          elsewhere
          onApprove={approve}
        />
      </div>
      <CardFoot act={act} />
    </>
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
        renderFoot={(answers) => <CardFoot act={act}>{answers}</CardFoot>}
        held={act.busy}
        level={3}
        // The card's own title names the workflow already.
        showSource={false}
        onAnswered={(said) => {
          act.settled(said, "answered");
        }}
        style={[layout.section, layout.ruled, layout.edge]}
      />
    );
  }
  if (subject.kind === "openQuestion") {
    return <QuestionBody act={act} subject={subject} />;
  }
  if (subject.kind === "bindingApproval") {
    return <BindingsBody act={act} subject={subject} />;
  }
  if (subject.kind !== "signInAgain" && subject.kind !== "skillShare") {
    return null;
  }
  const label = subject.kind === "signInAgain" ? t`Sign in again` : t`Review`;
  return (
    <>
      <ItemFacts subject={subject} />
      <HomeAnswers
        act={act}
        answers={
          item.target === undefined
            ? []
            : [{ label, primary: true, to: item.target }]
        }
      />
    </>
  );
};
