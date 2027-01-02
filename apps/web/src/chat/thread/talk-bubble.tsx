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
import { toast } from "@grasp-os/ui/components/toast";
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
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { SmilePlusIcon, Undo03Icon } from "@hugeicons/core-free-icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { copyText } from "../../copy.ts";
import { formatDateTime, formatTime } from "../../format.ts";
import { useMediaQuery } from "../../hooks/use-media-query.ts";
import { useToday } from "../../hooks/use-minute.ts";
import { inSoulSays, inYouSay, soulSays, youSay } from "../chat-soul.ts";
import { startOf } from "../composer/quote.ts";
import { daysAgo } from "../list/chat-history.ts";
import { talkMarker } from "../reading.stylex.ts";
import { OwnReaction, ReactionPicker, SoulReaction } from "./reactions.tsx";
import type { useReaction } from "./reactions.tsx";
import { linesOf } from "./web-citations.ts";

// A chat with a Soul reads as a conversation: each says what it says in a
// bubble, what can be done with it stands beside that and never under it, and
// the time stands once over messages of one while. Grasp's own chats have none
// of this.

const styles = stylex.create({
  // The whole column, so a bubble's most is a share of it. What is held on a
  // touch screen is the message, not a word of it.
  line: {
    position: "relative",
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
  // who hears the page, or comes to them with a keyboard: then they show, over
  // the bubble's foot, as long as their menu is open too. The reactions open
  // from here, under the bubble, also from that hold.
  held: {
    position: "absolute",
    insetBlock: "auto 0",
    borderRadius: radius.full,
    backgroundColor: colors.background,
    opacity: {
      default: 0,
      ":has(:focus-visible, [aria-haspopup=menu][aria-expanded=true])": 1,
    },
    pointerEvents: {
      default: "none",
      ":has(:focus-visible, [aria-haspopup=menu][aria-expanded=true])": "auto",
    },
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
  chatId: string;
  /** Whom the chat is with, once that is read. */
  name: string | undefined;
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
  chatId: string,
  withSoul: boolean,
  soul: { name: string } | undefined,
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
    ? {
        chatId,
        name: soul?.name,
        touch,
        onReply: replies ? onReply : undefined,
      }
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
  /** Whether it takes the focus elsewhere, which the menu it is chosen in then leaves alone. */
  handsOn: boolean;
}

/** Reply, where there is a box to reply in, and what More holds. */
const useActs = (
  { copyText: words, retry }: TalkActions,
  own: boolean
): { reply: Act | undefined; more: Act[] } => {
  const { t } = useLingui();
  const onReply = use(TalkContext)?.onReply;
  const reply = {
    name: t`Reply`,
    icon: Undo03Icon,
    run: () => {
      // An answer is Markdown; what the person typed is not.
      onReply?.(startOf(own ? words : linesOf(words)));
    },
    handsOn: true,
  };
  const again =
    retry === undefined
      ? []
      : [
          {
            name: t`Ask again`,
            icon: RefreshCwIcon,
            run: retry,
            handsOn: true,
          },
        ];
  return {
    reply: onReply === undefined ? undefined : reply,
    more: [
      {
        name: t`Copy`,
        icon: CopyIcon,
        // The menu closes as it is chosen: a short notice says it is copied.
        run: () => {
          void (async () => {
            if (await copyText(words)) {
              toast.success(t`Copied`);
            } else {
              toast.error(t`Copying didn't work`);
            }
          })();
        },
        handsOn: false,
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
  /** Does what is chosen in a menu, and where the focus goes as it closes. */
  onChoose: (act: Act) => void;
  finalFocus: "none" | "trigger";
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
  onChoose,
  onOpenChange,
  finalFocus,
}: Doing & {
  own: boolean;
  live: boolean;
  touch: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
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
        <Button
          aria-label={reply.name}
          onClick={() => {
            reply.run();
          }}
          size="icon-sm"
          tooltipSide="bottom"
          variant="ghost"
        >
          <Icon icon={reply.icon} />
        </Button>
      )}
      <DropdownMenu onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t`More`}
            size="icon-sm"
            tooltipSide="bottom"
            variant="ghost"
          >
            <Icon icon={EllipsisIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" finalFocus={finalFocus}>
          {more.map((each) => (
            <DropdownMenuItem
              icon={each.icon}
              key={each.name}
              onSelect={() => {
                onChoose(each);
              }}
            >
              {each.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </fieldset>
  );
};

/** The same, as the menu a finger's hold on the bubble opens. */
const Held = ({
  reaction,
  picker,
  reply,
  more,
  onChoose,
  finalFocus,
}: Doing) => {
  const { t } = useLingui();
  const react = {
    name: t`React`,
    icon: SmilePlusIcon,
    run: () => {
      picker.current?.click();
    },
    handsOn: true,
  };
  const acts = [
    ...(reaction === undefined ? [] : [react]),
    ...(reply === undefined ? [] : [reply]),
    ...more,
  ];
  return (
    <ContextMenuContent finalFocus={finalFocus}>
      {acts.map((each) => (
        <ContextMenuItem
          icon={each.icon}
          key={each.name}
          onSelect={() => {
            onChoose(each);
          }}
        >
          {each.name}
        </ContextMenuItem>
      ))}
    </ContextMenuContent>
  );
};

/**
 * Whether a bubble's corner makes room now: for the emoji the Soul put on the
 * person's `own`, or for theirs on an answer that takes one (`reaction`). Said
 * of each that may have one, so its corner opens as one comes.
 */
const cutOf = (
  own: boolean,
  reaction: TalkActions["reaction"],
  emoji: string | undefined
): boolean | undefined =>
  own || reaction !== undefined ? emoji !== undefined : undefined;

/** The person's own reaction on the corner of an answer's bubble, where they can give one. */
const Theirs = ({
  picker,
  reaction,
  readOnly,
  value,
}: {
  picker: RefObject<HTMLButtonElement | null>;
  reaction: TalkActions["reaction"];
  readOnly: boolean;
  value: string | undefined;
}) =>
  reaction === undefined ? null : (
    <OwnReaction
      corner
      key={reaction.answer}
      onRemove={
        readOnly
          ? undefined
          : () => {
              picker.current?.focus();
              void reaction.react(null);
            }
      }
      value={value}
    />
  );

/** One message of a chat with a Soul: its words in a bubble, and what can be done with it beside it. */
export const TalkBubble = ({
  own = false,
  reacted,
  speaker,
  actions,
  children,
}: {
  /** The person's own, at the end of the line. */
  own?: boolean;
  /** The emoji the Soul put on it, on the person's own. */
  reacted?: string | undefined;
  /** Whose it is where it isn't: their name, for who hears the page. */
  speaker?: ReactNode;
  actions: TalkActions;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const talk = use(TalkContext);
  const touch = talk?.touch === true;
  const picker = useRef<HTMLButtonElement>(null);
  const { live = false, reaction, readOnly = false } = actions;
  const none = actions.copyText === "";
  const given = readOnly ? undefined : reaction;
  // Not while its answer goes on: core has the reaction of what was there.
  const value = live ? undefined : reaction?.value;
  // Whether what was chosen last in either menu takes the focus elsewhere.
  const [handedOn, setHandedOn] = useState(false);
  const opens = (open: boolean) => {
    if (open) {
      setHandedOn(false);
    }
  };
  const doing: Doing = {
    ...useActs(actions, own),
    reaction: given,
    picker,
    onChoose: (act) => {
      setHandedOn(act.handsOn);
      act.run();
    },
    finalFocus: handedOn ? "none" : "trigger",
  };
  return (
    <div
      {...stylex.props(
        styles.line,
        own ? [styles.own, youSay] : soulSays,
        live && styles.comes,
        talkMarker
      )}
    >
      {speaker}
      <ContextMenu disabled={!touch || live || none} onOpenChange={opens}>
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
              cut={cutOf(own, reaction, reacted ?? value)}
              style={styles.bubble}
            >
              <div {...stylex.props(own ? inYouSay : inSoulSays)}>
                {children}
              </div>
            </BubbleContent>
            <SoulReaction
              corner
              key={talk?.chatId}
              name={talk?.name}
              value={reacted}
            />
            <Theirs
              picker={picker}
              reaction={reaction}
              readOnly={readOnly}
              value={value}
            />
          </Bubble>
        </ContextMenuTrigger>
        <Held {...doing} />
      </ContextMenu>
      {none ? null : (
        <Beside
          {...doing}
          live={live}
          onOpenChange={opens}
          own={own}
          touch={touch}
        />
      )}
    </div>
  );
};

/** A pause this long starts a new group of messages. */
const pauseMs = 15 * 60_000;

/** Whether a message sent `at` this time starts a group: the first, after a pause, or on another day. */
const startsGroup = (at: string, before: string | undefined): boolean => {
  const now = new Date(at);
  if (Number.isNaN(now.getTime())) {
    return false;
  }
  const last = new Date(before ?? "");
  return !(
    now.getTime() - last.getTime() < pauseMs && daysAgo(last, now) === 0
  );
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

/** When a group of messages began, in the middle over the one that starts it. */
export const TalkTime = ({
  at,
  before,
}: {
  at: string | undefined;
  /** When the message before it was sent; none before the first. */
  before?: string | undefined;
}) => (at === undefined || !startsGroup(at, before) ? null : <Time at={at} />);
