import {
  Questionnaire,
  QuestionnaireChoice,
  QuestionnaireChoices,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireTitle,
} from "@grasp-os/ui/components/questionnaire";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useFirstQuestion } from "./soul-start.ts";

const styles = stylex.create({
  card: {
    width: "30rem",
    maxWidth: "100%",
    marginBlockStart: space["3"],
  },
});

/**
 * What a new Soul asks under its hello: what to help with most, with a few
 * answers to press and a line for any other. Each goes as the person's own
 * message, at once, and the box under the thread answers it as well.
 */
export const FirstQuestionCard = ({
  name,
  canSend,
  onAnswer,
}: {
  /** The Soul that asks. */
  name: string;
  canSend: boolean;
  /** Sends it: true once core took it, false when it did not. */
  onAnswer: (words: string) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const answers = [
    t`Keep up with my email`,
    t`Answer customers’ questions`,
    t`Check quotes`,
    t`Prepare my week`,
  ];
  return (
    <div {...stylex.props(styles.card)}>
      <Questionnaire
        aria-label={t`${name} asks`}
        // One that didn't go stays open, to be pressed again; so does one
        // typed while nothing can be sent.
        onSubmit={async ({ help }) => {
          const words = help?.values[0] ?? help?.text.trim() ?? "";
          if (!canSend || !(await onAnswer(words))) {
            throw new Error("The answer was not sent.");
          }
        }}
        sendsOnChoice={canSend}
        shortcuts="letters"
      >
        <QuestionnaireItem name="help" required>
          <QuestionnaireTitle>{useFirstQuestion()}</QuestionnaireTitle>
          <QuestionnaireChoices>
            {answers.map((words) => (
              <QuestionnaireChoice
                disabled={!canSend}
                key={words}
                value={words}
              >
                {words}
              </QuestionnaireChoice>
            ))}
          </QuestionnaireChoices>
          <QuestionnaireInput placeholder={t`Something else`} />
        </QuestionnaireItem>
      </Questionnaire>
    </div>
  );
};
