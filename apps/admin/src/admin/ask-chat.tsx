/**
 * Ask Grasp's chat (GRA-657), as the prototype's admin draws it
 * (`components/admin/admin-ask.tsx`) in the platform's chat design: when
 * empty, its heading over what it reads and the box, and the questions to
 * start from as a list of rows; then the conversation, the box under it.
 * No files and no model choice: Ask Grasp's model is fixed
 * (src/admin/ask.ts). Each question goes with the admin's document as the
 * page shows it now (src/admin/ask-document.ts) and the conversation so
 * far; an answer can be stopped while it comes, copied, and asked again,
 * and one that didn't come says what to do next beside the way to do it.
 */
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@grasp-os/ui/components/alert";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@grasp-os/ui/components/message-scroller";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@grasp-os/ui/components/prompt-input";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { askGraspFn } from "./ask-functions.ts";
import type { AskAnswer, AskRefusal } from "./ask.ts";

/** The side gutter: a phone's 16px, more once there is room. */
const gutter = {
  default: space["4"],
  "@media (min-width: 640px)": space["6"],
} as const;

const styles = stylex.create({
  // Before anything is asked: the heading, what it reads, the box and the
  // questions to start from, in the middle of the page.
  start: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: "100%",
    flexShrink: 0,
    paddingInline: gutter,
    paddingBlock: {
      default: space["8"],
      "@media (min-width: 640px)": space["12"],
    },
  },
  startColumn: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    width: "100%",
    maxWidth: "48rem",
    paddingBlockEnd: space["10"],
  },
  intro: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["2"],
    textAlign: "center",
  },
  // A note under the box, its lines centred under it.
  note: { textAlign: "center" },
  // As wide as the column it stands in, as the box was.
  composer: { width: "100%", maxWidth: "none" },
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  // The conversation over the box, held to the window.
  chat: { display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0 },
  scroller: { flexGrow: 1, minHeight: 0 },
  // Each turn in the conversation's column, the room of the rows between them.
  row: {
    width: "100%",
    maxWidth: "48rem",
    marginInline: "auto",
    marginBlock: space["1"],
  },
  first: { marginBlockStart: space["6"] },
  mine: { display: "flex", justifyContent: "flex-end" },
  answer: { display: "flex", flexDirection: "column", gap: space["1"] },
  words: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 },
  actions: { display: "flex", alignItems: "center", gap: space["1"] },
  // What is said goes under its line.
  foot: {
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    width: "100%",
    maxWidth: "48rem",
    marginInline: "auto",
    paddingInline: gutter,
    paddingBlock: `${space["3"]} ${space["4"]}`,
  },
});

/** One thing said: a question, an answer, or why an answer didn't come. */
interface Said {
  /**
   * Its own for good: a turn asked again, or in the place of one dropped,
   * is another, which the conversation goes to and says as new.
   */
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Why this turn is no answer, for one that failed. */
  refused?: AskRefusal;
}

/**
 * What the chat says when Grasp didn't answer, by why: what's wrong, and
 * what to do next.
 */
const refusals: Readonly<Record<AskRefusal, string>> = {
  no_key:
    "Ask Grasp isn’t set up: Grasp’s OpenAI key (OPENAI_API_KEY) is missing from Secrets Store. Add it to the stage’s 1Password Environment, then run Deploy platform.",
  too_long: "This conversation is too long to send at once. Start a new one.",
  not_answered: "Grasp didn’t answer. Ask again in a moment.",
};

/** What Ask Grasp reads now: how many organizations answered, of how many, and the names of those that didn't. */
export interface AskCoverage {
  answered: number;
  total: number;
  unread: readonly string[];
}

const names = new Intl.ListFormat("en", { type: "conjunction" });

/** What it reads, in a sentence or two, as the chat's start and foot say it. */
const coverageWords = ({ answered, total, unread }: AskCoverage): string => {
  if (total === 0) {
    return "Add an organization to ask about its data.";
  }
  if (answered === total) {
    return total === 1
      ? "Grasp can use admin data from one organization."
      : `Grasp can use admin data from all ${total} organizations.`;
  }
  const missing =
    unread.length > 0 && unread.length <= 3
      ? ` Missing data from ${names.format(unread)}.`
      : "";
  return `Grasp has admin data for ${answered} of ${total} organizations.${missing}`;
};

const privacy = "Answers exclude interview transcripts.";

/** The questions to start from: one organization's call first, when the chat was opened for it. */
const startersFor = (name: string | undefined): string[] => [
  ...(name === undefined
    ? []
    : [
        `Prepare my next call with ${name}: where it stands, what to bring up, and what we still need to know.`,
      ]),
  "Which organizations need our attention today?",
  "Which organizations reached their onboarding target and need approval to go live?",
  "Which teams spend the most time on recurring work?",
  "Which organizations have the highest estimated AI costs in euros this month?",
];

const placeholder = "Ask about an organization or compare several";

/**
 * The most characters a question may have: what Ask Grasp takes
 * (src/admin/ask.ts, `maxQuestionChars`, server-side). A longer one
 * would be refused, and stay in the conversation.
 */
const maxQuestionChars = 8000;

/** The box: the question as it is written, and the button that sends it, or stops the answer coming. */
const Composer = ({
  waiting,
  onSend,
  onStop,
}: {
  waiting: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}) => (
  <PromptInput
    maxLength={maxQuestionChars}
    style={styles.composer}
    onSubmit={({ text }) => {
      if (text.trim() !== "" && !waiting) {
        onSend(text.trim());
      }
    }}
    status={waiting ? "streaming" : "ready"}
  >
    <PromptInputBody>
      <PromptInputTextarea
        aria-label="Your question"
        placeholder={placeholder}
      />
    </PromptInputBody>
    <PromptInputFooter>
      <PromptInputSubmit onStop={onStop} />
    </PromptInputFooter>
  </PromptInput>
);

/** An answer's actions: copy it, and ask its question again. */
const AnswerActions = ({
  text,
  onAgain,
}: {
  text: string;
  onAgain: (() => void) | null;
}) => (
  <div {...stylex.props(styles.actions)}>
    <CopyButton aria-label="Copy the answer" size="icon-xs" value={text} />
    {onAgain === null ? null : (
      <Button
        aria-label="Ask again"
        onClick={onAgain}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={RefreshCwIcon} />
      </Button>
    )}
  </div>
);

/** An answer that didn't come: why, and the way on beside it. */
const Failed = ({
  refused,
  onAgain,
  onStartOver,
}: {
  refused: AskRefusal;
  onAgain: (() => void) | null;
  onStartOver: (() => void) | undefined;
}) => {
  let action = null;
  if (refused === "too_long" && onStartOver !== undefined) {
    action = (
      <Button onClick={onStartOver} size="xs" variant="outline">
        Start a new chat
      </Button>
    );
  } else if (refused !== "too_long" && onAgain !== null) {
    action = (
      <Button onClick={onAgain} size="xs" variant="outline">
        Ask again
      </Button>
    );
  }
  return (
    <Alert variant="destructive">
      <AlertDescription>{refusals[refused]}</AlertDescription>
      {action === null ? null : <AlertAction>{action}</AlertAction>}
    </Alert>
  );
};

/** What stands under the last question while it has no answer: that one is coming, or was stopped. */
const Unanswered = ({
  waiting,
  stopped,
  onAgain,
}: {
  waiting: boolean;
  stopped: boolean;
  onAgain: () => void;
}) => {
  if (waiting) {
    return (
      <MessageScrollerItem messageId="waiting" style={styles.row}>
        <Shimmer>Reading the admin</Shimmer>
      </MessageScrollerItem>
    );
  }
  return stopped ? (
    <MessageScrollerItem messageId="stopped" style={styles.row}>
      <div {...stylex.props(styles.actions)}>
        <Text as="span" color="muted" size="sm">
          Stopped before it answered.
        </Text>
        <Button onClick={onAgain} size="xs" variant="outline">
          Ask again
        </Button>
      </div>
    </MessageScrollerItem>
  ) : null;
};

/** The chat: `document` is the admin as the page shows it when a question is asked. */
export const AskChat = ({
  document,
  about,
  coverage,
  onStartOver,
}: {
  document: () => string;
  /** The organization the chat was opened for, whose call it offers to prepare. */
  about?: string;
  /** What it reads now, said before anything is asked and under the box. */
  coverage?: AskCoverage;
  /** Starts a new chat, for a conversation grown too long to send. */
  onStartOver?: () => void;
}) => {
  const [said, setSaid] = useState<Said[]>([]);
  const [waiting, setWaiting] = useState(false);
  // Each question's number: a stopped one's answer, when it comes, is dropped.
  const asked = useRef(0);

  const ask = async (conversation: Said[]): Promise<void> => {
    asked.current += 1;
    const mine = asked.current;
    setSaid(conversation);
    setWaiting(true);
    let answer: AskAnswer = {
      text: null,
      truncated: false,
      refused: "not_answered",
    };
    try {
      answer = await askGraspFn({
        data: {
          document: document(),
          said: conversation
            .filter(({ refused }) => refused === undefined)
            .map(({ role, text }) => ({ role, text })),
        },
      });
    } catch {
      // Said as not answered.
    }
    if (mine !== asked.current) {
      return;
    }
    setWaiting(false);
    setSaid([
      ...conversation,
      answer.refused === null
        ? {
            id: crypto.randomUUID(),
            role: "assistant",
            text: answer.truncated
              ? `${answer.text}\n\n(The answer stopped at its length limit.)`
              : answer.text,
          }
        : {
            id: crypto.randomUUID(),
            role: "assistant",
            text: refusals[answer.refused],
            refused: answer.refused,
          },
    ]);
  };
  const send = (text: string) => {
    void ask([...said, { id: crypto.randomUUID(), role: "user", text }]);
  };
  // Opened from an organization's brief, its call is prepared at once: that is what the button said.
  const prepared = useRef(false);
  useEffect(() => {
    const [first] = startersFor(about);
    if (prepared.current || about === undefined || first === undefined) {
      return;
    }
    prepared.current = true;
    send(first);
  });
  const stop = () => {
    asked.current += 1;
    setWaiting(false);
  };
  /** Asks the question before answer `index` again, in place of that answer and what followed. */
  const again = (index: number) => () => {
    void ask(said.slice(0, index));
  };
  // A question left without its answer: the one whose answer was stopped.
  const stopped = !waiting && said.at(-1)?.role === "user";

  if (said.length === 0) {
    return (
      <div {...stylex.props(styles.start)}>
        <div {...stylex.props(styles.startColumn)}>
          <div {...stylex.props(styles.intro)}>
            <Heading level={2} size="lg">
              Ask about your organizations
            </Heading>
            <Text color="secondary" size="sm">
              {coverage === undefined
                ? privacy
                : `${coverageWords(coverage)} ${privacy}`}
            </Text>
          </div>
          <div {...stylex.props(styles.stack)}>
            <Composer onSend={send} onStop={stop} waiting={waiting} />
            <Text as="p" color="muted" size="xs">
              Suggested questions
            </Text>
            <section
              aria-label="Questions to start from"
              {...stylex.props(styles.stack)}
            >
              {startersFor(about).map((starter) => (
                <Button
                  key={starter}
                  onClick={() => {
                    send(starter);
                  }}
                  size="sm"
                  variant="outline"
                >
                  {starter}
                </Button>
              ))}
            </section>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.chat)}>
      <MessageScrollerProvider autoScroll>
        <MessageScroller style={styles.scroller}>
          <MessageScrollerViewport aria-label="The conversation">
            <MessageScrollerContent
              aria-busy={waiting}
              // No turn of its own, so a question asked after it is still
              // the newest, which the conversation goes to.
              foot={
                <Unanswered
                  onAgain={() => {
                    void ask(said);
                  }}
                  stopped={stopped}
                  waiting={waiting}
                />
              }
            >
              {said.map((turn, index) => (
                <MessageScrollerItem
                  key={turn.id}
                  messageId={turn.id}
                  scrollAnchor={turn.role === "user"}
                  style={[styles.row, index === 0 && styles.first]}
                >
                  {turn.role === "user" ? (
                    <div {...stylex.props(styles.mine)}>
                      <Bubble align="end">
                        <BubbleContent>
                          <span {...stylex.props(styles.words)}>
                            {turn.text}
                          </span>
                        </BubbleContent>
                      </Bubble>
                    </div>
                  ) : (
                    <div {...stylex.props(styles.answer)}>
                      {turn.refused === undefined ? (
                        <>
                          <p {...stylex.props(styles.words)}>{turn.text}</p>
                          <AnswerActions
                            onAgain={waiting ? null : again(index)}
                            text={turn.text}
                          />
                        </>
                      ) : (
                        <Failed
                          onAgain={waiting ? null : again(index)}
                          onStartOver={onStartOver}
                          refused={turn.refused}
                        />
                      )}
                    </div>
                  )}
                </MessageScrollerItem>
              ))}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
      <div {...stylex.props(styles.foot)}>
        <Composer onSend={send} onStop={stop} waiting={waiting} />
        <div {...stylex.props(styles.note)}>
          <Text color="muted" size="xs">
            {coverage === undefined
              ? `Grasp answers from the admin’s own numbers. ${privacy}`
              : `${coverageWords(coverage)} ${privacy}`}
          </Text>
        </div>
      </div>
    </div>
  );
};
