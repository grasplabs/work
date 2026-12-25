import { recipientEmailSchema } from "@grasp-os/shared/held-edits";
import { unresolvedPlaceholdersOf } from "@grasp-os/shared/home-skills";
import type { Card as DraftCard, Mailbox } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";

import { codeText } from "../error-words.ts";
import { Why } from "../why-tooltip.tsx";
import { ofTeammate, useKept } from "./kept.ts";
import { useMailboxes } from "./mailboxes.ts";
import type { Without } from "./mailboxes.ts";
import type { Message } from "./message.ts";
import { Unread } from "./pages.tsx";
import type { Words } from "./undo-draft.ts";

// Sending a reply that was checked from the person's own mailbox: from
// which, why it waits, and what stands in its place where there is none.

/** The reply as it stands on the page, and how it is given to core. */
interface Writing extends Pick<Message, "subject" | "text"> {
  /** Whom it goes to (`useWhom`). */
  to: string | null;
  busy: boolean;
  /** On its way to core. */
  sending: boolean;
  send: (mailbox: Mailbox, twice?: boolean) => Promise<void>;
}

/** The way to send it from here: none where core offers none, or there is no mailbox it may go from. */
export interface Mailing {
  /** Why it waits; undefined once it can go. */
  held: string | undefined;
  /** The mailboxes are still being read. */
  reading: boolean;
  send: (twice?: boolean) => void;
}

/** Whom a draft goes to: as its request said, else as said here, which stays for an undo to come back to. */
export const useWhom = ({ teammateId, draftId, to }: DraftCard) => {
  const [said, setSaid] = useKept<Pick<Words, "to">>(
    ofTeammate(teammateId, `to ${draftId}`)
  );
  return {
    to: to ?? said?.to ?? null,
    sayTo: (next: string) => {
      setSaid({ to: next }, true);
    },
  };
};

/** Why what stands here can't be sent as it is; undefined once it can. */
const useSendHeld = (
  { body, block }: DraftCard,
  { to, subject, text }: Writing,
  hasMailbox: boolean,
  soul: string | undefined
): string | undefined => {
  const { t } = useLingui();
  if (soul !== undefined) {
    return t`One moment, ${soul} is still busy with your last message.`;
  }
  if (!hasMailbox) {
    return t`Choose a mailbox first.`;
  }
  const address = to?.trim() ?? "";
  if (address === "") {
    return t`Add someone to send it to first.`;
  }
  if (!recipientEmailSchema.safeParse(address).success) {
    return t`Enter a valid email address.`;
  }
  if (subject.trim() === "") {
    return t`Add a subject first.`;
  }
  if (text.trim() === "") {
    return t`Write your message first.`;
  }
  // Brackets it was written with are a price list's own words, as core has it.
  return unresolvedPlaceholdersOf(text).some(
    (gap) => !`${body ?? ""}${block}`.includes(gap)
  )
    ? codeText("home.placeholder_left", "")
    : undefined;
};

/** What there is of the person's own mailboxes to send it from, and the way to. */
export const useMailing = (
  card: DraftCard,
  doing: Writing,
  /** The Soul the person asked something that may change it, until it answered (`Checked`). */
  soul: string | undefined
) => {
  const goes = card.actions.includes("approveSend");
  const from = useMailboxes(card, goes);
  const { without, mailbox, mailboxes } = from;
  const reading = without === undefined && mailboxes.length === 0;
  const held = useSendHeld(card, doing, reading || mailbox !== undefined, soul);
  const mailing: Mailing | undefined =
    goes && without === undefined
      ? {
          held,
          reading,
          send: (twice) => {
            if (mailbox !== undefined && held === undefined) {
              void doing.send(mailbox, twice);
            }
          },
        }
      : undefined;
  return { ...from, goes, mailing };
};

/** Sends it from here; while it can't go, it waits and says why. */
export const Send = ({
  doing: { busy, sending },
  mailing: { held, reading, send },
  quiet,
}: {
  doing: Pick<Writing, "busy" | "sending">;
  mailing: Mailing;
  /** Something else comes first. */
  quiet: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Why why={held}>
      <Button
        disabled={busy || reading || held !== undefined}
        focusableWhenDisabled
        onClick={() => {
          send();
        }}
        size="sm"
        status={sending ? "loading" : "idle"}
        variant={quiet ? "outline" : "default"}
      >
        {t({ message: "Send", context: "sends a mail reply" })}
      </Button>
    </Why>
  );
};

/** Why there is no way to send it from here, though it could be. */
export const NoMailbox = ({ why }: { why: Without }) => {
  if (why === "failed") {
    return (
      <Unread>
        <Trans>Your mailbox couldn’t be read just now.</Trans>
      </Unread>
    );
  }
  return (
    <Text as="p" color="muted" size="sm">
      {why === "off" ? (
        codeText("home.sending_off", "")
      ) : (
        <Trans>
          <TextLink asChild>
            <Link to="/connectors">Connect your mailbox</Link>
          </TextLink>{" "}
          to send this.
        </Trans>
      )}
    </Text>
  );
};
