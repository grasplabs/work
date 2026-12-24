import type {
  Profile as OpenTeammate,
  Request as OwnRequest,
} from "@grasp-os/shared/teammates";
import { Heading } from "@grasp-os/ui/components/heading";
import { MessageScrollerProvider } from "@grasp-os/ui/components/message-scroller";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { layout } from "../home/home-mail-styles.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import type { Writer } from "./checking.tsx";
import type { Thread } from "./draft-words.ts";
import { Foot } from "./foot.tsx";
import { look } from "./look-styles.ts";
import { OnItsWay, useUnder } from "./on-its-way.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { useSending } from "./sending.ts";
import { RequestRows } from "./work-rows.tsx";
import { WorkTop } from "./work-top.tsx";

const styles = stylex.create({
  about: {
    // No gap where nothing is asked.
    display: { default: "flex", ":empty": "none" },
    gap: space["6"],
    paddingBlock: space["6"],
    paddingInline: space["4"],
  },
  emptyScroll: {
    display: "flex",
    flexDirection: "column",
  },
  room: {
    alignItems: "center",
    justifyContent: "center",
    flexGrow: 1,
    gap: space["1"],
    padding: space["4"],
    textAlign: "center",
  },
  head: { paddingBlock: space["3"] },
});

/** What stands where the colleague hasn't asked this Soul anything yet. */
const First = ({
  teammate: { name, starter, ownerName },
}: {
  teammate: OpenTeammate;
}) => {
  let line: ReactNode;
  if (ownerName === null) {
    line =
      starter === "quotes" ? (
        <Trans>
          Add your price list and paste what the customer wants. {name} drafts
          the quote.
        </Trans>
      ) : (
        <Trans>Paste a customer’s message. {name} drafts a reply.</Trans>
      );
  } else {
    line =
      starter === "quotes" ? (
        <Trans>
          Add your price list and paste what the customer wants. {name} drafts
          the quote and {ownerName} checks it.
        </Trans>
      ) : (
        <Trans>
          Paste a customer’s message. {name} drafts a reply and {ownerName}{" "}
          checks it.
        </Trans>
      );
  }
  return (
    <div {...stylex.props(look.stack, styles.room)}>
      <Heading level={2} size="lg">
        <Trans>What’s the first one?</Trans>
      </Heading>
      <Text as="p" color="muted" size="sm">
        {line}
      </Text>
    </div>
  );
};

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

/** The work of a colleague's teammate, for someone who may only give it some: what became of what they asked. */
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
  const { teammateId, name, ownerName } = teammate;
  const sending = useSending(teammateId);
  const under = useUnder(sending, new Set(requests.map(({ id }) => id)), name);
  const writer: Writer = { name, look: teammate };
  const empty =
    !linked && under.length === 0 && requests.length === 0 && more === null;
  return (
    <>
      <WorkTop detailed={details !== null} teammate={teammate} />
      <MessageScrollerProvider autoScroll key={teammateId}>
        <div {...stylex.props(pageStyles.scroll, empty && styles.emptyScroll)}>
          {empty ? <First teammate={teammate} /> : null}
          <div {...stylex.props(look.stack, pageStyles.column, styles.about)}>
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
