import type { Preview } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { layout } from "../home/tray-styles.ts";
import { look } from "./look-styles.ts";
import { ofTeammate, useKept } from "./unsent-drafts.ts";

// What a Soul couldn't know as it wrote, above what it wrote: each question
// with its own place to answer. The answers go back with the reply, which it
// then writes again.

const styles = stylex.create({
  asks: { gap: space["3"], paddingBlockEnd: space["4"] },
  does: { display: "flex" },
});

/** The most core takes of what to write anew with (`redraft`). */
const instructionMax = 1000;

/** What was answered so far, each under its question. */
export type Answered = Readonly<Record<string, string>>;

/** The name the answers to what a reply's writer couldn't know are kept under. */
export const answersIn = ({
  teammateId,
  draftId,
}: {
  teammateId: string;
  draftId: string;
}): string => ofTeammate(teammateId, `answers ${draftId}`);

/**
 * The questions in `missing`, as core joins them (its teammates/writing.ts).
 */
export const questionsIn = (missing: string | null): string[] =>
  missing === null
    ? []
    : [
        ...new Set(
          missing
            .split("; ")
            .map((question) => question.trim())
            .filter((question) => question !== "")
        ),
      ];

/** The longest a source is shown whole beside a question. */
const ruleMax = 240;

/**
 * What the company itself says about `question`, or about anything that is
 * open, for the person to decide by: each source in full. One that is too
 * long for that stays behind its pill, as its start may be about something
 * else.
 */
export const rulesOn = (
  sources: readonly Preview[],
  question?: string
): string[] => [
  ...new Set(
    sources.flatMap(({ excerpt, open = [] }) => {
      const rule = excerpt.replaceAll(/\s+/gu, " ").trim();
      const isAbout =
        question === undefined ? open.length > 0 : open.includes(question);
      return isAbout && rule !== "" && rule.length <= ruleMax ? [rule] : [];
    })
  ),
];

/**
 * The answers given, each after what was asked, a line each. Core tells the
 * two apart by the "?: " between them (its teammates/draft-facts.ts
 * `vouchedIn`), so a question always ends in one.
 */
const said = (questions: readonly string[], answers: Answered): string =>
  questions
    .flatMap((question) => {
      const answer = answers[question]?.trim() ?? "";
      const asked = question
        .replaceAll(/\s+/gu, " ")
        .replace(/[\s.:?]*$/u, "?");
      return answer === "" ? [] : [`${asked}: ${answer}`];
    })
    .join("\n");

/** A question as it stands on its own: it is written as a part of a sentence. */
const alone = (question: string): string =>
  question.charAt(0).toLocaleUpperCase() + question.slice(1);

export const OpenQuestions = ({
  teammateId,
  draftId,
  name,
  questions,
  sources,
  busy,
  first,
  onAnswer,
}: {
  teammateId: string;
  draftId: string;
  /** Who asks. */
  name: string;
  questions: readonly string[];
  /** What it was written from. */
  sources: readonly Preview[];
  busy: boolean;
  /** Answering comes before anything else that can be done with the reply. */
  first: boolean;
  /** Has it written again with what was answered; whether it is. */
  onAnswer: (instruction: string) => Promise<boolean>;
}) => {
  const [answers = {}, setAnswers] = useKept<Answered>(
    answersIn({ teammateId, draftId })
  );
  const instruction = said(questions, answers);
  // All of them together fit in what core takes.
  const asked = questions.reduce((sum, { length }) => sum + length + 3, 0);
  const room = Math.max(
    40,
    Math.floor((instructionMax - asked) / questions.length)
  );
  const send = async () => {
    if (await onAnswer(instruction)) {
      setAnswers(undefined);
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && instruction !== "") {
          void send();
        }
      }}
      {...stylex.props(look.stack, layout.edge, styles.asks)}
    >
      <Text as="p" size="sm">
        <Trans>{name} couldn’t find this. Do you know?</Trans>
      </Text>
      {questions.map((question) => (
        <Field key={question}>
          <FieldLabel>{alone(question)}</FieldLabel>
          {rulesOn(sources, question).map((words) => (
            <FieldDescription key={words}>
              <Trans>
                {name} found this about it: “{words}”
              </Trans>
            </FieldDescription>
          ))}
          <Input
            autoComplete="off"
            maxLength={room}
            onValueChange={(answer) => {
              const next = { ...answers, [question]: answer };
              setAnswers(next, said(questions, next) === "");
            }}
            readOnly={busy}
            value={answers[question] ?? ""}
          />
        </Field>
      ))}
      <div {...stylex.props(styles.does)}>
        <Button
          disabled={busy || instruction === ""}
          focusableWhenDisabled
          size="sm"
          type="submit"
          variant={first ? "default" : "outline"}
        >
          <Trans>Write it with this</Trans>
        </Button>
      </div>
    </form>
  );
};
