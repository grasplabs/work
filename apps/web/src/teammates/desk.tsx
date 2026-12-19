import type {
  List,
  Profile as OpenTeammate,
  Public as Teammate,
  Request as OwnRequest,
} from "@grasp-os/shared/teammates";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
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
import { Icon, InfoIcon } from "@grasp-os/ui/lib/icons";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { usePagePanelShown } from "../frame/page-panel.tsx";
import { LoadingLines } from "../frame/page-states.tsx";
import { layout, prose, surface } from "../home/home-mail-styles.ts";
import { mailTime } from "../home/home-mail-words.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import type { Writer } from "./checking.tsx";
import { Composer, requestTo } from "./composer.tsx";
import { DraftBody, Writing } from "./draft-body.tsx";
import { useCopied, useStands } from "./draft-words.ts";
import type { Thread } from "./draft-words.ts";
import { useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { usePages } from "./pages.tsx";
import { Face, Failed } from "./parts.tsx";
import { Running } from "./running.tsx";
import { letGo, send, useSending } from "./sending.ts";
import type { Sending } from "./sending.ts";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import { useDraft } from "./use-draft.ts";
import { RequestRows } from "./work-rows.tsx";

// One teammate and its work, as a conversation: what was asked of it, the
// oldest first, what it wrote to each, and the box to give it more. One
// piece of work is open at a time, in its own place; the others are a line.
// A colleague who may only give it work has its face there, and what became
// of what they asked.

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
  work: { gap: space["3"] },
  foot: { paddingInline: space["4"], paddingBlockEnd: space["4"] },
  room: {
    alignItems: "center",
    justifyContent: "center",
    flexGrow: 1,
    gap: space["4"],
    padding: space["4"],
    overflowY: "auto",
    textAlign: "center",
  },
  asked: { gap: space["2"], padding: space["4"] },
  askedHead: { justifyContent: "space-between", flexWrap: "wrap" },
  head: { paddingBlock: space["3"] },
  names: { gap: "0.125rem" },
  to: { overflowWrap: "anywhere" },
  more: { alignSelf: "center" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  bar: {
    justifyContent: "space-between",
    flexWrap: "wrap",
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    backgroundColor: colors.muted,
  },
  about: {
    gap: space["6"],
    paddingBlock: space["6"],
    paddingInline: space["4"],
  },
  card: {
    alignItems: "center",
    gap: space["4"],
    padding: space["6"],
    textAlign: "center",
  },
  words: { alignItems: "center", gap: space["1"] },
});

/** What was asked, as it was asked: the customer's message or the person's own words. */
const Asked = ({
  who,
  at,
  text,
}: {
  who: string;
  at: string;
  text: string;
}) => {
  const now = useMinute();
  return (
    <section
      aria-label={who}
      {...stylex.props(look.stack, surface.block, surface.raised, styles.asked)}
    >
      <span
        {...stylex.props(look.row, look.tiny, look.muted, styles.askedHead)}
      >
        <span>{who}</span>
        <time dateTime={at}>{mailTime(at, now)}</time>
      </span>
      <p {...stylex.props(prose.text)}>{text}</p>
    </section>
  );
};

/** Whom the reply goes to and what it is about, with how it stands. */
const Head = ({
  subject,
  contact,
  end,
}: {
  subject: string;
  contact: string | null;
  end: ReactNode;
}) => (
  <div {...stylex.props(layout.row, layout.edge, styles.head)}>
    <Face name={contact ?? "?"} />
    <div {...stylex.props(look.stack, look.grow, styles.names)}>
      <Heading level={2} size="2xs">
        {subject}
      </Heading>
      {contact === null ? null : (
        <span {...stylex.props(look.tiny, look.muted, styles.to)}>
          <Trans>To {contact}</Trans>
        </span>
      )}
    </div>
    {end}
  </div>
);

/** The one piece of work that is open: what was asked, and the draft under it. */
const OpenWork = ({
  thread,
  teammateId,
  generation,
  writer,
  you,
  onSettled,
}: Pick<OpenTeammate, "generation" | "teammateId"> & {
  thread: Thread;
  writer: Writer;
  you: string;
  /** It was finished or dismissed, here or by someone else, or came back. */
  onSettled: () => void;
}) => {
  const { t } = useLingui();
  const stands = useStands();
  const { draftId, subject, contact } = thread;
  const read = useDraft({ teammateId, generation, draftId });
  const { card } = read;
  const whom = contact ?? subject;
  let who = t`Asked by someone who left`;
  if (card?.requester?.userId === you) {
    who = t`You asked`;
  } else if (typeof card?.requester?.name === "string") {
    const { name } = card.requester;
    who = t`Asked by ${name}`;
  }
  const { words, variant } = stands(card ?? thread);
  return (
    <div {...stylex.props(look.stack, styles.work)}>
      {card === undefined ? null : (
        <Asked at={card.requestedAt} text={card.task} who={who} />
      )}
      <article aria-label={t`Reply to ${whom}`} {...stylex.props(surface.tray)}>
        <div {...stylex.props(surface.block, surface.raised)}>
          <Head
            contact={contact}
            end={
              // What is written below says the other states itself.
              (card ?? thread).state === "review" ? (
                <Badge dot variant={variant}>
                  {words}
                </Badge>
              ) : null
            }
            subject={subject}
          />
          <DraftBody
            draftId={draftId}
            onSettled={onSettled}
            read={read}
            waiting={
              <div {...stylex.props(layout.edge, styles.head)}>
                <LoadingLines lines={4} />
              </div>
            }
            writer={writer}
            you={you}
          />
        </div>
      </article>
    </div>
  );
};

/** One that isn't open: a line, a press from being it. */
const ClosedWork = ({
  thread,
  you,
  onOpen,
}: {
  thread: Thread;
  you: string;
  onOpen: () => void;
}) => {
  const now = useMinute();
  const stands = useStands();
  const copied = useCopied();
  const { words, variant } = stands(thread);
  const { subject, contact } = thread;
  const under = copied(thread, you, now) ?? contact;
  return (
    <div {...stylex.props(surface.block, surface.raised)}>
      <button
        onClick={onOpen}
        type="button"
        {...stylex.props(look.press, styles.row, focusRingInset)}
      >
        <Face name={contact ?? "?"} />
        <span {...stylex.props(look.stack, look.grow, styles.names)}>
          <span {...stylex.props(look.line, look.small, look.medium)}>
            {subject}
          </span>
          {under === null ? null : (
            <span {...stylex.props(look.line, look.tiny, look.muted)}>
              {under}
            </span>
          )}
        </span>
        <Badge dot variant={variant}>
          {words}
        </Badge>
      </button>
    </div>
  );
};

/** A request on its way, where its draft will open. */
const OnItsWay = ({
  sending,
  generation,
  writer,
  children,
}: {
  sending: Sending;
  /** The teammate's as it is now: one that failed is sent to that. */
  generation: number;
  writer: Writer;
  /** What stands there in place of "is writing". */
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { request, at, status, failure, key } = sending;
  const { to: whom } = request;
  const [, setBegun] = useKept(requestTo(request.teammateId));
  return (
    <div {...stylex.props(look.stack, styles.work)}>
      <Asked at={at} text={request.task} who={t`You asked`} />
      <article aria-label={t`Reply to ${whom}`} {...stylex.props(surface.tray)}>
        <div {...stylex.props(surface.block, surface.raised)}>
          <Head contact={request.to} end={null} subject={request.subject} />
          {status === "failed" ? (
            <>
              <div {...stylex.props(layout.edge)}>
                <Failed why={failure} />
              </div>
              <div {...stylex.props(layout.foot)}>
                <Button
                  onClick={() => {
                    void send(core, {
                      ...sending,
                      request: { ...request, generation },
                    });
                  }}
                  size="sm"
                >
                  <Trans>Try again</Trans>
                </Button>
                <Button
                  onClick={() => {
                    setBegun({
                      to: request.to,
                      subject: request.subject,
                      own: { to: true, subject: true },
                      text: request.task,
                      files: request.files.map(
                        ({ name, bytes }) =>
                          new File([new Uint8Array(bytes)], name)
                      ),
                      times: request.suggestTimes,
                    });
                    letGo(core, key);
                  }}
                  size="sm"
                  variant="ghost"
                >
                  <Trans>Change it</Trans>
                </Button>
              </div>
            </>
          ) : (
            (children ?? <Writing writer={writer} />)
          )}
        </div>
      </article>
    </div>
  );
};

/** What of `sending` core doesn't list yet (`known`); what it lists is core's to show, and let go of. */
const useUnder = (sending: readonly Sending[], known: ReadonlySet<string>) => {
  const core = useCore();
  const landed = sending.filter(
    ({ made }) =>
      made !== undefined &&
      (known.has(made.draftId ?? "") || known.has(made.id))
  );
  const keys = landed.map(({ key }) => key).join(" ");
  useEffect(() => {
    for (const key of keys.split(" ").filter((each) => each !== "")) {
      letGo(core, key);
    }
  }, [core, keys]);
  return { under: sending.filter((each) => !landed.includes(each)) };
};

const Foot = ({
  teammate,
  threads,
  onSent,
}: {
  teammate: OpenTeammate;
  threads: readonly Thread[];
  onSent?: () => void;
}) => {
  const { scrollToEnd } = useMessageScroller();
  const { show } = usePagePanelShown();
  const { name } = teammate;
  const paused = teammate.state === "paused";
  return (
    <div {...stylex.props(pageStyles.column, styles.foot)}>
      {teammate.rights.includes("assign") ? (
        <Composer
          onCalendars={() => {
            show(true);
          }}
          onSent={() => {
            onSent?.();
            scrollToEnd();
          }}
          teammate={teammate}
          threads={threads}
        />
      ) : (
        <div {...stylex.props(look.row, look.small, look.muted, styles.bar)}>
          <span>
            {paused ? (
              <Trans>{name} is paused. Nothing runs.</Trans>
            ) : (
              <Trans>{name} can’t take work now.</Trans>
            )}
          </span>
          {paused && teammate.rights.includes("update") ? (
            <Running teammate={teammate} />
          ) : null}
        </div>
      )}
    </div>
  );
};

/** What stands where nothing was asked yet. */
const First = ({ teammate }: { teammate: OpenTeammate }) => {
  const { name, starter } = teammate;
  return (
    <div {...stylex.props(look.stack, styles.room)}>
      <TeammateAvatar look={teammate} size="hero" />
      <div {...stylex.props(look.stack, styles.words)}>
        <Heading level={2} size="lg">
          <Trans>What’s the first one?</Trans>
        </Heading>
        <Text as="p" color="muted" size="sm">
          {starter === "quotes" ? (
            <Trans>
              Add your price list and paste what the customer wants.
            </Trans>
          ) : (
            <Trans>
              Paste a customer’s message. {name} writes back, you check it.
            </Trans>
          )}
        </Text>
      </div>
    </div>
  );
};

export const DetailsToggle = () => {
  const { t } = useLingui();
  const { shown, show } = usePagePanelShown();
  return (
    <Button
      aria-expanded={shown}
      aria-label={t`Details`}
      onClick={() => {
        show(!shown);
      }}
      size="icon-sm"
      tooltip={shown ? t`Hide details` : t`Show details`}
      variant="ghost"
    >
      <Icon icon={InfoIcon} />
    </Button>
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
      {ownerId === you ? (
        role
      ) : (
        <Trans>{ownerName}’s teammate. You’re the backup.</Trans>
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
  threads: List<Thread>;
  /** What was finished or dismissed, the newest first. */
  closed: List<Thread>;
  you: string;
  /** The piece of work the address names. */
  draft: string | undefined;
  details: ReactNode;
}) => {
  const navigate = useNavigate();
  const { teammateId, generation, name, state, management } = teammate;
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
  const { under } = useUnder(
    sending,
    new Set(threads.map(({ draftId }) => draftId))
  );
  const open =
    threads.find(({ draftId }) => draftId === draft) ??
    (under.length > 0
      ? undefined
      : (threads.findLast(
          (each) => each.state === "review" || each.state === "writing"
        ) ?? threads.at(-1)));
  const writer: Writer = {
    name,
    look: teammate,
    paused: state === "paused",
    insideOnly: management?.outsideMail === "off",
  };
  const go = (to?: string) => {
    void navigate({
      to: "/teammates",
      search: { item: teammateId, ...(to === undefined ? {} : { draft: to }) },
      replace: true,
    });
  };
  const empty = threads.length === 0 && under.length === 0;
  return (
    <>
      <PageBar
        about={<About teammate={teammate} you={you} />}
        actions={<DetailsToggle />}
        face={
          <TeammateAvatar
            look={teammate}
            mood={state === "paused" ? "paused" : "watching"}
            size="sm"
          />
        }
        title={name}
      />
      <MessageScrollerProvider autoScroll key={teammateId}>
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
                      <OpenWork
                        generation={generation}
                        onSettled={() => {
                          // It stays where it is, finished, rather than the next one opening in its place.
                          go(thread.draftId);
                        }}
                        teammateId={teammateId}
                        thread={thread}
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
                {under.map((each) => (
                  <MessageScrollerItem
                    key={each.key}
                    messageId={each.key}
                    style={styles.item}
                  >
                    <OnItsWay
                      generation={generation}
                      sending={each}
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

/** A colleague's teammate, for someone who may only give it work: who it is, whose, and what became of what they asked. */
export const Profile = ({
  teammate,
  requests,
  details,
}: {
  teammate: OpenTeammate;
  /** What the person asked of it, as core has it. */
  requests: readonly OwnRequest[];
  details: ReactNode;
}) => {
  const { t } = useLingui();
  const { teammateId, generation, name, role, ownerName, state } = teammate;
  const sending = useSending(teammateId);
  const { under } = useUnder(sending, new Set(requests.map(({ id }) => id)));
  const writer: Writer = { name, look: teammate };
  return (
    <>
      <PageBar
        actions={details === null ? undefined : <DetailsToggle />}
        title={name}
      />
      <MessageScrollerProvider autoScroll key={teammateId}>
        <div {...stylex.props(pageStyles.scroll)}>
          <div {...stylex.props(look.stack, pageStyles.column, styles.about)}>
            <section
              aria-label={t`About ${name}`}
              {...stylex.props(surface.tray)}
            >
              <div
                {...stylex.props(
                  look.stack,
                  surface.block,
                  surface.raised,
                  styles.card
                )}
              >
                <TeammateAvatar
                  look={teammate}
                  mood={state === "paused" ? "paused" : "watching"}
                  size="xl"
                />
                <div {...stylex.props(look.stack, styles.words)}>
                  <Heading level={2} size="lg">
                    {name}
                  </Heading>
                  <span {...stylex.props(look.small, look.muted)}>{role}</span>
                </div>
                <span {...stylex.props(look.small)}>
                  {ownerName === null ? (
                    <Trans>Nobody looks after {name} now.</Trans>
                  ) : (
                    <Trans>
                      Works for {ownerName}, who checks every reply.
                    </Trans>
                  )}
                </span>
              </div>
            </section>
            {under.map((each) => (
              <OnItsWay
                generation={generation}
                key={each.key}
                sending={each}
                writer={writer}
              >
                <div {...stylex.props(look.row, layout.edge, styles.head)}>
                  <TeammateAvatar
                    look={teammate}
                    mood={each.status === "sent" ? "happy" : "working"}
                  />
                  <output {...stylex.props(look.small)}>
                    {each.status === "sent" ? (
                      <Trans>{ownerName} will check it.</Trans>
                    ) : (
                      <Trans>
                        {name} is writing. {ownerName} will check it.
                      </Trans>
                    )}
                  </output>
                </div>
              </OnItsWay>
            ))}
            {requests.length === 0 ? null : (
              <section aria-label={t`Your requests`}>
                <Heading level={2} size="xs">
                  <Trans>Your requests</Trans>
                </Heading>
                <RequestRows requests={requests} />
              </section>
            )}
          </div>
        </div>
        <Foot teammate={teammate} threads={[]} />
      </MessageScrollerProvider>
      {details}
    </>
  );
};
