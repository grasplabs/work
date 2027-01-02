import type { ChatAsked, ChatAskItem } from "@grasp-os/shared/chat-asks";
import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldDescription } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { NumberField } from "@grasp-os/ui/components/number-field";
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSkip,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@grasp-os/ui/components/questionnaire";
import type { QuestionnaireAnswer } from "@grasp-os/ui/components/questionnaire";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
} from "@grasp-os/ui/components/select";
import { Switch } from "@grasp-os/ui/components/switch";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { FailureLine } from "../failure-line.tsx";
import { takesPointer } from "../over-log.tsx";
import { answersText, unanswered } from "./asked-questions-data.ts";
import type { AskAnswer } from "./asked-questions-data.ts";
import { lacksModel, NoModelNotice } from "./composer.tsx";

const styles = stylex.create({
  asked: { display: "grid", gap: space["2"] },
  // While the person types instead: kept, with what they answered, unseen.
  away: { display: "none" },
  // At the row's start, its words under the choices' marks.
  typeInstead: {
    marginInlineStart: `calc(-1 * ${space["3"]})`,
    marginInlineEnd: "auto",
  },
});

// What the chat's agent asks the person (`askQuestions`), in place of the
// box to ask in: one question at a time, on Damsko's Questionnaire, each
// with its options, the one the agent recommends marked, and words of the
// person's own to answer otherwise; Back, Next and Send, and "Type
// instead" (or Escape) for the box itself, which keeps what was answered
// for when the person comes back. Keys: a number picks its option, Enter
// goes on. Everything asked is the model's plain text, shown as
// text, never as Markdown or a link. An option is data, not a command:
// picking one only fills in the answer, and Send sends the answers as the
// person's own message, which is all the agent ever gets of them.
// Anything it then changes still waits for them to confirm it in Grasp.
//
// Each kind of question has its own control. The chat receives their
// answers as plain text (`answersText`).

type Structured = Exclude<ChatAskItem, { kind: "choice" }>;

// Questionnaire owns navigation, validation and submission. Its controlled
// text answer carries the visible control's words, including a select's label.
const StructuredQuestion = ({
  item,
  index,
  told = false,
}: {
  item: Structured;
  index: number;
  told?: boolean;
}) => {
  const { t } = useLingui();
  const [value, setValue] = useState(
    item.kind === "boolean" ? String(item.defaultValue ?? false) : ""
  );
  const carrier = useRef<HTMLDivElement>(null);
  const yes = value === "true";
  let answer = value;
  if (item.kind === "boolean") {
    answer = yes ? t`Yes` : t`No`;
  }
  if (item.kind === "select") {
    answer = item.options.find((option) => option.value === value)?.label ?? "";
  }
  // A controlled value alone doesn't undo Skip. Route edits through the
  // questionnaire's input so it also updates validation and item status.
  const edit = (next: string) => {
    setValue(next);
    const field = carrier.current?.querySelector("textarea");
    if (field) {
      field.setRangeText(next, 0, field.value.length);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  };
  const control = () => {
    switch (item.kind) {
      case "boolean": {
        return (
          <>
            <Switch
              aria-label={item.label}
              checked={yes}
              onCheckedChange={(next) => {
                edit(String(next));
              }}
            />
            {item.description === undefined ? null : (
              <FieldDescription>{item.description}</FieldDescription>
            )}
          </>
        );
      }
      case "select": {
        return (
          <Select
            items={item.options}
            value={value || null}
            onValueChange={(next) => {
              edit(next ?? "");
            }}
          >
            <SelectTrigger aria-label={item.label}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
        );
      }
      case "number": {
        return (
          <NumberField
            aria-label={item.label}
            value={value === "" ? null : Number(value)}
            onValueChange={(next) => {
              edit(next === null ? "" : String(next));
            }}
            {...(item.min === undefined ? {} : { min: item.min })}
            {...(item.max === undefined ? {} : { max: item.max })}
            {...(item.step === undefined ? {} : { step: item.step })}
            {...(item.placeholder === undefined
              ? {}
              : { placeholder: item.placeholder })}
          />
        );
      }
      case "text": {
        const Control = item.multiline === true ? Textarea : Input;
        return (
          <Control
            aria-label={item.label}
            placeholder={item.placeholder}
            maxLength={item.maxLength}
            value={value}
            onValueChange={(next) => {
              edit(next);
            }}
          />
        );
      }
      default: {
        throw new Error("Unknown question kind");
      }
    }
  };
  return (
    <QuestionnaireItem
      name={String(index)}
      required={item.kind === "boolean" || item.required === true}
    >
      <div {...stylex.props(told && visuallyHidden)}>
        <QuestionnaireTitle>{item.label}</QuestionnaireTitle>
      </div>
      <Field>
        {control()}
        {item.kind === "text" ? (
          <FieldDescription>
            <Trans>This field will be visible in chat.</Trans>
          </FieldDescription>
        ) : null}
      </Field>
      <div hidden ref={carrier}>
        <QuestionnaireInput
          value={answer}
          onValueChange={(next) => {
            if (next === "") {
              setValue("");
            }
          }}
        />
      </div>
      <QuestionnaireError />
    </QuestionnaireItem>
  );
};

/** The person's answer to one question, as the questionnaire gives it. */
const answerOf = ({ values, text }: QuestionnaireAnswer): AskAnswer => ({
  picked: values.map(Number).toSorted((one, other) => one - other),
  ...(text === "" ? {} : { own: text }),
});

/**
 * The questions the agent asked, on Damsko's Questionnaire: one at a time,
 * each its choices (the recommended one marked, several where it takes
 * several) and words of the person's own, Next and Back between them, and
 * Send on the last. In a bubble of the Soul that asks (`inBubble`), the
 * chat's box stands under them for other words: one question alone has none
 * of its own, and where it takes one choice, pressing that sends it.
 */
export const AskedQuestions = ({
  asked,
  name,
  canSend,
  inBubble = false,
  told = false,
  children,
  onSend,
}: {
  asked: ChatAsked;
  /** What they are called, for a screen reader. */
  name: string;
  canSend: boolean;
  inBubble?: boolean;
  /** Its one question already stands in the words over it. */
  told?: boolean;
  /** What stands before their Back and Next. */
  children?: ReactNode;
  /** Sends the answers: true once core took them, false when it did not. */
  onSend: (text: string, given: readonly AskAnswer[]) => Promise<boolean>;
}) => {
  const [only] = asked.questions;
  const alone = inBubble && asked.questions.length === 1;
  const oncePressed =
    alone && only?.kind === "choice" && only.multiple !== true;
  return (
    <Questionnaire
      aria-label={name}
      bare={inBubble}
      // Sent only once core took the answers: until then the choices and
      // actions stay, to send again or type instead.
      onSubmit={async (sent) => {
        const given = asked.questions.map((_, index) => {
          const answer = sent[String(index)];
          return answer === undefined ? unanswered : answerOf(answer);
        });
        if (!(canSend && (await onSend(answersText(asked, given), given)))) {
          throw new Error("The answers were not sent.");
        }
      }}
      sendsOnChoice={oncePressed && canSend}
    >
      {asked.questions.length > 1 ? <QuestionnaireProgress /> : null}
      {asked.questions.map((item, index) =>
        item.kind === "choice" ? (
          <QuestionnaireItem
            key={item.question}
            multiple={item.multiple === true}
            name={String(index)}
            required
          >
            <div {...stylex.props(told && visuallyHidden)}>
              <QuestionnaireTitle>{item.question}</QuestionnaireTitle>
            </div>
            {/* No choices: the person's own words alone, on lines of their own. */}
            {item.options.length === 0 ? null : (
              <QuestionnaireChoices>
                {item.options.map((option, at) => (
                  <QuestionnaireChoice
                    disabled={oncePressed && !canSend}
                    key={option.label}
                    recommended={item.recommended === at}
                    value={String(at)}
                  >
                    {option.label}
                    {option.description === undefined ? null : (
                      <QuestionnaireChoiceDescription>
                        {option.description}
                      </QuestionnaireChoiceDescription>
                    )}
                  </QuestionnaireChoice>
                ))}
              </QuestionnaireChoices>
            )}
            {alone ? null : <QuestionnaireInput />}
            <QuestionnaireError />
          </QuestionnaireItem>
        ) : (
          <StructuredQuestion
            index={index}
            item={item}
            key={item.id}
            told={told}
          />
        )
      )}
      {oncePressed ? null : (
        <QuestionnaireActions>
          {children}
          <QuestionnairePrevious />
          <QuestionnaireSkip />
          <QuestionnaireNext />
          <QuestionnaireSubmit disabled={!canSend} />
        </QuestionnaireActions>
      )}
    </Questionnaire>
  );
};

/**
 * The questions the agent asked, in the box's place: Type instead, or
 * Escape, goes back to the box. Hidden while the person types instead,
 * so what they answered stays for when they come back.
 */
export const AskedQuestionsCard = ({
  asked,
  busy,
  children,
  failure,
  hidden,
  model,
  models,
  onSend,
  onShow,
  onType,
}: {
  asked: ChatAsked;
  busy: boolean;
  children?: ReactNode;
  failure: string | undefined;
  hidden: boolean;
  model?: string;
  models?: readonly string[];
  /** Sends the answers: true once core took them, false when it did not. */
  onSend: (text: string, given: readonly AskAnswer[]) => Promise<boolean>;
  onShow: () => void;
  /** Type instead, to the box: without it, no Type instead (the question's own words are the way). */
  onType?: () => void;
}) => {
  const { t } = useLingui();
  const canSend = !busy && !lacksModel(model);
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hidden) {
      onShow();
    }
  }, [hidden, onShow]);
  useEffect(() => {
    const element = place.current;
    // Listened to here: the Questionnaire takes its own keys, and has no
    // way out of the questions.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented && onType) {
        // Not also the chat's own Escape, which closes it.
        event.preventDefault();
        onType();
      }
    };
    element?.addEventListener("keydown", onKey);
    return () => {
      element?.removeEventListener("keydown", onKey);
    };
  }, [onType]);
  return (
    <div
      hidden={hidden}
      ref={place}
      {...stylex.props(styles.asked, hidden && styles.away)}
    >
      <div {...stylex.props(takesPointer)}>
        <AskedQuestions
          asked={asked}
          canSend={canSend}
          name={t`Grasp asks`}
          onSend={onSend}
        >
          {onType === undefined ? null : (
            <Button
              onClick={onType}
              size="sm"
              style={styles.typeInstead}
              variant="ghost"
            >
              <Trans>Type instead</Trans>
            </Button>
          )}
          {children}
        </AskedQuestions>
      </div>
      <NoModelNotice model={model} models={models} />
      <FailureLine>{failure}</FailureLine>
    </div>
  );
};
