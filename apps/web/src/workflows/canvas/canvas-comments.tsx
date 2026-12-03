import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Kbd, KbdGroup } from "@grasp-os/ui/components/kbd";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ArrowUpIcon,
  BuildingIcon,
  CheckIcon,
  CircleCheckIcon,
  Icon,
  InboxIcon,
  LinkIcon,
  MapPinIcon,
  MessageCircleIcon,
  TrashIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { scrollbarHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";

import { GmailLogo } from "../../connections/brand-logos.ts";
import { motion } from "../../frame/motion.stylex.ts";
import { AppMark, apps } from "./app-mark.tsx";
import type { App } from "./app-mark.tsx";

// Comments on the workflow canvas (concept/workflow-canvas only), as a
// design tool keeps them: a pin stands where someone pressed, in the
// drawing's own pixels, its pointed corner on the very spot, and opens to
// its thread beside it: the step it is on, the messages, a reply field
// that knows @mentions, resolve and delete. Threads live in the caller's
// state; a real canvas keeps them with the workflow's draft.

/** One message in a thread. `time` is an ISO date. */
export interface CommentMessage {
  id: string;
  author: string;
  time: string;
  text: string;
}

/** The step a thread is on: its name, and its app's mark or its kind's icon. */
export interface CommentStep {
  title: string;
  app?: App;
  icon?: IconData;
}

/** A thread pinned to the canvas at (x, y), in the canvas world's pixels. */
export interface CommentThread {
  id: string;
  x: number;
  y: number;
  resolved: boolean;
  messages: CommentMessage[];
  /** The step it was placed on; none for the canvas's open ground. */
  step?: CommentStep;
}

/** The people a message can mention (sample). */
const PEOPLE = ["Sanne de Wit", "Daan Visser", "Lotte Bakker"] as const;

const minuteMs = 60_000;
// Two messages by one person this close together read as one.
const GROUP_MS = 10 * minuteMs;

/** An ISO date `minutes` before now. */
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * minuteMs).toISOString();

/** How long ago `iso` was, in the page's language ("2 hours ago", "2 uur geleden", "now"). */
const agoOf = (iso: string, locale: string) => {
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const words = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const steps = [
    { unit: "day", size: 86_400 },
    { unit: "hour", size: 3600 },
    { unit: "minute", size: 60 },
  ] as const;
  const step = steps.find((each) => Math.abs(seconds) >= each.size);
  return step === undefined
    ? words.format(0, "second")
    : words.format(Math.round(seconds / step.size), step.unit);
};

/** The date and time of `iso` in full, for a time's tooltip. */
const fullOf = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));

/** Three sample threads in the page's language: a long one and a short one on steps, a resolved one on the canvas. Positioned for a 640px-wide canvas world with cards at x 160–480. */
export const useSampleThreads = (): CommentThread[] => {
  const { t } = useLingui();
  return [
    {
      id: "sample-1",
      x: 488,
      y: 92,
      resolved: false,
      step: {
        title: t`When an invoice arrives`,
        app: { name: "Gmail", logo: GmailLogo },
        icon: InboxIcon,
      },
      messages: [
        {
          id: "sample-1-1",
          author: "Sanne de Wit",
          time: minutesAgo(180),
          text: t`Should this wait for the signed quote before it emails the customer?`,
        },
        {
          id: "sample-1-2",
          author: "Daan Visser",
          time: minutesAgo(150),
          text: t`Yes, otherwise they get the welcome mail twice. @Lotte Bakker can you add the check?`,
        },
        {
          id: "sample-1-3",
          author: "Lotte Bakker",
          time: minutesAgo(120),
          text: t`On it. I'll put a condition right after the trigger.`,
        },
        {
          id: "sample-1-4",
          author: "Lotte Bakker",
          time: minutesAgo(118),
          text: t`Do we skip quotes under 500 euros? Those are agreed on the phone.`,
        },
        {
          id: "sample-1-5",
          author: "Sanne de Wit",
          time: minutesAgo(90),
          text: t`Yes, skip those. Finance books them by hand.`,
        },
        {
          id: "sample-1-6",
          author: "Daan Visser",
          time: minutesAgo(40),
          text: t`Then the trigger has to read the amount too. @Sanne de Wit is it on the invoice itself?`,
        },
        {
          id: "sample-1-7",
          author: "Sanne de Wit",
          time: minutesAgo(12),
          text: t`It is, at the bottom. I added two invoices to the test run.`,
        },
      ],
    },
    {
      id: "sample-2",
      x: 150,
      y: 300,
      resolved: false,
      step: {
        title: t`Look the supplier up in Exact`,
        app: apps.exact,
        icon: BuildingIcon,
      },
      messages: [
        {
          id: "sample-2-1",
          author: "Daan Visser",
          time: minutesAgo(26),
          text: t`Can we match on the VAT number instead of the name? Names differ too often.`,
        },
        {
          id: "sample-2-2",
          author: "Lotte Bakker",
          time: minutesAgo(8),
          text: t`Good idea. I'll switch it and keep the name as a fallback.`,
        },
      ],
    },
    {
      id: "sample-3",
      x: 476,
      y: 452,
      resolved: true,
      messages: [
        {
          id: "sample-3-1",
          author: "Lotte Bakker",
          time: minutesAgo(1500),
          text: t`Which channel should the report go to?`,
        },
        {
          id: "sample-3-2",
          author: "Sanne de Wit",
          time: minutesAgo(1440),
          text: t`Sales, please. Finance reads it there too.`,
        },
      ],
    },
  ];
};

// ---- Placing ------------------------------------------------------------------------------------

/** Where a press on `layer` stands in its parent's own pixels, at any zoom. */
const placeOf = (event: MouseEvent<HTMLDivElement>) => {
  const layer = event.currentTarget;
  const box = layer.getBoundingClientRect();
  const scale = layer.offsetWidth === 0 ? 1 : box.width / layer.offsetWidth;
  return {
    x: Math.round((event.clientX - box.left) / scale),
    y: Math.round((event.clientY - box.top) / scale),
  };
};

// ---- Styles -------------------------------------------------------------------------------------

const HOVER = media.hover;
const STILL = media.reducedMotion;
const SCROLLS = "@supports (animation-timeline: scroll())";

/** `ink` mixed into the card at `share`: a soft tint that holds in light and dark. */
const soft = (ink: string, share: string) =>
  `color-mix(in oklch, ${ink} ${share}, ${colors.card})`;
/** `ink` at `share` over whatever is behind it. */
const clear = (ink: string, share: string) =>
  `color-mix(in oklch, ${ink} ${share}, transparent)`;

// The pin floats on the drawing: a soft shadow and the faintest edge, no line of its own.
const PIN_EDGE = `0 0 0 ${size.hairline} ${clear(colors.foreground, "7%")}`;
const PIN_SHADOW = `${PIN_EDGE}, 0 1px 2px ${colors.shadowColorSoft}, 0 4px 12px ${colors.shadowColorSoft}`;
const PIN_SHADOW_UP = `${PIN_EDGE}, 0 2px 4px ${colors.shadowColorSoft}, 0 8px 20px ${colors.shadowColorSoft}`;
// The open thread's pin: a soft ring in the brand's green, standing a hair off it.
const PIN_RING = `0 0 0 2px ${colors.card}, 0 0 0 4px ${clear(colors.success, "30%")}`;
// A resolved pin is a face smaller: its padding keeps the open pin's share of it.
const PIN_INSET_SMALL = "3px";
// A face in a stack stands clear of the one under it by a ring of the pin's ground.
const FACE_GAP = `0 0 0 2px ${colors.card}`;

// The thread's top bar and a resolved one's foot: one row of a small button's height and its
// inset above and below, so a button at its end sits that inset from the panel's edges, and the
// words start where the body's rows do.
const BAR_END = space["2"];
const BAR = `calc(${size.controlSm} + 2 * ${BAR_END})`;

// The reply field: a soft well at rest, the card's ground and a firmer edge while typing. Its
// corners are half its one-line height, so the round send button inside is concentric with it.
const WELL_RADIUS = `calc(${size.controlDefault} / 2)`;
const LINE = font.textSmLine;
const FIELD_MAX = `calc(5 * ${LINE} + 2 * ${space[1]})`;

// The thread's room: a little wider than Damsko's popover, as a design tool's thread is, and as
// tall as the window lets it be. Damsko has no token for a comment thread's width.
const THREAD_WIDTH = `min(22.5rem, 100vw - 2 * ${space.popupGutter})`;
const THREAD_HEIGHT = "min(36rem, var(--available-height, 36rem))";
const MESSAGES_HEIGHT = "20rem";

// The messages' top and bottom fade while there is more past them, as Damsko's popover body's do.
const FADE = space["6"];
const fadeBelow = `linear-gradient(to bottom, black calc(100% - ${FADE}), transparent)`;
const fadeBoth = `linear-gradient(to bottom, transparent, black ${FADE}, black calc(100% - ${FADE}), transparent)`;
const fadeAbove = `linear-gradient(to bottom, transparent, black ${FADE})`;
const ends = stylex.keyframes({
  "0%": { maskImage: fadeBelow },
  "1%, 99%": { maskImage: fadeBoth },
  "100%": { maskImage: fadeAbove },
});

const arrive = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

const at = stylex.create({
  place: (x: number, y: number) => ({ left: x, top: y }),
});

// A person's tint: their avatar's fill and initials, mixed from Damsko's status inks so they hold
// in light and dark. Set on the face round the Avatar, through the variables its fill reads.
const tints = stylex.create({
  sea: {
    "--damsko-muted": soft(colors.info, "18%"),
    "--damsko-muted-foreground": colors.info,
  },
  leaf: {
    "--damsko-muted": soft(colors.success, "18%"),
    "--damsko-muted-foreground": colors.success,
  },
  violet: {
    "--damsko-muted": soft(colors.lavender, "18%"),
    "--damsko-muted-foreground": colors.lavender,
  },
  amber: {
    "--damsko-muted": soft(colors.warning, "20%"),
    "--damsko-muted-foreground": colors.warning,
  },
});
const TINTS = ["sea", "violet", "leaf", "amber"] as const;

/** A person's tint, the same every time for the same name. */
const tintOf = (name: string) => {
  let sum = 0;
  for (const letter of name) {
    sum += letter.codePointAt(0) ?? 0;
  }
  return tints[TINTS[sum % TINTS.length] ?? "sea"];
};

const styles = stylex.create({
  // The layer over the drawing: it lets presses through to the canvas, all but its pins.
  layer: {
    position: "absolute",
    inset: 0,
    zIndex: 3,
    pointerEvents: "none",
  },
  // While placing, the drawing's empty space takes a press as the place for a new thread.
  catcher: {
    position: "absolute",
    inset: 0,
    pointerEvents: "auto",
    cursor: "crosshair",
  },
  // A point with no size at (x, y): the pin stands on it by its pointed corner, and the thread
  // opens from it. The thread grows out of the pin: from a little smaller, on an ease-out, at
  // once under reduced motion.
  spot: {
    position: "absolute",
    width: 0,
    height: 0,
    pointerEvents: "auto",
    zIndex: 1,
    [motionVars.popup]: { default: motion.snap, [STILL]: "0s" },
    "--damsko-popup-from-scale": "0.97",
    "--damsko-ease": motion.easeOut,
  },
  spotOpen: { zIndex: 2 },
  // A thread held open for a picture (the playground) is drawn in place beside its pin, as the
  // popover places it, rather than in the top layer: there it would float over the page as the
  // page scrolls. Its look is the popover's own.
  pictureRow: {
    position: "absolute",
    top: `calc(-1 * (${size.avatarXs} + 2 * ${space[1]}))`,
    left: 0,
    display: "flex",
    alignItems: "flex-start",
    gap: space.popoverGap,
  },
  pinInRow: { position: "relative", flexShrink: 0 },
  // Within the picture's ground (36rem), below where the pin stands.
  pictureHeight: { maxHeight: "31rem" },
  picture: {
    boxSizing: "border-box",
    display: "grid",
    alignContent: "start",
    rowGap: space[4],
    padding: space.popoverPadding,
    overflowX: "hidden",
    overflowY: "auto",
    overscrollBehavior: "contain",
    color: colors.bodyForeground,
    backgroundColor: colors.popover,
    boxShadow: shadow.popupShadow,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    overflowWrap: "anywhere",
  },
  // The pin: a round bubble of faces, its bottom-start corner pointed on the spot.
  pin: {
    position: "absolute",
    bottom: 0,
    left: 0,
    boxSizing: "border-box",
    display: "inline-flex",
    alignItems: "center",
    height: `calc(${size.avatarXs} + 2 * ${space[1]})`,
    minWidth: `calc(${size.avatarXs} + 2 * ${space[1]})`,
    margin: 0,
    padding: space[1],
    borderWidth: 0,
    borderRadius: radius.full,
    borderEndStartRadius: 0,
    cornerShape: "round",
    backgroundColor: colors.card,
    color: colors.foreground,
    boxShadow: {
      default: PIN_SHADOW,
      ":hover": { default: null, [HOVER]: PIN_SHADOW_UP },
    },
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    cursor: "pointer",
    WebkitTapHighlightColor: "transparent",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
    // Under a pointer it lifts a little; with reduced motion it stays put.
    transform: {
      default: "none",
      ":hover": {
        default: null,
        [HOVER]: "translateY(-1px)",
        [STILL]: null,
      },
    },
    transitionProperty: "transform, opacity, box-shadow",
    transitionDuration: { default: duration.hover, [STILL]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  pinOpen: {
    boxShadow: {
      default: `${PIN_RING}, ${PIN_SHADOW_UP}`,
      ":hover": { default: null, [HOVER]: `${PIN_RING}, ${PIN_SHADOW_UP}` },
    },
  },
  // A resolved thread steps back: smaller, and quiet until a pointer or the keys find it.
  pinResolved: {
    height: `calc(${size.avatar2xs} + 2 * ${PIN_INSET_SMALL})`,
    minWidth: `calc(${size.avatar2xs} + 2 * ${PIN_INSET_SMALL})`,
    padding: PIN_INSET_SMALL,
    opacity: {
      default: 0.7,
      ":hover": 1,
      ":focus-visible": 1,
    },
  },
  pinResolvedOpen: { opacity: 1 },
  // The faces, the later one tucked a quarter under the first.
  faces: { display: "inline-flex", alignItems: "center" },
  face: {
    display: "inline-flex",
    flexShrink: 0,
    borderRadius: radius.circle,
  },
  faceTucked: {
    marginInlineStart: `calc(${size.avatarXs} / -4)`,
    boxShadow: FACE_GAP,
  },
  // A soft square: Damsko's avatar rounds by its circle radius, set here for this face alone.
  faceSquare: { "--damsko-radius-circle": radius.sm },
  count: {
    paddingInlineStart: space[1],
    paddingInlineEnd: space[2],
    color: colors.mutedForeground,
  },
  // A resolved pin's check, in a face's circle.
  check: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: size.avatar2xs,
    height: size.avatar2xs,
    borderRadius: radius.circle,
    backgroundColor: colors.foreground,
    color: colors.card,
    [iconVars.size]: `calc(${size.avatar2xs} * 0.625)`,
  },
  // The thread: what it is on, the messages, the reply field.
  header: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    boxSizing: "border-box",
    height: BAR,
    marginBlockStart: `calc(-1 * ${space.popoverPadding})`,
    marginInline: `calc(-1 * ${space.popoverPadding})`,
    paddingInlineStart: space.popoverPadding,
    paddingInlineEnd: BAR_END,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  context: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    flexGrow: 1,
    minWidth: 0,
  },
  contextIcon: { display: "inline-flex", color: colors.mutedForeground },
  actions: { display: "flex", alignItems: "center", flexShrink: 0 },
  // The messages scroll in their own room, newest at the bottom, so the reply field always shows.
  scroller: {
    maxHeight: MESSAGES_HEIGHT,
    overflowY: "auto",
    overscrollBehavior: "contain",
    marginInline: `calc(-1 * ${space.popoverPadding})`,
    paddingInline: space.popoverPadding,
    outline: "none",
    animationName: { default: null, [SCROLLS]: ends },
    animationDuration: { default: null, [SCROLLS]: "auto" },
    animationTimingFunction: { default: null, [SCROLLS]: "linear" },
    animationFillMode: { default: null, [SCROLLS]: "both" },
    animationTimeline: { default: null, [SCROLLS]: "scroll(self)" },
  },
  messages: {
    display: "grid",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  message: {
    display: "grid",
    gridTemplateColumns: `${size.avatarXs} minmax(0, 1fr)`,
    columnGap: space[3],
    alignItems: "start",
    paddingBlockStart: { default: space[4], ":first-child": 0 },
  },
  // A message right after the same person's: under the one before, no face or name again.
  messageFollow: {
    paddingBlockStart: { default: space[1], ":first-child": 0 },
  },
  messageBody: {
    gridColumn: 2,
    display: "grid",
    rowGap: "2px",
    minWidth: 0,
  },
  byline: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    minHeight: size.avatarXs,
  },
  words: {
    whiteSpace: "pre-wrap",
    color: colors.bodyForeground,
    textWrap: "pretty",
  },
  // A person named in a message: a chip in the accent's soft tint, inline with the words.
  mention: {
    paddingInline: "3px",
    marginInline: "-1px",
    borderRadius: radius.sm,
    backgroundColor: clear(colors.info, "12%"),
    color: colors.info,
    fontWeight: font.weightMedium,
    boxDecorationBreak: "clone",
    WebkitBoxDecorationBreak: "clone",
  },
  // A resolved thread, folded: its first message, then what became of it.
  resolvedRow: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    boxSizing: "border-box",
    height: BAR,
    marginInline: `calc(-1 * ${space.popoverPadding})`,
    marginBlockEnd: `calc(-1 * ${space.popoverPadding})`,
    paddingInlineStart: space.popoverPadding,
    paddingInlineEnd: BAR_END,
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  // Done: a solid disc in the page's ink, its check knocked out.
  done: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: size.iconSm,
    height: size.iconSm,
    borderRadius: radius.circle,
    backgroundColor: colors.foreground,
    color: colors.card,
    [iconVars.size]: `calc(${size.iconSm} * 0.625)`,
  },
  grow: { flexGrow: 1, minWidth: 0 },
  // The reply field, with the writer's face beside it and its hints under it.
  composer: {
    display: "grid",
    gridTemplateColumns: `${size.avatarXs} minmax(0, 1fr)`,
    columnGap: space[3],
    rowGap: space[2],
    alignItems: "end",
  },
  composerFace: {
    display: "inline-flex",
    // Level with a one-line field's middle.
    marginBlockEnd: `calc((${size.controlDefault} - ${size.avatarXs}) / 2)`,
  },
  well: {
    gridColumn: 2,
    boxSizing: "border-box",
    display: "flex",
    alignItems: "flex-end",
    gap: space[1],
    minWidth: 0,
    minHeight: size.controlDefault,
    padding: space[1],
    paddingInlineStart: space[3],
    borderRadius: WELL_RADIUS,
    cornerShape: "round",
    backgroundColor: {
      default: colors.muted,
      ":focus-within": colors.card,
    },
    boxShadow: {
      default: `inset 0 0 0 ${size.hairline} ${colors.border}`,
      ":focus-within": `inset 0 0 0 ${size.hairline} ${colors.borderStrongColor}, 0 0 0 3px ${clear(colors.ring, "10%")}`,
    },
    cursor: "text",
    transitionProperty: "background-color, box-shadow",
    transitionDuration: { default: duration.hover, [STILL]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  field: {
    flexGrow: 1,
    minWidth: 0,
    boxSizing: "border-box",
    margin: 0,
    paddingBlock: space[1],
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    outline: "none",
    resize: "none",
    fieldSizing: "content",
    minHeight: `calc(${LINE} + 2 * ${space[1]})`,
    maxHeight: FIELD_MAX,
    overflowY: "auto",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: LINE,
    color: colors.foreground,
    caretColor: colors.foreground,
    "::placeholder": { color: colors.mutedForeground, opacity: 1 },
  },
  // The hints show only while the field is being written in, fading in.
  hints: {
    gridColumn: 2,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
    minWidth: 0,
    paddingInline: space[3],
    animationName: { default: arrive, [STILL]: "none" },
    animationDuration: duration.hover,
    animationTimingFunction: motion.easeOut,
  },
  send: { display: "inline-flex", alignItems: "center", gap: space[1] },
  // The people an @ can name, above the reply field.
  list: {
    gridColumn: 2,
    display: "grid",
    margin: 0,
    padding: space[1],
    listStyle: "none",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.popover,
    boxShadow: `0 0 0 ${size.hairline} ${colors.border}, 0 4px 12px ${colors.shadowColorSoft}`,
  },
  option: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    paddingBlock: space[1],
    paddingInline: space[2],
    borderRadius: radius.md,
    cornerShape: radius.shape,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: { default: duration.hover, [STILL]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  optionActive: { backgroundColor: colors.accent },
  // The list's toggle for resolved threads.
  panel: { display: "grid", rowGap: space[3] },
  // The board of a thread's states, for the playground.
  board: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.lg]: "repeat(2, minmax(0, 1fr))",
    },
    gap: space[6],
  },
  state: { display: "grid", rowGap: space[2], minWidth: 0 },
  // A held-open thread is placed and clipped within its ground: paint containment makes the
  // ground the box its panel is placed in, so a long thread scrolls inside rather than floating
  // over the page as the page scrolls.
  ground: {
    position: "relative",
    overflow: "hidden",
    contain: "paint",
    height: "36rem",
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    backgroundImage: `radial-gradient(${clear(colors.foreground, "12%")} 1px, transparent 1px)`,
    backgroundSize: "16px 16px",
  },
});

const room = stylex.create({
  thread: { width: THREAD_WIDTH, maxHeight: THREAD_HEIGHT },
});

// ---- Faces --------------------------------------------------------------------------------------

/** The stock portraits of the sample people; anyone else shows their initials. */
const PHOTOS: Record<string, string> = {
  "Sanne de Wit": "/inbox-people/sanne.jpg",
  "Daan Visser": "/inbox-people/daan.jpg",
  "Lotte Bakker": "/inbox-people/sophie.jpg",
};

/** A person's avatar in their tint, with their portrait when there is one; `square` rounds it to a soft square. Decorative: their name is written beside it, or on its control. */
const Face = ({
  name,
  avatar = "xs",
  tucked = false,
  square = false,
}: {
  name: string;
  avatar?: "2xs" | "xs";
  tucked?: boolean;
  square?: boolean;
}) => (
  <span
    {...stylex.props(
      styles.face,
      tucked && styles.faceTucked,
      square && styles.faceSquare,
      tintOf(name)
    )}
  >
    <Avatar decorative name={name} size={avatar}>
      <AvatarImage src={PHOTOS[name]} />
      <AvatarFallback />
    </Avatar>
  </span>
);

// ---- A message ------------------------------------------------------------------------------------

/** A message's words, with the people it mentions as chips. */
const Words = ({ text }: { text: string }) => {
  const pattern = new RegExp(`(@(?:${PEOPLE.join("|")}))`, "u");
  const parts = text.split(pattern);
  return (
    <Text size="sm">
      <span {...stylex.props(styles.words)}>
        {parts.map((part, index) =>
          pattern.test(part) ? (
            // A split string's parts never move: their place is their key.
            <span key={index} {...stylex.props(styles.mention)}>
              {part}
            </span>
          ) : (
            part
          )
        )}
      </span>
    </Text>
  );
};

/** When it was written: how long ago, the full date and time under a pointer. */
const When = ({ iso }: { iso: string }) => {
  const { i18n } = useLingui();
  return (
    <Text as="span" color="muted" size="xs">
      <time dateTime={iso} title={fullOf(iso, i18n.locale)}>
        {agoOf(iso, i18n.locale)}
      </time>
    </Text>
  );
};

const Message = ({
  message,
  follows,
}: {
  message: CommentMessage;
  follows: boolean;
}) => (
  <li {...stylex.props(styles.message, follows && styles.messageFollow)}>
    {follows ? null : <Face name={message.author} />}
    <div {...stylex.props(styles.messageBody)}>
      {follows ? null : (
        <span {...stylex.props(styles.byline)}>
          <Text as="span" size="sm" truncate weight="medium">
            {message.author}
          </Text>
          <When iso={message.time} />
        </span>
      )}
      <Words text={message.text} />
    </div>
  </li>
);

/** Whether `message` comes right after the same person's, close enough to read as one. */
const followsOn = (message: CommentMessage, before?: CommentMessage) =>
  before !== undefined &&
  before.author === message.author &&
  new Date(message.time).getTime() - new Date(before.time).getTime() < GROUP_MS;

/** The messages, in their own scrolling room, opened at the newest and kept there as they come. */
const Messages = ({ messages }: { messages: CommentMessage[] }) => {
  const { t } = useLingui();
  const scroller = useRef<HTMLDivElement | null>(null);
  const count = messages.length;
  useEffect(() => {
    const element = scroller.current;
    if (element !== null && count > 0) {
      element.scrollTop = element.scrollHeight;
    }
  }, [count]);
  return (
    <section
      aria-label={t`Messages`}
      ref={scroller}
      // A room that scrolls is a stop of its own, so the keys can scroll it.
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above
      tabIndex={0}
      {...stylex.props(styles.scroller, scrollbarHidden)}
    >
      <ol {...stylex.props(styles.messages)}>
        {messages.map((message, index) => (
          <Message
            follows={followsOn(message, messages[index - 1])}
            key={message.id}
            message={message}
          />
        ))}
      </ol>
    </section>
  );
};

// ---- The reply field ----------------------------------------------------------------------------

/** The @ being typed before the caret, if any: where it starts and what follows it. */
const mentionAt = (text: string, caret: number) => {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("@");
  if (start === -1 || (start > 0 && !/\s/u.test(before[start - 1] ?? ""))) {
    return null;
  }
  const query = before.slice(start + 1);
  if (query.includes("\n") || query.length > 24) {
    return null;
  }
  const lower = query.toLowerCase();
  const people = PEOPLE.filter(
    (name) =>
      name.toLowerCase().startsWith(lower) ||
      name
        .toLowerCase()
        .split(" ")
        .some((word) => word.startsWith(lower))
  );
  return people.length === 0 ? null : { start, people };
};

/** Whether this is a Mac, whose send keys are ⌘ and Return; elsewhere Ctrl and Enter. */
const onMac = () =>
  typeof navigator !== "undefined" &&
  /Mac|iP(?:hone|ad)/u.test(navigator.userAgent);

// The reply field is drawn here, not with Damsko's InputGroup: a thread's field is one line that
// grows, in a soft well with a quiet focus edge, where InputGroup starts at three lines and rings
// focus at full strength. Proposed to Damsko as a compact comment field.
const Composer = ({
  fresh,
  me,
  onSend,
  field,
}: {
  fresh: boolean;
  me: string;
  onSend: (text: string) => void;
  field: (element: HTMLTextAreaElement | null) => void;
}) => {
  const { t } = useLingui();
  const listId = useId();
  const own = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const [mention, setMention] = useState<{
    start: number;
    people: readonly string[];
  } | null>(null);
  const [active, setActive] = useState(0);
  const mac = onMac();

  const attach = (element: HTMLTextAreaElement | null) => {
    own.current = element;
    field(element);
  };

  const read = (text: string, caret: number) => {
    setDraft(text);
    setMention(mentionAt(text, caret));
    setActive(0);
  };

  const pick = (name: string) => {
    if (mention === null) {
      return;
    }
    const caret = own.current?.selectionStart ?? draft.length;
    const inserted = `@${name} `;
    const next = draft.slice(0, mention.start) + inserted + draft.slice(caret);
    const after = mention.start + inserted.length;
    setDraft(next);
    setMention(null);
    // The caret goes after the name once the field holds it.
    requestAnimationFrame(() => {
      own.current?.focus();
      own.current?.setSelectionRange(after, after);
    });
  };

  const written = draft.trim();
  const send = () => {
    if (written === "") {
      return;
    }
    onSend(written);
    setDraft("");
    setMention(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (mention !== null) {
      const count = mention.people.length;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActive(
          (active + (event.key === "ArrowDown" ? 1 : count - 1)) % count
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(mention.people[active] ?? mention.people[0] ?? "");
        return;
      }
      if (event.key === "Escape") {
        // Closes the list, not the thread.
        event.preventDefault();
        event.stopPropagation();
        setMention(null);
        return;
      }
    }
    // ⌘ Return (Ctrl Enter elsewhere) sends; Return alone starts a new line.
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      send();
    }
  };

  const optionId = (index: number) => `${listId}-${String(index)}`;
  const people = mention?.people ?? [];
  const keys = (
    <KbdGroup>
      <Kbd aria-label={mac ? t`Command` : undefined}>{mac ? "⌘" : "Ctrl"}</Kbd>
      <Kbd aria-label={t`Enter`}>↩</Kbd>
    </KbdGroup>
  );

  return (
    <div {...stylex.props(styles.composer)}>
      {mention === null ? null : (
        // A listbox the reply field drives (aria-activedescendant), so focus stays in the field as
        // a combobox's does; a <select> or <datalist> cannot stand beside a textarea or draw faces.
        <div
          aria-label={t`People`}
          id={listId}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- see above
          role="listbox"
          {...stylex.props(styles.list)}
        >
          {people.map((name, index) => (
            <div
              aria-selected={index === active}
              id={optionId(index)}
              key={name}
              onPointerDown={(event) => {
                // The field keeps focus; the name goes in.
                event.preventDefault();
                pick(name);
              }}
              onPointerEnter={() => {
                setActive(index);
              }}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an option of the listbox above
              role="option"
              {...stylex.props(
                styles.option,
                index === active && styles.optionActive
              )}
            >
              <Face avatar="2xs" name={name} />
              {name}
            </div>
          ))}
        </div>
      )}
      <span {...stylex.props(styles.composerFace)}>
        <Face name={me} />
      </span>
      {/* A press anywhere in the well writes in its field; the field itself is the keyboard's way in. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- see above */}
      <div
        onBlur={() => {
          setFocused(false);
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            own.current?.focus();
          }
        }}
        onFocus={() => {
          setFocused(true);
        }}
        {...stylex.props(styles.well)}
      >
        <textarea
          aria-activedescendant={
            mention === null ? undefined : optionId(active)
          }
          aria-autocomplete="list"
          aria-controls={mention === null ? undefined : listId}
          aria-label={fresh ? t`Comment` : t`Reply`}
          onChange={(event) => {
            read(event.target.value, event.target.selectionStart);
          }}
          onKeyDown={onKeyDown}
          placeholder={fresh ? t`Add a comment` : t`Reply`}
          ref={attach}
          rows={1}
          value={draft}
          {...stylex.props(styles.field, scrollbarHidden)}
        />
        <Button
          aria-label={t`Send`}
          disabled={written === ""}
          onClick={send}
          size="icon-xs"
          variant={written === "" ? "ghost" : "default"}
        >
          <Icon icon={ArrowUpIcon} />
        </Button>
      </div>
      {focused ? (
        <div {...stylex.props(styles.hints)}>
          <Text color="muted" size="xs" truncate>
            {t`@ to mention someone`}
          </Text>
          <Text as="span" color="muted" size="xs">
            <span {...stylex.props(styles.send)}>
              <Trans>{keys} to send</Trans>
            </span>
          </Text>
        </div>
      ) : null}
    </div>
  );
};

// ---- A pin and its thread -----------------------------------------------------------------------

/** What the thread is on: its step's mark and name, or the canvas. */
const Context = ({ step }: { step?: CommentStep }) => {
  const { t } = useLingui();
  let mark = <Icon icon={MapPinIcon} />;
  if (step?.app !== undefined) {
    mark = <AppMark app={step.app} size="sm" />;
  } else if (step?.icon !== undefined) {
    mark = <Icon icon={step.icon} />;
  }
  return (
    <div {...stylex.props(styles.context)}>
      <span {...stylex.props(styles.contextIcon)}>{mark}</span>
      {step === undefined ? (
        <Text color="muted" size="sm" truncate weight="medium">
          {t`On the canvas`}
        </Text>
      ) : (
        <Text size="sm" truncate weight="medium">
          {step.title}
        </Text>
      )}
    </div>
  );
};

/** A resolved thread, folded: its first message, how many replies, and the way back. */
const Folded = ({
  thread,
  onReopen,
}: {
  thread: CommentThread;
  onReopen: () => void;
}) => {
  const { t } = useLingui();
  const [first] = thread.messages;
  if (first === undefined) {
    return null;
  }
  const replies = thread.messages.length - 1;
  return (
    <>
      <ol {...stylex.props(styles.messages)}>
        <Message follows={false} message={first} />
      </ol>
      <div {...stylex.props(styles.resolvedRow)}>
        <span {...stylex.props(styles.done)}>
          <Icon icon={CheckIcon} />
        </span>
        <Text color="muted" size="xs" style={styles.grow} truncate>
          {replies === 0
            ? t`Resolved`
            : t`${plural(replies, {
                one: `Resolved, # reply`,
                other: `Resolved, # replies`,
              })}`}
        </Text>
        <Button onClick={onReopen} size="sm" variant="ghost">
          <Icon icon={UndoIcon} />
          {t`Reopen`}
        </Button>
      </div>
    </>
  );
};

/** A posted thread: what it is on and its actions, then its messages, or folded when resolved. */
const Posted = ({
  thread,
  onChange,
  onRemove,
}: {
  thread: CommentThread;
  onChange: (next: CommentThread) => void;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  return (
    <>
      <div {...stylex.props(styles.header)}>
        <Context step={thread.step} />
        <div {...stylex.props(styles.actions)}>
          {thread.resolved ? null : (
            <Button
              aria-label={t`Resolve`}
              onClick={() => {
                onChange({ ...thread, resolved: true });
              }}
              size="icon-sm"
              tooltip={t`Resolve`}
              variant="ghost"
            >
              <Icon icon={CircleCheckIcon} />
            </Button>
          )}
          <DropdownMenuMore
            aria-label={t`More actions`}
            items={[
              {
                label: t`Copy link`,
                icon: LinkIcon,
                onSelect: () => {
                  const link = new URL(window.location.href);
                  link.hash = `comment-${thread.id}`;
                  void navigator.clipboard.writeText(link.toString());
                },
              },
              {
                label: t`Delete thread`,
                icon: TrashIcon,
                variant: "destructive",
                onSelect: onRemove,
              },
            ]}
          />
        </div>
      </div>
      {thread.resolved ? (
        <Folded
          onReopen={() => {
            onChange({ ...thread, resolved: false });
          }}
          thread={thread}
        />
      ) : (
        <Messages messages={thread.messages} />
      )}
    </>
  );
};

/** What a pin shows: up to two faces (who started it, and who wrote last) and the count, or a resolved one's check. */
const PinMark = ({ thread, me }: { thread: CommentThread; me: string }) => {
  if (thread.resolved) {
    return (
      <span {...stylex.props(styles.check)}>
        <Icon icon={CheckIcon} />
      </span>
    );
  }
  const author = thread.messages[0]?.author ?? me;
  const last = thread.messages.at(-1)?.author;
  const faces =
    last !== undefined && last !== author ? [author, last] : [author];
  const count = thread.messages.length;
  return (
    <>
      <span {...stylex.props(styles.faces)}>
        {faces.map((name, index) => (
          <Face key={name} name={name} tucked={index > 0} />
        ))}
      </span>
      {count > 1 ? (
        <span aria-hidden="true" {...stylex.props(styles.count)}>
          {count}
        </span>
      ) : null}
    </>
  );
};

const Pin = ({
  thread,
  open,
  me,
  still = false,
  onOpen,
  onChange,
  onRemove,
}: {
  thread: CommentThread;
  open: boolean;
  me: string;
  /** Opened for a picture: focus stays where it is. */
  still?: boolean;
  onOpen: (open: boolean) => void;
  onChange: (next: CommentThread) => void;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  const field = useRef<HTMLTextAreaElement | null>(null);
  const [first] = thread.messages;
  const fresh = first === undefined;
  const author = first?.author ?? me;
  const replies = Math.max(0, thread.messages.length - 1);

  let label = t`New comment`;
  if (!fresh) {
    label = thread.resolved
      ? t`${plural(replies, {
          one: `Resolved comment by ${author}, # reply`,
          other: `Resolved comment by ${author}, # replies`,
        })}`
      : t`${plural(replies, {
          one: `Comment by ${author}, # reply`,
          other: `Comment by ${author}, # replies`,
        })}`;
  }

  const button = (
    <button
      aria-label={label}
      data-comment-pin={thread.id}
      type="button"
      {...stylex.props(
        styles.pin,
        open && styles.pinOpen,
        thread.resolved && styles.pinResolved,
        thread.resolved && open && styles.pinResolvedOpen,
        still && styles.pinInRow
      )}
    >
      <PinMark me={me} thread={thread} />
    </button>
  );
  const inside = (
    <>
      {fresh ? null : (
        <Posted onChange={onChange} onRemove={onRemove} thread={thread} />
      )}
      {thread.resolved ? null : (
        <Composer
          field={(element) => {
            field.current = element;
          }}
          fresh={fresh}
          me={me}
          onSend={(words) => {
            onChange({
              ...thread,
              messages: [
                ...thread.messages,
                {
                  id: crypto.randomUUID(),
                  author: me,
                  time: new Date().toISOString(),
                  text: words,
                },
              ],
            });
          }}
        />
      )}
    </>
  );

  return (
    <div
      {...stylex.props(
        styles.spot,
        open && styles.spotOpen,
        at.place(thread.x, thread.y)
      )}
    >
      {still ? (
        <div {...stylex.props(styles.pictureRow)}>
          {button}
          <div
            data-comment-thread={thread.id}
            {...stylex.props(styles.picture, room.thread, styles.pictureHeight)}
          >
            {inside}
          </div>
        </div>
      ) : (
        <Popover
          onOpenChange={(next) => {
            onOpen(next);
            // A new thread closed with nothing written leaves nothing behind.
            if (!next && fresh) {
              onRemove();
            }
          }}
          open={open}
        >
          <PopoverTrigger asChild>{button}</PopoverTrigger>
          <PopoverContent
            align="start"
            aria-label={fresh ? t`New comment` : undefined}
            data-comment-thread={thread.id}
            initialFocus={still ? "none" : () => field.current}
            side="right"
            style={room.thread}
          >
            {inside}
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
};

/** A layer that fills its positioned parent (position absolute, inset 0). Draws each thread as a pin at (x, y) in the parent's px coordinates. While `placing`, a press on the layer's empty area adds a new thread there (with an empty message list) and opens its composer, then calls onPlaced(). When not placing, the layer itself must not catch pointer events (pins still do). */
export const CommentLayer = ({
  threads,
  onThreadsChange,
  placing,
  onPlaced,
  me,
  openId,
  onOpenChange,
}: {
  threads: CommentThread[];
  onThreadsChange: (next: CommentThread[]) => void;
  placing: boolean;
  onPlaced: () => void;
  me: string;
  openId?: string | null;
  onOpenChange?: (id: string | null) => void;
}) => {
  const [ownOpen, setOwnOpen] = useState<string | null>(null);
  const shown = openId === undefined ? ownOpen : openId;
  const show = (id: string | null) => {
    setOwnOpen(id);
    onOpenChange?.(id);
  };

  return (
    <div {...stylex.props(styles.layer)}>
      {placing ? (
        // A pointer's place on the drawing; the pins and their threads are the keyboard's way.
        <div
          aria-hidden="true"
          onClick={(event) => {
            const place = placeOf(event);
            const id = crypto.randomUUID();
            onThreadsChange([
              ...threads,
              { id, ...place, resolved: false, messages: [] },
            ]);
            show(id);
            onPlaced();
          }}
          {...stylex.props(styles.catcher)}
        />
      ) : null}
      {threads.map((thread) => (
        <Pin
          key={thread.id}
          me={me}
          onChange={(next) => {
            onThreadsChange(
              threads.map((each) => (each.id === next.id ? next : each))
            );
          }}
          onOpen={(next) => {
            if (next) {
              show(thread.id);
            } else if (shown === thread.id) {
              show(null);
            }
          }}
          onRemove={() => {
            onThreadsChange(threads.filter((each) => each.id !== thread.id));
            if (shown === thread.id) {
              show(null);
            }
          }}
          open={shown === thread.id}
          thread={thread}
        />
      ))}
    </div>
  );
};

// ---- A thread's states, for the playground -------------------------------------------------------

/** One state: its name, and a pin with its thread held open on a ground of its own. */
const State = ({ name, start }: { name: string; start: CommentThread }) => {
  const [held, setHeld] = useState(start);
  return (
    <div {...stylex.props(styles.state)}>
      <Text color="muted" size="sm">
        {name}
      </Text>
      <div {...stylex.props(styles.ground)}>
        <Pin
          me="Sanne de Wit"
          onChange={setHeld}
          onOpen={() => {
            // Held open for the picture.
          }}
          onRemove={() => {
            setHeld(start);
          }}
          open
          still
          thread={held}
        />
      </div>
    </div>
  );
};

/** A thread's states side by side, each held open: a short thread, many replies, a new comment and a resolved one. */
export const CommentStates = () => {
  const { t } = useLingui();
  const [long, short, done] = useSampleThreads();
  if (long === undefined || short === undefined || done === undefined) {
    return null;
  }
  const spot = { x: 24, y: 64 };
  return (
    <div {...stylex.props(styles.board)}>
      <State name={t`A thread`} start={{ ...short, ...spot }} />
      <State name={t`Many replies`} start={{ ...long, ...spot }} />
      <State
        name={t`New comment`}
        start={{ id: "fresh", ...spot, resolved: false, messages: [] }}
      />
      <State name={t`Resolved`} start={{ ...done, ...spot }} />
    </div>
  );
};

// ---- The list -----------------------------------------------------------------------------------

// The list's rows sit their own padding in from the panel's edge, the canvas stage's list panel's
// padding (space 2), with corners concentric with the panel's. A row has the same padding on all
// sides, and its face stands level with its first line.
const ROW_INSET = space["2"];
const ROW_RADIUS = `calc(${radius.xl} - ${ROW_INSET})`;

const list = stylex.create({
  // One bar: the name and count, and the filter. It stays as the list scrolls under it.
  bar: {
    position: "sticky",
    insetBlockStart: `calc(-1 * ${ROW_INSET})`,
    zIndex: 1,
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    gap: space[3],
    height: BAR,
    marginBlockStart: `calc(-1 * ${ROW_INSET})`,
    marginInline: `calc(-1 * ${ROW_INSET})`,
    paddingInlineStart: space[4],
    paddingInlineEnd: BAR_END,
    backgroundColor: colors.card,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  title: {
    display: "flex",
    alignItems: "baseline",
    gap: space[2],
    flexGrow: 1,
    minWidth: 0,
  },
  rows: {
    display: "grid",
    rowGap: "2px",
    margin: 0,
    paddingBlockStart: ROW_INSET,
    paddingInline: 0,
    listStyle: "none",
  },
  // Variant a: flat rows, a hairline between them; only the open one has a ground.
  divided: {
    borderBlockEndWidth: { default: size.hairline, ":last-child": 0 },
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  rowsFlat: { rowGap: 0 },
  rowFlat: {
    borderRadius: 0,
    backgroundColor: { default: "transparent", ":active": colors.accentActive },
  },
  // Variant b: each thread a card of its own, the cards apart: the step in a band on top, who
  // and the words, and the replies at the foot.
  cards: { rowGap: space[3] },
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    padding: 0,
    overflow: "hidden",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: {
      default: colors.card,
      ":hover": { default: null, [HOVER]: colors.accent },
      ":active": colors.accentActive,
    },
  },
  cardHead: {
    paddingInline: space[4],
    paddingBlock: space[2],
    height: "auto",
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  cardBody: {
    display: "grid",
    gridTemplateColumns: `${size.avatarXs} minmax(0, 1fr)`,
    columnGap: space[3],
    alignItems: "start",
    padding: space[4],
    paddingBlockEnd: space[3],
  },
  cardFoot: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    paddingInlineStart: `calc(${space[4]} + ${size.avatarXs} + ${space[3]})`,
    paddingInlineEnd: space[4],
    paddingBlockEnd: space[4],
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  // Variant c: a timeline per step, the step's name over a rail its threads hang on.
  group: {
    display: "grid",
    rowGap: "2px",
    margin: 0,
    marginInlineStart: `calc(${space[3]} + ${size.iconSm} / 2)`,
    paddingBlock: space[1],
    paddingInlineStart: space[2],
    borderInlineStartWidth: "2px",
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
    listStyle: "none",
  },
  groupName: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    paddingInline: space[3],
    paddingBlockStart: space[3],
    paddingBlockEnd: space[1],
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: LINE,
    fontWeight: font.weightMedium,
    [iconVars.size]: size.iconSm,
  },
  // In the timeline a row has no face: who, when and the words, one line of them.
  rowBare: { gridTemplateColumns: "minmax(0, 1fr)" },
  wordsOne: { WebkitLineClamp: 1, lineClamp: 1 },
  row: {
    boxSizing: "border-box",
    display: "grid",
    gridTemplateColumns: `${size.avatarXs} minmax(0, 1fr)`,
    columnGap: space[3],
    alignItems: "start",
    width: "100%",
    margin: 0,
    padding: space[3],
    borderWidth: 0,
    borderRadius: ROW_RADIUS,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [HOVER]: colors.accent },
      ":active": colors.accentActive,
    },
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: LINE,
    fontWeight: "normal",
    textAlign: "start",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
    transitionProperty: "background-color",
    transitionDuration: { default: duration.hover, [STILL]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  rowOpen: { backgroundColor: colors.accent },
  // The face stands level with the first line: its middle on the line's middle.
  face: {
    display: "inline-flex",
    marginBlockStart: `calc((${LINE} - ${size.avatarXs}) / 2)`,
  },
  body: { display: "grid", rowGap: "2px", minWidth: 0 },
  // One line, never wrapping: who, when, and the replies or done at the end.
  meta: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    height: LINE,
    whiteSpace: "nowrap",
  },
  name: {
    flexShrink: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    color: colors.foreground,
  },
  time: {
    flexShrink: 0,
    color: colors.mutedForeground,
    fontSize: font.textXs,
    fontVariantNumeric: "tabular-nums",
  },
  end: {
    display: "inline-flex",
    alignItems: "center",
    gap: space[1],
    flexShrink: 0,
    marginInlineStart: "auto",
    color: colors.mutedForeground,
    fontSize: font.textXs,
    fontVariantNumeric: "tabular-nums",
  },
  // The words: two lines at most, then an ellipsis.
  words: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    lineClamp: 2,
    overflow: "hidden",
    color: colors.bodyForeground,
    overflowWrap: "anywhere",
  },
  wordsDone: { color: colors.mutedForeground },
  // A person named: a quiet token, the words' own ink on the faintest fill.
  token: {
    paddingInline: "3px",
    borderRadius: radius.sm,
    backgroundColor: clear(colors.foreground, "7%"),
    color: colors.foreground,
    boxDecorationBreak: "clone",
    WebkitBoxDecorationBreak: "clone",
  },
  // Where it lives: the step's mark and name, small and muted.
  place: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
    minWidth: 0,
    height: LINE,
    color: colors.mutedForeground,
    fontSize: font.textXs,
    whiteSpace: "nowrap",
    [iconVars.size]: size.iconSm,
  },
  placeName: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  placeMark: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  // The canvas stage's list panel, drawn on the board for the picture.
  sheet: {
    boxSizing: "border-box",
    width: size.popoverWidth,
    padding: ROW_INSET,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
  },
});

/** Which list design the page shows: ?lijst=a, b or c. */
type ListLook = "a" | "b" | "c";
const lookOf = (): ListLook => {
  const asked =
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("lijst");
  return asked === "b" || asked === "c" ? asked : "a";
};

/** How long ago `iso` was, as short as it goes: "18 min", "2 uur", "3 d". */
const useShortAgo = () => {
  const { t, i18n } = useLingui();
  return (iso: string) => {
    const minutes = Math.round(
      (Date.now() - new Date(iso).getTime()) / minuteMs
    );
    if (minutes < 1) {
      return t`now`;
    }
    const steps = [
      { unit: "day", size: 1440 },
      { unit: "hour", size: 60 },
      { unit: "minute", size: 1 },
    ] as const;
    const step = steps.find((each) => minutes >= each.size) ?? steps[2];
    return new Intl.NumberFormat(i18n.locale, {
      style: "unit",
      unit: step.unit,
      unitDisplay: "short",
    }).format(Math.floor(minutes / step.size));
  };
};

/** A message's words in a row: two lines at most, the people named in it as quiet tokens. */
const RowWords = ({
  text,
  done,
  one = false,
}: {
  text: string;
  done: boolean;
  /** One line only (the timeline). */
  one?: boolean;
}) => {
  const pattern = new RegExp(`(@(?:${PEOPLE.join("|")}))`, "u");
  return (
    <span
      {...stylex.props(
        list.words,
        done && list.wordsDone,
        one && list.wordsOne
      )}
    >
      {text.split(pattern).map((part, index) =>
        pattern.test(part) ? (
          // A split string's parts never move: their place is their key.
          <span key={index} {...stylex.props(list.token)}>
            {part}
          </span>
        ) : (
          part
        )
      )}
    </span>
  );
};

/** The step a thread lives on, small: its kind's plain icon and its name, or the canvas. Lists keep
 * to plain icons; a brand's logo is for the cards on the canvas. */
const Place = ({ step }: { step?: CommentStep }) => {
  const { t } = useLingui();
  const mark = <Icon icon={step?.icon ?? MapPinIcon} />;
  return (
    <>
      <span {...stylex.props(list.placeMark)}>{mark}</span>
      <span {...stylex.props(list.placeName)}>
        {step?.title ?? t`On the canvas`}
      </span>
    </>
  );
};

/** Who answered a thread, besides who started it: two faces at most. */
const answeredOf = (thread: CommentThread) => {
  const [first, ...rest] = thread.messages;
  return [...new Set(rest.map((each) => each.author))]
    .filter((name) => name !== first?.author)
    .slice(0, 2);
};

/** The faces of who answered, overlapping. */
const AnsweredFaces = ({ thread }: { thread: CommentThread }) => (
  <span {...stylex.props(styles.faces)}>
    {answeredOf(thread).map((name, index) => (
      <Face avatar="2xs" key={name} name={name} tucked={index > 0} />
    ))}
  </span>
);

/** The replies at a row's end: the faces of who answered, two at most, and how many replies. */
const Replies = ({ thread }: { thread: CommentThread }) => {
  const [first, ...rest] = thread.messages;
  if (first === undefined) {
    return null;
  }
  if (thread.resolved) {
    return (
      <span {...stylex.props(list.end)}>
        <span {...stylex.props(styles.done)}>
          <Icon icon={CheckIcon} />
        </span>
      </span>
    );
  }
  if (rest.length === 0) {
    return null;
  }
  return (
    <span {...stylex.props(list.end)}>
      <AnsweredFaces thread={thread} />
      {rest.length}
    </span>
  );
};

/** A thread as a card (variant b): the step in a band on top, who and the words, the replies at the foot. */
const CardRow = ({
  thread,
  label,
  open,
  onOpen,
}: {
  thread: CommentThread;
  label: string;
  open: boolean;
  onOpen: (id: string) => void;
}) => {
  const { t } = useLingui();
  const ago = useShortAgo();
  const [first] = thread.messages;
  const last = thread.messages.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }
  const replies = thread.messages.length - 1;
  let foot = null;
  if (thread.resolved) {
    foot = (
      <span {...stylex.props(list.cardFoot)}>
        <span {...stylex.props(styles.done)}>
          <Icon icon={CheckIcon} />
        </span>
        {t`Resolved`}
      </span>
    );
  } else if (replies > 0) {
    foot = (
      <span {...stylex.props(list.cardFoot)}>
        <AnsweredFaces thread={thread} />
        {t`${plural(replies, { one: "# reply", other: "# replies" })}`}
      </span>
    );
  }
  return (
    <li>
      <button
        aria-current={open ? "true" : undefined}
        aria-label={label}
        onClick={() => {
          onOpen(thread.id);
        }}
        type="button"
        {...stylex.props(list.row, list.card, open && list.rowOpen)}
      >
        <span {...stylex.props(list.place, list.cardHead)}>
          <Place step={thread.step} />
        </span>
        <span {...stylex.props(list.cardBody)}>
          <span {...stylex.props(list.face)}>
            <Face name={first.author} square />
          </span>
          <span {...stylex.props(list.body)}>
            <span {...stylex.props(list.meta)}>
              <span {...stylex.props(list.name)}>{first.author}</span>
              <span {...stylex.props(list.time)}>
                <time dateTime={last.time}>{ago(last.time)}</time>
              </span>
            </span>
            <RowWords done={thread.resolved} text={first.text} />
          </span>
        </span>
        {foot}
      </button>
    </li>
  );
};

/** One thread as a row: its starter's face, who and when, the first words, and where it lives. */
const Row = ({
  thread,
  look,
  open,
  onOpen,
}: {
  thread: CommentThread;
  look: ListLook;
  open: boolean;
  onOpen: (id: string) => void;
}) => {
  const { t } = useLingui();
  const ago = useShortAgo();
  const [first] = thread.messages;
  const last = thread.messages.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }
  const { author } = first;
  const replies = thread.messages.length - 1;
  const where = thread.step?.title ?? t`On the canvas`;
  const label = thread.resolved
    ? t`${plural(replies, {
        one: `Resolved comment by ${author} on ${where}, # reply`,
        other: `Resolved comment by ${author} on ${where}, # replies`,
      })}`
    : t`${plural(replies, {
        one: `Comment by ${author} on ${where}, # reply`,
        other: `Comment by ${author} on ${where}, # replies`,
      })}`;
  const meta = (
    <span {...stylex.props(list.meta)}>
      <span {...stylex.props(list.name)}>{author}</span>
      <span {...stylex.props(list.time)}>
        <time dateTime={last.time}>{ago(last.time)}</time>
      </span>
      <Replies thread={thread} />
    </span>
  );
  const words = (
    <RowWords done={thread.resolved} one={look === "c"} text={first.text} />
  );
  const place = (
    <span {...stylex.props(list.place)}>
      <Place step={thread.step} />
    </span>
  );
  // a: face, who and when, the words, then the step. b: a card, the step on top.
  // c: in its step's timeline, no face and one line of words.
  let body = (
    <>
      {meta}
      {words}
      {place}
    </>
  );
  if (look === "b") {
    return (
      <CardRow label={label} onOpen={onOpen} open={open} thread={thread} />
    );
  }
  if (look === "c") {
    body = (
      <>
        {meta}
        {words}
      </>
    );
  }
  return (
    <li {...stylex.props(look === "a" && list.divided)}>
      <button
        aria-current={open ? "true" : undefined}
        aria-label={label}
        onClick={() => {
          onOpen(thread.id);
        }}
        type="button"
        {...stylex.props(
          list.row,
          look === "a" && list.rowFlat,
          look === "c" && list.rowBare,
          open && list.rowOpen
        )}
      >
        {look === "c" ? null : (
          <span {...stylex.props(list.face)}>
            <Face name={author} square />
          </span>
        )}
        <span {...stylex.props(list.body)}>{body}</span>
      </button>
    </li>
  );
};

/** The threads grouped by the step they live on, in the order the steps first come (variant c). */
const groupsOf = (threads: CommentThread[]) => {
  const groups = new Map<string, CommentThread[]>();
  for (const thread of threads) {
    const key = thread.step?.title ?? "";
    groups.set(key, [...(groups.get(key) ?? []), thread]);
  }
  return [...groups.values()];
};

/** When a thread last moved, in milliseconds. */
const lastOf = (thread: CommentThread) =>
  new Date(thread.messages.at(-1)?.time ?? 0).getTime();

/** All threads, open or resolved as the filter says, newest first. Each row: who started it, when it last moved, its first words, the step it lives on, and its replies; pressing one opens its thread on the canvas (onOpen(id)). Fits a ~20rem side panel whose padding is space 2. `?lijst=a|b|c` picks the design. */
export const CommentsList = ({
  threads,
  onOpen,
  openId = null,
}: {
  threads: CommentThread[];
  onOpen: (id: string) => void;
  /** The thread open on the canvas, shown selected. */
  openId?: string | null;
}) => {
  const { t } = useLingui();
  const look = lookOf();
  const [filter, setFilter] = useState<"open" | "resolved">("open");
  const shown = threads
    .filter(
      (thread) =>
        thread.messages.length > 0 &&
        thread.resolved === (filter === "resolved")
    )
    .toSorted((one, other) => lastOf(other) - lastOf(one));

  const row = (thread: CommentThread) => (
    <Row
      key={thread.id}
      look={look}
      onOpen={onOpen}
      open={thread.id === openId}
      thread={thread}
    />
  );

  let rows = (
    <ol
      {...stylex.props(
        list.rows,
        look === "a" && list.rowsFlat,
        look === "b" && list.cards
      )}
    >
      {shown.map(row)}
    </ol>
  );
  if (look === "c") {
    rows = (
      <ol {...stylex.props(list.rows)}>
        {groupsOf(shown).map((group) => {
          const step = group[0]?.step;
          return (
            <li key={step?.title ?? ""}>
              <span {...stylex.props(list.groupName)}>
                <Place step={step} />
              </span>
              <ol {...stylex.props(list.group)}>{group.map(row)}</ol>
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <>
      <div {...stylex.props(list.bar)}>
        <span {...stylex.props(list.title)}>
          <Text as="span" size="sm">
            {t`Comments`}
          </Text>
          <Text as="span" color="muted" size="sm">
            {shown.length}
          </Text>
        </span>
        <ToggleGroup
          aria-label={t`Show`}
          onValueChange={(value: string[]) => {
            const [next] = value;
            if (next === "open" || next === "resolved") {
              setFilter(next);
            }
          }}
          value={[filter]}
        >
          <ToggleGroupItem value="open">
            {t({ context: "comments not resolved yet", message: "Open" })}
          </ToggleGroupItem>
          <ToggleGroupItem value="resolved">{t`Resolved`}</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {shown.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={MessageCircleIcon} variant="icon" />
            <EmptyTitle>
              {filter === "open"
                ? t`No open comments`
                : t`No resolved comments`}
            </EmptyTitle>
            {filter === "open" ? (
              <EmptyDescription>
                {t`Pick the comment tool and press anywhere on the canvas to start one.`}
              </EmptyDescription>
            ) : null}
          </EmptyHeader>
        </Empty>
      ) : (
        rows
      )}
    </>
  );
};

/** The list on the board as the canvas stage shows it, with the shorter thread open on the canvas. */
export const CommentsListStates = () => {
  const { t } = useLingui();
  const threads = useSampleThreads();
  return (
    <div {...stylex.props(styles.state)}>
      <Text color="muted" size="sm">
        {t`The comments list`}
      </Text>
      <div {...stylex.props(list.sheet)} data-comments-list-state="">
        <CommentsList
          onOpen={() => {
            // Shown only.
          }}
          openId={threads[1]?.id ?? null}
          threads={threads}
        />
      </div>
    </div>
  );
};
