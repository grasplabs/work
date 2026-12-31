import { withoutGaps } from "@grasp-os/shared/pasted-mail";
import type { Card, Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import { Badge } from "@grasp-os/ui/components/badge";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import { useCore } from "../core/use-core.ts";
import { LoadingLines } from "../frame/page-states.tsx";
import { mailTime } from "../home/mail/mail-words.ts";
import { layout, surface } from "../home/tray-styles.ts";
import { useMinute } from "../hooks/use-minute.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import { Folded } from "./collapsible-text.tsx";
import { DraftBody } from "./draft-body.tsx";
import type { Writer } from "./draft-review.tsx";
import { useCopied, useStands, useWhoAsked } from "./draft-words.ts";
import type { Thread } from "./draft-words.ts";
import { look } from "./look-styles.ts";
import { isLocked } from "./message.ts";
import { questionsIn } from "./open-questions.tsx";
import { Face } from "./parts.tsx";
import { beforeOf, useAnew } from "./request-draft.ts";
import { Anew } from "./rewrite-request.tsx";
import { tellDesks } from "./sync.ts";
import { useDraft } from "./use-draft.ts";

// One piece of a teammate's work in its conversation: what was asked, and
// under it what it wrote to that, in the state it is in. Open, or a line to
// open it by.

const styles = stylex.create({
  asked: { gap: space["2"], padding: space["4"] },
  own: { alignItems: "flex-end", gap: space["1"] },
  askedHead: { justifyContent: "space-between", flexWrap: "wrap" },
  head: { paddingBlock: space["3"] },
  names: { gap: "0.125rem" },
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
  to: { overflowWrap: "anywhere" },
  work: { gap: space["3"] },
});

/** After who asked, the workflow that did, for whoever may open it. */
export const AskingWorkflow = ({ workflow }: Pick<Card, "workflow">) =>
  workflow ? (
    <>
      {" · "}
      <TextLink asChild>
        <Link params={{ workflow: workflow.id }} to="/workflows/$workflow">
          {workflow.name}
        </Link>
      </TextLink>
    </>
  ) : null;

/** What was asked, as it was asked: the customer's message or the person's own words. */
export const Asked = ({
  who,
  workflow,
  at,
  text,
  own = false,
}: {
  who: string;
  /** The person asked it themselves: it stands as their words do in a chat. */
  own?: boolean;
  /** The workflow that asked, where whoever reads this may open it. */
  workflow?: Card["workflow"];
  /** When, where that is known. */
  at?: string;
  text: string;
}) => {
  const now = useMinute();
  const words = <Folded text={withoutGaps(text)} />;
  if (own) {
    return (
      <section aria-label={who} {...stylex.props(look.stack, styles.own)}>
        {at === undefined ? null : (
          <time dateTime={at} {...stylex.props(look.tiny, look.muted)}>
            {mailTime(at, now)}
          </time>
        )}
        <Bubble align="end">
          <BubbleContent>{words}</BubbleContent>
        </Bubble>
      </section>
    );
  }
  return (
    <section
      aria-label={who}
      {...stylex.props(look.stack, surface.block, surface.raised, styles.asked)}
    >
      <span
        {...stylex.props(look.row, look.tiny, look.muted, styles.askedHead)}
      >
        <span>
          {who}
          <AskingWorkflow workflow={workflow} />
        </span>
        {at === undefined ? null : (
          <time dateTime={at}>{mailTime(at, now)}</time>
        )}
      </span>
      {words}
    </section>
  );
};

/** Who wrote the reply, whom it goes to and what it is about, with how it stands. */
export const Head = ({
  soul,
  subject,
  contact,
  outside = false,
  end,
}: {
  soul: Writer["look"];
  subject: string;
  contact: string | null;
  /** The address isn't the company's. */
  outside?: boolean;
  end: ReactNode;
}) => (
  // A draft taller than the page opens here: whom it goes to is read first.
  <div
    data-read-from=""
    {...stylex.props(layout.row, layout.edge, styles.head)}
  >
    <SoulHead look={soul} size="md" />
    <div {...stylex.props(look.stack, look.grow, styles.names)}>
      <Heading level={2} size="2xs">
        {subject}
      </Heading>
      {contact === null ? null : (
        <span {...stylex.props(look.tiny, look.muted, styles.to)}>
          {outside ? (
            <Trans>To {contact} · Outside the company</Trans>
          ) : (
            <Trans>To {contact}</Trans>
          )}
        </span>
      )}
    </div>
    {end}
  </div>
);

type Read = ReturnType<typeof useDraft>;

/** Dismisses the one that was asked anew; where it can't be, it waits on beside the new one. */
const putAway = async (
  core: CoreConnection,
  { teammateId, generation, draftId, revision }: Card
): Promise<void> => {
  const key = { teammateId, generation, draftId, revision };
  try {
    await core.withSession(
      async (session) => await session.teammates.dismissDraft(key)
    );
  } catch {
    // Someone else did something with it meanwhile.
  }
  void tellDesks();
};

/** The one piece of work that is open: what was asked, and the draft under it. */
const OpenWork = ({
  work,
  read,
  writer,
  you,
  teammate,
  onSettled,
  onOpen,
}: {
  work: Pick<
    Thread,
    "contact" | "delivery" | "draftId" | "failure" | "state" | "subject"
  >;
  read: Read;
  writer: Writer;
  you: string;
  /** It was finished or dismissed, here or by someone else, or came back. */
  onSettled: () => void;
  teammate: OpenTeammate;
  /** Opens another piece of its work, or whichever waits. */
  onOpen: (draftId?: string) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { teammateId } = teammate;
  const stands = useStands();
  const whoAsked = useWhoAsked();
  const { draftId, subject, contact } = work;
  const { card } = read;
  const before = beforeOf({ teammateId, draftId });
  const { changing, stop } = useAnew(before);
  const whom = contact ?? subject;
  const { words, variant } = stands(
    card === undefined
      ? work
      : { ...card, asks: questionsIn(card.missing).length }
  );
  return (
    <div {...stylex.props(look.stack, styles.work)}>
      {card === undefined ? null : (
        <Asked
          at={card.requestedAt}
          own={card.workflow === undefined && card.requester?.userId === you}
          text={card.task}
          who={whoAsked(card, you)}
          workflow={card.workflow}
        />
      )}
      {card?.remarks?.map(({ by, text }, index) => (
        <Asked
          key={`${by?.userId ?? "left"}-${index}-${text}`}
          own={by?.userId === you}
          text={text}
          who={whoAsked({ requester: by }, you)}
        />
      ))}
      <article
        aria-label={t`Reply to ${whom}`}
        {...stylex.props(surface.block, surface.raised)}
      >
        <Head
          contact={contact}
          end={
            // What is written below says the other states itself.
            (card ?? work).state === "review" && !isLocked(card ?? work) ? (
              <Badge dot variant={variant}>
                {words}
              </Badge>
            ) : null
          }
          outside={card?.outside}
          soul={writer.look}
          subject={subject}
        />
        {changing && card?.state === "review" ? (
          <Anew
            before={before}
            onCancel={stop}
            onSent={() => {
              stop();
              void putAway(core, card);
              onOpen();
            }}
            teammate={teammate}
          />
        ) : (
          <DraftBody
            draftId={draftId}
            onSettled={onSettled}
            read={read}
            teammateId={teammateId}
            waiting={
              <div {...stylex.props(layout.edge, styles.head)}>
                <LoadingLines lines={4} />
              </div>
            }
            writer={writer}
            you={you}
          />
        )}
      </article>
    </div>
  );
};

type OpenWorkProps = Omit<Parameters<typeof OpenWork>[0], "read" | "work">;

/** One of the list, open. */
export const ListedWork = ({
  thread,
  ...rest
}: OpenWorkProps & { thread: Thread }) => {
  const { draftId } = thread;
  const { teammateId, generation } = rest.teammate;
  const read = useDraft({ teammateId, generation, draftId });
  return <OpenWork {...rest} read={read} work={thread} />;
};

/**
 * The one the address names where the list doesn't hold it: an old one, or
 * one that is gone, which is said. Never another in its place.
 */
export const LinkedWork = ({
  draftId,
  ...rest
}: OpenWorkProps & { draftId: string }) => {
  const { t } = useLingui();
  const { onOpen } = rest;
  const { teammateId, generation, name } = rest.teammate;
  const read = useDraft({ teammateId, generation, draftId });
  const { card, gone, failed } = read;
  if (card !== undefined && !gone) {
    const { to, subject, state, failure } = card;
    return (
      <OpenWork
        {...rest}
        read={read}
        work={{ draftId, contact: to, subject, state, failure }}
      />
    );
  }
  return (
    <section
      aria-label={t`The request this link is for`}
      {...stylex.props(look.stack, surface.block, surface.raised, styles.asked)}
    >
      {gone || failed !== undefined ? (
        <>
          <Text as="p" size="sm">
            {gone ? t`This request is no longer available.` : failed}
          </Text>
          <span>
            <Button
              onClick={() => {
                onOpen();
              }}
              size="sm"
              variant="outline"
            >
              <Trans>See what {name} has now</Trans>
            </Button>
          </span>
        </>
      ) : (
        <LoadingLines lines={4} />
      )}
    </section>
  );
};

/** One that isn't open: a line, a press from being it. */
export const ClosedWork = ({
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
