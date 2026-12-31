import type { NameProposal } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { CircleAlertIcon } from "@grasp-os/ui/lib/icons";
import { Trans, useLingui } from "@lingui/react/macro";

import { useHeldCoreRead } from "../../apps/use-core-read.ts";
import { notLoadedText } from "../../core/load-from-core.tsx";
import { keyOf, profileOf } from "../../teammates/details/profile.ts";
import { useChange } from "../../teammates/use-change.ts";
import { FailureLine } from "../failure-line.tsx";
import { ChatNote } from "../note.tsx";
import { CardFoot, ChatCard } from "./chat-card.tsx";

// Another name a Soul proposes for itself (`proposeName`), in its chat. It has
// the name only from the yes here on, and everything that shows it reads again
// then. The name it has is read, never remembered: it may have been changed in
// its settings since.

export const NameCard = ({
  proposal: { teammateId, name, called },
}: {
  proposal: NameProposal;
}) => {
  const { i18n, t } = useLingui();
  const { loaded, again } = useHeldCoreRead(
    teammateId,
    async ({ teammates }) => await teammates.get({ teammateId })
  );
  const { busy, failure, change } = useChange();
  const now = loaded?.state === "ready" ? loaded.data.name : undefined;
  const goes = now === called;
  const rename = async (to: string): Promise<void> => {
    await change(async ({ teammates }) => {
      const teammate = await teammates.get({ teammateId });
      return await teammates.update({
        ...keyOf(teammate),
        profile: profileOf(teammate, { name: to }),
      });
    });
    again();
  };
  return (
    <ChatCard label={t`Another name for ${name}`}>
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
      {/* Nothing to press before it is known what it is called now. */}
      {now === undefined ? null : (
        <CardFoot>
          <Button
            disabled={busy}
            focusableWhenDisabled
            onClick={() => {
              void rename(goes ? name : called);
            }}
            size="sm"
            status={busy ? "loading" : "idle"}
            variant={goes ? "outline" : "default"}
          >
            {goes ? <Trans>Undo</Trans> : <Trans>Yes, change it</Trans>}
          </Button>
        </CardFoot>
      )}
      {loaded === undefined || loaded.state === "ready" ? null : (
        <ChatNote
          action={
            <Button onClick={again} size="xs" variant="ghost">
              <Trans>Try again</Trans>
            </Button>
          }
          icon={CircleAlertIcon}
          problem
        >
          {notLoadedText(loaded, i18n)}
        </ChatNote>
      )}
      <FailureLine>{failure}</FailureLine>
    </ChatCard>
  );
};
