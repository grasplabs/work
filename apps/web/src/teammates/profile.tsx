import type {
  Profile as OpenTeammate,
  Request as OwnRequest,
} from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import { Heading } from "@grasp-os/ui/components/heading";
import { MessageScrollerProvider } from "@grasp-os/ui/components/message-scroller";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { layout, surface } from "../home/home-mail-styles.ts";
import { SoulFigure } from "../souls/soul-figure.tsx";
import { SoulHead } from "../souls/soul-head.tsx";
import type { Writer } from "./checking.tsx";
import type { Thread } from "./draft-words.ts";
import { Foot } from "./foot.tsx";
import { look } from "./look-styles.ts";
import { OnItsWay, useUnder } from "./on-its-way.tsx";
import { DetailsToggle, PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { Routines } from "./routines.tsx";
import { useSending } from "./sending.ts";
import { RequestRows } from "./work-rows.tsx";

const styles = stylex.create({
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
  head: { paddingBlock: space["3"] },
  words: { alignItems: "center", gap: space["1"] },
});

/** A colleague sees none of its work, and so has none to open. */
const none: readonly Thread[] = [];
const openNone = () => {
  // There is nothing here to open.
};

/** What becomes of a request just given, and who checks it, where someone does. */
const Underway = ({
  name,
  ownerName,
  sent,
}: Pick<OpenTeammate, "name" | "ownerName"> & { sent: boolean }) => {
  if (ownerName === null) {
    return sent ? (
      <Trans>{name} has your request.</Trans>
    ) : (
      <Trans>{name} is writing…</Trans>
    );
  }
  return sent ? (
    <Trans>{ownerName} will check it.</Trans>
  ) : (
    <Trans>
      {name} is writing. {ownerName} will check it.
    </Trans>
  );
};

/** A colleague's teammate, for someone who may only give it work: who it is, whose, and what became of what they asked. */
export const Profile = ({
  teammate,
  requests,
  more,
  linked,
  details,
}: {
  teammate: OpenTeammate;
  /** What the person asked of it, as core has it. */
  requests: readonly OwnRequest[];
  /** The way to what they asked before those. */
  more: ReactNode;
  /** The address names a piece of its work, which isn't theirs to see. */
  linked: boolean;
  details: ReactNode;
}) => {
  const { t } = useLingui();
  const { teammateId, name, role, ownerName, state } = teammate;
  const sending = useSending(teammateId);
  const under = useUnder(sending, new Set(requests.map(({ id }) => id)), name);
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
                <SoulFigure
                  asleep={state === "paused"}
                  design={designOf(teammate)}
                  size="card"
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
            {linked ? (
              <Text as="p" size="sm">
                <Trans>This request is no longer available.</Trans>
              </Text>
            ) : null}
            {under.map((each) => (
              <OnItsWay
                key={each.request.key}
                onOpen={openNone}
                sending={each}
                teammate={teammate}
                threads={none}
                writer={writer}
              >
                <div {...stylex.props(look.row, layout.edge, styles.head)}>
                  <SoulHead
                    look={teammate}
                    mood={each.status === "sent" ? "watching" : "working"}
                  />
                  <output {...stylex.props(look.small)}>
                    <Underway
                      name={name}
                      ownerName={ownerName}
                      sent={each.status === "sent"}
                    />
                  </output>
                </div>
              </OnItsWay>
            ))}
            {/* Among its details where it has any. */}
            {details === null ? <Routines teammate={teammate} /> : null}
            {requests.length === 0 && more === null ? null : (
              <section aria-label={t`Your requests`}>
                <Heading level={2} size="xs">
                  <Trans>Your requests</Trans>
                </Heading>
                <RequestRows requests={requests} />
                {more}
              </section>
            )}
          </div>
        </div>
        <Foot onOpen={openNone} teammate={teammate} threads={none} />
      </MessageScrollerProvider>
      {details}
    </>
  );
};
