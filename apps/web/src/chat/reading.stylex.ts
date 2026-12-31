import { duration, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/**
 * How wide the conversation reads full screen, as one column in the
 * middle: its words and the box under them are as wide as a box is
 * everywhere, with room at both sides.
 */
export const reading = stylex.defineConsts({
  width: "calc(var(--damsko-prompt-input-width) + 4rem)",
});

/**
 * From this on, a chat's page has room for the chat's name beside the
 * reading column (chat-bar.tsx); under it, the name stands over the column.
 */
export const chatPage = stylex.defineConsts({
  wide: "@container chat-page (width >= 72rem)",
});

/**
 * The room the thread's first row starts under, for a bar that floats over
 * its top: none, but on a chat's own page (chat-page.tsx).
 */
export const threadTop = stylex.defineVars({ room: "0px" });

/**
 * The line of a message in a chat with a Soul: its actions answer a pointer on
 * it (chat/thread/talk-bubble.tsx).
 */
export const talkMarker = stylex.defineMarker();

/**
 * From the start of whoever speaks' head to the start of what they say
 * (chat/thread/speaker.tsx): a head and a space-2.
 */
export const speaking = stylex.defineConsts({ room: "2.25rem" });

export const readingStyles = stylex.create({
  // The same inset as the foot around the composer. The viewport
  // itself stays full width so both margins scroll the conversation. On a
  // phone the rows' own inset is the page's: no second one round it.
  column: {
    width: {
      default: `calc(100% - 2 * ${space["4"]})`,
      [media.maxSm]: "100%",
    },
    maxWidth: `calc(${reading.width} - 2 * ${space["4"]})`,
    marginInline: "auto",
  },
  /** On a page with a bar over it, the first row starts clear of that bar and its fade. */
  underBar: {
    [threadTop.room]: {
      default: space["16"],
      [chatPage.wide]: size.appShellBar,
    },
  },
  /** With a Soul the pill with its name stands in the middle on every width: the first row starts clear of it. */
  underPill: { [threadTop.room]: space["20"] },
  topRoom: {
    flexShrink: 0,
    height: threadTop.room,
    // It changes as a panel beside the page makes that narrower: the thread glides along.
    transitionProperty: "height",
    transitionDuration: { default: duration.open, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
  },
});
