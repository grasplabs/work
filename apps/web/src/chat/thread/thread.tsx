import type {
  ChatMessage,
  ChatPartial,
  ChatQueued,
  ChatReading,
} from "@grasp-os/shared/chat";
import type { ChatToolEvent } from "@grasp-os/shared/chat-tools";
import type { ModelWait } from "@grasp-os/shared/models";
import { MessageSkeleton } from "@grasp-os/ui/components/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@grasp-os/ui/components/message-scroller";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Suspense, lazy, useId, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import type { ThinkingOf } from "../../brain/thinking/play.ts";
import { formatDuration } from "../../format.ts";
import type { ThreadAppPlan } from "../cards/app-plan-card.tsx";
import type { ThreadBuild } from "../cards/build-progress.tsx";
import { pendingCard } from "../cards/make-card.tsx";
import { lastRename } from "../cards/name-card.tsx";
import { pendingSoul } from "../cards/soul-card.tsx";
import type { HeldStatus } from "../chat-states.ts";
import { modelName } from "../composer/model-names.ts";
import type { PendingQuestion } from "../composer/pending-question.ts";
import { startOf } from "../composer/quote.ts";
import type { OverDocument } from "../documents/documents.ts";
import { ChatDocuments } from "../documents/reader.tsx";
import type { TalkNow } from "../documents/talk-over.tsx";
import { readingStyles } from "../reading.stylex.ts";
import { useAnswerThinking, useThinkingStep } from "./answer-thinking.tsx";
import { AnswerLinks } from "./answer-words.tsx";
import { CutOff } from "./cut-off.tsx";
import { QuestionRail } from "./question-rail.tsx";
import { QuoteSelection } from "./quote-selection.tsx";
import { KeepReadingPlace, openingPosition } from "./reading-place.ts";
import { recoveredSteps } from "./recovered-steps.ts";
import { useSendFlight } from "./send-flight.ts";
import type { SoulAsking } from "./soul-asks.tsx";
import { SoulLine } from "./soul-line.tsx";
import type { ThreadSoul } from "./soul-line.tsx";
import { soulWorkOf } from "./soul-work.ts";
import type { ToldWork } from "./soul-work.ts";
import type { SourceName } from "./sources.tsx";
import { TalkContext, TalkTime, useTalk } from "./talk-bubble.tsx";
import { AnswerRow, onlyThinks } from "./thread-answer.tsx";
import type { RowContext } from "./thread-answer.tsx";
import { GreetingRow, OlderRow, greetsOver } from "./thread-older.tsx";
import type { ThreadOlder } from "./thread-older.tsx";
import { Question, QueuedQuestion, questionOf } from "./thread-question.tsx";
import {
  afterRow,
  answeringRow,
  answersAbove,
  askedOver,
  flyingRowId,
  isAsAtRest,
  lastAnswerIn,
  lastAnswerOf,
  progressOf,
  questionsOf,
  queuedRowsOf,
  rowsOf,
  talkTimes,
  waitsOnDecision,
  withForYou,
  withLast,
  withLive,
  withoutReacted,
  withUnsent,
} from "./thread-rows.ts";
import type { AnswerTurn, NotTaken, Row } from "./thread-rows.ts";
import { turnsOf, workedFor } from "./turns.ts";
import { linesOf } from "./web-citations.ts";
import { readingFileOf } from "./work-state.ts";
import type { WorkState } from "./work-state.ts";

// The chat's thread. Which row stands where is worked out in thread-rows.ts;
// a question's row is drawn in thread-question.tsx, an answer's in
// thread-answer.tsx, and what stands over the first in thread-older.tsx.

const styles = stylex.create({
  // Where the thread is narrow, at its end: in the middle it stood on the
  // buttons of a card, which begin at the start.
  toEnd: {
    justifySelf: {
      default: "stretch",
      "@container (width < 36rem)": "end",
    },
    marginInlineEnd: {
      default: 0,
      "@container (width < 36rem)": space["4"],
    },
  },
  // The thread takes the room the chat gives it; the scroller is as tall as its box.
  room: {
    containerType: "size",
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // Leave one space unit on each side of a join inside the queue. Each
  // scroller item gives its message four, and keeps its own scroll target.
  queuedAfter: { marginBlockStart: `calc(-1 * ${space["3"]})` },
  queuedBefore: { marginBlockEnd: `calc(-1 * ${space["3"]})` },
  // A loading pair: the person's question over Grasp's answer.
  pair: { display: "grid", gap: space["6"] },
  // The questions a stop withdrew, as far apart as rows of their own are
  // (MessageScrollerItem's room above and below each).
  unanswered: { display: "grid", gap: space["4"] },
});

/**
 * An answer's thinking as a card (chat/cards/thinking-card.tsx), loaded once an
 * answer shows one: it draws the brain's shapes, which the thread, in the
 * dock on every page, never loads before.
 */
const ThinkingCard = lazy(async () => {
  const { ThinkingCard: card } = await import("../cards/thinking-card.tsx");
  return { default: card };
});

/** What Grasp does while it works on a question, said as the line over its answer: until anything of that has come, it thinks. */
const useWorkingLabel = (): ((
  doing: WorkState | undefined,
  file: string | undefined,
  checking: boolean,
  modelWait: ModelWait | null
) => string) => {
  const { t } = useLingui();
  return (doing, file, checking, modelWait) => {
    if (checking) {
      return t({
        message: "Checking the app…",
        comment:
          "Grasp checks the App it changed (its types, lint and preview) before its turn ends.",
      });
    }
    if (modelWait?.kind === "rate_limited") {
      const time = formatDuration(modelWait.seconds * 1000);
      return t({
        message: `Your AI provider is busy. Trying again in ${time}.`,
        comment:
          "The AI provider asked Grasp to wait before asking again (its rate limit); Grasp waits, then asks again by itself. {time} is how long, written short (12s, 2m).",
      });
    }
    if (modelWait?.kind === "fallback") {
      const model = modelName(modelWait.model);
      return t({
        message: `Answering with ${model} instead.`,
        comment:
          "The chosen model couldn't take the question (its provider refused or was busy), so another of the organization's models answers it; {model} is that model's name.",
      });
    }
    if (file !== undefined) {
      return t({
        message: `Reading ${file}`,
        comment: "Grasp reads a file the person attached; {file} is its name.",
      });
    }
    return {
      thinking: t`Thinking`,
      writing: t`Writing`,
      working: t`Working on it`,
    }[doing ?? "thinking"];
  };
};

/**
 * What the thread shows after its messages (`children`), with Continue
 * first for a turn cut off (`onContinue`), and why, where core said (`why`).
 */
const withCutOff = (
  children: ReactNode,
  onContinue: (() => void) | undefined,
  why: string | undefined
): ReactNode =>
  onContinue === undefined ? (
    children
  ) : (
    <>
      <CutOff onContinue={onContinue} why={why} />
      {children}
    </>
  );

/** Where the page passes no calls of the chat's code. */
const noTools: readonly ChatToolEvent[] = [];

/** Where nothing is queued. */
const noQueued: readonly ChatQueued[] = [];

/** The Soul the chat is with, at what it does now, under the thread's rows; nothing in Grasp's own chats. */
const SoulFoot = ({
  soul,
  withSoul,
  row,
  told,
  drafts,
  pending,
  running,
}: {
  soul: ThreadSoul | undefined;
  withSoul: boolean;
  row: string | undefined;
  told: ToldWork | undefined;
  drafts: string | undefined;
  pending: PendingQuestion | undefined;
  running: boolean;
}) => {
  const { t } = useLingui();
  const asked = pending !== undefined && !pending.queues;
  const work = soulWorkOf({
    row,
    told,
    drafts,
    busy: asked || running,
    thinking: t`Thinking`,
  });
  return withSoul ? <SoulLine fresh={asked} soul={soul} work={work} /> : null;
};

/** The keys of the loading pairs: the same each time. */
const loadingPairs = ["first", "second"] as const;

/**
 * `rows`, those the thread shows after its messages, as they stand under the
 * log's rows once it is `loaded`, and room for the line of the Soul that answers.
 */
const footOf = (
  rows: readonly Row[],
  loaded: boolean,
  line: ReactNode
): ReactNode => (
  <>
    {rows.map((row) =>
      loaded && row.kind === "after" ? (
        <MessageScrollerItem key={row.id} messageId={row.id}>
          {row.children}
        </MessageScrollerItem>
      ) : null
    )}
    {line}
  </>
);

/**
 * One row of the log. Everything it is drawn from stays the same while
 * another answer is written, so none before that one is drawn again for
 * each of its words, however long the chat.
 */
const ThreadRow = ({
  chatId,
  row,
  at,
  before,
  context,
  own,
  thinking,
  queuedAfter,
  queuedBefore,
}: {
  chatId: string;
  row: Row;
  /** When it was said, and what came before it (`talkTimes`). */
  at: string | undefined;
  before: string | undefined;
  /** What an answer is drawn from; none for any other row. */
  context: RowContext | undefined;
  /** What stands in place of that where Grasp works on it, and where it can be acted on. */
  own: Partial<RowContext> | undefined;
  /** What an answer showed of Grasp's thinking, if it did. */
  thinking: ThinkingOf | undefined;
  /** Whether the row before it is queued too, and the one after it. */
  queuedAfter: boolean;
  queuedBefore: boolean;
}) => (
  <MessageScrollerItem
    messageId={row.id}
    scrollAnchor={
      row.kind === "question" ||
      (row.kind === "pending" && !row.question.queues) ||
      (row.kind === "answer" && row.again === true)
    }
  >
    <TalkTime at={at} before={before} />
    {/* One element for both, so core's copy takes the place of the question
      on its way and nothing of it is drawn anew. */}
    {row.kind === "question" || row.kind === "pending" ? (
      <Question chatId={chatId} {...questionOf(row)} />
    ) : null}
    {row.kind === "answer" && context !== undefined ? (
      <AnswerRow
        context={{
          ...context,
          ...own,
          results: new Map(
            row.results.map((result) => [result.callId, result])
          ),
          running: row.live,
          card:
            thinking === undefined ? undefined : (
              // Nothing until the card is there, nor where it can't be drawn.
              <Suspense fallback={null}>
                <ThinkingCard
                  chatId={chatId}
                  live={row.live}
                  thinking={thinking}
                />
              </Suspense>
            ),
        }}
        turn={row}
      />
    ) : null}
    {row.kind === "unanswered" ? (
      <div {...stylex.props(styles.unanswered)}>
        {row.messages.map((message) => (
          <Question
            asked={undefined}
            chatId={chatId}
            key={message.id}
            message={message}
            unanswered
          />
        ))}
      </div>
    ) : null}
    {row.kind === "queued" ? (
      <QueuedQuestion
        chatId={chatId}
        row={row}
        style={[
          queuedAfter && styles.queuedAfter,
          queuedBefore && styles.queuedBefore,
        ]}
      />
    ) : null}
    {row.kind === "after" ? row.children : null}
  </MessageScrollerItem>
);

/** What the chat's messages say: worked out again as one comes, never for a word of an answer. */
const useThreadFacts = (messages: readonly ChatMessage[], running: boolean) => {
  const answerThinking = useAnswerThinking(messages, running);
  const turns = turnsOf(messages);
  return {
    ...lastAnswerOf(messages),
    ...rowsOf(messages),
    answerThinking,
    turns,
    /** How long Grasp worked on each question, by the ID of its first reply. */
    worked: workedFor(turns),
    recovered: recoveredSteps(messages),
    built: new Map(
      messages.flatMap((message) =>
        message.role === "user" && message.built !== undefined
          ? [[message.built.plan, message.built] as const]
          : []
      )
    ),
  };
};

const scrollerKeyFor = (
  position: ReturnType<typeof openingPosition>,
  unreadOpen = 0
) => (position === "last-anchor" ? `${position}-${unreadOpen}` : position);

const isWithSoul = (
  soulId: string | undefined,
  soul: ThreadSoul | undefined
): boolean => soulId !== undefined || soul !== undefined;

/** What the Soul does in the answer `row`, where that is told. */
const workIn = (
  told: ToldWork | undefined,
  row: string | undefined
): string | undefined => (told?.row === row ? told?.work : undefined);

/** What is done now, in words, while something is. */
const nowOf = (
  isSettled: boolean,
  works: string | undefined,
  label: string
): string | undefined => (isSettled ? undefined : (works ?? label));

/** The answers that say something, and how the last of them starts. */
const saidIn = (messages: readonly ChatMessage[]): TalkNow["said"] => {
  const answers = messages.filter(
    ({ role, text }) => role === "assistant" && text.trim() !== ""
  );
  return {
    ids: answers.map(({ id }) => id),
    words: linesOf(startOf(answers.at(-1)?.text ?? "")).split("\n")[0] ?? "",
  };
};

/** What `renderOver` draws over an open document, where that is given: with what goes on `now`. */
const overOf = (
  renderOver: ((about: OverDocument & TalkNow) => ReactElement) | undefined,
  now: TalkNow
): ((about: OverDocument) => ReactElement) | undefined =>
  renderOver && ((about) => renderOver({ ...about, ...now }));

/** The chat's messages, and the response being written, oldest first. */
export const ChatThread = ({
  chatId,
  soul,
  soulId,
  loaded,
  messages,
  partial,
  running,
  ranAfter,
  queued = noQueued,
  onSendNow,
  checking = false,
  modelWait = null,
  tools = noTools,
  reading,
  onRetry,
  onContinue,
  cutOffWhy,
  thinkingControl = false,
  readOnly,
  compact = false,
  build,
  appPlan,
  sources,
  asking,
  pending,
  notSent,
  sourceNames,
  held,
  changeWaits,
  older,
  greeting,
  forYou,
  onQuote,
  renderOver,
  openedUnread,
  unreadOpen,
  children,
}: {
  /** The chat, whose answers' sources core is asked for. */
  chatId: string;
  /** The Soul the chat is with: it answers, and works on a line of its own. */
  soul?: ThreadSoul | undefined;
  /** The ID of the Soul the chat is with, known before `soul` is read. */
  soulId?: string | undefined;
  /** Whether core has sent the chat yet: until then, it is loading. */
  loaded: boolean;
  messages: readonly ChatMessage[];
  partial: ChatPartial | null;
  /** Whether the agent is working on the chat now. */
  running: boolean;
  /** The last message there was as that work began (`ChatView.ranAfter`). */
  ranAfter?: number | undefined;
  /** The questions sent meanwhile that it hasn't taken yet, oldest first. */
  queued?: readonly ChatQueued[];
  /** Has the agent take the queued questions at once, while it works. */
  onSendNow?: () => void;
  /** Whether its turn checks the drafts it wrote now, past its answer. */
  checking?: boolean;
  /**
   * What its turn's model request waits on now (`ChatUpdate.waiting`):
   * said in the line over the answer while it waits.
   */
  modelWait?: ModelWait | null;
  /**
   * The calls the chat's code made: what it reads, while it reads it.
   */
  tools?: readonly ChatToolEvent[];
  /** How far the call that reads many files now is (`ChatUpdate.reading`). */
  reading?: ChatReading | undefined;
  /** Asks the last question again; none while it can't be asked again. */
  onRetry: (() => void) | undefined;
  /**
   * Picks the last turn up where it was cut off (`ChatView.cutOff`): under
   * the answer it cut off, or after the thread when it cut off before an
   * answer to the last question failed. None while it can't.
   */
  onContinue?: (() => void) | undefined;
  /**
   * Why core stopped the turn Continue picks up after the thread, where it
   * said in words a person can act on (`ChatView.stopped`).
   */
  cutOffWhy?: string | undefined;
  /**
   * Whether the box under it shows how hard the model thinks: a cut-off
   * answer that thought then says to choose a lower level there.
   */
  thinkingControl?: boolean;
  /** Whether the chat has ended, and only shows: core takes no reaction in it. */
  readOnly?: boolean;
  /** In the chat dock: across its width; full screen, a column in the middle. */
  compact?: boolean;
  /**
   * What a plan's Build it asks with, where the thread can build (Grasp's
   * chat): without it, a plan shows with no way to build it.
   */
  build?: ThreadBuild;
  /** What an App's plan cards do, in its chat: without it, they only show. */
  appPlan?: ThreadAppPlan;
  /**
   * What the chat read (its provenance, kept for the chat as a whole):
   * under the last answer's words once it is done (sources.tsx).
   */
  sources?: ReactNode;
  /** The questions that wait for the person in the last answer, in a chat with a Soul. */
  asking?: SoulAsking | undefined;
  /** The question on its way, drawn as the person's own until core's copy comes. */
  pending?: PendingQuestion | undefined;
  /** The questions core didn't take, under it. */
  notSent?: NotTaken | undefined;
  /** The connections' names, by ID, which name where a step read from. */
  sourceNames: ReadonlyMap<string, SourceName>;
  /** The steps that hold a change for the person, by their call's ID, as it stands (`ChatHeldStep`). */
  held: ReadonlyMap<string, HeldStatus>;
  /**
   * Whether a change waits for the person's decision: Grasp answers what
   * was queued or asked after its step once they decide, and Send now
   * waits for it too.
   */
  changeWaits?: boolean;
  /** The chat's earlier messages, while it has some the thread hasn't. */
  older?: ThreadOlder | undefined;
  /** What the page said before the first question, over it: only where the thread starts. */
  greeting?: ReactNode;
  /** What waits for the person: in the last answer, else after the messages. */
  forYou?: ReactNode;
  /**
   * Puts words picked in an answer over the question in the box; without
   * it, nothing offers to.
   */
  onQuote?: ((text: string) => void) | undefined;
  /** The chat itself, going on over a document of its own that is open. */
  renderOver?: ((about: OverDocument & TalkNow) => ReactElement) | undefined;
  /** Open at the latest unread turn. Undecided while catching up. */
  openedUnread?: boolean | undefined;
  unreadOpen?: number | undefined;
  /** Shown after the messages, in the thread: why it stopped. */
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const [told, setTold] = useState<ToldWork>();
  const [drafts, setDrafts] = useState<string>();
  const workingLabelOf = useWorkingLabel();
  const said = useThreadFacts(messages, running);
  const { answerThinking, lastAnswer, answersLast, lastFailed } = said;
  const { worked, recovered, built } = said;
  const { shown, doing, step } = progressOf(said.turns, partial, running);
  const file = readingFileOf({ doing, step, tools, messages });
  const rows = answersAbove(running, pending)
    ? withLive(said, shown)
    : said.rows;
  const liveRow = rows.findLast(
    (row): row is AnswerTurn => row.kind === "answer" && row.live
  );
  const lastAnswerRow = lastAnswerIn(rows);
  const thinkingOf = ({ replies }: AnswerTurn): ThinkingOf | undefined =>
    replies[0] === undefined
      ? undefined
      : answerThinking.byReply.get(replies[0].id);
  const liveThinking = liveRow && thinkingOf(liveRow);
  const fallback = workingLabelOf(doing, file, checking, modelWait);
  const thinkingStep = useThinkingStep(
    liveThinking,
    liveThinking === undefined ? [] : answerThinking.arrivals(liveThinking),
    fallback
  );
  // While Grasp shows its thinking in its card, the line says the step it is at.
  const workingLabel =
    checking || modelWait !== null || liveThinking === undefined
      ? fallback
      : thinkingStep;
  // The plan that waits for the person, if one does.
  const waiting = pendingCard(messages, running)?.callId;
  const withSoul = isWithSoul(soulId, soul);
  const soulWaiting = pendingSoul(messages, running, readOnly);
  const renaming = lastRename(messages);
  const replyAsked = askedOver(messages, running, pending, queued);
  // What every answer is drawn from, and all that one at rest is. It goes to
  // the rows as it is: spread in `ownOf`, the React Compiler would make it
  // anew for each word, and with it every row.
  const rest: RowContext = {
    chatId,
    soul,
    withSoul,
    onTold: setTold,
    tells: false,
    onDrafts: setDrafts,
    isNewest: false,
    sourceNames,
    recovered,
    held,
    tools,
    reading,
    worked,
    thinkingControl,
    readOnly,
    built,
    waiting,
    soulWaiting,
    renaming,
    replyAsked,
    thinkingOnly: false,
    workingLabel: "",
    checking: false,
    ranAfter: undefined,
    modelWaits: false,
    onRetry: undefined,
    onContinue: undefined,
    build: undefined,
    appPlan: undefined,
    sources: undefined,
    asking: undefined,
  };
  const isSettled = !running && pending === undefined;
  const logId = useId();
  const talk = useTalk(chatId, withSoul, soul, onQuote);
  // The question just sent flies from the box to its place in the thread.
  useSendFlight(logId, flyingRowId(pending));
  const waitingRows = queuedRowsOf(queued, {
    running,
    waits: changeWaits === true,
    onSendNow,
  });
  const thread = withForYou(
    // Only now: whether a question is asked again goes by the answer before it.
    withoutReacted(
      withLast(
        waitsOnDecision(rows, changeWaits === true, running),
        pending,
        { running, partial: shown },
        waitingRows,
        // Continue under the answer it cut off, else after the thread.
        afterRow(
          withCutOff(children, lastFailed ? undefined : onContinue, cutOffWhy)
        )
      )
    ),
    forYou
  );
  const items = withUnsent(thread, notSent, pending);
  const answering = answeringRow(items);
  // What the chat read stands under the last answer there is to see: one that
  // is only an emoji has no row.
  const lastSeen = lastAnswerIn(items);
  const ownOf = (turn: AnswerTurn): Partial<RowContext> | undefined => {
    const isLast = turn.id === lastAnswerRow?.id;
    const isLastSeen = turn.id === lastSeen?.id;
    if (isAsAtRest(turn, isLast || isLastSeen, appPlan)) {
      return undefined;
    }
    // It holds the answer to the last question, done: what is asked again,
    // or continued, under it alone. A turn cut off after it is continued
    // after the thread, never asked again under it.
    const answersLastHere =
      !running &&
      lastAnswer !== undefined &&
      answersLast &&
      turn.replies.includes(lastAnswer);
    return {
      thinkingOnly: onlyThinks(doing, liveThinking !== undefined),
      workingLabel,
      checking: turn.live && checking,
      ranAfter: turn.live ? ranAfter : undefined,
      modelWaits: turn.live && modelWait !== null,
      onRetry:
        answersLastHere && (lastFailed || onContinue === undefined)
          ? onRetry
          : undefined,
      onContinue: answersLastHere && lastFailed ? onContinue : undefined,
      build,
      appPlan,
      sources: isLastSeen && !turn.live ? sources : undefined,
      asking: isLast ? asking : undefined,
      isNewest: isLast && isSettled,
      tells: turn.id === answering,
    };
  };
  const overDocument = overOf(renderOver, {
    soul,
    // Asked again: sharing `withSoul` has every answer drawn anew with each word.
    withSoul: isWithSoul(soulId, soul),
    works: nowOf(isSettled, workIn(told, answering), workingLabel),
    said: saidIn(messages),
  });
  // What it shows after its last message is no row of the log: a question
  // sent after it is still the newest, which the log goes to wherever the
  // reader is.
  const last = items.findLastIndex(({ kind }) => kind !== "after") + 1;
  const times = talkTimes(
    items,
    talk !== undefined,
    greetsOver(greeting, older)
  );
  // The dock can reopen with an unread turn in an already mounted thread.
  const position = openingPosition(openedUnread);
  const scrollerKey = scrollerKeyFor(position, unreadOpen);
  return (
    <div {...stylex.props(styles.room)}>
      <AnswerLinks>
        <TalkContext value={talk}>
          <ChatDocuments messages={messages} over={overDocument}>
            <MessageScrollerProvider
              autoScroll
              defaultScrollPosition={position}
              key={scrollerKey}
              loading={!loaded}
            >
              {loaded && (
                <KeepReadingPlace
                  chatId={chatId}
                  logId={logId}
                  openedUnread={openedUnread}
                />
              )}
              <MessageScroller>
                <MessageScrollerViewport aria-label={t`Messages`} id={logId}>
                  <MessageScrollerContent
                    aria-busy={running}
                    foot={footOf(
                      items.slice(last),
                      loaded,
                      <SoulFoot
                        pending={pending}
                        row={answering}
                        running={running}
                        soul={soul}
                        told={told}
                        withSoul={withSoul}
                        drafts={drafts}
                      />
                    )}
                    flows={talk !== undefined}
                    style={
                      (!compact && readingStyles.column) satisfies LayoutStyle
                    }
                  >
                    <div
                      data-aside=""
                      key="top"
                      {...stylex.props(readingStyles.topRoom)}
                    />
                    <QuestionRail
                      key="questions"
                      questions={questionsOf(rows)}
                    />
                    <OlderRow
                      key="older"
                      older={loaded ? older : undefined}
                      rows={items}
                    />
                    <GreetingRow
                      at={times.first}
                      greeting={greeting}
                      key="greeting"
                      older={older}
                    />
                    {loaded
                      ? items
                          .slice(0, last)
                          .map((row, index) => (
                            <ThreadRow
                              at={times.rows[index]?.at}
                              before={times.rows[index]?.before}
                              chatId={chatId}
                              context={row.kind === "answer" ? rest : undefined}
                              key={row.id}
                              own={
                                row.kind === "answer" ? ownOf(row) : undefined
                              }
                              queuedAfter={items[index - 1]?.kind === "queued"}
                              queuedBefore={items[index + 1]?.kind === "queued"}
                              row={row}
                              thinking={
                                row.kind === "answer"
                                  ? thinkingOf(row)
                                  : undefined
                              }
                            />
                          ))
                      : loadingPairs.map((key) => (
                          <MessageScrollerItem key={key}>
                            <div {...stylex.props(styles.pair)}>
                              <MessageSkeleton align="end" />
                              <MessageSkeleton />
                            </div>
                          </MessageScrollerItem>
                        ))}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton style={styles.toEnd} />
              </MessageScroller>
              {/* In the provider, so it starts again with the log it reads. */}
              <QuoteSelection logId={logId} onQuote={onQuote} />
            </MessageScrollerProvider>
          </ChatDocuments>
        </TalkContext>
      </AnswerLinks>
    </div>
  );
};
