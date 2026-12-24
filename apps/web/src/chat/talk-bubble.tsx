import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { Button } from "@grasp-os/ui/components/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@grasp-os/ui/components/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  CopyIcon,
  EllipsisIcon,
  Icon,
  RefreshCwIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { SmilePlusIcon, Undo03Icon } from "@hugeicons/core-free-icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useLayoutEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";

import { useCopy } from "../copy.ts";
import { formatDateTime, formatTime } from "../format.ts";
import { useMediaQuery } from "../use-media-query.ts";
import { useToday } from "../use-minute.ts";
import { daysAgo } from "./chat-history.ts";
import { startOf } from "./quote.ts";
import { NamedAt, OwnReaction, ReactionPicker } from "./reactions.tsx";
import type { useReaction } from "./reactions.tsx";
import { talkMarker } from "./reading.stylex.ts";
import { linesOf } from "./web-citations.ts";

// A chat with a Soul reads as a conversation: each says what it says in a
// bubble, what can be done with it stands beside that and never under it, and
// the time stands once over messages of one while. Grasp's own chats have none
// of this.

const styles = stylex.create({
  // The whole column, so a bubble's most is a share of it. What is held on a
  // touch screen is the message, not a word of it.
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    width: "100%",
    minWidth: 0,
    userSelect: { default: null, [media.pointerCoarse]: "none" },
  },
  own: { justifyContent: "flex-end" },
  // Its first words come in with it.
  comes: {
    animationName: stylex.keyframes({ from: { opacity: 0 } }),
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  area: {
    minWidth: 0,
    // A table and a chart scroll or fit in the width they are given.
    width: {
      default: null,
      ":has(table, [data-slot^=chat-chart])": "100%",
    },
    maxWidth: { default: size.messageBubbleWidth, [media.maxSm]: "92%" },
  },
  bubble: { width: "100%", maxWidth: "100%" },
  // In the middle of the bubble's height, and in view beside a tall one.
  actions: {
    "--damsko-control-sm": size.controlXs,
    "--damsko-icon-sm": "0.875rem",
    display: "flex",
    flexShrink: 0,
    position: "sticky",
    insetBlock: space["12"],
    minInlineSize: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", talkMarker)]: 1,
      ":has(:focus-visible, [aria-expanded=true])": 1,
    },
    transitionProperty: "opacity",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
  },
  // Before the person's own bubble: the nearest stays next to it.
  before: { order: -1, flexDirection: "row-reverse" },
  // Nothing hovers there: a hold on the bubble opens them, and they stay for
  // who hears the page. The reactions open from here, under the bubble.
  held: {
    position: "absolute",
    insetBlock: "auto 0",
    opacity: 0,
    pointerEvents: "none",
  },
  waits: { visibility: "hidden" },
  time: {
    display: "block",
    marginBlockEnd: space["3"],
    textAlign: "center",
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
});

interface Talk {
  /** A finger is what presses here. */
  touch: boolean;
  /** Puts words over the question in the box; none where there is no box. */
  onReply: ((words: string) => void) | undefined;
}

/** What the messages of a chat with a Soul go by; none in any other chat. */
export const TalkContext = createContext<Talk | undefined>(undefined);

/**
 * That of the thread shown, the same while an answer is written: `onQuote` is
 * new for each of its words, and would have every message drawn again.
 */
export const useTalk = (
  withSoul: boolean,
  onQuote: ((words: string) => void) | undefined
): Talk | undefined => {
  const touch = useMediaQuery("(pointer: coarse)");
  const quote = useRef(onQuote);
  useLayoutEffect(() => {
    quote.current = onQuote;
  });
  const onReply = (words: string) => {
    quote.current?.(words);
  };
  const replies = onQuote !== undefined;
  return withSoul
    ? { touch, onReply: replies ? onReply : undefined }
    : undefined;
};

/** What can be done with a message. */
export interface TalkActions {
  /** What Copy takes; nothing can be done with a message that has none. */
  copyText: string;
  /** Asks again: on the last answer. */
  retry?: (() => void) | undefined;
  /** The person's reaction to it, where it can have one. */
  reaction?: ReturnType<typeof useReaction>;
  /** Whether that only shows. */
  readOnly?: boolean;
  /** Whether it is still written: nothing can be done with it yet. */
  live?: boolean;
}

interface Act {
  name: string;
  icon: IconData;
  run: () => void;
}

/** Reply, where there is a box to reply in, and what More holds. */
const useActs = (
  { copyText, retry }: TalkActions,
  own: boolean
): { reply: Act | undefined; more: Act[] } => {
  const { t } = useLingui();
  const { copy } = useCopy();
  const onReply = use(TalkContext)?.onReply;
  const reply = {
    name: t`Reply`,
    icon: Undo03Icon,
    run: () => {
      // An answer is Markdown; what the person typed is not.
      onReply?.(startOf(own ? copyText : linesOf(copyText)));
    },
  };
  const again =
    retry === undefined
      ? []
      : [{ name: t`Ask again`, icon: RefreshCwIcon, run: retry }];
  return {
    reply: onReply === undefined ? undefined : reply,
    more: [
      {
        name: t`Copy`,
        icon: CopyIcon,
        run: () => {
          void copy(copyText);
        },
      },
      ...again,
    ],
  };
};

interface Doing extends ReturnType<typeof useActs> {
  /** The person's reaction, where they can give one here. */
  reaction: TalkActions["reaction"];
  /** The button that opens the reactions. */
  picker: RefObject<HTMLButtonElement | null>;
}

/** The actions beside a bubble, the nearest first. */
const Beside = ({
  own,
  live,
  touch,
  reaction,
  picker,
  reply,
  more,
}: Doing & { own: boolean; live: boolean; touch: boolean }) => {
  const { t } = useLingui();
  return (
    <fieldset
      aria-label={t`Message actions`}
      // Its room is there from the first word, so the end moves nothing.
      inert={live}
      {...stylex.props(
        styles.actions,
        own && styles.before,
        touch && styles.held,
        live && styles.waits
      )}
    >
      {reaction === undefined ? null : (
        <ReactionPicker
          onPick={(emoji) => {
            void reaction.react(emoji);
          }}
          ref={picker}
          side="bottom"
          value={reaction.value}
        />
      )}
      {reply === undefined ? null : (
        <NamedAt name={reply.name} side="bottom">
          <Button
            aria-label={reply.name}
            onClick={() => {
              reply.run();
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={reply.icon} />
          </Button>
        </NamedAt>
      )}
      <DropdownMenu>
        <NamedAt name={t`More`} side="bottom">
          <DropdownMenuTrigger asChild>
            <Button aria-label={t`More`} size="icon-sm" variant="ghost">
              <Icon icon={EllipsisIcon} />
            </Button>
          </DropdownMenuTrigger>
        </NamedAt>
        <DropdownMenuContent align="start">
          {more.map(({ name, icon, run }) => (
            <DropdownMenuItem icon={icon} key={name} onSelect={run}>
              {name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </fieldset>
  );
};

/** The same, as the menu a finger's hold on the bubble opens. */
const Held = ({ reaction, picker, reply, more }: Doing) => {
  const { t } = useLingui();
  return (
    <ContextMenuContent finalFocus="none">
      {reaction === undefined ? null : (
        <ContextMenuItem
          icon={SmilePlusIcon}
          onSelect={() => {
            picker.current?.click();
          }}
        >
          {t`React`}
        </ContextMenuItem>
      )}
      {[...(reply === undefined ? [] : [reply]), ...more].map(
        ({ name, icon, run }) => (
          <ContextMenuItem icon={icon} key={name} onSelect={run}>
            {name}
          </ContextMenuItem>
        )
      )}
    </ContextMenuContent>
  );
};

/** One message of a chat with a Soul: its words in a bubble, and what can be done with it beside it. */
export const TalkBubble = ({
  own = false,
  actions,
  children,
}: {
  /** The person's own, at the end of the line. */
  own?: boolean;
  actions: TalkActions;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const touch = use(TalkContext)?.touch === true;
  const picker = useRef<HTMLButtonElement>(null);
  const { reply, more } = useActs(actions, own);
  const { copyText, live = false, reaction, readOnly = false } = actions;
  const none = copyText === "";
  const given = readOnly ? undefined : reaction;
  // Not while its answer goes on: core has the reaction of what was there.
  const value = live ? undefined : reaction?.value;
  return (
    <div
      {...stylex.props(
        styles.line,
        own && styles.own,
        live && styles.comes,
        talkMarker
      )}
    >
      <ContextMenu disabled={!touch || live || none}>
        <ContextMenuTrigger
          aria-label={t`Message actions`}
          style={styles.area}
          tabStop={false}
        >
          <Bubble
            align={own ? "end" : "start"}
            style={styles.bubble}
            variant={own ? "default" : "tinted"}
          >
            <BubbleContent
              cut={reaction && value !== undefined}
              style={styles.bubble}
            >
              {children}
            </BubbleContent>
            {reaction === undefined ? null : (
              <OwnReaction
                corner
                key={reaction.answer}
                onRemove={
                  given === undefined
                    ? undefined
                    : () => {
                        picker.current?.focus();
                        void given.react(null);
                      }
                }
                value={value}
              />
            )}
          </Bubble>
        </ContextMenuTrigger>
        <Held more={more} picker={picker} reaction={given} reply={reply} />
      </ContextMenu>
      {none ? null : (
        <Beside
          live={live}
          more={more}
          own={own}
          picker={picker}
          reaction={given}
          reply={reply}
          touch={touch}
        />
      )}
    </div>
  );
};

/** A pause this long starts a new group of messages. */
const pauseMs = 15 * 60_000;

/** Of messages sent `at` these times, those that start a group: after a pause, or on another day. */
export const groupsAt = (
  at: readonly (string | undefined)[]
): (string | null)[] => {
  let before: Date | undefined;
  return at.map((iso) => {
    const now = new Date(iso ?? "");
    if (iso === undefined || Number.isNaN(now.getTime())) {
      return null;
    }
    const starts =
      before === undefined ||
      now.getTime() - before.getTime() >= pauseMs ||
      daysAgo(before, now) !== 0;
    before = now;
    return starts ? iso : null;
  });
};

const Time = ({ at }: { at: string }) => {
  const { t } = useLingui();
  const today = useToday();
  const time = formatTime(at);
  return (
    <time dateTime={at} {...stylex.props(styles.time)}>
      {daysAgo(new Date(at), today) === 0
        ? t`Today ${time}`
        : formatDateTime(at)}
    </time>
  );
};

/** When a group of messages began (`groupsAt`), in the middle over it. */
export const TalkTime = ({ at }: { at: string | null | undefined }) =>
  at === null || at === undefined ? null : <Time at={at} />;
