import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@grasp-os/ui/components/message-scroller";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Icon, InfoIcon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";

import { formatTime } from "../format.ts";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { LoadingLines } from "../frame/page-states.tsx";
import { mailTime } from "../home/home-mail-words.ts";
import { useMinute } from "../use-minute.ts";
import { Composer } from "./composer.tsx";
import { Inspector } from "./inspector.tsx";
import { look } from "./look-styles.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { Failed, MoodPill, TeammateMark, TrustPill } from "./parts.tsx";
import type {
  Desk as DeskOf,
  Entry,
  Teammate,
  TeammatesPage,
  TeammatesPort,
} from "./teammates.ts";
import { ThreadEntry } from "./thread-entry.tsx";

// The desk of one teammate: who it is and how far it may go on top, what
// came in, what it did and what waits for a yes as a thread of Grasp's own
// chat, and the box to write to it in. Its details stand in the page's
// panel (inspector.tsx).

const styles = stylex.create({
  scroller: { flexGrow: 1, minHeight: 0 },
  // The column of the box under it, however wide the page.
  content: {
    width: "100%",
    maxWidth: `calc(${size.promptInputWidth} + 2 * ${space["4"]})`,
    marginInline: "auto",
  },
  // Nearer to each other than the scroller's rows of whole turns.
  item: { marginBlockEnd: `calc(-1 * ${space["4"]})` },
  when: {
    alignSelf: "center",
    paddingBlockStart: { default: space["8"], ":first-child": space["4"] },
  },
  foot: { paddingInline: space["4"], paddingBlockEnd: space["4"] },
  still: { paddingInline: space["4"], paddingBlock: space["6"] },
  room: { flexGrow: 1 },
});

const hourLong = 3_600_000;

/** When `entry` came, where an hour or more went by since the one before. */
const whenOf = (
  entry: Entry,
  before: Entry | undefined,
  now: Date
): string | undefined => {
  const at = new Date(entry.at);
  if (
    before !== undefined &&
    at.getTime() - new Date(before.at).getTime() < hourLong
  ) {
    return undefined;
  }
  const day = mailTime(entry.at, now);
  const time = formatTime(at);
  return day === time ? time : `${day}, ${time}`;
};

/** Whether it is about to say something here, rather than busy with its own work. */
const isAnswering = ({ mood }: Teammate, { thread }: DeskOf): boolean => {
  const last = thread.at(-1);
  return (
    mood === "working" &&
    last !== undefined &&
    ((last.kind === "said" && last.from === "you") ||
      last.kind === "mail" ||
      last.kind === "lesson")
  );
};

const Messages = ({
  teammate,
  desk,
  page: { teammates, can },
  port,
  onOpen,
}: {
  teammate: Teammate;
  desk: DeskOf;
  page: TeammatesPage;
  port: TeammatesPort;
  onOpen: (teammate: string) => void;
}) => {
  const { name } = teammate;
  const { thread } = desk;
  const now = useMinute();
  return (
    <MessageScroller style={styles.scroller}>
      <MessageScrollerViewport aria-label={`Messages with ${name}`}>
        <MessageScrollerContent style={styles.content}>
          {thread.map((entry, index) => {
            const when = whenOf(entry, thread[index - 1], now);
            return (
              <Fragment key={entry.id}>
                {when === undefined ? null : (
                  <time
                    dateTime={entry.at}
                    {...stylex.props(look.tiny, look.muted, styles.when)}
                  >
                    {when}
                  </time>
                )}
                <MessageScrollerItem messageId={entry.id} style={styles.item}>
                  <div {...stylex.props(look.stack)}>
                    <ThreadEntry
                      can={can}
                      desk={desk}
                      entry={entry}
                      onOpen={onOpen}
                      port={port}
                      teammate={teammate}
                      teammates={teammates}
                    />
                  </div>
                </MessageScrollerItem>
              </Fragment>
            );
          })}
          {isAnswering(teammate, desk) ? (
            <MessageScrollerItem aside style={styles.item}>
              <output {...stylex.props(look.small, look.muted)}>
                <Shimmer>{`${name} is working`}</Shimmer>
              </output>
            </MessageScrollerItem>
          ) : null}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton />
    </MessageScroller>
  );
};

/** What stands where nothing happened yet. */
const Quiet = ({ teammate: { name, chief } }: { teammate: Teammate }) => (
  <div {...stylex.props(look.stack, styles.room)}>
    <Empty>
      <EmptyHeader>
        <EmptyTitle level={2}>
          {chief ? `${name} works in your chat` : "Nothing came in yet"}
        </EmptyTitle>
        <EmptyDescription>
          {chief
            ? "Ask there for anything about your company, your day or your teammates."
            : `Try ${name} with a customer email. Nothing goes out.`}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  </div>
);

const Foot = ({
  teammate,
  page,
  port,
  onChat,
}: {
  teammate: Teammate;
  page: TeammatesPage;
  port: TeammatesPort;
  onChat: () => Promise<void>;
}) => {
  const { scrollToEnd } = useMessageScroller();
  return (
    <div {...stylex.props(pageStyles.column, styles.foot)}>
      <Composer
        onChat={onChat}
        onSent={() => {
          scrollToEnd();
        }}
        page={page}
        port={port}
        teammate={teammate}
      />
    </div>
  );
};

/** Its desk isn't here: it is being read, or couldn't be. */
const Unread = ({
  teammate: { id, deskFailed },
  port,
}: {
  teammate: Teammate;
  port: TeammatesPort;
}) => (
  <div {...stylex.props(look.stack, pageStyles.column, styles.still)}>
    {deskFailed === undefined ? (
      <LoadingLines lines={5} />
    ) : (
      <>
        <Failed why={deskFailed} />
        <span>
          <Button
            onClick={async () => {
              await port.get(id);
            }}
            size="sm"
            variant="outline"
          >
            Try again
          </Button>
        </span>
      </>
    )}
  </div>
);

const InspectorToggle = () => {
  const { shown, show } = usePagePanelShown();
  return (
    <Button
      aria-expanded={shown}
      aria-label="Details"
      onClick={() => {
        show(!shown);
      }}
      size="icon-sm"
      tooltip={shown ? "Hide details" : "Show details"}
      variant="ghost"
    >
      <Icon icon={InfoIcon} />
    </Button>
  );
};

export const Desk = ({
  teammate,
  page,
  port,
  onOpen,
  onBack,
  onChat,
}: {
  teammate: Teammate;
  page: TeammatesPage;
  port: TeammatesPort;
  onOpen: (teammate: string) => void;
  onBack: () => void;
  onChat: () => Promise<void>;
}) => {
  const { id, name, chief, address, role, mood, desk } = teammate;
  return (
    <>
      <PageBar
        about={
          <>
            <span {...stylex.props(look.line, look.tiny, look.muted)}>
              {chief ? role : address}
            </span>
            {chief ? (
              <MoodPill mood={mood} />
            ) : (
              <TrustPill teammate={teammate} />
            )}
          </>
        }
        actions={desk === undefined ? undefined : <InspectorToggle />}
        face={<TeammateMark size="sm" teammate={teammate} />}
        onBack={chief ? undefined : onBack}
        preview={port.mode === "preview"}
        title={name}
      />
      {desk === undefined ? (
        <Unread port={port} teammate={teammate} />
      ) : (
        <>
          <MessageScrollerProvider autoScroll key={id}>
            {desk.thread.length === 0 ? (
              <Quiet teammate={teammate} />
            ) : (
              <Messages
                desk={desk}
                onOpen={onOpen}
                page={page}
                port={port}
                teammate={teammate}
              />
            )}
            <Foot onChat={onChat} page={page} port={port} teammate={teammate} />
          </MessageScrollerProvider>
          <Inspector desk={desk} page={page} port={port} teammate={teammate} />
        </>
      )}
    </>
  );
};
