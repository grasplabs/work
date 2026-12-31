import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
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
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";

import { canBeAsked } from "../chat/chat-soul.ts";
import type { Writer } from "./draft-review.tsx";
import { useStands } from "./draft-words.ts";
import type { Thread } from "./draft-words.ts";
import { useLesson } from "./lesson.tsx";
import type { Asked } from "./lesson.tsx";
import { look } from "./look-styles.ts";
import { Unread, usePages } from "./pages.tsx";
import type { Listed } from "./pages.tsx";
import { useSending } from "./sending.ts";
import type { Sending } from "./sending.ts";
import { OnItsWay, useUnder } from "./sent-request.tsx";
import { Foot, NothingYet } from "./work-foot.tsx";
import { WorkTop } from "./work-top.tsx";
import { ClosedWork, LinkedWork, ListedWork } from "./work.tsx";

// The work of one teammate, as a conversation: what was asked of it, the
// oldest first, what it wrote to each, and the way to its chat for more. One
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
  // The way down stands beside the way to the chat, where it covers none of
  // the words of a draft.
  beside: {
    position: "absolute",
    insetInlineEnd: space["4"],
    insetBlockEnd: space["1"],
  },
  scroller: {
    // Its rows run up to the message box, whose edge alone ends them.
    [messageScrollerVars.fadeBottom]: "black, black",
    flexGrow: 1,
    minHeight: 0,
  },
});

/** The way down to the newest: beside the way to the chat, or over the work where the foot says why there is none. */
const WayDown = ({
  teammate,
  beside = false,
}: {
  teammate: OpenTeammate;
  beside?: boolean;
}) =>
  canBeAsked(teammate) === beside ? (
    <MessageScrollerButton style={beside ? styles.beside : undefined} />
  ) : null;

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
}) => {
  const navigate = useNavigate();
  const { teammateId, generation, name, state } = teammate;
  const pages = usePages(
    first,
    ({ draftId }) => draftId,
    async ({ teammates }, cursor) =>
      await teammates.threads({ teammateId, generation, cursor }),
    <Trans>Show earlier</Trans>
  );
  const closed = usePages(
    firstClosed,
    ({ draftId }) => draftId,
    async ({ teammates }, cursor) =>
      await teammates.threads({
        teammateId,
        generation,
        cursor,
        state: "closed",
      }),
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
      search: {
        item: teammateId,
        ...(to === undefined ? { view: "work" } : { draft: to }),
      },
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
  // Only once the router is done opening the page: a page opened again shows
  // what was read last, and a new address before that calls off the read
  // behind it.
  const arrived = useRouterState({ select: ({ status }) => status === "idle" });
  const nameIt = useEffectEvent(go);
  useEffect(() => {
    if (arrived && unnamed !== undefined) {
      nameIt(unnamed);
    }
  }, [arrived, unnamed]);
  // oxlint-disable-next-line react/hook-use-state -- as it was opened, never told anew
  const [opened] = useState(draft);
  const empty =
    threads.length === 0 &&
    under.length === 0 &&
    !linked &&
    pages.whole &&
    closed.whole;
  return (
    <>
      <WorkTop detailed={details !== null} teammate={teammate} />
      <output {...stylex.props(visuallyHidden)}>{said}</output>
      <MessageScrollerProvider
        // It keeps to the piece of work it was opened for, never by itself.
        autoScroll={opened !== undefined}
        // From the top, unless the address names a piece of its work.
        defaultScrollPosition={opened === undefined ? "start" : "end"}
        key={teammateId}
      >
        <ToWork draft={draft === inView ? undefined : draft} />
        <MessageScroller style={styles.scroller}>
          <MessageScrollerViewport aria-label={name}>
            <MessageScrollerContent>
              {empty ? <NothingYet teammate={teammate} /> : null}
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
                    sending={each}
                    teammate={teammate}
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
          <WayDown teammate={teammate} />
        </MessageScroller>
        <Foot teammate={teammate}>
          <WayDown beside teammate={teammate} />
        </Foot>
      </MessageScrollerProvider>
      {details}
    </>
  );
};
