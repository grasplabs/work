import type { BlueprintId } from "@grasp-os/shared/ids";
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
import { useRef } from "react";
import type { ReactNode } from "react";

import { layout } from "../home/home-mail-styles.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import type { Writer } from "./checking.tsx";
import type { Thread } from "./draft-words.ts";
import { Foot } from "./foot.tsx";
import { look } from "./look-styles.ts";
import { OnItsWay, useUnder } from "./on-its-way.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { Routines } from "./routines.tsx";
import { useSending } from "./sending.ts";
import { UnderStage, useStage } from "./soul-stage.tsx";
import { RequestRows } from "./work-rows.tsx";

const styles = stylex.create({
  about: {
    // No gap where nothing is asked and its routines stand among its details.
    display: { default: "flex", ":empty": "none" },
    gap: space["6"],
    paddingBlock: space["6"],
    paddingInline: space["4"],
  },
  head: { paddingBlock: space["3"] },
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
  blueprint,
  others,
}: {
  teammate: OpenTeammate;
  /** What the person asked of it, as core has it. */
  requests: readonly OwnRequest[];
  /** The way to what they asked before those. */
  more: ReactNode;
  /** The address names a piece of its work, which isn't theirs to see. */
  linked: boolean;
  details: ReactNode;
  /** What the person can get their own of, where it is shared with them. */
  blueprint: BlueprintId | undefined;
  /** What else its owner shares, for who never asked this one anything. */
  others: ReactNode;
}) => {
  const { t } = useLingui();
  const { teammateId, name, ownerName } = teammate;
  const box = useRef<HTMLDivElement>(null);
  const { stage, bar } = useStage({
    teammate,
    blueprint,
    detailed: details !== null,
    box,
  });
  const sending = useSending(teammateId);
  const under = useUnder(sending, new Set(requests.map(({ id }) => id)), name);
  const writer: Writer = { name, look: teammate };
  return (
    <>
      {bar}
      <MessageScrollerProvider autoScroll key={teammateId}>
        <div {...stylex.props(pageStyles.scroll)}>
          {stage}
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
          {others !== null &&
          requests.length === 0 &&
          under.length === 0 &&
          more === null &&
          !linked ? (
            <UnderStage>{others}</UnderStage>
          ) : null}
        </div>
        <Foot box={box} onOpen={openNone} teammate={teammate} threads={none} />
      </MessageScrollerProvider>
      {details}
    </>
  );
};
