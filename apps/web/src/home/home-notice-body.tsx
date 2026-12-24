import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatId } from "@grasp-os/shared/ids";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { lazy, Suspense, useState } from "react";

import type { Session } from "../core.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useReadAgain } from "../teammates/sync.ts";
import { useCore } from "../use-core.ts";
import { HomeAnswers } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct, DismissibleKind } from "./home-card.tsx";
import { itemDetails } from "./home-item-details.ts";
import type { DetailedItem } from "./home-item-details.ts";
import type { HomeItem } from "./home-items.ts";
import { layout } from "./home-mail-styles.ts";

// The body of something to know (a schedule that stopped, a workflow that
// changed, events that stopped or were dropped, a package's or an App's
// message, a routine or a Soul's chat that answered): what happened and what to do, its
// facts, and the way to where it is dealt with. Mark done, which sets it
// aside for the person alone, is among the card's own tools.

const HomeAnswer = lazy(async () => {
  const { HomeAnswer: answer } = await import("./home-answer.tsx");
  return { default: answer };
});

/** What a card says of an item it draws on its generic body: its sentences and facts. */
export const ItemFacts = ({ subject }: { subject: DetailedItem }) => {
  const { paragraphs, facts } = itemDetails(subject);
  if (paragraphs.length === 0 && facts.length === 0) {
    return null;
  }
  return (
    <div
      {...stylex.props(
        layout.section,
        layout.ruled,
        layout.edge,
        cardStyles.parts
      )}
    >
      {paragraphs.map((paragraph) => (
        <Text key={paragraph} size="sm">
          {paragraph}
        </Text>
      ))}
      {facts.length === 0 ? null : (
        <KeyValueList
          items={facts.map(({ label, value }) => ({ id: label, label, value }))}
          orientation="horizontal"
        />
      )}
    </div>
  );
};

/**
 * The answer to a chat's last question, from the chat's newest page. None
 * where it isn't there whole: it says nothing, ended early, asks something
 * back, or is longer than a page. Its chat shows what there is.
 */
const answerIn =
  (chatId: ChatId) =>
  async ({ chats }: Session): Promise<ChatMessage[] | undefined> => {
    // Before no message: the newest page.
    const { messages } = await chats.history(chatId, Number.MAX_SAFE_INTEGER);
    const asked = messages.findLastIndex(({ role }) => role === "user");
    const answer = messages.slice(asked + 1);
    const replies = answer.filter((message) => message.role === "assistant");
    const last = replies.at(-1);
    return asked !== -1 &&
      last?.end === "done" &&
      last.calls !== true &&
      replies.some(({ text }) => text.trim() !== "")
      ? answer
      : undefined;
  };

/** How often an answer is asked for again while core can't be reached. */
const retryMs = 15_000;

/**
 * What a Soul answered in `chatId`, read from the chat as it shows it now
 * and kept nowhere else, so what the chat withholds is withheld here. The
 * chat stays unread, and the card with it, until it is opened. Nothing
 * where there is none to show: the way to the chat is under it.
 */
const ChatAnswer = ({ chatId }: { chatId: ChatId }) => {
  const { t } = useLingui();
  const core = useCore();
  const [read, setRead] = useState<Loaded<ChatMessage[] | undefined>>();
  const answer = read?.state === "ready" ? read.data : undefined;
  useReadAgain(
    async (signal) => {
      const now = await loadFromCore(core, answerIn(chatId), signal);
      if (!signal.aborted) {
        // What was read stays while core can't be reached.
        setRead((before) =>
          now.state === "offline" && before?.state === "ready" ? before : now
        );
      }
    },
    { everyMs: read?.state === "offline" ? retryMs : undefined },
    chatId
  );
  if (read !== undefined && answer === undefined) {
    return null;
  }
  const opening = (
    <Text color="muted" size="sm">
      <Shimmer>{t`Opening the answer…`}</Shimmer>
    </Text>
  );
  return (
    <div
      {...stylex.props(
        layout.section,
        layout.ruled,
        layout.edge,
        cardStyles.parts
      )}
    >
      {answer === undefined ? (
        opening
      ) : (
        <Suspense fallback={opening}>
          <HomeAnswer messages={answer} />
        </Suspense>
      )}
    </div>
  );
};

/** The words on the way to where a notice is dealt with. */
const useOpenLabel = (kind: DetailedItem["kind"]): string => {
  const { t } = useLingui();
  if (kind === "stoppedEvents" || kind === "droppedEvents") {
    return t`Open the connection`;
  }
  if (kind === "appMessage") {
    return t`Open the App`;
  }
  return t`Open`;
};

/** The chat whose answer a notice shows, once it is there whole. */
const answeredIn = (subject: DetailedItem): ChatId | undefined => {
  if (subject.kind === "teammateChat") {
    return subject.chat.state === "done" ? subject.chat.chatId : undefined;
  }
  return subject.kind === "routine" && subject.routine.outcome.state === "done"
    ? subject.routine.outcome.chatId
    : undefined;
};

/** A notice's body: what happened, and the way there; Mark done is the card's own. */
const NoticeBody = ({
  act,
  item,
  subject,
}: {
  act: CardAct;
  item: HomeItem;
  subject: Extract<DetailedItem, { kind: DismissibleKind }>;
}) => {
  const open = useOpenLabel(subject.kind);
  const answered = answeredIn(subject);
  return (
    <>
      <ItemFacts subject={subject} />
      {answered === undefined ? null : <ChatAnswer chatId={answered} />}
      <HomeAnswers
        act={act}
        answers={
          item.target === undefined
            ? []
            : [{ label: open, primary: true, to: item.target }]
        }
      />
    </>
  );
};

/** The body of something to know, for the kinds that are notices. */
export const HomeNoticeBody = ({
  act,
  item,
}: {
  act: CardAct;
  item: HomeItem;
}) => {
  const { subject } = item;
  const notice =
    subject.kind === "stoppedSchedule" ||
    subject.kind === "workflowChanged" ||
    subject.kind === "packageNotice" ||
    subject.kind === "stoppedEvents" ||
    subject.kind === "droppedEvents" ||
    subject.kind === "routine" ||
    subject.kind === "teammateChat" ||
    subject.kind === "appMessage";
  return notice ? <NoticeBody act={act} item={item} subject={subject} /> : null;
};
