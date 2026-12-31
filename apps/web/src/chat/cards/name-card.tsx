import type { ChatMessage } from "@grasp-os/shared/chat";
import type { NameProposal, Profile } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { CircleAlertIcon } from "@grasp-os/ui/lib/icons";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { loadFromCore, notLoadedText } from "../../core/load-from-core.tsx";
import type { Loaded } from "../../core/load-from-core.tsx";
import { useCore } from "../../core/use-core.ts";
import { keyOf, profileOf } from "../../teammates/details/profile.ts";
import { useReadAgain } from "../../teammates/sync.ts";
import { useChange } from "../../teammates/use-change.ts";
import { FailureLine } from "../failure-line.tsx";
import { ChatNote } from "../note.tsx";
import { CardLine, ChatCard } from "./chat-card.tsx";

// Another name a Soul proposes for itself (`proposeName`), in its chat. It has
// the name only from the yes here on. What can go wrong: a card further up the
// chat takes back a name given since. So the name it has is read, and again
// whenever a Soul changed, a card whose two names are both of the past has
// nothing to press, and a press goes for the Soul as the card showed it: core
// refuses it once that is another by then.

/** The result that holds the last name proposed: a card for another takes the place of the one before. */
export const lastRename = (
  messages: readonly ChatMessage[]
): number | undefined =>
  messages.findLast(
    (message) => message.role === "result" && message.rename !== undefined
  )?.id;

/** Soul `teammateId` as it is now, or why that can't be told; `again` reads it once more. */
const useSoulNow = (teammateId: NameProposal["teammateId"]) => {
  const core = useCore();
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<Loaded<Profile>>();
  useReadAgain(
    async (signal) => {
      const next = await loadFromCore(
        core,
        async ({ teammates }) => await teammates.get({ teammateId }),
        signal
      );
      if (!signal.aborted) {
        // With core out of reach, what was read stays.
        setRead((before) =>
          next.state === "offline" && before?.state === "ready" ? before : next
        );
      }
    },
    // As the speaker beside it does: one never says another name than the other.
    { onReturn: true },
    `${teammateId} ${attempt}`
  );
  return {
    read,
    again: () => {
      setAttempt((before) => before + 1);
    },
  };
};

/** What the card says of a Soul that is called `now`, and the one press it has. */
const Asked = ({
  proposal: { name, called },
  soul,
}: {
  proposal: NameProposal;
  soul: Profile;
}) => {
  const { busy, failure, change, clear } = useChange();
  /** What it was called as they pressed: cleared once it is called otherwise, so a later return never brings an old failure back. */
  const [pressed, setPressed] = useState<string>();
  const now = soul.name;
  if (pressed !== now && (pressed !== undefined || failure !== undefined)) {
    setPressed(undefined);
    clear();
  }
  const goes = now === called;
  if (!goes && now !== name) {
    return (
      <CardLine>
        <Text color="muted" wrap="anywhere">
          <Trans>The name was changed since. It’s {now} now.</Trans>
        </Text>
      </CardLine>
    );
  }
  return (
    <>
      <CardLine
        action={
          <Button
            disabled={busy}
            focusableWhenDisabled
            onClick={() => {
              setPressed(now);
              void change(
                async ({ teammates }) =>
                  await teammates.update({
                    ...keyOf(soul),
                    profile: profileOf(soul, { name: goes ? name : called }),
                  })
              );
            }}
            size="sm"
            status={busy ? "loading" : "idle"}
            variant={goes ? "outline" : "default"}
          >
            {goes ? <Trans>Undo</Trans> : <Trans>Yes, change it</Trans>}
          </Button>
        }
      >
        {goes ? (
          <output>
            <Text as="span" wrap="anywhere">
              <Trans>
                {name} is called {called} now.
              </Trans>
            </Text>
          </output>
        ) : (
          <Text wrap="anywhere">
            <Trans>
              Rename {name} to {called}?
            </Trans>
          </Text>
        )}
      </CardLine>
      <FailureLine>{pressed === now ? failure : undefined}</FailureLine>
    </>
  );
};

export const NameCard = ({ proposal }: { proposal: NameProposal }) => {
  const { i18n, t } = useLingui();
  const { name, called, teammateId } = proposal;
  const { read, again } = useSoulNow(teammateId);
  const title = t`Another name for ${name}: ${called}`;
  return (
    <ChatCard label={title} slim>
      {read?.state === "ready" ? (
        <Asked proposal={proposal} soul={read.data} />
      ) : (
        // Neither asked nor done before it is known which.
        <CardLine>
          <Text color="muted" wrap="anywhere">
            {title}
          </Text>
        </CardLine>
      )}
      {read === undefined || read.state === "ready" ? null : (
        <ChatNote
          action={
            <Button onClick={again} size="xs" variant="ghost">
              <Trans>Try again</Trans>
            </Button>
          }
          icon={CircleAlertIcon}
          problem
        >
          {notLoadedText(read, i18n)}
        </ChatNote>
      )}
    </ChatCard>
  );
};
