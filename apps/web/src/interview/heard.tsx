import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef } from "react";

import { transcriptId } from "./transcript.tsx";

// What they say, written over the composer as they say it. The composer
// stays one slim row; their words stand above it, the newest line at its
// foot, at most three lines, the oldest fading out at the top. Each word
// that comes fades in where it stands, a breath after the one before:
// opacity and a breath of blur, nothing else moves. No squares fly any more
// (Ruben, 2026-11-28: they swarmed over a long answer; quiet and clean
// beats clever here). When a line fills, the lines above
// glide up by one; they never jump. With reduced motion nothing flies and a
// word fades in where it stands. A screen reader is not read the words one
// by one: what they said is theirs, and it is in the transcript once sent.
//
// When what they said is kept, it is a line of the transcript from then on,
// and it is seen becoming one where it stands: the words turn into the
// transcript's own soft bubble, stay a moment, and fade, as their line
// fades in in the open transcript (with it closed, its button answers with
// one soft beat). Nothing flies: a sentence said rests, then goes. Words
// that are dropped just fade where they stand. With reduced motion they
// fade, and the line is there.

// Measured with a fast talker (Ruben: "janky" when talking quickly): a word stood readable only
// 600 to 860 ms after it was heard, its letters waiting for its squares to land and fading in
// slowly, one after another. Now its letters come as its squares leave, quickly, and words heard
// together follow each other closely: readable in about a quarter of a second.
/** How far apart words that come together leave, in ms. */
const apartMs = 40;
/** How far apart they leave at the least, when words are waiting to leave already. */
const hurriedMs = 14;
/** Words waiting longer than this to leave: those that come next leave hurried. */
const behindMs = 100;
/** How long a word's letters take to come, in ms. */
const fadeMs = 180;
/** More words than this at once (their whole turn arriving): they follow each other closest. */
const burstMost = 5;
/** How long their line takes to come in the transcript, in ms. */
const lineMs = 300;
/** How long the lines take to glide up by one, in ms. */
const glideMs = 280;
/** How long the words take to become the transcript's bubble, in ms. */
const bubbleMs = 300;
/** How long the bubble stays before it goes, in ms. */
const restMs = 550;
/** How long the bubble takes to fade, in ms. */
const fadeOutMs = 300;
/** How long words that are only dropped take to go, in ms. */
const goneMs = 260;
/** The house curve: quick to start, long to settle. */
const settle = "cubic-bezier(0.22, 1, 0.36, 1)";

const styles = stylex.create({
  // Over the composer, as wide as it is; the words start where the composer's own would. The
  // composer stands in the frame's band: they stand clear of the band, on the sheet.
  room: {
    position: "absolute",
    insetInline: 0,
    bottom: "100%",
    marginBlockEnd: space["8"],
    display: "flex",
    flexDirection: "column",
    justifyContent: "flex-end",
    boxSizing: "border-box",
    width: "100%",
    maxWidth: size.promptInputWidth,
    marginInline: "auto",
    // Always three lines and a half tall, so only a fourth line reaches the fade at its top.
    height: `calc(3.5 * ${font.textBaseLine})`,
    overflow: "hidden",
    paddingInline: space["4"],
    pointerEvents: "none",
    maskImage: `linear-gradient(to bottom, transparent 0, black calc(0.5 * ${font.textBaseLine}))`,
  },
  words: {
    margin: 0,
    color: colors.foreground,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    overflowWrap: "anywhere",
  },
  // A word keeps to itself as it comes, so its neighbours never move.
  word: { display: "inline-block" },
});

/** The words in a text, in order. */
const wordsIn = (text: string): string[] =>
  text.split(/\s+/u).filter((word) => word !== "");

/** A word's letters come: out of nothing and a breath of blur, once its squares land. */
const fadeIn = (word: HTMLElement, delay: number, still: boolean) => {
  word.animate(
    still
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [
          { opacity: 0, filter: "blur(2px)" },
          { opacity: 1, filter: "blur(0)" },
        ],
    { duration: still ? 200 : fadeMs, delay, easing: settle, fill: "backwards" }
  );
};

/**
 * Words `from` to `count` of `room` arrive: each fades in where it stands, in
 * the order they were said, after any still waiting to (`queue` holds when
 * the last starts, on the page's clock): never a later word before an
 * earlier one. Far behind, as when many come at once, they follow closer,
 * so the words keep up with the voice; a burst (their whole turn at once)
 * is there within a moment.
 */
const arrive = (
  room: HTMLElement,
  from: number,
  count: number,
  queue: { current: number }
) => {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const arrived = room.querySelectorAll<HTMLElement>("[data-word]");
  const now = performance.now();
  const waiting = Math.max(0, queue.current - now);
  const many = count - from > burstMost;
  const apart = many || waiting > behindMs ? hurriedMs : apartMs;
  for (let index = from; index < count; index += 1) {
    const word = arrived[index];
    if (word !== undefined) {
      const starts = waiting + (index - from) * apart;
      queue.current = now + starts + apart;
      fadeIn(word, starts, still);
    }
  }
};

/** The lines glide up by `by` pixels to where they now stand. */
const glide = (room: HTMLElement, by: number) => {
  if (by > 0 && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    room.animate(
      [{ transform: `translateY(${by}px)` }, { transform: "none" }],
      { duration: glideMs, easing: settle }
    );
  }
};

/** What stood over the composer last: a copy of its room, and where it stood in the window. */
interface Stood {
  copy: HTMLElement;
  box: DOMRect;
}

/** The room as it stands now, copied: what leaves once its words are gone from the page. */
const stoodIn = (paragraph: HTMLElement): Stood | null => {
  const room = paragraph.parentElement;
  if (room === null) {
    return null;
  }
  const copy = room.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    return null;
  }
  return { copy, box: room.getBoundingClientRect() };
};

/** Where their line goes: their newest line in the open transcript, else the transcript's button. */
const lineTaken = (): { to: HTMLElement; line: boolean } | null => {
  const lines = document.querySelectorAll<HTMLElement>(
    `#${transcriptId} [data-line-from="person"]`
  );
  const line = [...lines].at(-1);
  if (line !== undefined) {
    return { to: line, line: true };
  }
  const button = document.querySelector<HTMLElement>(
    `[data-transcript-button]`
  );
  return button === null ? null : { to: button, line: false };
};

/** The copy stands in the window where the room stood, over everything, and takes no press. */
const standing = ({ copy, box }: Stood): HTMLElement => {
  const holder = document.createElement("div");
  holder.setAttribute("aria-hidden", "true");
  Object.assign(holder.style, {
    position: "fixed",
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    zIndex: "50",
    pointerEvents: "none",
    transformOrigin: "0 100%",
    willChange: "transform, opacity, filter",
  });
  Object.assign(copy.style, {
    position: "static",
    width: "100%",
    maxWidth: "none",
    margin: "0",
  });
  holder.append(copy);
  document.body.append(holder);
  return holder;
};

/** The words go: to their line in the transcript when `kept`, else out where they stand. */
const leave = (stood: Stood, kept: boolean) => {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const taken = kept ? lineTaken() : null;
  const holder = standing(stood);
  const over = () => {
    holder.remove();
  };
  if (taken === null || still) {
    const going = holder.animate(
      still
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { opacity: 1, transform: "none", filter: "blur(0)" },
            {
              opacity: 0,
              transform: "translateY(-6px)",
              filter: "blur(3px)",
            },
          ],
      { duration: goneMs, easing: "ease-out", fill: "forwards" }
    );
    going.addEventListener("finish", over);
    going.addEventListener("cancel", over);
    return;
  }
  const { to, line } = taken;
  const goesAt = bubbleMs + restMs;
  // Their line comes in the transcript at once, while the bubble rests: before his answer
  // there, never after it (it came only as the bubble went, and his next line beat it).
  if (line) {
    to.animate(
      [
        { opacity: 0, transform: "translateY(6px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: lineMs, easing: settle, fill: "backwards" }
    );
  } else {
    to.animate(
      [
        { transform: "scale(1)" },
        { transform: "scale(1.16)" },
        { transform: "scale(1)" },
      ],
      { duration: 300, delay: goesAt, easing: "ease-in-out" }
    );
  }
  // The words stay exactly as they stood, in their lines and their colour; only a grey ground,
  // the transcript bubble's, comes in behind them (Ruben: "the text can stay as is, the background
  // just appears"). The ground is grown round them by its padding, given back as margin, so not a
  // word moves; the room is grown at its foot by as much, so the ground's lower edge isn't cut off.
  // Lines that had scrolled out at the top stay out, under the room's fade.
  const words = stood.copy.querySelector("p");
  if (words === null) {
    over();
    return;
  }
  holder.style.height = `calc(${String(stood.box.height)}px + ${space["2"]})`;
  Object.assign(stood.copy.style, {
    height: "100%",
    paddingBlockEnd: space["2"],
  });
  Object.assign(words.style, {
    position: "relative",
    isolation: "isolate",
    alignSelf: "flex-start",
    width: "fit-content",
    paddingBlock: space["2"],
    paddingInline: space["4"],
    marginBlock: `calc(-1 * ${space["2"]})`,
    marginInline: `calc(-1 * ${space["4"]})`,
  });
  const ground = document.createElement("span");
  Object.assign(ground.style, {
    position: "absolute",
    inset: "0",
    zIndex: "-1",
    borderRadius: radius.xl,
    borderEndStartRadius: radius.sm,
    // The transcript bubble's own ground: its veil of ink on the page's colour, so
    // Stephen's dither never shows through it.
    backgroundColor: colors.background,
    backgroundImage: `linear-gradient(${colors.secondary}, ${colors.secondary})`,
  });
  words.prepend(ground);
  ground.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: bubbleMs,
    easing: settle,
    fill: "backwards",
  });
  const going = holder.animate(
    [
      { opacity: 1, transform: "none" },
      { opacity: 0, transform: "translateY(-6px)" },
    ],
    {
      duration: fadeOutMs,
      delay: goesAt,
      easing: "ease-out",
      fill: "forwards",
    }
  );
  going.addEventListener("finish", over);
  going.addEventListener("cancel", over);
};

/**
 * What they say, over the composer: `text` word by word as it is heard.
 * Once it is empty again the words leave: to the transcript when one more
 * of their lines was kept meanwhile (`sent` counts them), else they fade.
 * Placed as the composer's sibling inside a box of its own position: the
 * words stand over that box, and the air covers both.
 */
export const Heard = ({ text, sent }: { text: string; sent: number }) => {
  const words = wordsIn(text);
  const count = words.length;
  const room = useRef<HTMLParagraphElement>(null);
  // The words that stood there as it came: they never fly.
  const seen = useRef(count);
  const tall = useRef(0);
  // When the last word waiting to leave leaves, on the page's clock.
  const queue = useRef(0);
  // What stood there at the last draw with words in it, and how many lines of theirs were kept then.
  const stood = useRef<{ was: Stood; sent: number } | null>(null);
  // After every render: a word heard again differently can fill a line too.
  useLayoutEffect(() => {
    const paragraph = room.current;
    if (paragraph === null) {
      return;
    }
    const from = Math.min(seen.current, count);
    seen.current = count;
    const height = paragraph.offsetHeight;
    const grew = tall.current === 0 || count === 0 ? 0 : height - tall.current;
    tall.current = count === 0 ? 0 : height;
    if (count === 0) {
      const last = stood.current;
      stood.current = null;
      if (last !== null) {
        leave(last.was, sent > last.sent);
      }
      return;
    }
    if (from < count) {
      arrive(paragraph, from, count, queue);
    }
    glide(paragraph, grew);
    const was = stoodIn(paragraph);
    stood.current = was === null ? null : { was, sent };
  });
  return (
    <div aria-hidden="true" {...stylex.props(styles.room)}>
      <p ref={room} {...stylex.props(styles.words)}>
        {words.map((word, index) => (
          // A word is its place in the turn: one heard again differently stays where it is.
          <span key={index}>
            <span data-word="" {...stylex.props(styles.word)}>
              {word}
            </span>{" "}
          </span>
        ))}
      </p>
    </div>
  );
};
