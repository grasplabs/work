import type { ChatId } from "@grasp-os/shared/ids";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { lazy, Suspense } from "react";

import { useCoreRead } from "../apps/use-core-read.ts";
import { HomeAnswers } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct, DismissibleKind } from "./home-card.tsx";
import { itemDetails } from "./home-item-details.ts";
import type { DetailedItem } from "./home-item-details.ts";
import type { HomeItem } from "./home-items.ts";
import { layout } from "./home-mail-styles.ts";

// The body of something to know (a schedule that stopped, a workflow that
// changed, events that stopped or were dropped, a package's or an App's
// message, a routine that answered): what happened and what to do, its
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
 * What a Soul answered in `chatId`, read from the chat as it shows it now
 * and kept nowhere else, so what the chat withholds is withheld here. The
 * chat stays unread, and the card with it, until it is opened. Nothing
 * where it can't be read: the way to the chat is under it.
 */
const ChatAnswer = ({ chatId }: { chatId: ChatId }) => {
  const { t } = useLingui();
  const read = useCoreRead(chatId, async ({ chats }) => {
    // Before no message: the newest page.
    const { messages } = await chats.history(chatId, Number.MAX_SAFE_INTEGER);
    return messages
      .flatMap((message) => (message.role === "assistant" ? message.text : []))
      .findLast((text) => text.trim() !== "");
  });
  const answer = read?.state === "ready" ? read.data : undefined;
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
          <HomeAnswer text={answer} />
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
  return (
    <>
      <ItemFacts subject={subject} />
      {subject.kind === "routine" &&
      subject.routine.outcome.state !== "refused" ? (
        <ChatAnswer chatId={subject.routine.outcome.chatId} />
      ) : null}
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
    subject.kind === "appMessage";
  return notice ? <NoticeBody act={act} item={item} subject={subject} /> : null;
};
