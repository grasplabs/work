import type { ShownMention } from "@grasp-os/shared/chat-mentions";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { Button } from "@grasp-os/ui/components/button";
import {
  Message,
  MessageContent,
  MessageFooter,
} from "@grasp-os/ui/components/message";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingText, tapTarget } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { use } from "react";
import type { ComponentProps, ReactNode } from "react";

import { FileCards, bubbleText } from "../chat-files.tsx";
import type { CardFile } from "../chat-files.tsx";
import { MentionText } from "../composer/mention-pills.tsx";
import { quoteOf } from "../composer/quote.ts";
import { QuotedOver } from "../composer/quoted.tsx";
import { useAboutIn } from "../documents/asked-about.tsx";
import { StarterTip } from "../starter-tip.tsx";
import { answeredOf } from "./answered.ts";
import { LongWords } from "./long-words.tsx";
import { SoulReaction } from "./reactions.tsx";
import { SentAt } from "./sent-at.tsx";
import { TalkBubble, TalkContext } from "./talk-bubble.tsx";
import { talkRow } from "./talk-row-styles.ts";
import { pendingMessage } from "./thread-rows.ts";
import type { Answer, Row, Unsent } from "./thread-rows.ts";

// A question's row in the thread: asked, on its way, not sent, withdrawn or
// queued.

const styles = stylex.create({
  // A person's answers to Grasp's questions, each question over its answer.
  answered: {
    display: "grid",
    gap: space["2"],
    margin: 0,
  },
  answeredPair: {
    display: "grid",
    gap: space["1"],
  },
  flat: { margin: 0 },
  // Keep longer relative times inside the message column in a narrow dock.
  question: {
    maxWidth: `min(${size.messageBubbleWidth}, 100% - ${space["24"]} - ${space["3"]})`,
  },
  // When a question was sent: beside its bubble, level with its middle.
  sentAt: {
    position: "absolute",
    insetInlineEnd: `calc(100% + ${space["3"]})`,
    insetBlockEnd: `calc((${size.messageTextLine} + ${space["5"]} - ${font.textXsLine}) / 2)`,
    width: "max-content",
    maxWidth: space["24"],
  },
  // Give longer translations room beside the bubble even in the dock.
  queuedLine: {
    display: "flex",
    flexDirection: "row-reverse",
    width: "100%",
    gap: space["3"],
  },
  queuedLabel: { alignSelf: "center", flexShrink: 0, maxWidth: "40%" },
  // A question not asked yet: how it stands, and the way to ask it now.
  standing: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["1"],
    minHeight: size.controlXs,
    paddingInlineEnd: space["4"],
  },
  notSent: { maxWidth: size.messageBubbleWidth, textAlign: "end" },
  notSentMark: { color: colors.destructive },
  // What to do about it, on one line whatever the words before it take;
  // on touch far enough apart for a finger each.
  together: {
    whiteSpace: "nowrap",
    "--tap-room-inline": `calc(${space["5"]} / 2)`,
  },
  between: { paddingInline: { default: 0, [media.pointerCoarse]: space["2"] } },
  // An action that is words in a line, not a button's shape beside it.
  inLine: {
    position: "relative",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.foreground,
    font: "inherit",
    cursor: "pointer",
    textDecorationLine: {
      default: "none",
      ":hover": { default: null, [media.hover]: "underline" },
    },
    ":is([aria-disabled=true])": {
      color: colors.mutedForeground,
      cursor: "default",
      textDecorationLine: "none",
    },
  },
  // The document a question without words is about, at its end.
  aboutAlone: {
    display: "flex",
    alignSelf: "flex-end",
    minWidth: 0,
    maxWidth: size.messageBubbleWidth,
  },
  // The files a question came with, over its words, at its end.
  files: {
    alignSelf: "flex-end",
    width: "100%",
    maxWidth: size.messageBubbleWidth,
  },
});

/**
 * What a question asked or queued while a change waits for the person
 * says under it: Grasp answers it once they decide on the change.
 */
const AnsweredOnceDecided = () => (
  <Text color="muted" size="xs">
    <Trans>This is answered once you decide on the change.</Trans>
  </Text>
);

const QuestionFiles = ({
  chatId,
  files,
}: {
  chatId: string;
  files: readonly CardFile[] | undefined;
}) =>
  files === undefined || files.length === 0 ? null : (
    <div {...stylex.props(styles.files)}>
      <FileCards chatId={chatId} files={files} />
    </div>
  );

/**
 * Under a question core didn't take, where its state always stands: one
 * quiet line of words, that it wasn't sent and why, then the two things to
 * do about it, as words in that line.
 */
const NotSent = ({ why, busy, onRetry, onEdit }: Unsent) => (
  <div {...stylex.props(styles.standing, styles.notSent)}>
    <Text color="muted" size="xs">
      <Trans>
        <span {...stylex.props(styles.notSentMark)}>Not sent.</span> {why}
      </Trans>{" "}
      <span {...stylex.props(styles.together)}>
        {onRetry === undefined ? null : (
          <>
            <StarterTip reason={busy}>
              <button
                type="button"
                onClick={busy === undefined ? onRetry : undefined}
                {...stylex.props(styles.inLine, focusRingText)}
              >
                <span aria-hidden="true" {...stylex.props(tapTarget)} />
                <Trans>Try again</Trans>
              </button>
            </StarterTip>
            <span aria-hidden="true" {...stylex.props(styles.between)}>
              {" · "}
            </span>
          </>
        )}
        <button
          type="button"
          onClick={onEdit}
          {...stylex.props(styles.inLine, focusRingText)}
        >
          <span aria-hidden="true" {...stylex.props(tapTarget)} />
          <Trans>Edit</Trans>
        </button>
      </span>
    </Text>
  </div>
);

/**
 * Under files sent without a word, in place of a bubble: which document they go
 * with, when they were sent, and the emoji the person's Soul put on them.
 */
const Wordless = ({
  about,
  at,
  reaction,
}: {
  about: ReactNode;
  at: string;
  reaction: string | undefined;
}) => {
  const talk = use(TalkContext);
  return (
    <>
      {about === null ? null : (
        <div {...stylex.props(styles.aboutAlone)}>{about}</div>
      )}
      <SentAt at={at} />
      {talk === undefined ? null : (
        <SoulReaction key={talk.chatId} name={talk.name} value={reaction} />
      )}
    </>
  );
};

/**
 * What the person asked, in their bubble: their answers to the agent's
 * questions (`asked`, the reply before it) as each question and its
 * answer; anything else as they wrote it. One asked after the step whose
 * change waits (`waits`) says it is answered once they decide. One sent
 * while Grasp worked that a stop withdrew before it was asked (`unanswered`) says it wasn't answered.
 * One another chat of theirs asked (`fromChat`) says so over it. The emoji
 * their Soul put on it (`reaction`) stands on its bubble, or under its files
 * where it has no words.
 */
export const Question = ({
  chatId,
  message,
  asked,
  reaction,
  waits = false,
  unanswered = false,
  unsent,
}: {
  chatId: string;
  message: {
    text: string;
    mentions?: readonly ShownMention[];
    files?: readonly CardFile[];
    fromChat?: true;
    at: string;
  };
  asked: Answer["asked"];
  reaction?: string | undefined;
  waits?: boolean;
  unanswered?: boolean;
  /** Core didn't take it. */
  unsent?: Unsent | undefined;
}) => {
  const answered =
    asked === undefined ? undefined : answeredOf(asked, message.text);
  const { quote: quoted, words } = quoteOf(message.text);
  const { file, quote } = useAboutIn(quoted);
  const visible = bubbleText(words, message.files);
  const talks = use(TalkContext) !== undefined;
  const said =
    answered === undefined ? (
      <MentionText text={visible} mentions={message.mentions} />
    ) : (
      <dl {...stylex.props(styles.answered)}>
        {answered.map(({ question, answer }) => (
          <div key={question} {...stylex.props(styles.answeredPair)}>
            <dt>
              <Text color="muted" size="sm">
                {question}
              </Text>
            </dt>
            <dd {...stylex.props(styles.flat)}>{answer}</dd>
          </div>
        ))}
      </dl>
    );
  return (
    <Message align="end" style={talks && talkRow.room}>
      <MessageContent>
        <QuestionFiles chatId={chatId} files={message.files} />
        {quote === undefined ? null : <QuotedOver quote={quote} />}
        {message.fromChat === true ? (
          <div {...stylex.props(styles.standing)}>
            <Text color="muted" size="xs">
              <Trans>Asked from another chat</Trans>
            </Text>
          </div>
        ) : null}
        {visible === "" ? (
          <Wordless about={file} at={message.at} reaction={reaction} />
        ) : null}
        {visible !== "" && talks ? (
          <TalkBubble actions={{ copyText: visible }} own reacted={reaction}>
            {file}
            <LongWords text={visible}>{said}</LongWords>
          </TalkBubble>
        ) : null}
        {visible === "" || talks ? null : (
          <Bubble align="end" variant="tinted" style={styles.question}>
            <BubbleContent>
              {file}
              {said}
            </BubbleContent>
            <SentAt at={message.at} style={styles.sentAt} />
          </Bubble>
        )}
        {waits || unanswered ? (
          <div {...stylex.props(styles.standing)}>
            {waits ? <AnsweredOnceDecided /> : null}
            {unanswered ? (
              <Text color="muted" size="xs">
                <Trans>Not answered</Trans>
              </Text>
            ) : null}
          </div>
        ) : null}
        {unsent === undefined ? null : <NotSent {...unsent} />}
      </MessageContent>
    </Message>
  );
};

/** Like a timestamp, Queued shows beside the bubble. The action or decision stays in view. */
export const QueuedQuestion = ({
  chatId,
  row: {
    message: { text, mentions, files },
    onSendNow,
    waits,
  },
  style,
}: {
  chatId: string;
  row: Extract<Row, { kind: "queued" }>;
  style: LayoutStyle;
}) => {
  const words = bubbleText(quoteOf(text).words, files);
  return (
    <Message align="end" style={style}>
      <MessageContent>
        <QuestionFiles chatId={chatId} files={files} />
        <div {...stylex.props(styles.queuedLine)}>
          {words !== "" && (
            <Bubble align="end" variant="outline">
              <BubbleContent>
                <MentionText text={words} mentions={mentions} />
              </BubbleContent>
            </Bubble>
          )}
          <MessageFooter style={styles.queuedLabel}>
            <Trans>Queued</Trans>
          </MessageFooter>
        </div>
        {waits ? (
          <div {...stylex.props(styles.standing)}>
            <AnsweredOnceDecided />
          </div>
        ) : null}
        {onSendNow === undefined ? null : (
          <Button onClick={onSendNow} size="xs" variant="ghost">
            <Trans>Send now</Trans>
          </Button>
        )}
      </MessageContent>
    </Message>
  );
};

/** What a question's row draws, on its way or core's copy of it. */
export const questionOf = (
  row: Extract<Row, { kind: "question" | "pending" }>
): Omit<ComponentProps<typeof Question>, "chatId"> =>
  row.kind === "question"
    ? {
        asked: row.asked,
        message: row.message,
        reaction: row.reaction,
        waits: row.waits,
      }
    : {
        asked: row.asked,
        message: pendingMessage(row.question),
        unsent: row.unsent,
      };
