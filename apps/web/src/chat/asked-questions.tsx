import type {
  ChatAsked,
  ChatAskItem,
  ChatMessage,
} from "@grasp-os/shared/chat";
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
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";

import { formatList } from "../format.ts";
import { AskOfferSaid } from "./ask-offer.tsx";
import type { AskOffer } from "./ask-offer.tsx";
import { boxOff, Composer, lacksModel, NoModelNotice } from "./composer.tsx";
import { FailureLine } from "./failure-line.tsx";
import { ModelsUnavailableNotice } from "./models-unavailable.tsx";

const styles = stylex.create({
  asked: { display: "grid", gap: space["2"] },
  // While the person types instead: kept, with what they answered, unseen.
  away: { display: "none" },
  // Only a hold for where focus goes: no box of its own in the layout.
  room: { display: "contents" },
  // At the row's start, its words under the choices' marks.
  typeInstead: {
    marginInlineStart: `calc(-1 * ${space["3"]})`,
    marginInlineEnd: "auto",
  },
});

/** Where focus goes as the questions and the box change places. */
type FocusTo = "box" | "questions";

/**
 * The box's text, or the question shown and its first answer, in `room`.
 * A box that is off (no AI provider) has no text: its link to the AI
 * providers (an admin's), else the way back to the questions.
 */
const focusIn = (room: HTMLElement, to: FocusTo): void => {
  if (to === "box") {
    (
      room.querySelector<HTMLElement>('[role="textbox"]') ??
      room.querySelector<HTMLElement>('a[data-slot="no-provider-box"]') ??
      room.querySelector<HTMLElement>('[data-slot="back-to-questions"]')
    )?.focus();
    return;
  }
  const answers = room.querySelectorAll<HTMLElement>(
    "[role=radio], [role=checkbox], textarea, input:not([type=hidden]), [role=combobox], [role=switch]"
  );
  [...answers].find((answer) => answer.closest("[hidden]") === null)?.focus();
};

/** The box's text in `room`, focused with the cursor after its last word. */
const focusEnd = (room: HTMLElement): void => {
  const box = room.querySelector<HTMLElement>('[role="textbox"]');
  if (box === null) {
    return;
  }
  box.focus();
  const selection = getSelection();
  selection?.selectAllChildren(box);
  selection?.collapseToEnd();
};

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
// What is asked comes in kinds (`ChatAskItem`): each kind has its way to
// answer here (`answering`), and its answer reads as text (`answerText`).

/**
 * What `reply` asked the person: nothing when the tool refused the call,
 * its result among `messages` failed (core's `refusedCallOf`).
 */
export const askedOf = (
  reply: ChatMessage | undefined,
  messages: readonly ChatMessage[]
): ChatAsked | undefined => {
  if (reply?.role !== "assistant" || reply.asked === undefined) {
    return undefined;
  }
  const { callId } = reply.asked;
  const refused = messages.some(
    (message) =>
      message.role === "result" && message.failed && message.callId === callId
  );
  return refused ? undefined : reply.asked;
};

/**
 * The questions waiting for the person's answers: those the chat's latest
 * reply asked (`askedOf`), while nothing runs and nothing was said since.
 */
export const pendingAsk = (
  messages: readonly ChatMessage[],
  running: boolean
): ChatAsked | undefined =>
  running
    ? undefined
    : askedOf(
        messages.findLast(({ role }) => role !== "result"),
        messages
      );

/**
 * What the person answered to one question: the options they picked, by
 * index, and their own words, while they chose to answer so (`own`).
 */
export interface AskAnswer {
  picked: readonly number[];
  own?: string;
}

const unanswered: AskAnswer = { picked: [] };

/**
 * One answer as the person's message says it: what they picked, as the
 * options read, and their own words.
 */
const answerText = (item: ChatAskItem, { picked, own }: AskAnswer): string =>
  item.kind === "choice"
    ? formatList([
        ...picked.flatMap((index) => item.options[index]?.label ?? []),
        ...(own === undefined || own.trim() === "" ? [] : [own.trim()]),
      ])
    : (own?.trim() ?? "—");

type Structured = Exclude<ChatAskItem, { kind: "choice" }>;

// Questionnaire owns navigation, validation and submission. Its controlled
// text answer carries the visible control's words, including a select's label.
const StructuredQuestion = ({
  item,
  index,
}: {
  item: Structured;
  index: number;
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
      <QuestionnaireTitle>{item.label}</QuestionnaireTitle>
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

/**
 * The answers as the person's message: the one answer alone to a single
 * question, which answers what was just asked; otherwise each numbered,
 * one a line, after the question it answers, quoted as they saw it, so
 * the message reads as it was meant wherever it is read again: a chat
 * opened later, its summary, their memory and the brain.
 */
export const answersText = (
  asked: ChatAsked,
  given: readonly AskAnswer[]
): string => {
  const [only] = asked.questions;
  if (asked.questions.length === 1 && only !== undefined) {
    return answerText(only, given[0] ?? unanswered);
  }
  return asked.questions
    .map(
      (item, index) =>
        `${index + 1}. ${item.kind === "choice" ? item.question : item.label} — ${answerText(item, given[index] ?? unanswered)}`
    )
    .join("\n");
};

/** The person's answer to one question, as the questionnaire gives it. */
const answerOf = ({ values, text }: QuestionnaireAnswer): AskAnswer => ({
  picked: values.map(Number).toSorted((one, other) => one - other),
  ...(text === "" ? {} : { own: text }),
});

/**
 * The questions the agent asked, in the box's place, on Damsko's
 * Questionnaire: one at a time, each its choices (the recommended one
 * marked, several where it takes several) and words of the person's own,
 * Next and Back between them, and Send on the last; Type instead, or
 * Escape, goes back to the box. Hidden while the person types instead,
 * so what they answered stays for when they come back.
 */
export const AskedQuestions = ({
  asked,
  busy,
  children,
  failure,
  focusOnShow = false,
  hidden,
  model,
  models,
  onSend,
  onType,
}: {
  asked: ChatAsked;
  busy: boolean;
  children?: ReactNode;
  failure: string | undefined;
  /**
   * The question takes focus as it is drawn (its first answer), for a page
   * that asks one question after another in the box's place (a new agent's
   * chat): the chat's own questions leave focus where the person put it.
   */
  focusOnShow?: boolean;
  hidden: boolean;
  model?: string;
  models?: readonly string[];
  /** Sends the answers: true once core took them, false when it did not. */
  onSend: (text: string, given: readonly AskAnswer[]) => Promise<boolean>;
  /** Type instead, to the box: without it, no Type instead (the question's own words are the way). */
  onType?: () => void;
}) => {
  const { t } = useLingui();
  const canSend = !busy && !lacksModel(model);
  const place = useRef<HTMLDivElement>(null);
  const focusFirst = useRef(focusOnShow);
  useEffect(() => {
    if (focusFirst.current && place.current !== null) {
      focusFirst.current = false;
      focusIn(place.current, "questions");
    }
  }, []);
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
      <Questionnaire
        aria-label={t`Grasp asks`}
        // Sent only once core took the answers: until then the choices and
        // actions stay, to send again or type instead.
        onSubmit={async (sent) => {
          const given = asked.questions.map((_, index) => {
            const answer = sent[String(index)];
            return answer === undefined ? unanswered : answerOf(answer);
          });
          if (!(await onSend(answersText(asked, given), given))) {
            throw new Error("The answers were not sent.");
          }
        }}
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
              <QuestionnaireTitle>{item.question}</QuestionnaireTitle>
              {/* No choices: the person's own words alone, on lines of their own. */}
              {item.options.length === 0 ? null : (
                <QuestionnaireChoices>
                  {item.options.map((option, at) => (
                    <QuestionnaireChoice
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
              <QuestionnaireInput />
              <QuestionnaireError />
            </QuestionnaireItem>
          ) : (
            <StructuredQuestion key={item.id} item={item} index={index} />
          )
        )}
        <QuestionnaireActions>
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
          <QuestionnairePrevious />
          <QuestionnaireSkip />
          <QuestionnaireNext />
          <QuestionnaireSubmit disabled={!canSend} />
        </QuestionnaireActions>
      </Questionnaire>
      <NoModelNotice model={model} models={models} />
      <FailureLine>{failure}</FailureLine>
    </div>
  );
};

/** The way back to the questions, in the box at its end, once the person chose to type instead. */
const BackToQuestions = ({
  asked,
  onBack,
}: {
  asked: ChatAsked;
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const count = asked.questions.length;
  return (
    <Button
      aria-label={t`${plural(count, { one: "Back to the question", other: "Back to the # questions" })}`}
      data-slot="back-to-questions"
      onClick={onBack}
      size="sm"
      type="button"
      variant="secondary"
    >
      {t({
        message: plural(count, { one: "# question", other: "# questions" }),
        comment:
          "The small button in the chat's box that goes back to the questions Grasp asked, once the person chose to type instead.",
      })}
    </Button>
  );
};

/** How long the person has written nothing before questions take the box's place, as in T3 Code. */
const writtenMs = 1500;

/**
 * Whether the person is writing in the box now, typed or dictated: from
 * its words changing until they stand still for `writtenMs`, or are sent
 * or cleared. `wrote` hears each change.
 */
const useWriting = (): { writing: boolean; wrote: (text: string) => void } => {
  const [writing, setWriting] = useState(false);
  const idle = useRef(0);
  useEffect(
    () => () => {
      window.clearTimeout(idle.current);
    },
    []
  );
  return {
    writing,
    wrote: (text) => {
      window.clearTimeout(idle.current);
      setWriting(text.trim() !== "");
      idle.current = window.setTimeout(() => {
        setWriting(false);
      }, writtenMs);
    },
  };
};

/**
 * The box to ask in, or, while questions wait for the person (`asking`:
 * the agent's, or a page's own opening), those questions in its place,
 * until they answer or choose to type instead; then a way back to them
 * in it. Questions that come while the person is writing wait until
 * they pause: the box never goes from under their hands.
 */
export const AskOrCompose = ({
  asking,
  onAnswer,
  offer,
  reveal = 0,
  ...composer
}: ComponentProps<typeof Composer> & {
  asking: ChatAsked | undefined;
  onAnswer: (text: string, given: readonly AskAnswer[]) => Promise<boolean>;
  /** A question asked from the page over a draft, offered above the box (ask-offer.tsx). */
  offer?: AskOffer;
  /**
   * Counts the page's asks in the chat: each shows the box, over questions
   * that wait too, as Type instead does, keeping their answers.
   */
  reveal?: number;
}) => {
  const [typing, setTyping] = useState<string>();
  const [revealed, setRevealed] = useState(reveal);
  if (revealed !== reveal) {
    setRevealed(reveal);
    if (asking !== undefined) {
      setTyping(asking.callId);
    }
  }
  // No AI provider: the box says so, and nothing is offered over it.
  const noProvider = boxOff(composer.models, composer.model);
  const { onRetry } = composer;
  const { writing, wrote } = useWriting();
  const asked = asking !== undefined && typing !== asking.callId && !writing;
  // Type instead (or Escape) takes focus to the box; Back to the question,
  // to the question; once each is drawn.
  const room = useRef<HTMLDivElement>(null);
  const focusTo = useRef<FocusTo | null>(null);
  useEffect(() => {
    const to = focusTo.current;
    // Each once what it goes to is drawn: the questions while asked, else the box.
    if (
      to === null ||
      room.current === null ||
      (to === "questions") !== asked
    ) {
      return;
    }
    focusTo.current = null;
    focusIn(room.current, to);
  }, [asked]);
  // The questions take the box's place where the person had the cursor in
  // it: the cursor goes to them, not to nothing.
  const inBox = useRef(false);
  useEffect(() => {
    if (asked && inBox.current && room.current !== null) {
      focusIn(room.current, "questions");
    }
    inBox.current = false;
  }, [asked]);
  // Once the offer is gone: the cursor at the end of the box's text, after
  // the question `added`; else in the box as it was.
  const onOfferDone = (added: boolean) => {
    requestAnimationFrame(() => {
      if (room.current !== null) {
        if (added) {
          focusEnd(room.current);
        } else {
          focusIn(room.current, "box");
        }
      }
    });
  };
  return (
    <div
      onBlur={() => {
        inBox.current = false;
      }}
      onFocus={() => {
        inBox.current = !asked;
      }}
      ref={room}
      {...stylex.props(styles.room)}
    >
      <AskOfferSaid offer={asked || noProvider ? undefined : offer} />
      {asking === undefined ? null : (
        <AskedQuestions
          asked={asking}
          busy={composer.busy}
          failure={composer.failure}
          hidden={!asked}
          key={asking.callId}
          model={composer.model}
          models={composer.models}
          onSend={onAnswer}
          onType={() => {
            setTyping(asking.callId);
            focusTo.current = "box";
          }}
        >
          {asked ? composer.children : null}
        </AskedQuestions>
      )}
      {asked ? (
        <ModelsUnavailableNotice
          onRetry={onRetry}
          text={composer.unavailable}
        />
      ) : (
        <Composer
          {...composer}
          {...(offer === undefined || noProvider
            ? {}
            : {
                offer: {
                  ...offer,
                  onAdd: () => {
                    offer.onAdd();
                    onOfferDone(true);
                  },
                  onDismiss: () => {
                    offer.onDismiss();
                    onOfferDone(false);
                  },
                },
              })}
          before={
            asking === undefined || typing !== asking.callId ? undefined : (
              <BackToQuestions
                asked={asking}
                onBack={() => {
                  setTyping(undefined);
                  focusTo.current = "questions";
                }}
              />
            )
          }
          onText={(text) => {
            wrote(text);
            composer.onText(text);
          }}
        />
      )}
    </div>
  );
};
