import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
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
import type { ReactNode } from "react";

import { LoadingLines } from "../frame/page-states.tsx";
import { layout, surface } from "../home/home-mail-styles.ts";
import { mailTime } from "../home/home-mail-words.ts";
import { useMinute } from "../use-minute.ts";
import type { Writer } from "./checking.tsx";
import { DraftBody } from "./draft-body.tsx";
import { useCopied, useStands, useWhoAsked } from "./draft-words.ts";
import type { Thread } from "./draft-words.ts";
import { Folded } from "./folded.tsx";
import { look } from "./look-styles.ts";
import { Face } from "./parts.tsx";
import { withoutGaps } from "./request-words.ts";
import { useDraft } from "./use-draft.ts";

// One piece of a teammate's work in its conversation: what was asked, and
// under it what it wrote to that, in the state it is in. Open, or a line to
// open it by.

const styles = stylex.create({
  asked: { gap: space["2"], padding: space["4"] },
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

/** What was asked, as it was asked: the customer's message or the person's own words. */
export const Asked = ({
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
      <Folded text={withoutGaps(text)} />
    </section>
  );
};

/** Whom the reply goes to and what it is about, with how it stands. */
export const Head = ({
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

type Read = ReturnType<typeof useDraft>;

/** The one piece of work that is open: what was asked, and the draft under it. */
const OpenWork = ({
  work,
  teammateId,
  read,
  writer,
  you,
  onSettled,
}: Pick<OpenTeammate, "teammateId"> & {
  work: Pick<Thread, "contact" | "draftId" | "failure" | "state" | "subject">;
  read: Read;
  writer: Writer;
  you: string;
  /** It was finished or dismissed, here or by someone else, or came back. */
  onSettled: () => void;
}) => {
  const { t } = useLingui();
  const stands = useStands();
  const whoAsked = useWhoAsked();
  const { draftId, subject, contact } = work;
  const { card } = read;
  const whom = contact ?? subject;
  const { words, variant } = stands(card ?? work);
  return (
    <div {...stylex.props(look.stack, styles.work)}>
      {card === undefined ? null : (
        <Asked
          at={card.requestedAt}
          text={card.task}
          who={whoAsked(card.requester, you)}
        />
      )}
      <article aria-label={t`Reply to ${whom}`} {...stylex.props(surface.tray)}>
        <div {...stylex.props(surface.block, surface.raised)}>
          <Head
            contact={contact}
            end={
              // What is written below says the other states itself.
              (card ?? work).state === "review" ? (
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
            teammateId={teammateId}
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

type OpenWorkProps = Omit<Parameters<typeof OpenWork>[0], "read" | "work"> &
  Pick<OpenTeammate, "generation">;

/** One of the list, open. */
export const ListedWork = ({
  thread,
  generation,
  ...rest
}: OpenWorkProps & { thread: Thread }) => {
  const { draftId } = thread;
  const read = useDraft({ teammateId: rest.teammateId, generation, draftId });
  return <OpenWork {...rest} read={read} work={thread} />;
};

/**
 * The one the address names where the list doesn't hold it: an old one, or
 * one that is gone, which is said. Never another in its place.
 */
export const LinkedWork = ({
  draftId,
  generation,
  name,
  onBack,
  ...rest
}: OpenWorkProps & {
  draftId: string;
  name: string;
  /** To the work that is there. */
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const read = useDraft({ teammateId: rest.teammateId, generation, draftId });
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
            <Button onClick={onBack} size="sm" variant="outline">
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
