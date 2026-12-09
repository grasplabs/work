import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link } from "@grasp-os/ui/components/link";
import { MessageAction } from "@grasp-os/ui/components/message";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverFooter,
  PopoverHeader,
  PopoverTitle,
} from "@grasp-os/ui/components/popover";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import type { ActionStatus } from "@grasp-os/ui/hooks/use-action";
import {
  ArrowUpRightIcon,
  BellIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  EyeOffIcon,
  Icon,
  ListChecksIcon,
  MessageCircleIcon,
  PencilIcon,
  SendIcon,
  ThumbsDownFilledIcon,
  ThumbsDownIcon,
  ThumbsUpFilledIcon,
  ThumbsUpIcon,
  VideoIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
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
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { openChat } from "../../chat/chat-layout.ts";
import { useChatAsk } from "../../chat/global-chat.tsx";
import { NotionLogo } from "../../connections/brand-logos.ts";
import { formatList } from "../../format.ts";
import { useMinute } from "../../use-minute.ts";
import { Greeting, homeStyles } from "../home-greeting.tsx";
import { untilDamsko } from "../until-damsko.ts";
import { apps, toolCards } from "./apps.tsx";
import type { CleanApp } from "./apps.tsx";
import { dayStore } from "./day-lives.ts";
import type { Life } from "./day-lives.ts";
import { DoneMark } from "./done-mark.tsx";
import { arrival, Fold } from "./fold.tsx";
import { TuneStatus } from "./preferences-panel.tsx";
import { arrange, dayFacets, usePreferences } from "./preferences.ts";
import {
  DealBody,
  DraftsBody,
  MeetingBody,
  MessageEdit,
  useDealTask,
  useMeetingClock,
  useMeetingMove,
  useReplies,
} from "./rich.tsx";
import type { LabDay } from "./sample-cards.ts";
import type { ToolDay } from "./sample-tools.ts";
import {
  ApproveBody,
  ReplyBody,
  useApproveNote,
  useIssueStage,
} from "./tools.tsx";

// The day (`/inbox`, `?v=day`): on the left the greeting, two lines in
// Grasp's voice on what it read and what waits, and the day's list, each
// row its tool's logo on a tile and a title that starts with what to do;
// on the right a card for each, in the same order and with the same
// title. Finishing a card plays out in place: its main button works and
// ticks, its body folds away, and its head stays, ticked, with what was
// done and when, Undo for a moment and then Reopen. Every part that opens
// grows to its height and every part that closes shrinks, on Damsko's
// motion (fold.tsx). Each card's work is the card bodies the other
// boards use. A card put off until later leaves the list and the cards
// for a pill beside Show all ("1 later") that opens what waits, each with
// Bring back. "Look again" after the intro checks once more: a moment of
// "Checking…", then what was finished moves after what still waits, and
// the list and the cards come in again.

/** How long a finished card offers Undo before it offers Reopen. */
const undoFor = 5000;

/** Rows the list shows before "Show all". */
const firstRows = 6;

/** How long "Look again" checks before the day settles. */
const lookFor = 600;

/** The arrival plays once a visit: not again when the person comes back to the page. */
let arrived = false;

/** Waits, so a press's progress and tick are seen. */
const wait = async (ms: number) => {
  // oxlint-disable-next-line promise/avoid-new -- setTimeout has no promise form in browsers
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

/** A thumb or a mark taking its new form: it grows in from a little smaller. */
const swapIn = stylex.keyframes({
  from: { opacity: 0, transform: "scale(0.6)" },
  to: { opacity: 1, transform: "none" },
});

export const dayStyles = stylex.create({
  stream: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 0,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  // A row's title: muted at rest, full strength under the pointer or chosen.
  rowTitle: {
    textWrap: "pretty",
    fontWeight: font.weightNormal,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    color: {
      default: colors.mutedForeground,
      [stylex.when.ancestor(":hover")]: colors.foreground,
    },
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  rowChosen: { color: colors.foreground },
  struck: {
    textDecorationLine: "line-through",
    color: colors.mutedForeground,
  },
  // The done row's check where its logo was, in a square the tile's size.
  tick: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: size.avatarSm,
    height: size.avatarSm,
  },
  // "Look again", a button in the sentence's words: no box of its own.
  again: {
    margin: 0,
    padding: 0,
    borderWidth: 0,
    font: "inherit",
    backgroundColor: "transparent",
    cursor: { default: "pointer", ":is([aria-disabled=true])": "progress" },
  },
  // Under the list, on one row and under its logos (Damsko's Item, `sm`):
  // Show all and what waits for later, a pair of the same quiet pill; what
  // waits unfolds under the row.
  listFoot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: space["2"],
    paddingInlineStart: space["4"],
  },
  // Show all and what waits for later: one quiet pill, the same for both.
  pill: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    height: size.badgeLabelHeight,
    margin: 0,
    paddingInline: space.badgeLabelPadding,
    borderWidth: 0,
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
      ":is([aria-expanded=true])": colors.foreground,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
      ":is([aria-expanded=true])": colors.muted,
    },
    boxShadow: size.borderStrong,
    cursor: "pointer",
    transitionProperty: "color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  laterList: { marginBlockStart: space["2"] },
  chevron: {
    display: "inline-flex",
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.easeInOut,
  },
  turned: { transform: "rotate(180deg)" },
  // A card: one soft step more under the pointer, and a ring for a moment
  // when its row was picked.
  // Damsko's Card parts its children by a step; the day's card gives it one
  // child, so the bar and its body meet at the bar's hairline alone.
  stack: { display: "flex", flexDirection: "column", minWidth: 0 },
  card: {
    minWidth: 0,
    overflow: "clip",
    boxShadow: {
      default: size.borderStrong,
      ":hover": `${size.borderStrong}, ${shadow.md}`,
    },
    transitionProperty: "box-shadow",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
    scrollMarginBlock: space["10"],
  },
  flash: {
    boxShadow: `${size.borderStrong}, 0 0 0 ${size.ringWidth} ${colors.ring}`,
  },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space["5"],
    backgroundColor: colors.muted,
    transitionProperty: "background-color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  barDone: { backgroundColor: colors.card },
  mark: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    height: font.textLgLine,
    animationName: swapIn,
    animationDuration: motionVars.swap,
    animationTimingFunction: duration.ease,
  },
  // The mark and the title: the way to the real thing, quietly.
  leadLink: { display: "flex", flexGrow: 1, minWidth: 0 },
  // The mark stands by the title's first line when the title wraps.
  lead: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    flexGrow: 1,
    minWidth: 0,
  },
  heading: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  result: { display: "flex", gap: space["2"] },
  // The thumbs and the way to the real thing, at the head's end: shown with
  // the card under the pointer or focus in it, or once a thumb is chosen.
  // Small buttons inside the title's line, so the head keeps its height.
  thumbs: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["1"],
    height: font.textLgLine,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 1,
      [stylex.when.ancestor(":focus-within")]: 1,
      [media.pointerCoarse]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  shown: { opacity: 1 },
  // The thumb a popover stands against.
  anchor: { display: "inline-flex" },
  // The cards' column: what the preferences leave out over the cards.
  cards: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  // What follows the head (the body) starts with the hairline.
  under: {
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["5"],
    padding: space["5"],
    minWidth: 0,
  },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // The foot's note: muted, at its end, wrapping under the buttons when
  // the card has no room beside them.
  note: {
    flexGrow: 1,
    flexBasis: "14rem",
    minWidth: 0,
    margin: 0,
    paddingInlineStart: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textAlign: "end",
  },
});

/** A thing's life, and a way to change it. */
export interface Lived {
  life: Life;
  change: (update: (was: Life) => Life) => void;
}

/** A card's one main action: it does the card's work, opens a link, or finishes it. */
interface Main {
  label: string;
  icon?: IconData;
  href?: string;
  /** Does the work, the card staying open. */
  onPress?: () => unknown;
  /**
   * Does the work and finishes the card: what was done, said ("Approved"),
   * or nothing when it is not done yet (a reply Gmail refused).
   */
  finish?: () => Promise<string | undefined> | string | undefined;
}

/** Another way in, as an icon with its name as the tooltip; it opens a sub-flow. */
interface Extra {
  label: string;
  icon: IconData;
  onPress: () => void;
}

/**
 * A sub-flow under way (a reply open, a move, a task, a note): the card's
 * one footer becomes the flow's, its main action and a close, nothing else.
 */
interface Flow {
  label: string;
  disabled?: boolean;
  /** Why it is held back, beside it while it is: what to do first. */
  held?: string | undefined;
  onPress: () => unknown;
  cancel: () => void;
}

/** One thing on the day. */
export interface Thing {
  id: string;
  app: CleanApp;
  /** What to do, starting with the verb; the list's row says the same. */
  title: string;
  body: ReactNode;
  main: Main;
  extras?: Extra[];
  flow?: Flow | undefined;
  /** Less urgent: it stands as its head alone, with this detail, until opened. */
  small?: string;
  /** What "Ask in chat" asks Grasp about it. */
  ask: string;
  /**
   * Its body already has a row that opens the very thing (the document,
   * the issue), so the button row leaves out its own way there.
   */
  opened?: boolean;
  /** Finished on an earlier visit, for the sample's done thing. */
  doneAt?: string;
}

/** A tool's mark in a card's head: its logo bare, or its letter. */
export const ToolMark = ({ app }: { app: CleanApp }) => (
  <BrandIcon
    decorative
    logo={app.mark}
    name={app.name}
    // At the title's own size, so it stands beside it as a word does,
    // not as a speck in the bar's room.
    size="sm"
    tile={false}
  />
);

/** The day's things, from the sample day and the other tools, in the day's order. */
const useThings = (day: LabDay, tools: ToolDay): Thing[] => {
  const { t, i18n } = useLingui();
  const clock = useMeetingClock(day.meeting);
  const replies = useReplies(day.drafts);
  const ask = useChatAsk();
  const others = toolCards(tools, t`Approve`, t`Approve leave`);
  const byId = (id: string) => others.find(({ card }) => card.id === id);
  const sharepoint = byId("sharepoint");
  const notion = byId("notion");
  const linear = byId("linear");
  const asana = byId("asana");
  const zoom = byId("zoom");
  const start = useIssueStage(tools.linear);
  const move = useMeetingMove(day.meeting);
  const task = useDealTask(day.deal);
  const note = useApproveNote(tools.sharepoint);
  const reply =
    replies.opened === null ? undefined : replies.replies[replies.opened];
  const replyId = replies.opened;
  const drafted = day.drafts.items.length;
  const marked = t({ message: "Marked done", context: "a card's result" });
  // The calendar by its name in the person's language ("Google Agenda").
  const calendar: CleanApp = {
    ...apps.calendar,
    name: t({
      message: "Google Calendar",
      context: "the product's name, as Google calls it in this language",
    }),
  };
  const launchPlan = i18n.locale.startsWith("nl")
    ? "Lanceringsplan"
    : "Launch plan";
  const supplierClock = new Intl.DateTimeFormat(i18n.locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }).format(new Date("2026-01-01T14:00:00Z"));
  // Read as the day mounts and each minute, never while it renders.
  const yesterday = new Date(useMinute());
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(17, 2, 0, 0);
  const things: (Thing | undefined)[] = [
    {
      id: "drafts",
      app: apps.gmail,
      title: plural(drafted, {
        one: "Send # drafted reply",
        other: "Send # drafted replies",
      }),
      body: <DraftsBody drafts={day.drafts} />,
      ask: plural(drafted, {
        one: "Go through the reply you drafted for me. Flag it if it promises something, mentions a price or date, or needs an attachment, so I know whether to read it before sending.",
        other:
          "Go through the # replies you drafted for me. Flag any that promise something, mention a price or date, or need an attachment, so I know which to read before sending.",
      }),
      flow:
        replyId === null || reply === undefined
          ? undefined
          : {
              // Failed, the row above says why; the footer tries again.
              label:
                reply.stage === "failed"
                  ? t({
                      message: "Try again",
                      context: "a draft's main action failed",
                    })
                  : t({ message: "Send", context: "sends a drafted reply" }),
              disabled: reply.stage !== "ready" && reply.stage !== "failed",
              onPress: async () => {
                await replies.send(replyId);
                replies.open(null);
              },
              cancel: () => {
                replies.open(null);
              },
            },
      main:
        replies.count === 0
          ? { label: t`Mark done`, finish: () => marked }
          : {
              label:
                replies.batch === null
                  ? replies.sendAllWords(replies.count)
                  : replies.sendingWords(replies.batch),
              icon: SendIcon,
              finish: async () => {
                const { sent, waiting } = await replies.sendAll();
                return waiting
                  ? undefined
                  : plural(sent, {
                      one: "1 reply sent",
                      other: "# replies sent",
                    });
              },
            },
    },
    {
      id: "meeting",
      app: calendar,
      title: t`Van Dijk renewal at ${clock}`,
      body: <MeetingBody bare meeting={day.meeting} />,
      ask: t`Prepare me for the Van Dijk renewal at ${clock}: where the deal stands, what Finance and Thomas asked, and a pricing position I can defend in two sentences.`,
      main: {
        label: t({ message: "Join", context: "joins a video meeting" }),
        icon: VideoIcon,
        href: day.meeting.joinHref,
      },
      extras: [
        {
          label: t({
            message: "Move",
            context: "changes a meeting's time or guests",
          }),
          icon: CalendarIcon,
          onPress: move.toggle,
        },
      ],
      flow: move.flow
        ? {
            label: t`Save changes`,
            disabled: move.unchanged,
            held: move.unchanged
              ? t`Change the time or the guests first`
              : undefined,
            onPress: move.save,
            cancel: move.toggle,
          }
        : undefined,
    },
    sharepoint === undefined
      ? undefined
      : {
          id: "sharepoint",
          app: sharepoint.app,
          opened: tools.sharepoint.thing !== undefined,
          title: t`Approve Kestrel's contract change`,
          body: (
            <ApproveBody
              app="SharePoint"
              approve={t`Approve`}
              bare
              card={tools.sharepoint}
            />
          ),
          ask: t`What changed in Kestrel's contract v3, and what does 14-day payment instead of 30 mean for us? Should I approve?`,
          main: {
            label: t`Approve`,
            finish: () =>
              t({ message: "Approved", context: "a card's result" }),
          },
          extras: [
            {
              label: t`Request changes`,
              icon: PencilIcon,
              onPress: note.toggle,
            },
          ],
          flow: note.noting
            ? {
                label: t`Send back`,
                disabled: note.empty,
                held: note.empty ? t`Say what to change first` : undefined,
                onPress: note.send,
                cancel: note.toggle,
              }
            : undefined,
        },
    {
      id: "message",
      app: apps.slack,
      title: t`Update #finance on Kestrel payment terms`,
      body: <MessageEdit message={day.message} />,
      ask: t`Before I post in #finance: is my message about Kestrel's new payment terms clear, and does it tell Finance what they need to do?`,
      main: {
        label: t`Post message`,
        icon: SendIcon,
        finish: () =>
          t({ message: "Posted in #finance", context: "a card's result" }),
      },
    },
    {
      id: "deal",
      app: apps.attio,
      title: t`Start Noord Freight onboarding`,
      body: <DealBody bare deal={day.deal} />,
      ask: t`Noord Freight just signed. What should their first two weeks of onboarding look like, and who on our side needs to be involved?`,
      main: {
        label: t({
          message: "Draft the plan",
          context: "asks Grasp to draft an onboarding plan",
        }),
        onPress: () => {
          openChat();
          void ask?.(day.deal.ask);
        },
      },
      extras: [
        {
          label: t({ message: "Add a task", context: "opens a task to add" }),
          icon: ListChecksIcon,
          onPress: task.toggle,
        },
      ],
      flow: task.flow
        ? {
            label: t`Add task`,
            onPress: task.add,
            cancel: task.toggle,
          }
        : undefined,
    },
    notion === undefined
      ? undefined
      : {
          id: "notion",
          app: notion.app,
          title: t`Answer Daan's question in ${launchPlan}`,
          small: t({ message: "Mentioned you", context: "a card's detail" }),
          body: (
            <ReplyBody
              app="Notion"
              bare
              card={tools.notion}
              mark={NotionLogo}
              place={launchPlan}
            />
          ),
          ask: t`What is Daan asking me in ${launchPlan}, and what do I need to answer it well?`,
          main: {
            label: t`Send reply`,
            icon: SendIcon,
            finish: () =>
              t({ message: "Reply sent", context: "a card's result" }),
          },
        },
    linear === undefined
      ? undefined
      : {
          id: "linear",
          app: linear.app,
          opened: tools.linear.thing !== undefined,
          title: t`Fix the Kestrel invoice import`,
          small: t({ message: "High priority", context: "a card's detail" }),
          body: linear.body,
          ask: t`Summarise GRA-214: what's asked, what's blocking it, and the first step I could take today.`,
          main: {
            label: t`Start on it`,
            finish: () => {
              start("progress");
              return t({
                message: "Moved to In Progress",
                context: "a card's result",
              });
            },
          },
        },
    zoom === undefined
      ? undefined
      : {
          id: "zoom",
          app: zoom.app,
          title: t`Supplier review at ${supplierClock}`,
          small: t({ message: "45 min", context: "a call's length" }),
          body: (
            <Text as="p" color="muted" size="sm">
              {zoom.card.why}
            </Text>
          ),
          ask: t`Prepare me for the supplier review at ${supplierClock}: who is joining, what is open with each supplier, and what I should push for.`,
          main: {
            label: t({ message: "Join", context: "joins a video meeting" }),
            icon: VideoIcon,
            href: zoom.card.href,
          },
        },
    asana === undefined
      ? undefined
      : {
          id: "asana",
          app: asana.app,
          title: t`Send the Q4 forecast`,
          body: asana.body,
          ask: t`What is still missing from the Q4 forecast, and who do I need it from?`,
          main: { label: t`Mark done`, finish: () => marked },
          doneAt: yesterday.toISOString(),
        },
  ];
  return things.filter((thing): thing is Thing => thing !== undefined);
};

/** "20:14", or "yesterday 17:02". */
const useWhen = () => {
  const { t, i18n } = useLingui();
  const now = useMinute();
  return (iso: string) => {
    const at = new Date(iso);
    const clock = new Intl.DateTimeFormat(i18n.locale, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
    const sameDay = at.toDateString() === now.toDateString();
    return sameDay ? clock : t`yesterday ${clock}`;
  };
};

/**
 * Whether the card was useful, as Damsko's message actions rate an answer:
 * a quiet icon button with its tooltip, a rating given stays pressed (its
 * icon filled) until it is pressed again, and up and down exclude each
 * other. Nothing else in the card moves.
 */
const Thumbs = ({ lived, thing }: { lived: Lived; thing: Thing }) => {
  const { t } = useLingui();
  const { leaveOutLike, setOpen } = usePreferences();
  const { life, change } = lived;
  const tool = thing.app.name;
  const up = life.feedback === "up";
  const down = life.feedback === "down";
  // Not useful: right there, a way to see less like it.
  const [asking, setAsking] = useState(false);
  const rate = (rating: "up" | "down") => {
    const next = life.feedback === rating ? undefined : rating;
    change((was) => ({ ...was, feedback: next }));
    setAsking(next === "down" && dayFacets[thing.id] !== undefined);
  };
  return (
    <span
      {...stylex.props(
        dayStyles.thumbs,
        life.feedback !== undefined && dayStyles.shown
      )}
    >
      <MessageAction
        aria-label={t({ message: "Useful", context: "rates a card" })}
        onClick={() => {
          rate("up");
        }}
        pressed={up}
      >
        <Icon icon={up ? ThumbsUpFilledIcon : ThumbsUpIcon} />
      </MessageAction>
      <Popover
        onOpenChange={(open) => {
          setAsking(open);
        }}
        open={asking}
      >
        <PopoverAnchor asChild>
          <span {...stylex.props(dayStyles.anchor)}>
            <MessageAction
              aria-label={t({ message: "Not useful", context: "rates a card" })}
              onClick={() => {
                rate("down");
              }}
              pressed={down}
            >
              <Icon icon={down ? ThumbsDownFilledIcon : ThumbsDownIcon} />
            </MessageAction>
          </span>
        </PopoverAnchor>
        <PopoverContent align="end">
          <PopoverHeader>
            <PopoverTitle>{t`Less like this?`}</PopoverTitle>
            <PopoverDescription>
              {t`Grasp can leave cards like this one from ${tool} off Home.`}
            </PopoverDescription>
          </PopoverHeader>
          <PopoverFooter>
            <Button
              onClick={() => {
                setAsking(false);
                setOpen(true);
              }}
              size="sm"
              variant="ghost"
            >
              {t`Open preferences`}
            </Button>
            <Button
              onClick={() => {
                setAsking(false);
                leaveOutLike(thing.id, thing.title, tool);
              }}
              size="sm"
            >
              <Icon icon={EyeOffIcon} />
              {t`Leave out similar from ${tool}`}
            </Button>
          </PopoverFooter>
        </PopoverContent>
      </Popover>
      {thing.opened === true ? null : (
        <Button
          aria-label={t`Open in ${tool}`}
          asChild
          size="icon-sm"
          tooltip={t`Open in ${tool}`}
          variant="ghost"
        >
          <a href={thing.app.href} rel="noopener noreferrer" target="_blank">
            <Icon icon={ArrowUpRightIcon} />
          </a>
        </Button>
      )}
    </span>
  );
};

/** Where a finishing press is: which button, and how far. */
interface Pressing {
  which: "main" | "check";
  status: ActionStatus;
}

/** An action's outcome: whether it went through, and what it gave. */
type Attempt<T> = { went: true; value: T } | { went: false };

/** Runs an action and says whether it went through, rather than throwing. */
const attempt = async <T,>(work: () => Promise<T>): Promise<Attempt<T>> => {
  try {
    return { went: true, value: await work() };
  } catch {
    return { went: false };
  }
};

/**
 * What a card's foot says after its buttons: why its action is held back
 * (what the held button names as its description), or why it didn't go
 * through, said at once to a screen reader. One line at the foot's end,
 * under the buttons where the card is narrow.
 */
const FootNote = ({
  held,
  heldId,
  problem,
}: {
  held: string | undefined;
  heldId: string;
  problem: string | undefined;
}) => {
  if (held !== undefined) {
    return (
      <p id={heldId} {...stylex.props(dayStyles.note)}>
        {held}
      </p>
    );
  }
  return problem === undefined ? null : (
    <p role="alert" {...stylex.props(dayStyles.note)}>
      {problem}
    </p>
  );
};

/** A card's foot: its main action, then its other ways in, ask in chat, later and done, as icons. */
const Foot = ({
  thing,
  pressing,
  run,
  later,
  filled,
  problem,
  report,
}: {
  thing: Thing;
  /** Why its last action didn't go through, until it is tried again. */
  problem: string | undefined;
  /** Whether its action went through: failed, says so and keeps what was typed. */
  report: (failed: boolean) => void;
  /** The main action filled in the brand colour, not outlined (the comparison on Foundations). */
  filled: boolean;
  pressing: Pressing | undefined;
  run: (which: "main" | "check") => void;
  later: (result: string) => void;
}) => {
  const { t } = useLingui();
  const ask = useChatAsk();
  const { main, flow } = thing;
  const heldId = `${useId()}-held`;
  const busy = pressing !== undefined;
  const look = filled ? "default" : "outline";
  if (flow !== undefined) {
    return (
      <div {...stylex.props(dayStyles.foot, untilDamsko.regularLabels)}>
        <span>
          {/* Held back, it stays in reach and says what to do first. */}
          <Button
            aria-describedby={flow.held === undefined ? undefined : heldId}
            disabled={flow.disabled}
            focusableWhenDisabled={flow.held !== undefined}
            onClick={async () => {
              report(false);
              const done = await attempt(async () => {
                await flow.onPress();
              });
              report(!done.went);
            }}
            variant={look}
          >
            {flow.label}
          </Button>
        </span>
        <Button
          aria-label={t({
            message: "Cancel",
            context: "closes a card's sub-flow",
          })}
          onClick={() => {
            flow.cancel();
          }}
          size="icon"
          variant="outline"
        >
          <Icon icon={XIcon} />
        </Button>
        <FootNote
          held={flow.disabled === true ? flow.held : undefined}
          heldId={heldId}
          problem={problem}
        />
      </div>
    );
  }
  return (
    <div {...stylex.props(dayStyles.foot, untilDamsko.regularLabels)}>
      <span>
        {main.href === undefined ? (
          <Button
            disabled={busy && pressing.which !== "main"}
            onClick={() => {
              if (main.finish === undefined) {
                void main.onPress?.();
              } else {
                run("main");
              }
            }}
            status={pressing?.which === "main" ? pressing.status : "idle"}
            variant={look}
          >
            {main.icon === undefined ? null : <Icon icon={main.icon} />}
            {main.label}
          </Button>
        ) : (
          <Button asChild variant={look}>
            <a href={main.href} rel="noopener noreferrer" target="_blank">
              {main.icon === undefined ? null : <Icon icon={main.icon} />}
              {main.label}
            </a>
          </Button>
        )}
      </span>
      {(thing.extras ?? []).map((extra) => (
        <Button
          aria-label={extra.label}
          disabled={busy}
          key={extra.label}
          onClick={() => {
            extra.onPress();
          }}
          size="icon"
          variant="outline"
        >
          <Icon icon={extra.icon} />
        </Button>
      ))}
      <Button
        aria-label={t`Ask in chat`}
        onClick={() => {
          openChat();
          void ask?.(thing.ask);
        }}
        size="icon"
        variant="outline"
      >
        <Icon icon={MessageCircleIcon} />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t`Remind me later`}
            disabled={busy}
            size="icon"
            variant="outline"
          >
            <Icon icon={BellIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem
            onSelect={() => {
              later(t`Back in an hour`);
            }}
          >
            {t`In an hour`}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              later(t`Back this afternoon`);
            }}
          >
            {t`This afternoon`}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              later(t`Back tomorrow morning`);
            }}
          >
            {t`Tomorrow morning`}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        aria-label={t`Mark done`}
        disabled={busy && pressing.which !== "check"}
        onClick={() => {
          run("check");
        }}
        size="icon"
        status={pressing?.which === "check" ? pressing.status : "idle"}
        variant="outline"
      >
        <Icon icon={CheckIcon} />
      </Button>
      <FootNote held={undefined} heldId={heldId} problem={problem} />
    </div>
  );
};

/** What a finished or put-off card's head says under its title: what was done, and when. */
const Result = ({ life }: { life: Life }) => {
  const when = useWhen();
  const at =
    life.status === "done" && life.at !== undefined ? when(life.at) : undefined;
  return (
    <span {...stylex.props(dayStyles.result, arrival.fade)}>
      <Text as="span" color="muted" size="xs">
        {at === undefined ? life.result : `${life.result ?? ""} · ${at}`}
      </Text>
    </span>
  );
};

/** The head's mark and title; while the card is open, the link to the real thing in its tool. */
const Lead = ({
  open,
  thing,
  children,
}: {
  open: boolean;
  thing: Thing;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const tool = thing.app.name;
  if (!open) {
    return <span {...stylex.props(dayStyles.lead)}>{children}</span>;
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          href={thing.app.href}
          rel="noopener noreferrer"
          style={dayStyles.leadLink}
          target="_blank"
          variant="plain"
        >
          <span {...stylex.props(dayStyles.lead)}>{children}</span>
        </Link>
      </TooltipTrigger>
      <TooltipContent>{t`Open in ${tool}`}</TooltipContent>
    </Tooltip>
  );
};

/** A card's head: its mark and its title, or what was done and Undo or Reopen. */
const Head = ({
  thing,
  lived,
  undoable,
  onReopen,
}: {
  thing: Thing;
  lived: Lived;
  undoable: boolean;
  onReopen: () => void;
}) => {
  const { t } = useLingui();
  const { life, change } = lived;
  const open = life.status === "open";
  const small = thing.small !== undefined && !life.working;
  return (
    <div
      {...stylex.props(
        dayStyles.bar,
        !open && dayStyles.barDone,
        untilDamsko.regularLabels
      )}
    >
      <Lead open={open} thing={thing}>
        <span key={life.status} {...stylex.props(dayStyles.mark)}>
          {open ? <ToolMark app={thing.app} /> : null}
          {!open && life.status === "done" ? <DoneMark scale="md" /> : null}
          {life.status === "later" ? <Icon icon={BellIcon} /> : null}
        </span>
        <span {...stylex.props(dayStyles.heading)}>
          <Text as="span" color={open ? "default" : "muted"} size="lg">
            {thing.title}
          </Text>
          {open && small ? (
            <Text as="span" color="muted" size="xs">
              {thing.small}
            </Text>
          ) : null}
          {open ? null : <Result life={life} />}
        </span>
      </Lead>
      {open ? <Thumbs lived={lived} thing={thing} /> : null}
      {open && thing.small !== undefined ? (
        <Button
          aria-expanded={!small}
          aria-label={
            small
              ? t({ message: "Open", context: "opens a small card whole" })
              : t({ message: "Fold", context: "folds a card to its head" })
          }
          onClick={() => {
            change((was) => ({ ...was, working: small }));
          }}
          size="icon-xs"
          variant="ghost"
        >
          <span
            {...stylex.props(dayStyles.chevron, !small && dayStyles.turned)}
          >
            <Icon icon={ChevronDownIcon} />
          </span>
        </Button>
      ) : null}
      {open ? null : (
        <span
          key={undoable ? "undo" : "reopen"}
          {...stylex.props(arrival.fade)}
        >
          <Button onClick={onReopen} size="sm" variant="ghost">
            {undoable
              ? t({ message: "Undo", context: "undoes finishing a card" })
              : t({
                  message: "Reopen",
                  context: "opens a finished card again",
                })}
          </Button>
        </span>
      )}
    </div>
  );
};

/**
 * A card on the day. Open, its head, its body and its foot. Finished, its
 * head alone, ticked, with what was done and when: Undo for a moment, then
 * Reopen. It stays where it is; only its height changes.
 */
export const ThingCard = ({
  thing,
  lived,
  flash = false,
  filled = false,
  step,
}: {
  thing: Thing;
  lived: Lived;
  /** Its main action filled, for the comparison on Foundations. */
  filled?: boolean;
  /** Its row was just picked: a ring for a moment. */
  flash?: boolean;
  /** Its beat in the page's arrival, while it arrives. */
  step?: number | undefined;
}) => {
  const { t } = useLingui();
  const { life, change } = lived;
  const [pressing, setPressing] = useState<Pressing>();
  const [undoable, setUndoable] = useState(false);
  useEffect(() => {
    const timer = undoable
      ? setTimeout(() => {
          setUndoable(false);
        }, undoFor)
      : undefined;
    return () => {
      clearTimeout(timer);
    };
  }, [undoable]);
  const open = life.status === "open";
  const small = thing.small !== undefined && !life.working;
  // The work with a quick progress, a tick, and then the card folds.
  const [problem, setProblem] = useState<string>();
  const failed = t`That didn't go through, and nothing changed. Try again.`;
  const run = async (which: "main" | "check") => {
    setProblem(undefined);
    setPressing({ which, status: "loading" });
    const marked = t({ message: "Marked done", context: "a card's result" });
    const [done] = await Promise.all([
      attempt(async () =>
        which === "main" ? await thing.main.finish?.() : marked
      ),
      wait(durations.open),
    ]);
    if (!done.went) {
      // Nothing changed: the card stays as it was, what was typed in it
      // too, and says so; pressed again, it tries again.
      setPressing(undefined);
      setProblem(failed);
      return;
    }
    const result = done.value;
    if (result === undefined) {
      setPressing(undefined);
      return;
    }
    setPressing({ which, status: "success" });
    await wait(durations.arrive);
    change((was) => ({
      ...was,
      status: "done",
      at: new Date().toISOString(),
      result,
      working: false,
    }));
    setPressing(undefined);
    setUndoable(true);
  };
  const later = (result: string) => {
    change((was) => ({
      ...was,
      status: "later",
      at: new Date().toISOString(),
      result,
      working: false,
    }));
    setUndoable(true);
  };
  const reopen = () => {
    setUndoable(false);
    change((was) => ({
      ...was,
      status: "open",
      at: undefined,
      result: undefined,
    }));
  };
  return (
    <Card asChild padding="none">
      <li
        data-thing={thing.id}
        {...stylex.props(
          dayStyles.card,
          flash && dayStyles.flash,
          stylex.defaultMarker(),
          step !== undefined && arrival.rise(step)
        )}
      >
        <div {...stylex.props(dayStyles.stack)}>
          <Head
            lived={lived}
            onReopen={reopen}
            thing={thing}
            undoable={undoable}
          />
          <Fold open={open && !small} style={dayStyles.under}>
            <div {...stylex.props(dayStyles.body)}>
              {thing.body}
              <Foot
                report={(didFail) => {
                  setProblem(didFail ? failed : undefined);
                }}
                filled={filled}
                problem={problem}
                later={later}
                pressing={pressing}
                run={(which) => {
                  void run(which);
                }}
                thing={thing}
              />
            </div>
          </Fold>
        </div>
      </li>
    </Card>
  );
};

/** One row of the day's list: the tool's logo on a tile, or a check once done, and the title. */
const ListRow = ({
  thing,
  life,
  selected,
  onSelect,
  step,
}: {
  thing: Thing;
  life: Life;
  selected: boolean;
  onSelect: () => void;
  step?: number | undefined;
}) => {
  const done = life.status === "done";
  return (
    <li
      {...stylex.props(
        stylex.defaultMarker(),
        step !== undefined && arrival.row(step)
      )}
    >
      <Item active={selected} onClick={onSelect} size="sm">
        <ItemMedia>
          {done ? (
            <span {...stylex.props(dayStyles.tick)}>
              <DoneMark />
            </span>
          ) : (
            <BrandIcon
              decorative
              logo={thing.app.mark}
              name={thing.app.name}
              size="sm"
            />
          )}
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            <span
              {...stylex.props(
                dayStyles.rowTitle,
                selected && dayStyles.rowChosen,
                done && dayStyles.struck
              )}
            >
              {thing.title}
            </span>
          </ItemTitle>
        </ItemContent>
      </Item>
    </li>
  );
};

/** What Grasp read and where things stand, in its voice, as two sentences. */
const useStatus = (
  things: readonly Thing[],
  open: readonly Thing[],
  fallback: readonly Thing[] = things
): [string, string] => {
  const { t } = useLingui();
  // The tools of what waits first: what it read for today.
  const sources = [
    ...new Set([...open, ...things, ...fallback].map(({ app }) => app.name)),
  ].slice(0, 3);
  const checked = formatList(sources);
  const read = t`I checked ${checked}.`;
  if (open.length === 0) {
    return [read, t`Everything is done for today.`];
  }
  const count = open.length;
  // One to ten in words, as Grasp says them; more in figures.
  return [
    read,
    plural(count, {
      one: "One thing is ready for your review.",
      2: "Two things are ready for your review.",
      3: "Three things are ready for your review.",
      4: "Four things are ready for your review.",
      5: "Five things are ready for your review.",
      6: "Six things are ready for your review.",
      7: "Seven things are ready for your review.",
      8: "Eight things are ready for your review.",
      9: "Nine things are ready for your review.",
      10: "Ten things are ready for your review.",
      other: "# things are ready for your review.",
    }),
  ];
};

/** The day's things and their lives in the session. */
export const useDay = (day: LabDay, tools: ToolDay) => {
  const { t } = useLingui();
  const things = useThings(day, tools);
  const [lives, setLives] = dayStore.useValue(
    "day",
    Object.fromEntries(
      things.map((thing) => [
        thing.id,
        thing.doneAt === undefined
          ? { status: "open", working: false }
          : {
              status: "done",
              at: thing.doneAt,
              result: t({ message: "Marked done", context: "a card's result" }),
              working: false,
            },
      ])
    )
  );
  const lifeOf = (id: string): Life =>
    lives[id] ?? { status: "open", working: false };
  const livedOf = (id: string): Lived => ({
    life: lifeOf(id),
    change: (update) => {
      setLives((was) => ({
        ...was,
        [id]: update(was[id] ?? { status: "open", working: false }),
      }));
    },
  });
  return { things, lifeOf, livedOf };
};

/** The day, as Grasp drew it. */
/** Where in the view a card is "the one you are looking at": its top past this share of the view's height. */
const lookLine = 0.3;
/** How far past that line a card must go before the light moves to it, so it never flickers. */
const pastBy = 24;
/** How far someone scrolls from a picked card before the light follows the view again. */
const leaveBy = 48;

/** The element the day scrolls in: the pane, or the page. */
const scrollerOf = (from: HTMLElement): HTMLElement => {
  for (let at = from.parentElement; at !== null; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") {
      return at;
    }
  }
  return document.documentElement;
};

/**
 * The card you are looking at, kept as `selected`: the last card whose top
 * has passed a line near the top of the view, moved to only once it is a
 * little past it (or the one before once the current one is a little back
 * under it). A picked card holds the light until you scroll away from it.
 */
const useLookedAt = (
  stream: { current: HTMLUListElement | null },
  setSelected: (update: (was: string | undefined) => string | undefined) => void
) => {
  const picked = useRef<{ id: string; top?: number } | null>(null);
  useEffect(() => {
    const list = stream.current;
    if (list === null) {
      return () => {
        picked.current = null;
      };
    }
    const scroller = scrollerOf(list);
    let frame = 0;
    const follow = () => {
      frame = 0;
      const pin = picked.current;
      if (pin !== null) {
        if (
          pin.top === undefined ||
          Math.abs(scroller.scrollTop - pin.top) < leaveBy
        ) {
          return;
        }
        picked.current = null;
      }
      const view =
        scroller === document.documentElement
          ? { top: 0, height: window.innerHeight }
          : scroller.getBoundingClientRect();
      const line = view.top + view.height * lookLine;
      const cards = [...list.querySelectorAll<HTMLElement>("[data-thing]")];
      const tops = cards.map((card) => card.getBoundingClientRect().top);
      const passed = tops.findLastIndex((top) => top <= line);
      const under = Math.max(passed, 0);
      setSelected((was) => {
        const now = cards.findIndex((card) => card.dataset.thing === was);
        const next = cards[under]?.dataset.thing;
        if (now === -1 || now === under) {
          return next;
        }
        const goingDown = under > now;
        const far = goingDown
          ? (tops[under] ?? line) <= line - pastBy
          : (tops[now] ?? line) >= line + pastBy;
        return far ? next : was;
      });
    };
    const soon = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(follow);
      }
    };
    const settled = () => {
      const pin = picked.current;
      if (pin !== null && pin.top === undefined) {
        picked.current = { ...pin, top: scroller.scrollTop };
      }
    };
    const target = scroller === document.documentElement ? window : scroller;
    follow();
    target.addEventListener("scroll", soon, { passive: true });
    target.addEventListener("scrollend", settled);
    window.addEventListener("resize", soon);
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener("scroll", soon);
      target.removeEventListener("scrollend", settled);
      window.removeEventListener("resize", soon);
    };
  }, [stream, setSelected]);
  /** Holds the light on a picked card while the view moves to it. */
  return (id: string) => {
    picked.current = { id };
    // A card already in place moves nothing, so no scroll ends.
    setTimeout(() => {
      const pin = picked.current;
      if (pin?.id === id && pin.top === undefined) {
        const list = stream.current;
        picked.current = {
          id,
          top: list === null ? 0 : scrollerOf(list).scrollTop,
        };
      }
    }, durations.hold);
  };
};

/**
 * The list's foot, on one row: `more` (Show all), then what waits for
 * later as a pill that says how many; pressed, what waits unfolds under
 * the row, each with its tool, its title, when it comes back, and Bring
 * back. The pill only while something waits.
 */
const ListFoot = ({
  more,
  things,
  lifeOf,
  bringBack,
}: {
  more: ReactNode;
  things: readonly Thing[];
  lifeOf: (id: string) => Life;
  bringBack: (id: string) => void;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const count = things.length;
  // The last one brought back closes it, so the next one put off starts closed.
  if (count === 0 && open) {
    setOpen(false);
  }
  if (more === null && count === 0) {
    return null;
  }
  return (
    <>
      <div {...stylex.props(dayStyles.listFoot)}>
        {more}
        {count === 0 ? null : (
          <button
            aria-expanded={open}
            onClick={() => {
              setOpen((was) => !was);
            }}
            type="button"
            {...stylex.props(dayStyles.pill, arrival.fade, focusRing)}
          >
            <Icon icon={BellIcon} />
            {plural(count, { one: "# later", other: "# later" })}
          </button>
        )}
      </div>
      <Fold open={open} style={dayStyles.laterList}>
        <ul aria-label={t`For later`} {...stylex.props(dayStyles.list)}>
          {things.map((thing) => (
            <li key={thing.id}>
              <Item size="sm">
                <ItemMedia>
                  <BrandIcon
                    decorative
                    logo={thing.app.mark}
                    name={thing.app.name}
                    size="sm"
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{thing.title}</ItemTitle>
                  <ItemDescription>{lifeOf(thing.id).result}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    onClick={() => {
                      bringBack(thing.id);
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    {t({
                      message: "Bring back",
                      context: "puts a card off until later back on Home",
                    })}
                  </Button>
                </ItemActions>
              </Item>
            </li>
          ))}
        </ul>
      </Fold>
    </>
  );
};

/** The beats the list and the cards come in on: the visit's arrival, or a look again. */
type Beats = "arrive" | "settle";

export const DayView = ({
  day,
  tools,
  name,
}: {
  day: LabDay;
  tools: ToolDay;
  name: string | undefined;
}) => {
  const { t } = useLingui();
  const still = useReducedMotion();
  const { things: everything, lifeOf, livedOf } = useDay(day, tools);
  // What the person's preferences keep on Home, first what they put first
  // (preferences.ts): the intro, the list and the cards all say the same.
  // What is put off until later waits under the list instead.
  const { preferences } = usePreferences();
  const kept = arrange(everything, preferences).shown;
  const later = kept.filter(({ id }) => lifeOf(id).status === "later");
  // Finished at the last look again: after what still waits, until reopened.
  const [behind, setBehind] = useState<ReadonlySet<string>>(new Set());
  const last = (id: string) => behind.has(id) && lifeOf(id).status === "done";
  const here = kept.filter(({ id }) => lifeOf(id).status !== "later");
  const things = [
    ...here.filter(({ id }) => !last(id)),
    ...here.filter(({ id }) => last(id)),
  ];
  const open = things.filter(({ id }) => lifeOf(id).status === "open");
  const [read, waiting] = useStatus(things, open, everything);
  const [selected, setSelected] = useState<string>();
  const [flash, setFlash] = useState<string>();
  const stream = useRef<HTMLUListElement>(null);
  const hold = useLookedAt(stream, setSelected);
  const [all, setAll] = useState(false);
  // The arrival plays on the first showing of a visit only; a look again
  // plays it for the list and the cards.
  const [beats, setBeats] = useState<Beats | undefined>(() =>
    arrived ? undefined : "arrive"
  );
  const arriving = beats === "arrive";
  useEffect(() => {
    arrived = true;
  }, []);
  useEffect(() => {
    // Once everything has come in, its arrival is let go of.
    const timer =
      beats === undefined
        ? undefined
        : setTimeout(() => {
            setBeats(undefined);
          }, durations.work + durations.open);
    return () => {
      clearTimeout(timer);
    };
  }, [beats]);
  // While Grasp looks again: what was finished when it was pressed.
  const [looking, setLooking] = useState<ReadonlySet<string>>();
  useEffect(() => {
    const timer =
      looking === undefined
        ? undefined
        : setTimeout(() => {
            setBehind(looking);
            setLooking(undefined);
            setBeats("settle");
          }, lookFor);
    return () => {
      clearTimeout(timer);
    };
  }, [looking]);
  const lookAgain = () => {
    if (looking !== undefined) {
      return;
    }
    setLooking(
      new Set(
        things
          .filter(({ id }) => lifeOf(id).status === "done")
          .map(({ id }) => id)
      )
    );
  };
  useEffect(() => {
    const timer =
      flash === undefined
        ? undefined
        : setTimeout(() => {
            setFlash(undefined);
          }, durations.hold);
    return () => {
      clearTimeout(timer);
    };
  }, [flash]);
  const beat = (step: number) => (beats === undefined ? undefined : step);
  const pick = (id: string) => {
    hold(id);
    setSelected(id);
    setFlash(undefined);
    document.querySelector(`[data-thing="${id}"]`)?.scrollIntoView({
      block: "start",
      behavior: still ? "auto" : "smooth",
    });
    // The ring comes on the next frame, so a second pick lights it again.
    requestAnimationFrame(() => {
      setFlash(id);
    });
  };
  const bringBack = (id: string) => {
    livedOf(id).change((was) => ({
      ...was,
      status: "open",
      at: undefined,
      result: undefined,
    }));
  };
  const row = (thing: Thing, step: number | undefined) => (
    <ListRow
      key={thing.id}
      life={lifeOf(thing.id)}
      onSelect={() => {
        pick(thing.id);
      }}
      selected={selected === thing.id}
      step={step}
      thing={thing}
    />
  );
  const shown = things.slice(0, firstRows);
  const rest = things.slice(firstRows);
  return (
    <div {...stylex.props(homeStyles.frame)}>
      <div {...stylex.props(homeStyles.page)}>
        <div {...stylex.props(homeStyles.left)}>
          <div {...stylex.props(homeStyles.intro)}>
            <div {...stylex.props(arriving && arrival.rise(0))}>
              <Greeting name={name} />
            </div>
            <p {...stylex.props(homeStyles.said)}>
              <span {...stylex.props(arriving && arrival.rise(1))}>
                <Text as="span" color="muted" size="lg">
                  {read}
                </Text>
              </span>
              <span {...stylex.props(arriving && arrival.rise(1.6))}>
                <Text as="span" color="muted" size="lg">
                  {waiting}{" "}
                  <Link asChild>
                    <button
                      aria-disabled={looking !== undefined}
                      onClick={lookAgain}
                      type="button"
                      {...stylex.props(dayStyles.again)}
                    >
                      {looking === undefined
                        ? t({
                            message: "Look again",
                            context: "Grasp checks the connected apps again",
                          })
                        : t`Checking…`}
                    </button>
                  </Link>
                </Text>
              </span>
            </p>
          </div>
          <div>
            <ul
              aria-label={t`What needs you`}
              {...stylex.props(dayStyles.list)}
            >
              {shown.map((thing, index) => row(thing, beat(2.4 + index * 0.5)))}
              {rest.length === 0 ? null : (
                <Fold as="li" open={all}>
                  <ul {...stylex.props(dayStyles.list)}>
                    {rest.map((thing, index) => row(thing, index))}
                  </ul>
                </Fold>
              )}
            </ul>
            <ListFoot
              bringBack={bringBack}
              lifeOf={lifeOf}
              more={
                rest.length === 0 ? null : (
                  <button
                    aria-expanded={all}
                    onClick={() => {
                      setAll((was) => !was);
                    }}
                    type="button"
                    {...stylex.props(dayStyles.pill, focusRing)}
                  >
                    {all ? t`Show less` : t`Show all`}
                    <span
                      {...stylex.props(
                        dayStyles.chevron,
                        all && dayStyles.turned
                      )}
                    >
                      <Icon icon={ChevronDownIcon} />
                    </span>
                  </button>
                )
              }
              things={later}
            />
          </div>
        </div>
        <div {...stylex.props(dayStyles.cards)}>
          <TuneStatus />
          <ul
            aria-label={t`Today's cards`}
            ref={stream}
            {...stylex.props(dayStyles.stream)}
          >
            {things.map((thing, index) => (
              <ThingCard
                flash={flash === thing.id}
                key={thing.id}
                lived={livedOf(thing.id)}
                step={beat(3 + index * 0.6)}
                thing={thing}
              />
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
};

/**
 * Some of the day's cards alone, by id, as the day shows them (the Basis
 * board's after of each sub-flow); their state is the day's.
 */
export const DayCards = ({
  day,
  tools,
  ids,
  filled = false,
}: {
  day: LabDay;
  tools: ToolDay;
  ids: readonly string[];
  filled?: boolean;
}) => {
  const things = useThings(day, tools).filter(({ id }) => ids.includes(id));
  const [lives, setLives] = dayStore.useValue("day", {});
  const fresh: Life = { status: "open", working: true };
  return (
    <ul {...stylex.props(dayStyles.stream)}>
      {things.map((thing) => (
        <ThingCard
          key={thing.id}
          lived={{
            life: lives[thing.id] ?? fresh,
            change: (update) => {
              setLives((was) => ({
                ...was,
                [thing.id]: update(was[thing.id] ?? fresh),
              }));
            },
          }}
          filled={filled}
          thing={thing}
        />
      ))}
    </ul>
  );
};
