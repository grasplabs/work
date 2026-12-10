import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@grasp-os/ui/components/avatar";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Stepper } from "@grasp-os/ui/components/stepper";
import { Text } from "@grasp-os/ui/components/text";
import {
  CalendarIcon,
  CheckIcon,
  Icon,
  ListChecksIcon,
  SparklesIcon,
  VideoIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import { openChat } from "../../chat/chat-layout.ts";
import { useChatAsk, useGlobalChat } from "../../chat/global-chat.tsx";
import {
  AttioLogo,
  GoogleCalendarLogo,
  GoogleMeetLogo,
  SlackLogo,
} from "../../connections/brand-logos.ts";
import type { DraftBusy } from "../draft/day.tsx";
import { DraftText } from "../draft/draft.tsx";
import type { DraftStatus } from "../draft/draft.tsx";
import { ReplyDraft } from "../draft/email.tsx";
import type { ReplyDraftValue } from "../draft/email.tsx";
import { EventChangeDraft } from "../draft/event.tsx";
import type { EventDraftValue } from "../draft/event.tsx";
import { MessageDraft } from "../draft/message.tsx";
import type { MessageDraftValue } from "../draft/message.tsx";
import { TaskDraft } from "../draft/task.tsx";
import type { TaskDraftValue } from "../draft/task.tsx";
import { Pill } from "../pill.tsx";
import { DoneMark } from "./done-mark.tsx";
import { Fold } from "./fold.tsx";
import { Face, PeekLead, PeekOpen } from "./peek.tsx";
import { photoOf } from "./photos.ts";
import type { LabDay, LabDraft, LabPerson, LabPrep } from "./sample-cards.ts";
import { sessionStore } from "./session.ts";
import {
  AppPill,
  FigureHover,
  MeetPill,
  PeopleHover,
  PersonHover,
  SourcePill,
  TimePill,
} from "./sources.tsx";

// What each card of the Directions board holds (lab.tsx), the same in
// every direction: the work itself, as the chat shows a draft or an event,
// with the one action that does it. The drafts each send at once (and can
// be taken back), or open whole to read and change; the meeting is joined;
// the deal's plan is drafted with Grasp. A source stands as a pill beside
// the figure it backs, a link to the record itself.

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["4"] },
  // Media taller than a line, centred on the words' block.
  centred: { alignSelf: "center" },
  // A draft's row: its sender, subject and first line, cut at the end.
  oneLine: {
    display: "block",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  // A draft's line takes the room its action leaves, never its whole
  // length: the row keeps its action on the line however narrow.
  line: { flexBasis: 0, flexGrow: 1, minWidth: 0 },
  // An open draft stops clear of the chat's box floating over the page's foot.
  revealed: { scrollMarginBlockEnd: `calc(${space["24"]} + ${space["24"]})` },
  // The reply's first line, quieter than what it answers.
  preview: { color: colors.mutedForeground, fontWeight: font.weightNormal },
  // The row's words at the body's weight: no bold anywhere in a row.
  plain: { fontWeight: font.weightNormal },
  after: { marginInlineStart: space["2"] },
  trigger: { display: "inline-flex" },
  // The face over the row's press, so resting on it shows who it is.
  above: { position: "relative", zIndex: 1 },
  // A row behind the open reply: quieter, its action still at hand.
  dim: { opacity: 0.45 },
  // The open reply as its own card on the panel, a step from the rows.
  lifted: { marginBlock: space["2"] },
  // The open reply flat on the panel, with room above and below it.
  spaced: { marginBlock: space["4"] },
  // An inset panel: its padding the gap between a row's highlight and the
  // hairline (the list's own 4px, above and below), the same at its sides.
  inset: { paddingInline: space["1"] },
  insetPlain: { padding: space["3"] },
  lead: {
    display: "inline-flex",
    verticalAlign: "top",
    marginInlineEnd: space["1"],
  },
  failed: { color: colors.destructive, fontWeight: font.weightNormal },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

/** How many drafts the card shows before the rest open in place. */
const firstShown = 3;

/** Where a drafted reply stands in the card. */
export type Stage = "ready" | "sending" | "sent" | "failed" | "dismissed";

/** Its address, as the sample has none. */
const addressOf = (draft: LabDraft): string =>
  `${draft.from.split(" ")[0]?.toLowerCase() ?? ""}@${draft.company.toLowerCase().replaceAll(" ", "")}.example`;

/** What a sender's hover card holds: their 28px face, name, address, and top-right Open. */
export const SenderPeek = ({ draft }: { draft: LabDraft }) => {
  const { t } = useLingui();
  return (
    <PeekLead
      action={
        <PeekOpen ariaLabel={t`Open in Gmail`} href={draft.source.href} />
      }
      media={<Face name={draft.from} />}
      meta={addressOf(draft)}
      name={draft.from}
    />
  );
};

/** A sender's face; rested on, who they are, their address and company. */
export const FaceHover = ({ draft }: { draft: LabDraft }) => (
  <HoverCard openDelay={150}>
    <HoverCardTrigger
      href={draft.source.href}
      style={styles.trigger}
      variant="default"
    >
      <Avatar name={draft.from} size="sm">
        <AvatarImage src={photoOf(draft.from)} />
        <AvatarFallback />
      </Avatar>
    </HoverCardTrigger>
    <HoverCardContent width="content">
      <SenderPeek draft={draft} />
    </HoverCardContent>
  </HoverCard>
);

/**
 * One drafted reply: its sender, what it answers, its first line, and
 * Send; sent, Undo; failed, why in its place, with Edit and Try again.
 */
export const DraftRow = ({
  draft,
  stage,
  preview,
  problem,
  expanded,
  onSend,
  onUndo,
  onReview,
}: {
  draft: LabDraft;
  stage: Stage;
  /** The reply's first line as it stands now. */
  preview?: string;
  /** Why it wasn't sent, in place of its first line while it failed. */
  problem?: string | undefined;
  /** Whether the reply is open under the row. */
  expanded?: boolean;
  onSend: () => void;
  onUndo: () => void;
  onReview: () => void;
}) => {
  const { t } = useLingui();
  // Sent or failed, the row's line leads with it, where a cut line still
  // shows it, and its one action takes it back or tries again: the row
  // stays one line however narrow the card.
  const lead = () => {
    if (stage === "sent") {
      return (
        <span {...stylex.props(styles.lead)}>
          <DoneMark
            label={t({
              message: "Sent",
              context: "a drafted reply went out",
            })}
          />
        </span>
      );
    }
    if (stage === "failed") {
      return (
        <span {...stylex.props(styles.lead, styles.failed)}>
          {t({ message: "Not sent", context: "a drafted reply failed" })}
        </span>
      );
    }
    if (stage === "dismissed") {
      return (
        <span {...stylex.props(styles.lead, styles.preview)}>
          {t({ message: "Discarded", context: "a drafted reply thrown away" })}
        </span>
      );
    }
    return null;
  };
  const action = () => {
    if (stage === "sent") {
      return (
        <Button onClick={onUndo} size="xs" variant="ghost">
          {t({ message: "Undo", context: "takes a sent reply back" })}
        </Button>
      );
    }
    if (stage === "failed") {
      return (
        <>
          {/* Open, the reply is there to change: the card's footer tries again. */}
          {expanded === true ? null : (
            <Button onClick={onReview} size="xs" variant="ghost">
              {t({ message: "Edit", context: "opens a reply that failed" })}
            </Button>
          )}
          <Button onClick={onSend} size="xs" variant="outline">
            {t({
              message: "Try again",
              context: "a draft's main action failed",
            })}
          </Button>
        </>
      );
    }
    if (
      stage === "dismissed" ||
      (expanded === true && (stage === "ready" || stage === "sending"))
    ) {
      return null;
    }
    return (
      <Button
        onClick={onSend}
        size="xs"
        status={stage === "sending" ? "loading" : "idle"}
        variant="outline"
      >
        {t({ message: "Send", context: "sends a drafted reply" })}
      </Button>
    );
  };
  const line = preview ?? draft.preview;
  const failed = stage === "failed" && problem !== undefined;
  return (
    <Item active={expanded} onClick={onReview} size="sm">
      <ItemMedia style={styles.centred}>
        <span {...stylex.props(styles.trigger, styles.above)}>
          <FaceHover draft={draft} />
        </span>
      </ItemMedia>
      <ItemContent style={styles.line}>
        {/* The title is the row's press: the whole line opens the reply. */}
        <ItemTitle>
          <span {...stylex.props(styles.oneLine, styles.plain)}>
            {lead()}
            {draft.subject}
          </span>
        </ItemTitle>
        <ItemDescription>
          {/* Failed, why it wasn't sent stands where its first line was,
              said at once to a screen reader; whole, however long. */}
          {failed ? (
            <span role="alert">{problem}</span>
          ) : (
            <span {...stylex.props(styles.oneLine)}>{line}</span>
          )}
        </ItemDescription>
      </ItemContent>
      <ItemActions style={styles.centred}>{action()}</ItemActions>
    </Item>
  );
};

/** How long sending takes in the sample, before it says sent. */
const sendingFor = 900;

/** The sample's one reply that fails on its first send, to show failing and trying again. */
const failsFirst = "daan";

/**
 * Why Gmail didn't send a reply: its address bounced, or no reason given
 * (a refusal the send didn't explain).
 */
export type Failure = "bounced" | "unknown";

/** What a person reads for a reply Gmail didn't send: what happened, and what to do. */
export const useFailureWords = () => {
  const { t } = useLingui();
  return (failure: Failure): string =>
    failure === "bounced"
      ? t`Gmail didn't take it: the address bounced. Check it, then try again.`
      : t`Gmail didn't take it, so nothing was sent. Try again in a moment.`;
};

/**
 * A body parted from its sign-off: the last paragraph ("Groet,\nSanne")
 * stands as the signature under the message, muted, as grasplabs/ui's
 * reply shows it, so the name is said once.
 */
const signed = (body: string): { body: string; signature?: string } => {
  const at = body.lastIndexOf("\n\n");
  return at === -1
    ? { body }
    : { body: body.slice(0, at), signature: body.slice(at + 2) };
};

/** A drafted reply as the Draft family's ReplyDraft holds it, the mail it answers folded under it. */
export const replyOf = (draft: LabDraft, body: string): ReplyDraftValue => {
  const person = {
    name: draft.from,
    email: addressOf(draft),
    picture: photoOf(draft.from),
  };
  return {
    to: [person],
    subject: `Re: ${draft.subject}`,
    ...signed(body),
    attachments: draft.attachments,
    original: {
      from: person,
      at: "2026-12-01T08:12:00",
      text: draft.source.snippet,
    },
  };
};

/**
 * Brings an open draft into view, its foot clear of the chat's box: only
 * the one that opened where the person is looking. The same draft opens on
 * every board at once, and a copy far off the screen must not pull the
 * page to itself.
 */
const reveal = (node: HTMLElement | null) => {
  if (node === null) {
    return;
  }
  const { top, bottom } = node.getBoundingClientRect();
  if (top < window.innerHeight && bottom > 0) {
    node.scrollIntoView({ block: "nearest" });
  }
};

/** The reply's first line after its greeting, for its row. */
const previewOf = (body: string): string => {
  const lines = body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines[1] ?? lines[0] ?? "";
};

/** The time now, ISO, for a sent line. */
const now = () => new Date().toISOString();

/** Waits, as sending does in the sample. */
const wait = async (ms: number) => {
  // oxlint-disable-next-line promise/avoid-new -- setTimeout has no promise form in browsers
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

/** A drafted reply's life in the session: where it stands, the reply as changed, when it went. */
interface Reply {
  stage: Stage;
  value: ReplyDraftValue;
  doneAt?: string;
  failedOnce?: boolean;
  /** Why it failed, while it did. */
  failure?: Failure | undefined;
}

/** The reply open in a day's card, by card, so its footer can send it. */
const openStore = sessionStore<string | null>();

/** The replies in the session, by card; and how far Send all is. */
const replyStore = sessionStore<Record<string, Reply>>();
const batchStore = sessionStore<{ at: number; of: number } | null>();

/** Each draft's reply in the session, first as Grasp drafted it. */
const repliesOf = (drafts: readonly LabDraft[]): Record<string, Reply> =>
  Object.fromEntries(
    drafts.map((draft) => [
      draft.id,
      { stage: "ready", value: replyOf(draft, draft.body) },
    ])
  );

/**
 * The drafted replies' life in the session, shared by the card's body and
 * a footer that sends them all: each reply, sending one, sending all one
 * after another, and the words for both.
 */
export const useReplies = (drafts: LabDay["drafts"]) => {
  const { t } = useLingui();
  const key = `replies:${drafts.id}`;
  const [replies, setReplies, repliesNow] = replyStore.useValue(
    key,
    repliesOf(drafts.items)
  );
  const [batch, setBatch] = batchStore.useValue(key, null);
  // What the reply is now, after an await: the session's, not this render's.
  const replyFor = (id: string): Reply | undefined => repliesNow()[id];
  const change = (id: string, next: Partial<Reply>) => {
    setReplies((was) => {
      const reply = was[id];
      return reply === undefined
        ? was
        : { ...was, [id]: { ...reply, ...next } };
    });
  };
  /** Sends one: sending, then sent; the sample's one failing reply fails the first time. */
  const send = async (id: string) => {
    // Already on its way or gone (sent by hand while Send all ran, or
    // pressed twice): it is not sent again.
    const stage = replyFor(id)?.stage;
    if (stage !== "ready" && stage !== "failed") {
      return;
    }
    change(id, { stage: "sending" });
    await wait(sendingFor);
    if (id === failsFirst && replyFor(id)?.failedOnce !== true) {
      change(id, { stage: "failed", failedOnce: true, failure: "bounced" });
      return;
    }
    change(id, { stage: "sent", doneAt: now(), failure: undefined });
  };
  // What is left to send: the ready ones and the ones that failed.
  const left = drafts.items.filter(({ id }) => {
    const stage = replies[id]?.stage;
    return stage === "ready" || stage === "failed";
  });
  const count = left.length;
  const failed = left.some(({ id }) => replies[id]?.stage === "failed");
  const sendAll = async () => {
    const ids = left.map(({ id }) => id);
    for (const [index, id] of ids.entries()) {
      setBatch(() => ({ at: index + 1, of: ids.length }));
      // oxlint-disable-next-line no-await-in-loop -- one after another, as the person sees them go
      await send(id);
    }
    setBatch(() => null);
    // How many went, and whether any is still waiting (Gmail refused it).
    const after = repliesNow();
    return {
      sent: drafts.items.filter(({ id }) => after[id]?.stage === "sent").length,
      waiting: drafts.items.some(({ id }) => after[id]?.stage === "failed"),
    };
  };
  const sendingWords = ({ at: place, of: total }: { at: number; of: number }) =>
    t`Sending ${place} of ${total}`;
  // After one failed, what is left, not all: they didn't all go.
  const sendAllWords = (total: number) => {
    if (failed) {
      return plural(total, {
        one: "Send # remaining",
        other: "Send # remaining",
      });
    }
    return total === 1
      ? t({ message: "Send it", context: "sends the last drafted reply" })
      : t`Send all ${total}`;
  };
  const [opened, setOpened] = openStore.useValue(key, null);
  return {
    replies,
    change,
    send,
    sendAll,
    opened,
    open: (id: string | null) => {
      setOpened(() => id);
    },
    count,
    batch,
    sendingWords,
    sendAllWords,
  };
};

/**
 * A card's quiet inset panel. A list in it keeps its own 4px above and
 * below each row; the panel gives the same 4px at its sides, so a row's
 * highlight stands as far from the panel's edge as from a hairline.
 * Other content (a stepper) gets the panel's plain inset.
 */
export const Inset = ({
  children,
  plain = false,
}: {
  children: ReactNode;
  plain?: boolean;
}) => (
  <Card padding="none" size="sm" variant="outline">
    <div {...stylex.props(plain ? styles.insetPlain : styles.inset)}>
      {children}
    </div>
  </Card>
);

/**
 * The morning's drafted replies: a compact row each, which opens the
 * reply itself (the Draft family's ReplyDraft) under it, to change every
 * field in place; each sends from its row or the card's footer, sending
 * then sent with Undo, or failed with why and Try again. The card's
 * footer sends them all, one after another. What the person changed and
 * sent stays for the session.
 */
export const DraftsBody = ({ drafts }: { drafts: LabDay["drafts"] }) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const failureWords = useFailureWords();
  const { replies, change, send, opened, open } = useReplies(drafts);
  const first = drafts.items.slice(0, firstShown);
  const others = drafts.items.slice(firstShown);
  // A reply that wasn't sent never hides behind "+2 more": it needs the
  // person, so the rest show with it.
  const shown = all || others.some(({ id }) => replies[id]?.stage === "failed");
  const more = shown ? 0 : others.length;
  /** A draft's row, and its reply growing open under it. */
  const entry = (draft: (typeof drafts.items)[number]) => {
    const reply = replies[draft.id];
    const stage = reply?.stage ?? "ready";
    const expanded = opened === draft.id;
    const problem =
      stage === "failed"
        ? failureWords(reply?.failure ?? "unknown")
        : undefined;
    return (
      <Fragment key={draft.id}>
        <DraftRow
          draft={draft}
          expanded={expanded}
          onReview={() => {
            open(expanded ? null : draft.id);
          }}
          onSend={() => {
            void send(draft.id);
          }}
          onUndo={() => {
            change(draft.id, { stage: "ready" });
          }}
          preview={previewOf(reply?.value.body ?? draft.body)}
          problem={problem}
          stage={stage}
        />
        {reply === undefined ? null : (
          // Escape folds the reply back into its row; Mod+Enter sends it.
          <Fold
            as="li"
            onOpened={reveal}
            open={expanded}
            style={[styles.revealed, styles.lifted]}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                // Back to the row it opened from.
                event.currentTarget.previousElementSibling
                  ?.querySelector<HTMLElement>("[data-row-press]")
                  ?.focus();
                open(null);
              } else if (
                event.key === "Enter" &&
                (event.metaKey || event.ctrlKey) &&
                (stage === "ready" || stage === "failed")
              ) {
                event.preventDefault();
                void send(draft.id);
              }
            }}
          >
            <ReplyDraft
              doneAt={reply.doneAt}
              draft={reply.value}
              fill
              footless
              onDismiss={() => {
                change(draft.id, { stage: "dismissed" });
              }}
              onDraftChange={(next) => {
                change(draft.id, { value: next });
              }}
              onRestore={() => {
                change(draft.id, { stage: "ready" });
              }}
              onSend={async () => {
                await send(draft.id);
              }}
              onUndo={() => {
                change(draft.id, { stage: "ready" });
              }}
              problem={problem}
              status={stage}
            />
          </Fold>
        )}
      </Fragment>
    );
  };
  return (
    <div {...stylex.props(styles.stack)}>
      <Inset>
        {/* One list: the rest join it once shown, so a closed part never
            leaves a separator of its own behind. */}
        <ItemGroup aria-label={drafts.title} separated>
          {first.map((draft) => entry(draft))}
          {shown ? others.map((draft) => entry(draft)) : null}
        </ItemGroup>
      </Inset>
      {more === 0 ? null : (
        <div {...stylex.props(styles.row)}>
          <Button
            onClick={() => {
              setAll(true);
            }}
            variant="ghost"
          >
            {t`+${more} more`}
          </Button>
        </div>
      )}
    </div>
  );
};

/** A point to bring, where Grasp read it, and that source's pill. */
export const PrepRow = ({ point }: { point: LabPrep }) => (
  <Item size="xs">
    <ItemContent>
      {/* The body's weight: the source pill at its end says where it was read. */}
      <ItemTitle>
        <span {...stylex.props(styles.plain)}>{point.text}</span>
      </ItemTitle>
    </ItemContent>
    <ItemActions style={styles.centred}>
      <SourcePill source={point.source} />
    </ItemActions>
  </Item>
);

/**
 * A person, large, with what they care about. The face is taller than a
 * line, so it stands centred on the words' block (the board's row rule,
 * basis-rows.tsx), not on the name's line, which left it riding high.
 */
export const PersonRow = ({ person }: { person: LabPerson }) => (
  <Item size="sm">
    <ItemMedia style={styles.centred}>
      <PersonHover person={person} size="lg" />
    </ItemMedia>
    <ItemContent>
      <ItemTitle>{person.name}</ItemTitle>
      <ItemDescription>{person.cares}</ItemDescription>
    </ItemContent>
  </Item>
);

/** The sample's day: today, in Amsterdam. */
const today = "2026-12-01";
const zone = "Europe/Amsterdam";
const at = (time: string) => `${today}T${time}:00+01:00`;

/** Each guest's busy time that day, by their place in the meeting. */
const busyOf: readonly (readonly DraftBusy[])[] = [
  [
    { start: at("09:00"), end: at("10:00") },
    { start: at("14:00"), end: at("15:00") },
  ],
  [
    { start: at("09:30"), end: at("10:00") },
    { start: at("12:30"), end: at("13:30") },
  ],
  [
    { start: at("09:30"), end: at("10:00") },
    { start: at("12:30"), end: at("13:30") },
  ],
];

/** The meeting as the calendar holds it, for the event's draft. */
const eventOf = (meeting: LabDay["meeting"]): EventDraftValue => ({
  title: meeting.name,
  start: at("11:00"),
  end: at("11:30"),
  people: meeting.people.map((person, index) => ({
    name: person.name,
    picture: photoOf(person.name),
    you: index === meeting.people.length - 1,
    busy: busyOf[index] ?? [],
  })),
  call: {
    label: "Google Meet",
    mark: (
      <BrandIcon
        decorative
        logo={GoogleMeetLogo}
        name="Google Meet"
        size="xs"
        tile={false}
      />
    ),
  },
});

/** Whether a change leaves the event as it was: the same time and the same guests. */
const unchanged = (a: EventDraftValue, b: EventDraftValue) =>
  a.title === b.title &&
  a.start === b.start &&
  a.end === b.end &&
  a.people.map(({ name }) => name).join(",") ===
    b.people.map(({ name }) => name).join(",");

/** The meeting's life in the session: as the calendar has it, a change being made, and what Undo brings back. */
interface Meeting {
  current: EventDraftValue;
  working: EventDraftValue;
  before?: EventDraftValue;
  status: DraftStatus;
  doneAt?: string;
  /** The change open under the meeting. */
  moving?: boolean;
}

/** The meeting in the session, by its title. */
const meetingStore = sessionStore<Meeting>();

/** The meeting as it starts in the session: as the calendar holds it, nothing changed. */
const freshMeeting = (meeting: LabDay["meeting"]): Meeting => {
  const first = eventOf(meeting);
  return { current: first, working: first, status: "ready" };
};

/** When the meeting starts as the calendar has it now: "11:00", or "12:30" once moved. */
export const useMeetingClock = (meeting: LabDay["meeting"]): string => {
  const { i18n } = useLingui();
  const [state] = meetingStore.useValue(meeting.id, freshMeeting(meeting));
  return new Intl.DateTimeFormat(i18n.locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: zone,
  }).format(new Date(state.current.start));
};

/** The meeting's title with its time as the calendar has it now: "Van Dijk renewal at 12:30". */
export const useMeetingTitle = (meeting: LabDay["meeting"]): string => {
  const { t } = useLingui();
  const clock = useMeetingClock(meeting);
  const { name } = meeting;
  return t({ message: `${name} at ${clock}`, context: "a meeting's title" });
};

/** The meeting's time as its pill says it: "11:30 – 12:00 · 30 min". */
const useSpan = () => {
  const { i18n } = useLingui();
  return ({ start, end }: EventDraftValue) => {
    const clock = new Intl.DateTimeFormat(i18n.locale, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: zone,
    });
    const minutes = Math.round((Date.parse(end) - Date.parse(start)) / 60_000);
    return `${clock.format(new Date(start))} – ${clock.format(new Date(end))} · ${minutes} min`;
  };
};

/** Asks Grasp in the chat's own box: the question written there, the chat open, to send or change. */
const AskGrasp = ({ question }: { question: string }) => {
  const { t } = useLingui();
  const chat = useGlobalChat();
  return (
    <Button
      onClick={() => {
        chat.composer.onText(question);
        openChat();
      }}
      variant="outline"
    >
      <Icon icon={SparklesIcon} />
      {t({ message: "Ask Grasp", context: "writes a question in the chat" })}
    </Button>
  );
};

/**
 * The meeting: when, where and who as pills, what to bring with where
 * Grasp read it, and its ways in: Join, Move (the Draft family's event
 * change in place: the day with everyone's busy time and what a new
 * time runs into, the guests to add or take off, Save and Undo), and
 * Ask Grasp, which writes the question in the chat's box.
 */
export const MeetingBody = ({
  meeting,
  bare = false,
}: {
  meeting: LabDay["meeting"];
  /** In a frame whose footer joins and asks: Move alone here. */
  bare?: boolean;
}) => {
  const { t } = useLingui();
  const span = useSpan();
  const [state, setState] = meetingStore.useValue(
    meeting.id,
    freshMeeting(meeting)
  );
  const title = useMeetingTitle(meeting);
  const moving = state.moving === true;
  const setMoving = (next: boolean) => {
    setState((was) => ({ ...was, moving: next }));
  };
  const { current, working, status } = state;
  const shown = {
    ...meeting,
    span: span(current),
    // Who comes now: the meeting's people still on it, and whoever was added.
    people: current.people.map(
      ({ name }) =>
        meeting.people.find((person) => person.name === name) ?? {
          name,
          role: "",
          cares: "",
          lastMail: "",
          href: meeting.calendarHref,
          mailHref: meeting.calendarHref,
          // Just invited: no answer yet.
          rsvp: "none" as const,
        }
    ),
  };
  const save = async () => {
    setState((was) => ({ ...was, status: "sending" }));
    await wait(sendingFor);
    setState((was) => ({
      ...was,
      before: was.current,
      current: was.working,
      status: "sent",
      doneAt: now(),
    }));
  };
  return (
    <div {...stylex.props(styles.stack)}>
      <div {...stylex.props(styles.row)}>
        <TimePill meeting={shown} />
        <PeopleHover
          href={meeting.calendarHref}
          meeting={meeting.title}
          people={shown.people}
        />
      </div>
      <Inset>
        <ItemGroup aria-label={t`What to bring`} separated>
          {meeting.prep.map((point) => (
            <PrepRow key={point.text} point={point} />
          ))}
        </ItemGroup>
      </Inset>
      <Fold onOpened={reveal} open={moving} style={styles.revealed}>
        <EventChangeDraft
          fill
          footless={bare}
          headless={bare}
          doneAt={state.doneAt}
          draft={working}
          mainHeld={
            status === "ready" && unchanged(working, current)
              ? t`Change the time or the guests first`
              : undefined
          }
          mark={
            <BrandIcon
              decorative
              logo={GoogleCalendarLogo}
              name="Google Calendar"
              size="xs"
              tile={false}
            />
          }
          onDismiss={() => {
            setState((was) => ({ ...was, working: was.current }));
            setMoving(false);
          }}
          onOpen={() => {
            window.open(meeting.calendarHref, "_blank", "noopener,noreferrer");
          }}
          onDraftChange={(next) => {
            setState((was) => ({ ...was, working: next }));
          }}
          onSave={save}
          onUndo={() => {
            setState((was) => ({
              ...was,
              current: was.before ?? was.current,
              working: was.before ?? was.current,
              before: undefined,
              status: "ready",
            }));
          }}
          status={status}
          timeZone={zone}
          was={status === "sent" ? (state.before ?? current) : current}
        />
      </Fold>
      {/* On the day the card's own foot holds these: no empty row here. */}
      {bare ? null : (
        <div {...stylex.props(styles.row)}>
          <Button asChild>
            <a
              href={meeting.joinHref}
              rel="noopener noreferrer"
              target="_blank"
            >
              <Icon icon={VideoIcon} />
              {t({ message: "Join", context: "joins a video meeting" })}
            </a>
          </Button>
          <Button
            aria-expanded={moving}
            onClick={() => {
              setMoving(!moving);
              if (status === "sent") {
                setState((was) => ({ ...was, status: "ready" }));
              }
            }}
            variant="outline"
          >
            <Icon icon={CalendarIcon} />
            {t({
              message: "Move",
              context: "changes a meeting's time or guests",
            })}
          </Button>
          <AskGrasp
            question={t`Help me prepare for ${title}: what to bring, and what each person still waits on.`}
          />
        </div>
      )}
    </div>
  );
};

/**
 * The meeting as the story so far: the people large, with what each
 * cares about; then the relationship from the first call to today, each
 * moment with where it is written.
 */
export const MeetingStory = ({ meeting }: { meeting: LabDay["meeting"] }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.stack)}>
      <div {...stylex.props(styles.row)}>
        <TimePill meeting={meeting} />
        <MeetPill href={meeting.joinHref} />
      </div>
      <ItemGroup aria-label={t`Who comes`}>
        {meeting.people
          .filter(({ lastMail }) => lastMail !== "")
          .map((person) => (
            <PersonRow key={person.name} person={person} />
          ))}
      </ItemGroup>
      <Stepper
        aria-label={t`The story so far`}
        orientation="vertical"
        steps={meeting.story.map((moment) => ({
          label: moment.label,
          description: (
            <span {...stylex.props(styles.row)}>
              <Text as="span" color="muted" size="sm">
                {moment.when}
              </Text>
              <SourcePill source={moment.source} />
            </span>
          ),
        }))}
        value={meeting.story.length - 1}
      />
      <div {...stylex.props(styles.row)}>
        <Button asChild>
          <a href={meeting.joinHref} rel="noopener noreferrer" target="_blank">
            <Icon icon={VideoIcon} />
            {t({ message: "Join", context: "joins a video meeting" })}
          </a>
        </Button>
      </div>
    </div>
  );
};

/** The deal's life in the session: where onboarding stands, what Undo brings back, and the task. */
interface Deal {
  at: number;
  before?: number;
  task: TaskDraftValue;
  taskStatus: DraftStatus;
  taskAt?: string;
  /** The task open under the deal. */
  tasking?: boolean;
}

/** The deal in the session, by its title. */
const dealStore = sessionStore<Deal>();

/**
 * The deal: its figure, with where it came from on rest, its facts, and
 * where onboarding stands, which any step changes (saved to Attio, with
 * Undo); a task to add (the Draft family's TaskDraft: its name, when it
 * is due, who does it and a note, in place); and the plan, drafted with
 * Grasp.
 */
export const DealBody = ({
  deal,
  bare = false,
}: {
  deal: LabDay["deal"];
  /** In a frame whose footer drafts the plan. */
  bare?: boolean;
}) => {
  const { t } = useLingui();
  const chat = useChatAsk();
  const [state, setState] = dealStore.useValue(deal.id, {
    at: deal.at,
    task: {
      title: t`Send Noord Freight the onboarding plan`,
      due: "2026-12-03",
      people: [
        {
          name: "Sanne de Wit",
          picture: photoOf("Sanne de Wit"),
          you: true,
        },
      ],
      note: t`Joost asked for it by Thursday.`,
    },
    taskStatus: "ready",
  });
  const tasking = state.tasking === true;
  const setTasking = (next: boolean) => {
    setState((was) => ({ ...was, tasking: next }));
  };
  const step = deal.steps[state.at] ?? "";
  return (
    <div {...stylex.props(styles.stack)}>
      <div {...stylex.props(styles.row)}>
        <FigureHover source={deal.amountSource}>
          <AppPill kind={deal.amountSource.kind} value={deal.amount}>
            {deal.amountLabel}
          </AppPill>
        </FigureHover>
        <Pill lead={{ icon: CheckIcon }} tone="success">
          {deal.stage}
        </Pill>
        {/* The facts as one quiet line: two pills say the deal, no more. */}
        <Text as="span" color="muted" size="sm">
          {deal.facts
            .map(({ label, value }) => `${label} ${value}`)
            .join(" · ")}
        </Text>
      </div>
      <Inset plain>
        <Stepper
          aria-label={t`Onboarding`}
          onValueChange={(index) => {
            if (index !== state.at) {
              setState((was) => ({ ...was, at: index, before: was.at }));
            }
          }}
          reached={deal.steps.length - 1}
          steps={deal.steps.map((label) => ({ label }))}
          value={state.at}
        />
        {state.before === undefined ? null : (
          <div {...stylex.props(styles.row)}>
            <output>
              <Text as="span" color="muted" size="sm">
                {t`Onboarding moved to ${step} in Attio.`}
              </Text>
            </output>
            <Button
              onClick={() => {
                setState((was) => ({
                  ...was,
                  at: was.before ?? was.at,
                  before: undefined,
                }));
              }}
              size="xs"
              variant="ghost"
            >
              {t({ message: "Undo", context: "takes a change back" })}
            </Button>
          </div>
        )}
      </Inset>
      <Fold onOpened={reveal} open={tasking} style={styles.revealed}>
        <TaskDraft
          fill
          footless={bare}
          doneAt={state.taskAt}
          draft={state.task}
          mark={
            <BrandIcon
              decorative
              logo={AttioLogo}
              name="Attio"
              size="xs"
              tile={false}
            />
          }
          onAdd={async () => {
            setState((was) => ({ ...was, taskStatus: "sending" }));
            await wait(sendingFor);
            setState((was) => ({
              ...was,
              taskStatus: "sent",
              taskAt: now(),
            }));
          }}
          onDismiss={() => {
            setState((was) => ({ ...was, taskStatus: "dismissed" }));
          }}
          onDraftChange={(task) => {
            setState((was) => ({ ...was, task }));
          }}
          onRestore={() => {
            setState((was) => ({ ...was, taskStatus: "ready" }));
          }}
          onUndo={() => {
            setState((was) => ({ ...was, taskStatus: "ready" }));
          }}
          status={state.taskStatus}
          timeZone={zone}
        />
      </Fold>
      {/* On the day the card's foot holds these; an empty row would leave its gap. */}
      {bare ? null : (
        <div {...stylex.props(styles.row)}>
          {chat === undefined ? null : (
            <Button
              onClick={() => {
                void chat(deal.ask);
              }}
            >
              {t({
                message: "Draft the plan",
                context: "asks Grasp to draft an onboarding plan",
              })}
            </Button>
          )}
          <Button
            aria-expanded={tasking}
            onClick={() => {
              setTasking(!tasking);
            }}
            variant="outline"
          >
            <Icon icon={ListChecksIcon} />
            {t({ message: "Add a task", context: "opens a task to add" })}
          </Button>
        </div>
      )}
    </div>
  );
};

/** The message's life in the session: its words as changed, where it stands, when it went. */
interface Message {
  value: MessageDraftValue;
  status: DraftStatus;
  doneAt?: string;
}

/** The channel message in the session, by its title. */
const messageStore = sessionStore<Message>();

/**
 * A message Grasp drafted for a channel: the Draft family's MessageDraft,
 * the channel a chip with Slack's mark, the words changed in place, Send
 * message, then Undo; Discard, then Restore.
 */
export const MessageBody = ({ message }: { message: LabDay["message"] }) => {
  const slack = (
    <BrandIcon
      decorative
      logo={SlackLogo}
      name="Slack"
      size="xs"
      tile={false}
    />
  );
  const [state, setState] = messageStore.useValue(message.id, {
    value: { to: { name: message.channel }, text: message.text },
    status: "ready",
  });
  return (
    <MessageDraft
      doneAt={state.doneAt}
      draft={{ ...state.value, to: { ...state.value.to, mark: slack } }}
      fill
      onDismiss={() => {
        setState((was) => ({ ...was, status: "dismissed" }));
      }}
      onDraftChange={(next) => {
        setState((was) => ({
          ...was,
          value: { to: { name: next.to.name }, text: next.text },
        }));
      }}
      onRestore={() => {
        setState((was) => ({ ...was, status: "ready" }));
      }}
      onSend={async () => {
        setState((was) => ({ ...was, status: "sending" }));
        await wait(sendingFor);
        setState((was) => ({ ...was, status: "sent", doneAt: now() }));
      }}
      onUndo={() => {
        setState((was) => ({ ...was, status: "ready" }));
      }}
      status={state.status}
      timeZone={zone}
    />
  );
};

/**
 * The channel message in a frame whose footer sends it: where it goes as
 * the Draft family's chip, and its words, changed in place.
 */
export const MessageEdit = ({ message }: { message: LabDay["message"] }) => {
  const { t } = useLingui();
  const [state, setState] = messageStore.useValue(message.id, {
    value: { to: { name: message.channel }, text: message.text },
    status: "ready",
  });
  return (
    <div {...stylex.props(styles.stack)}>
      <div {...stylex.props(styles.row)}>
        <Text as="span" color="muted" size="sm">
          {t({ message: "To", context: "where a chat message goes" })}
        </Text>
        <Pill lead={{ logo: SlackLogo, name: "Slack" }}>
          {state.value.to.name}
        </Pill>
      </div>
      <Inset plain>
        <DraftText
          label={t({ message: "Message", context: "a chat message's words" })}
          onValueChange={(text) => {
            setState((was) => ({ ...was, value: { ...was.value, text } }));
          }}
          value={state.value.text}
        />
      </Inset>
    </div>
  );
};

/**
 * The meeting's change run from a frame's footer: whether it is open and
 * being changed, opening and closing it, whether anything changed, and
 * saving it.
 */
export const useMeetingMove = (meeting: LabDay["meeting"]) => {
  const [state, setState] = meetingStore.useValue(
    meeting.id,
    freshMeeting(meeting)
  );
  const moving = state.moving === true;
  return {
    moving,
    /** The footer is the change's while it can still be saved. */
    flow: moving && state.status !== "sent",
    unchanged: unchanged(state.working, state.current),
    saving: state.status === "sending",
    toggle: () => {
      setState((was) => ({
        ...was,
        moving: was.moving !== true,
        working: was.current,
        status: was.status === "sent" ? "ready" : was.status,
      }));
    },
    save: async () => {
      setState((was) => ({ ...was, status: "sending" }));
      await wait(sendingFor);
      setState((was) => ({
        ...was,
        before: was.current,
        current: was.working,
        status: "sent",
        doneAt: now(),
      }));
    },
  };
};

/** The deal's task run from a frame's footer: open, closing it, and adding it. */
export const useDealTask = (deal: LabDay["deal"]) => {
  const { t } = useLingui();
  const [state, setState] = dealStore.useValue(deal.id, {
    at: deal.at,
    task: {
      title: t`Send Noord Freight the onboarding plan`,
      due: "2026-12-03",
      people: [
        {
          name: "Sanne de Wit",
          picture: photoOf("Sanne de Wit"),
          you: true,
        },
      ],
      note: t`Joost asked for it by Thursday.`,
    },
    taskStatus: "ready",
  });
  const tasking = state.tasking === true;
  return {
    tasking,
    flow:
      tasking &&
      (state.taskStatus === "ready" || state.taskStatus === "failed"),
    adding: state.taskStatus === "sending",
    toggle: () => {
      setState((was) => ({
        ...was,
        tasking: was.tasking !== true,
        taskStatus: was.taskStatus === "sent" ? "ready" : was.taskStatus,
      }));
    },
    add: async () => {
      setState((was) => ({ ...was, taskStatus: "sending" }));
      await wait(sendingFor);
      setState((was) => ({ ...was, taskStatus: "sent", taskAt: now() }));
    },
  };
};
