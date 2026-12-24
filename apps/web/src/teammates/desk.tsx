import type { BlueprintId } from "@grasp-os/shared/ids";
import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@grasp-os/ui/components/message-scroller";
import { messageScrollerVars } from "@grasp-os/ui/components/message-scroller.stylex";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";

import type { Writer } from "./checking.tsx";
import { useStands } from "./draft-words.ts";
import type { Thread } from "./draft-words.ts";
import { Foot } from "./foot.tsx";
import { useLesson } from "./lesson.tsx";
import type { Asked } from "./lesson.tsx";
import { look } from "./look-styles.ts";
import { OnItsWay, useUnder } from "./on-its-way.tsx";
import { Unread, usePages } from "./pages.tsx";
import type { Listed } from "./pages.tsx";
import { useSending } from "./sending.ts";
import type { Sending } from "./sending.ts";
import { BAR_ROOM, useStage } from "./soul-stage.tsx";
import { ClosedWork, LinkedWork, ListedWork } from "./work.tsx";

// One teammate and its work, as a conversation: what was asked of it, the
// oldest first, what it wrote to each, and the box to give it more. One
// piece of work is open at a time, in its own place; the others are a line.

const styles = stylex.create({
  // The column of the box under it, however wide the page, and nearer to
  // each other than the scroller's rows of whole turns.
  item: {
    maxWidth: `calc(${size.promptInputWidth} + 2 * ${space["4"]})`,
    marginInline: "auto",
    marginBlockEnd: `calc(-1 * ${space["4"]})`,
  },
  more: {
    alignItems: "center",
    alignSelf: "center",
    gap: space["3"],
    paddingBlockStart: space["4"],
  },
  room: {
    alignItems: "center",
    justifyContent: "center",
    flexGrow: 1,
    gap: space["1"],
    padding: space["4"],
    textAlign: "center",
  },
  scroller: {
    // Its rows run up to the message box, whose edge alone ends them.
    [messageScrollerVars.fadeBottom]: "black, black",
    flexGrow: 1,
    minHeight: 0,
  },
});

/** What stands where nothing was asked yet. */
const First = ({ teammate: { name, starter } }: { teammate: OpenTeammate }) => (
  <div {...stylex.props(look.stack, styles.room)}>
    <Heading level={2} size="lg">
      <Trans>What’s the first one?</Trans>
    </Heading>
    <Text as="p" color="muted" size="sm">
      {starter === "quotes" ? (
        <Trans>
          Add your price list and paste what the customer wants. You send the
          quote.
        </Trans>
      ) : (
        <Trans>
          Paste a customer’s message. {name} drafts a reply. You send it.
        </Trans>
      )}
    </Text>
  </div>
);

/**
 * The work in the order it stands in the conversation: the oldest first,
 * as it was when it was first seen here. What is done to one later makes
 * it newer to core, and never moves it from under the person's eyes.
 */
const useOrder = (work: readonly Thread[]): Thread[] => {
  const [first, setFirst] = useState<ReadonlyMap<string, string>>(new Map());
  if (work.some(({ draftId }) => !first.has(draftId))) {
    setFirst(
      new Map([
        ...work.map(({ draftId, updatedAt }) => [draftId, updatedAt] as const),
        ...first,
      ])
    );
  }
  const at = ({ draftId, updatedAt }: Thread) =>
    first.get(draftId) ?? updatedAt;
  return work.toSorted((a, b) => at(a).localeCompare(at(b)));
};

/** Says once, for who can't see it, that what was being written stands there now. */
const useReady = (
  threads: readonly Thread[],
  under: readonly Sending[]
): string | undefined => {
  const { t } = useLingui();
  const stands = useStands();
  const writing = [
    ...threads.flatMap(({ state, draftId }) =>
      state === "writing" ? [draftId] : []
    ),
    ...under.flatMap(({ made }) => made?.draftId ?? []),
  ];
  const [were, setWere] = useState<readonly string[]>(writing);
  const [said, setSaid] = useState<string>();
  const ready = threads.find(
    ({ state, draftId }) => state === "review" && were.includes(draftId)
  );
  if (ready !== undefined || writing.some((each) => !were.includes(each))) {
    setWere(writing);
    if (ready !== undefined) {
      const { subject, failure } = ready;
      const { words } = stands(ready);
      setSaid(
        failure === null
          ? t`Ready to check: ${subject}`
          : `${subject}: ${words}`
      );
    }
  }
  return said;
};

/** Brings the piece of work the address names into view, as it comes to name it. */
const ToWork = ({ draft }: { draft: string | undefined }) => {
  const { scrollToMessage } = useMessageScroller();
  const to = useEffectEvent((id: string) => {
    scrollToMessage(id, { align: "nearest" });
  });
  useEffect(() => {
    if (draft !== undefined) {
      to(draft);
    }
  }, [draft]);
  return null;
};

type Pages = Pick<ReturnType<typeof usePages>, "further" | "unread" | "whole">;

/**
 * What isn't on the desk, once for its open and its closed work: that some
 * of it couldn't be read, and the way to what came before.
 */
const Missing = ({ open, closed }: { open: Pages; closed: Pages }) =>
  open.whole && closed.whole ? null : (
    <div {...stylex.props(look.stack, styles.more)}>
      {open.unread || closed.unread ? <Unread /> : null}
      {open.further ?? closed.further}
    </div>
  );

export const Desk = ({
  teammate,
  threads: first,
  closed: firstClosed,
  you,
  draft,
  details,
  blueprint,
}: {
  teammate: OpenTeammate;
  /** What waits to be checked or is being written, the newest first. */
  threads: Listed<Thread> & { lesson?: Asked | undefined };
  /** What was finished or dismissed, the newest first. */
  closed: Listed<Thread>;
  you: string;
  /** The piece of work the address names. */
  draft: string | undefined;
  details: ReactNode;
  /** What the person can get their own of, where it is shared with them. */
  blueprint: BlueprintId | undefined;
}) => {
  const navigate = useNavigate();
  const { teammateId, generation, name, state } = teammate;
  const pages = usePages(
    first,
    ({ draftId }) => draftId,
    async (api, cursor) =>
      await api.threads({ teammateId, generation, cursor }),
    <Trans>Show earlier</Trans>
  );
  const closed = usePages(
    firstClosed,
    ({ draftId }) => draftId,
    async (api, cursor) =>
      await api.threads({ teammateId, generation, cursor, state: "closed" }),
    <Trans>Show earlier</Trans>
  );
  const listed = new Set(pages.items.map(({ draftId }) => draftId));
  const threads = useOrder([
    ...pages.items,
    ...closed.items.filter(({ draftId }) => !listed.has(draftId)),
  ]);
  const sending = useSending(teammateId);
  const writer: Writer = {
    name,
    look: teammate,
    paused: state === "paused",
  };
  const go = (to?: string) => {
    void navigate({
      to: "/teammates",
      search: { item: teammateId, ...(to === undefined ? {} : { draft: to }) },
      replace: true,
    });
  };
  /** What was settled here, or opened by itself: it is in view, so naming it in the address moves nothing. */
  const [inView, setInView] = useState<string>();
  const under = useUnder(
    sending,
    new Set(threads.map(({ draftId }) => draftId)),
    name,
    go
  );
  const said = useReady(threads, under);
  const lesson = useLesson(teammate, first.lesson);
  const named = threads.find(({ draftId }) => draftId === draft);
  // The address names it, or nothing does: then the newest that waits is.
  const linked = draft !== undefined && named === undefined;
  const latest =
    threads.findLast(
      (each) => each.state === "review" || each.state === "writing"
    ) ?? threads.at(-1);
  const open = named ?? (linked || under.length > 0 ? undefined : latest);
  // What opened by itself is named in the address as well, so a bookmark of
  // it finds it again: it is in view, and stays what is open.
  const unnamed = draft === undefined ? open?.draftId : undefined;
  if (unnamed !== undefined && unnamed !== inView) {
    setInView(unnamed);
  }
  const nameIt = useEffectEvent(go);
  useEffect(() => {
    if (unnamed !== undefined) {
      nameIt(unnamed);
    }
  }, [unnamed]);
  // oxlint-disable-next-line react/hook-use-state -- as it was opened, never told anew
  const [opened] = useState(draft);
  // It keeps to its newest work once some is opened or asked for, never away from the stage by itself.
  const [follows, setFollows] = useState(draft !== undefined);
  const { stage, bar } = useStage({
    teammate,
    blueprint,
    detailed: details !== null,
  });
  const empty =
    threads.length === 0 &&
    under.length === 0 &&
    !linked &&
    pages.whole &&
    closed.whole;
  return (
    <>
      {bar}
      <output {...stylex.props(visuallyHidden)}>{said}</output>
      <MessageScrollerProvider
        autoScroll={follows}
        // On its stage, unless the address names a piece of its work.
        defaultScrollPosition={opened === undefined ? "start" : "end"}
        key={teammateId}
        scrollMargin={BAR_ROOM}
      >
        <ToWork draft={draft === inView ? undefined : draft} />
        <MessageScroller style={styles.scroller}>
          <MessageScrollerViewport aria-label={name}>
            <MessageScrollerContent>
              {stage}
              {empty ? <First teammate={teammate} /> : null}
              <Missing closed={closed} open={pages} />
              {threads.map((thread) => (
                <MessageScrollerItem
                  key={thread.draftId}
                  messageId={thread.draftId}
                  style={styles.item}
                >
                  {thread === open ? (
                    <ListedWork
                      onOpen={go}
                      onSettled={() => {
                        // It stays where it is, finished, rather than the next one opening in its place.
                        setInView(thread.draftId);
                        go(thread.draftId);
                      }}
                      teammate={teammate}
                      thread={thread}
                      threads={threads}
                      writer={writer}
                      you={you}
                    />
                  ) : (
                    <ClosedWork
                      onOpen={() => {
                        go(thread.draftId);
                      }}
                      thread={thread}
                      you={you}
                    />
                  )}
                </MessageScrollerItem>
              ))}
              {linked ? (
                <MessageScrollerItem
                  key={draft}
                  messageId={draft}
                  style={styles.item}
                >
                  <LinkedWork
                    draftId={draft}
                    onOpen={go}
                    onSettled={() => {
                      go(draft);
                    }}
                    teammate={teammate}
                    threads={threads}
                    writer={writer}
                    you={you}
                  />
                </MessageScrollerItem>
              ) : null}
              {under.map((each) => (
                <MessageScrollerItem
                  key={each.request.key}
                  messageId={each.request.key}
                  style={styles.item}
                >
                  <OnItsWay
                    onOpen={go}
                    sending={each}
                    teammate={teammate}
                    threads={threads}
                    writer={writer}
                  />
                </MessageScrollerItem>
              ))}
              {lesson === null ? null : (
                <MessageScrollerItem messageId="lesson" style={styles.item}>
                  {lesson}
                </MessageScrollerItem>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
        <Foot
          onOpen={go}
          onSent={() => {
            setFollows(true);
            go();
          }}
          teammate={teammate}
          threads={threads}
        />
      </MessageScrollerProvider>
      {details}
    </>
  );
};
