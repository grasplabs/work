import type { UnknownOutcomeItem } from "@grasp-os/shared/waiting";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { useShown } from "../chat/held-writes.tsx";
import { formatDateTime } from "../format.ts";
import { isUnresolvable, OutcomeDetails } from "../inbox/outcome-details.tsx";
import { HomeAnswers } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import type { EveryonesOutcomeItem, HomeItem } from "./home-items.ts";

// The bodies of a change whose answer was lost: the person's own, to say
// whether it happened, and someone else's, for an admin to follow up.
// Saying a change didn't happen lets it go out again, so that waits while
// any of it is unseen, or no longer kept (withheld).

/** A change whose answer was lost: "It happened" or "It didn't happen", each asked once more. */
export const OutcomeBody = ({
  act,
  item,
  subject,
}: {
  act: CardAct;
  item: HomeItem;
  subject: UnknownOutcomeItem;
}) => {
  const { t } = useLingui();
  const { outcome } = subject;
  const shown = useShown(outcome);
  const unresolvableId = useId();
  const removedId = useId();
  const who = item.context;
  const connection = outcome.connectionName ?? outcome.key.connectionId;
  const unresolvable = isUnresolvable(outcome);
  const removed = outcome.input === null;
  let whyNot: string | undefined;
  if (unresolvable) {
    whyNot = unresolvableId;
  } else if (removed) {
    whyNot = removedId;
  } else if (shown.unseen) {
    whyNot = shown.unseenId;
  }
  const say = (verdict: "happened" | "notHappened", said: string) => () => {
    void act.settle(
      async (session) =>
        await session.waiting.settle({
          kind: "unknownOutcome",
          key: outcome.key,
          claim: outcome.claim,
          verdict,
        }),
      said,
      "answered"
    );
  };
  return (
    <div {...stylex.props(cardStyles.parts)}>
      <OutcomeDetails
        outcome={outcome}
        removedId={removedId}
        shown={shown}
        unresolvableId={unresolvableId}
      />
      <HomeAnswers
        act={act}
        answers={[
          {
            label: t`It didn't happen`,
            name: t`It didn't happen: ${who}`,
            disabled: whyNot !== undefined,
            describedBy: whyNot,
            confirm: {
              title: t`Say it didn't happen?`,
              description: t`Grasp lets it be sent once more, exactly as before, and a run waiting on it sends it again now. Nothing is undone: if it did take effect on ${connection}, it takes effect twice.`,
            },
            onPress: say("notHappened", t`Said it didn't happen: ${who}.`),
          },
          {
            label: t`It happened`,
            name: t`It happened: ${who}`,
            primary: true,
            // Saying it happened sends nothing: it doesn't wait for all of it to be seen.
            disabled: unresolvable,
            describedBy: unresolvable ? unresolvableId : undefined,
            confirm: {
              title: t`Say it happened?`,
              description: t`Grasp records your word that it took effect and never sends it again; a run waiting on it goes on without the answer that was lost. Nothing is changed or undone on ${connection}.`,
              variant: "default",
            },
            onPress: say("happened", t`Said it happened: ${who}.`),
          },
        ]}
      />
    </div>
  );
};

/** Someone else's lost answer, read only: only they can say what became of it. */
export const EveryonesBody = ({
  subject,
}: {
  subject: EveryonesOutcomeItem;
}) => {
  const { t } = useLingui();
  const { listing, person } = subject;
  const connection = listing.connectionName ?? listing.connectionId;
  return (
    <div {...stylex.props(cardStyles.parts)}>
      <Text size="sm">
        {t`Its answer was lost: nobody can tell whether it took effect.`}
      </Text>
      <KeyValueList
        items={[
          { id: "for", label: t`For`, value: person },
          {
            id: "connection",
            label: t`Connection`,
            value:
              listing.resource === null
                ? connection
                : `${connection} · ${listing.resource}`,
          },
          { id: "sent", label: t`Sent`, value: formatDateTime(listing.sentAt) },
          {
            id: "receipt",
            label: t`Receipt`,
            value: (
              <code {...stylex.props(cardStyles.receipt)}>
                {listing.effectKeyHash}
              </code>
            ),
            copyable: listing.effectKeyHash,
          },
        ]}
        orientation="horizontal"
      />
      <Text color="muted" size="sm">
        {t`Only ${person} can say whether it happened.`}
      </Text>
    </div>
  );
};
