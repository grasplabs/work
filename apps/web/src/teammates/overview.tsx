import type {
  Public as Teammate,
  Request as OwnRequest,
} from "@grasp-os/shared/teammates";
import type { TeammateDraftItem } from "@grasp-os/shared/waiting";
import { designOf, stephen, unmade } from "@grasp-os/souls/design";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { canBeAsked, useChatWith } from "../chat/chat-soul.ts";
import { folded } from "../folded.ts";
import { useMinute } from "../use-minute.ts";
import { ranWhen } from "../workflows/runs-view.ts";
import { CompanySoul } from "./company.tsx";
import { useCopied, useRequestStands, useStands } from "./draft-words.ts";
import { useJobs } from "./jobs.ts";
import { LineUp, UNMADE } from "./line-up.tsx";
import type { Standing } from "./line-up.tsx";
import { look } from "./look-styles.ts";
import type { Mood } from "./look.ts";
import { isGoing } from "./message.ts";
import { Unread } from "./pages.tsx";
import { QuietRow, QuietRows, QuietSection, SeeAll } from "./quiet-rows.tsx";
import type { Leads } from "./quiet-rows.tsx";
import { toMeet } from "./soul-cards.tsx";

// My Souls: the person's own in one line round Stephen, then what of their
// work is ready to be checked, then each with what it does, what the person
// asked of others, and, while they have few, some of the company's.

/** So many of what waits are shown here; the rest is a press away. */
const SOME = 4;

const styles = stylex.create({
  parts: {
    gap: { default: space["12"], [media.maxSm]: space["8"] },
    paddingBlockStart: { default: space["5"], [media.maxSm]: space["2"] },
  },
  first: {
    margin: 0,
    marginInline: "auto",
    maxWidth: "27rem",
    textAlign: "center",
    textWrap: "balance",
  },
});

/** What waits to be checked, as the frame last read it. */
export interface Waits {
  items: readonly TeammateDraftItem[];
  /** Core couldn't say it just now: none in the list doesn't mean none. */
  failed: boolean;
  /** More wait than are listed. */
  more: boolean;
}

/** Whether it is the person's turn: written, and not on its way out. */
const isReady = ({ draft }: TeammateDraftItem): boolean =>
  draft.state === "review" && !isGoing(draft);

const toDraft = ({ teammateId, draftId }: TeammateDraftItem["draft"]) =>
  ({
    to: "/teammates",
    search: { item: teammateId, draft: draftId },
  }) as const satisfies Leads;

/** What a row can be asked for at its end, once more in words: the whole row leads there too. */
const RowButton = ({
  label,
  to,
  children,
}: {
  label: string;
  to: Leads;
  children: ReactNode;
}) => (
  <Button asChild size="sm" variant="secondary">
    <Link {...to} aria-label={label}>
      {children}
    </Link>
  </Button>
);

const Ready = ({
  waiting: { items, failed, more },
  you,
}: {
  waiting: Waits;
  you: string;
}) => {
  const { t, i18n } = useLingui();
  const now = useMinute();
  const stands = useStands();
  const copied = useCopied();
  if (items.length === 0 && !failed) {
    return null;
  }
  return (
    <QuietSection
      count={failed || more ? undefined : items.length}
      end={
        items.length > SOME || more ? <SeeAll to={{ to: "/inbox" }} /> : null
      }
      name={t`Ready for you`}
    >
      <QuietRows>
        {items.slice(0, SOME).map(({ id, at, draft }) => {
          const { name, subject, contact, failure, delivery } = draft;
          // How it stands comes before who copied it once it was to be sent.
          const stood =
            failure === null && delivery === undefined
              ? undefined
              : stands(draft).words;
          const forWhom = contact === null ? "" : t`For ${contact}`;
          const when = at === null ? "" : ranWhen(at, now, i18n.locale);
          return (
            <QuietRow
              action={
                <RowButton label={t`Look at ${subject}`} to={toDraft(draft)}>
                  {t({
                    message: "Look",
                    context: "open a finished piece of work",
                  })}
                </RowButton>
              }
              key={id}
              meta={when === "" ? name : t`${name} · ${when}`}
              mood="watching"
              name={subject}
              soul={draft}
              to={toDraft(draft)}
              words={
                (delivery === undefined
                  ? copied(draft, you, now)
                  : undefined) ??
                stood ??
                forWhom
              }
            />
          );
        })}
      </QuietRows>
      {failed ? (
        <Unread>
          {items.length === 0 ? (
            <Trans>What waits couldn’t be read just now.</Trans>
          ) : (
            <Trans>Some replies couldn’t be loaded.</Trans>
          )}
        </Unread>
      ) : null}
    </QuietSection>
  );
};

const ChatWith = ({
  teammate,
  way: { busy, chatWith },
}: {
  teammate: Teammate;
  /** The one way into a chat all rows share: one is opened at a time. */
  way: ReturnType<typeof useChatWith>;
}) => {
  const { t } = useLingui();
  const { name } = teammate;
  return canBeAsked(teammate) ? (
    <Button
      aria-label={t`Chat with ${name}`}
      disabled={busy}
      onClick={() => {
        void chatWith(teammate);
      }}
      size="sm"
      variant="secondary"
    >
      {t({ message: "Chat", context: "open a chat with a Soul" })}
    </Button>
  ) : null;
};

export const Overview = ({
  mine,
  whole,
  moreMine,
  others,
  moreOthers,
  waiting,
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
  /** Colleagues' teammates, which can be given work too. */
  others: readonly Teammate[];
  /** In place of theirs, where they couldn't be read. */
  moreOthers: ReactNode;
  waiting: Waits;
  requests: readonly OwnRequest[];
  moreRequests: ReactNode;
  you: string;
  canCreate: boolean;
  moodOf: (teammate: Teammate) => Mood;
  /** What the person looks for among their own. */
  sought: string;
}) => {
  const { t } = useLingui();
  const way = useChatWith();
  const jobs = useJobs();
  const stands = useRequestStands();
  const ready = waiting.items.filter(isReady);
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
      return plural(count, {
        one: "# ready for you",
        other: "# ready for you",
      });
    }
    if (
      waiting.items.some(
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
            action={<ChatWith teammate={teammate} way={way} />}
            key={teammate.teammateId}
            meta={does ?? teammate.role}
            mood={moodOf(teammate)}
            name={teammate.name}
            soul={teammate}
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

  const standing = own.map((teammate): Standing => {
    const { teammateId: item, name, role, state } = teammate;
    const its = of(teammate);
    const [first] = its;
    const count = its.length;
    return {
      id: item,
      name,
      line: doing(teammate) ?? role,
      short:
        count === 0 ? "" : plural(count, { one: "# ready", other: "# ready" }),
      design: designOf(teammate),
      asleep: state === "paused",
      to:
        first === undefined
          ? { to: "/teammates", search: { item } }
          : toDraft(first.draft),
    };
  });
  // Until there are two, a white one stands where the next would be.
  if (canCreate && whole && own.length < 2) {
    standing.push({
      id: UNMADE,
      name: t`New Soul`,
      line: "",
      short: "",
      design: unmade,
      asleep: false,
      to: { to: "/teammates", search: { view: "new" } },
    });
  }
  const theirs = toMeet(others, you);
  return (
    <>
      <LineUp
        label={t`My Souls`}
        souls={standing}
        you={you}
        stephen={{
          id: "stephen",
          name: "Stephen",
          line: t`Your Chief of Staff`,
          short: "",
          design: stephen,
          asleep: false,
          to: { to: "/" },
        }}
      />
      <div {...stylex.props(look.stack, styles.parts)}>
        {own.length === 0 && whole ? (
          <p {...stylex.props(look.muted, styles.first)}>
            <Trans>
              A Soul is a teammate with one job, such as answering customers’
              questions. It writes the replies, and nothing goes out before you
              have checked it.
            </Trans>
          </p>
        ) : null}
        <Ready waiting={{ ...waiting, items: ready }} you={you} />
        {own.length === 0 && moreMine === null ? null : (
          <QuietSection
            count={whole ? own.length : undefined}
            name={t`My Souls`}
          >
            {rows(own)}
            {moreMine}
          </QuietSection>
        )}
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
                    words={t`${name}, to ${to}`}
                  />
                );
              })}
            </QuietRows>
            {moreRequests}
          </QuietSection>
        )}
        {own.length >= SOME ||
        (theirs.length === 0 && moreOthers === null) ? null : (
          <QuietSection
            end={
              <SeeAll to={{ to: "/teammates", search: { view: "company" } }} />
            }
            name={t`From your company`}
          >
            <QuietRows>
              {theirs.map((teammate) => (
                <CompanySoul
                  canGet={canCreate}
                  key={teammate.teammateId}
                  meta={teammate.ownerName ?? undefined}
                  mood={moodOf(teammate)}
                  teammate={teammate}
                />
              ))}
            </QuietRows>
            {moreOthers}
          </QuietSection>
        )}
      </div>
    </>
  );
};
