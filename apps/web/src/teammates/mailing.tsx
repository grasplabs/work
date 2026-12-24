import { unresolvedPlaceholdersOf } from "@grasp-os/shared/home-skills";
import type { Card as DraftCard, Mailbox } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";

import { codeText } from "../error-words.ts";
import { Why } from "../why-tooltip.tsx";
import { useMailboxes } from "./mailboxes.ts";
import type { Without } from "./mailboxes.ts";
import type { Message } from "./message.ts";
import { Unread } from "./pages.tsx";

// Sending a reply that was checked from the person's own mailbox: from
// which, why it waits, and what stands in its place where there is none.

/** The reply as it stands on the page, and how it is given to core. */
interface Writing extends Pick<Message, "subject" | "text"> {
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

/** Whether a reply is one to send at all: core offers it, and it goes to someone. */
const canGo = ({ actions, to }: DraftCard): boolean =>
  actions.includes("approveSend") && to !== null;

/** Why what stands here can't be sent as it is; undefined once it can. */
const useSendHeld = (
  { body, block }: DraftCard,
  { subject, text }: Writing,
  hasMailbox: boolean
): string | undefined => {
  const { t } = useLingui();
  if (!hasMailbox) {
    return t`Choose a mailbox first.`;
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
export const useMailing = (card: DraftCard, doing: Writing) => {
  const goes = canGo(card);
  const from = useMailboxes(card, goes);
  const { without, mailbox, mailboxes } = from;
  const reading = without === undefined && mailboxes.length === 0;
  const held = useSendHeld(card, doing, reading || mailbox !== undefined);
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
