import type {
  Public as Teammate,
  Request as OwnRequest,
} from "@grasp-os/shared/teammates";
import type { TeammateDraftItem } from "@grasp-os/shared/waiting";
import { designOf } from "@grasp-os/souls/design";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { useOpensChat } from "../chat/chat-soul.ts";
import { folded } from "../plain-letters.ts";
import { AskStephen } from "./ask-stephen.tsx";
import { useRequestStands } from "./draft-words.ts";
import { useJobs } from "./jobs.ts";
import { look } from "./look-styles.ts";
import type { Mood } from "./look.ts";
import { isGoing, isReady } from "./message.ts";
import { QuietRow, QuietRows, QuietSection } from "./quiet-rows.tsx";
import { RoundNew, RoundSoul, RoundSouls } from "./round-souls.tsx";
import { Unfinished } from "./unfinished.tsx";

// My Souls: Stephen over the box to ask him in, and under it the person's own,
// each a round portrait: those with something ready first, then what was begun
// and the way to one more. Whoever has none yet is told what one is, and led to
// the ready-made ones. Under them is what the person asked of others. A press on
// a Soul opens the chat with it, which says what of its work is ready to be
// checked.

const styles = stylex.create({
  own: { gap: space["6"] },
  first: {
    marginBlock: 0,
    marginInline: "auto",
    maxWidth: "27rem",
    textAlign: "center",
    textWrap: "balance",
  },
});

export const Overview = ({
  mine,
  whole,
  moreMine,
  waiting,
  moreWaiting,
  unread,
  requests,
  moreRequests,
  you,
  canCreate,
  moodOf,
  sought,
}: {
  mine: readonly Teammate[];
  /** They are all of them. */
  whole: boolean;
  /** The way to the rest of them; none where these are all. */
  moreMine: ReactNode;
  /** What waits to be checked, as the frame last read it. */
  waiting: readonly TeammateDraftItem[];
  /** More wait than the feed read. */
  moreWaiting: boolean;
  /** Not all of that could be read. */
  unread: boolean;
  requests: readonly OwnRequest[];
  moreRequests: ReactNode;
  you: string;
  /** They may have one more. */
  canCreate: boolean;
  moodOf: (teammate: Teammate) => Mood;
  /** What the person looks for among their own. */
  sought: string;
}) => {
  const { t } = useLingui();
  const opens = useOpensChat();
  const jobs = useJobs();
  const stands = useRequestStands();
  const ready = waiting.filter(({ draft }) => isReady(draft));
  const of = (teammate: Teammate) =>
    ready.filter(({ draft }) => draft.teammateId === teammate.teammateId);
  // What its job is, in more words; a role someone wrote says it itself.
  const aboutOf = ({ starter, role }: Teammate) =>
    jobs.find((job) => job.starter === starter && job.role === role)?.about;
  // Those with something ready first, then the latest made: core lists them oldest first.
  const own = mine
    .toReversed()
    .toSorted((a, b) => Math.sign(of(b).length) - Math.sign(of(a).length));

  /** What it is doing, where there is something to say of it. */
  const doing = (teammate: Teammate): string | undefined => {
    const count = of(teammate).length;
    if (count > 0) {
      return moreWaiting || unread
        ? t`Ready for you`
        : plural(count, {
            one: "# ready for you",
            other: "# ready for you",
          });
    }
    if (
      waiting.some(
        ({ draft }) =>
          draft.teammateId === teammate.teammateId && isGoing(draft)
      )
    ) {
      return t`Sending…`;
    }
    const mood = moodOf(teammate);
    if (mood === "working") {
      return t`Writing…`;
    }
    return mood === "paused" ? t`Paused` : undefined;
  };
  const rows = (teammates: readonly Teammate[]) => (
    <QuietRows>
      {teammates.map((teammate) => {
        const does = doing(teammate);
        return (
          <QuietRow
            about={
              aboutOf(teammate) ??
              (does === undefined ? undefined : teammate.role)
            }
            key={teammate.teammateId}
            meta={does ?? teammate.role}
            mood={moodOf(teammate)}
            name={teammate.name}
            soul={teammate}
            onOpen={opens(teammate)}
            to={{ to: "/teammates", search: { item: teammate.teammateId } }}
          />
        );
      })}
    </QuietRows>
  );

  const words = folded(sought.trim());
  if (words !== "") {
    const found = own.filter((teammate) =>
      folded(
        `${teammate.name} ${teammate.role} ${aboutOf(teammate) ?? ""}`
      ).includes(words)
    );
    return (
      <>
        {found.length === 0 ? (
          <Text as="p" color="muted" size="sm">
            {whole ? (
              <Trans>No Soul fits. Try other words.</Trans>
            ) : (
              <Trans>None of these fits. Show more to look further.</Trans>
            )}
          </Text>
        ) : (
          rows(found)
        )}
        {moreMine}
      </>
    );
  }

  return (
    <>
      <AskStephen>
        <div {...stylex.props(look.stack, styles.own)}>
          <RoundSouls label={t`My Souls`}>
            {own.map((teammate) => {
              const { teammateId: item, name, role, state } = teammate;
              const stood = state === "paused" ? "asleep" : "awake";
              const does = doing(teammate);
              return (
                <RoundSoul
                  design={designOf(teammate)}
                  key={item}
                  line={does ?? role}
                  name={name}
                  news={does !== undefined}
                  onOpen={opens(teammate)}
                  state={of(teammate).length > 0 ? "ready" : stood}
                  to={{ to: "/teammates", search: { item } }}
                />
              );
            })}
            {canCreate ? (
              <>
                <Unfinished you={you} />
                <RoundNew />
              </>
            ) : null}
          </RoundSouls>
          {own.length === 0 && whole ? (
            <p {...stylex.props(look.muted, styles.first)}>
              <Trans>
                A Soul is a teammate with one job, such as answering customers’
                questions. It writes the replies, and nothing goes out before
                you have checked it.
              </Trans>
            </p>
          ) : null}
          {own.length === 0 && whole && canCreate ? (
            <p {...stylex.props(look.small, styles.first)}>
              <TextLink asChild>
                <Link
                  search={{ view: "ready" }}
                  state={{ fromMine: true }}
                  to="/teammates"
                >
                  {t`Choose a ready-made Soul`}
                </Link>
              </TextLink>
            </p>
          ) : null}
          {unread ? (
            <p {...stylex.props(look.small, look.muted, styles.first)}>
              <Trans>What waits couldn’t be read just now.</Trans>
            </p>
          ) : null}
          {moreWaiting ? (
            <p {...stylex.props(look.small, look.muted, styles.first)}>
              <TextLink asChild variant="plain">
                <Link to="/inbox">{t`Review in Inbox`}</Link>
              </TextLink>
            </p>
          ) : null}
          {moreMine}
        </div>
      </AskStephen>
      {requests.length === 0 && moreRequests === null ? null : (
        <QuietSection name={t`Your requests`}>
          <QuietRows>
            {requests.map((request) => {
              const { id, name, subject, state, to } = request;
              return (
                <QuietRow
                  key={id}
                  meta={stands(request)}
                  mood={state === "writing" ? "working" : "watching"}
                  name={subject}
                  soul={request}
                  words={to === null ? name : t`${name}, to ${to}`}
                />
              );
            })}
          </QuietRows>
          {moreRequests}
        </QuietSection>
      )}
    </>
  );
};
