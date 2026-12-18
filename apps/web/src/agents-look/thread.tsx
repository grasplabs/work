import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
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
import {
  ChevronLeftIcon,
  EllipsisIcon,
  Icon,
  PanelRightIcon,
  PauseIcon,
  PlayIcon,
  StarIcon,
} from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";

import { formatTime } from "../format.ts";
import { mailTime } from "../home/home-mail-words.ts";
import { useMinute } from "../use-minute.ts";
import { Composer } from "./composer.tsx";
import { look } from "./look-styles.ts";
import { pane } from "./pane-styles.ts";
import { MoodPill, Primary } from "./parts.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import type { Entry, Teammate, TeammatesPage } from "./teammates.ts";
import { ThreadEntry, Typing } from "./thread-entry.tsx";
import type { Act } from "./use-teammates.ts";

// The thread with one teammate, as a messenger has it: who it is and how it
// stands on top, what was said, and one line to write on.

// As wide as the line to write on, with the room at both its sides.
const column = `calc(${size.promptInputWidth} + 2 * ${space["4"]})`;

const styles = stylex.create({
  root: { flexGrow: 1, minHeight: 0 },
  // How it stands goes under its name where there is no room beside it.
  name: {
    flexGrow: 1,
    flexWrap: "wrap",
    columnGap: space["2"],
    rowGap: 0,
  },
  scroller: { flexGrow: 1, minHeight: 0 },
  // The column what is said stands in, however wide the pane.
  content: {
    width: "100%",
    maxWidth: column,
    marginInline: "auto",
  },
  // Nearer to each other than the scroller's rows of whole turns.
  item: { marginBlockEnd: `calc(-1 * ${space["4"]})` },
  when: {
    alignSelf: "center",
    paddingBlockStart: { default: space["8"], ":first-child": space["4"] },
  },
  foot: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: column,
    marginInline: "auto",
    paddingInline: space["4"],
    paddingBlockEnd: space["4"],
  },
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

const Menu = ({ teammate, act }: { teammate: Teammate; act: Act }) => {
  const { id, name, generation, mood, primary } = teammate;
  const paused = mood === "paused";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={`More for ${name}`} size="icon-sm" variant="ghost">
          <Icon icon={EllipsisIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          icon={paused ? PlayIcon : PauseIcon}
          onSelect={() => {
            void act(async (port) => {
              await port.setPaused({
                teammate: id,
                generation,
                paused: !paused,
              });
            });
          }}
        >
          {paused ? "Wake it up" : "Pause"}
        </DropdownMenuItem>
        {primary ? null : (
          <DropdownMenuItem
            icon={StarIcon}
            onSelect={() => {
              void act(async (port) => {
                await port.setPrimary(id);
              });
            }}
          >
            Make it your go-to
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

const Foot = ({
  teammate,
  own,
  samples,
  act,
}: {
  teammate: Teammate;
  own: boolean;
  samples: TeammatesPage["samples"];
  act: Act;
}) => {
  const { scrollToEnd } = useMessageScroller();
  const { id, generation } = teammate;
  return (
    <div {...stylex.props(styles.foot)}>
      <Composer
        onSay={(text) => {
          scrollToEnd();
          void act(async (port) => {
            await port.say({ teammate: id, text });
          });
        }}
        onTest={(mail) => {
          scrollToEnd();
          void act(async (port) => {
            await port.test({ teammate: id, mail });
          });
        }}
        onWake={() => {
          void act(async (port) => {
            await port.setPaused({ teammate: id, generation, paused: false });
          });
        }}
        own={own}
        samples={samples}
        teammate={teammate}
      />
    </div>
  );
};

/** Whether it is about to say something here, rather than busy with its own work. */
const isAnswering = ({ mood, thread }: Teammate): boolean => {
  const last = thread.at(-1);
  if (mood !== "working" || last === undefined) {
    return false;
  }
  return (
    (last.kind === "said" && last.from === "you") ||
    last.kind === "mail" ||
    last.kind === "lesson" ||
    (last.kind === "approval" && last.outcome?.kind === "sent")
  );
};

const Messages = ({
  teammate,
  teammates,
  own,
  act,
  onOpen,
}: {
  teammate: Teammate;
  teammates: readonly Teammate[];
  own: boolean;
  act: Act;
  onOpen: (teammate: string) => void;
}) => {
  const { name, thread } = teammate;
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
                      act={act}
                      entry={entry}
                      onOpen={onOpen}
                      own={own}
                      teammate={teammate}
                      teammates={teammates}
                    />
                  </div>
                </MessageScrollerItem>
              </Fragment>
            );
          })}
          {isAnswering(teammate) ? (
            <MessageScrollerItem aside style={styles.item}>
              <div {...stylex.props(look.stack)}>
                <Typing name={name} />
              </div>
            </MessageScrollerItem>
          ) : null}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton />
    </MessageScroller>
  );
};

export const Thread = ({
  page: { you, people, teammates, samples },
  teammate,
  act,
  inspecting,
  onInspect,
  onOpen,
  onBack,
}: {
  page: TeammatesPage;
  teammate: Teammate;
  act: Act;
  /** Its details are open beside the thread. */
  inspecting: boolean;
  onInspect: () => void;
  onOpen: (teammate: string) => void;
  /** Back to the list, where that has no room beside the thread. */
  onBack: () => void;
}) => {
  const { id, name, look: drawn, mood, owner, primary } = teammate;
  const own = owner === you;
  return (
    <section aria-label={name} {...stylex.props(look.stack, styles.root)}>
      <header {...stylex.props(pane.bar)}>
        <Button
          aria-label="All teammates"
          onClick={onBack}
          size="icon-sm"
          style={pane.back}
          variant="ghost"
        >
          <Icon icon={ChevronLeftIcon} />
        </Button>
        <TeammateAvatar
          look={drawn}
          mood={mood}
          owner={own ? undefined : people.find((each) => each.id === owner)}
        />
        <div {...stylex.props(look.row, styles.name)}>
          <Heading level={2} size="xs">
            {name}
          </Heading>
          {primary ? <Primary /> : null}
          <MoodPill mood={mood} />
        </div>
        {own ? <Menu act={act} teammate={teammate} /> : null}
        <Button
          aria-expanded={inspecting}
          aria-label="Details"
          onClick={onInspect}
          size="icon-sm"
          tooltip={inspecting ? "Hide details" : "Show details"}
          variant="ghost"
        >
          <Icon icon={PanelRightIcon} />
        </Button>
      </header>
      <MessageScrollerProvider autoScroll key={id}>
        <Messages
          act={act}
          onOpen={onOpen}
          own={own}
          teammate={teammate}
          teammates={teammates}
        />
        <Foot act={act} own={own} samples={samples} teammate={teammate} />
      </MessageScrollerProvider>
    </section>
  );
};
