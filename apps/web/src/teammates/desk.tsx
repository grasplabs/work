import type {
  Profile as OpenTeammate,
  Public as Teammate,
} from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import { Badge } from "@grasp-os/ui/components/badge";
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
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";

import { SoulFigure } from "../souls/soul-figure.tsx";
import { SoulHead } from "../souls/soul-head.tsx";
import type { Writer } from "./checking.tsx";
import { useStands } from "./draft-words.ts";
import type { Thread } from "./draft-words.ts";
import { Foot } from "./foot.tsx";
import { look } from "./look-styles.ts";
import { OnItsWay, useUnder } from "./on-its-way.tsx";
import { DetailsToggle, PageBar } from "./page-bar.tsx";
import { usePages } from "./pages.tsx";
import type { Listed } from "./pages.tsx";
import { useSending } from "./sending.ts";
import type { Sending } from "./sending.ts";
import { ClosedWork, LinkedWork, ListedWork } from "./work.tsx";

// One teammate and its work, as a conversation: what was asked of it, the
// oldest first, what it wrote to each, and the box to give it more. One
// piece of work is open at a time, in its own place; the others are a line.
// A colleague who may only give it work has its face there, and what became
// of what they asked.

const styles = stylex.create({
  // The column of the box under it, however wide the page.
  content: {
    width: "100%",
    maxWidth: `calc(${size.promptInputWidth} + 2 * ${space["4"]})`,
    marginInline: "auto",
  },
  // Nearer to each other than the scroller's rows of whole turns.
  item: { marginBlockEnd: `calc(-1 * ${space["4"]})` },
  more: { alignSelf: "center" },
  room: {
    alignItems: "center",
    justifyContent: "center",
    flexGrow: 1,
    gap: space["4"],
    padding: space["4"],
    overflowY: "auto",
    textAlign: "center",
  },
  scroller: { flexGrow: 1, minHeight: 0 },
  words: { alignItems: "center", gap: space["1"] },
});

/** What stands where nothing was asked yet. */
const First = ({ teammate }: { teammate: OpenTeammate }) => {
  const { name, starter, state } = teammate;
  return (
    <div {...stylex.props(look.stack, styles.room)}>
      <SoulFigure
        asleep={state === "paused"}
        design={designOf(teammate)}
        size="hero"
      />
      <div {...stylex.props(look.stack, styles.words)}>
        <Heading level={2} size="lg">
          <Trans>What’s the first one?</Trans>
        </Heading>
        <Text as="p" color="muted" size="sm">
          {starter === "quotes" ? (
            <Trans>
              Add your price list and paste what the customer wants. You send
              the quote.
            </Trans>
          ) : (
            <Trans>
              Paste a customer’s message. {name} drafts a reply. You send it.
            </Trans>
          )}
        </Text>
      </div>
    </div>
  );
};

const About = ({
  teammate: { role, ownerId, ownerName, state },
  you,
}: {
  teammate: Teammate;
  you: string;
}) => (
  <>
    <span {...stylex.props(look.line, look.tiny, look.muted)}>
      {ownerId === you || ownerName === null ? (
        role
      ) : (
        <Trans>{ownerName}’s Soul. You’re the backup.</Trans>
      )}
    </span>
    {state === "paused" ? (
      <Badge dot variant="default">
        <Trans>Paused</Trans>
      </Badge>
    ) : null}
  </>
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
  threads: Listed<Thread>;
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
  const earlier = pages.button ?? closed.button;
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
  const empty =
    threads.length === 0 && under.length === 0 && !linked && earlier === null;
  return (
    <>
      <PageBar
        about={<About teammate={teammate} you={you} />}
        actions={<DetailsToggle />}
        face={
          <SoulHead
            look={teammate}
            mood={state === "paused" ? "paused" : "watching"}
            size="sm"
          />
        }
        title={name}
      />
      <output {...stylex.props(visuallyHidden)}>{said}</output>
      <MessageScrollerProvider autoScroll key={teammateId}>
        <ToWork draft={draft === inView ? undefined : draft} />
        {empty ? (
          <First teammate={teammate} />
        ) : (
          <MessageScroller style={styles.scroller}>
            <MessageScrollerViewport aria-label={name}>
              <MessageScrollerContent style={styles.content}>
                {earlier === null ? null : (
                  <div {...stylex.props(styles.more)}>{earlier}</div>
                )}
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
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        )}
        <Foot
          onOpen={go}
          onSent={() => {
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
