import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatSoul } from "@grasp-os/shared/chat-plans";
import type { SoulMade } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { useCoreAction } from "../../core/use-core-action.ts";
import { prose } from "../../home/tray-styles.ts";
import { SoulHead } from "../../souls/soul-head.tsx";
import { useJobs } from "../../teammates/jobs.ts";
import { lookFrom } from "../../teammates/look.ts";
import type { Look } from "../../teammates/look.ts";
import { tellDesks } from "../../teammates/sync.ts";
import { FailureLine } from "../failure-line.tsx";
import { CardFoot } from "./chat-card.tsx";
import { MakeCard } from "./make-card.tsx";

// The Soul Grasp's agent proposes (`proposeSoul`), in the chat's thread:
// everything a yes makes, whole and never folded, since the person says yes
// to all of it: its name, its role, what it drafts and how it works, in the
// model's plain text, shown as text. Its look comes by itself, from the
// chat (`lookFrom`), and goes along with the yes. Nothing exists before
// that, and one proposal makes one Soul: from then on the card is the way
// to it. What should be different is said in the chat, and a new proposal
// takes this one's place.

const styles = stylex.create({
  who: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  words: { display: "grid", minWidth: 0 },
  works: { display: "grid", gap: space["1"], minWidth: 0 },
});

/**
 * Whether `reply`'s `callId` has a good result among `messages` before the
 * next assistant message: a call stopped before the tool ran has none, and
 * a later call with the same ID belongs to its own assistant message.
 */
const wasTaken = (
  reply: ChatMessage,
  callId: string,
  messages: readonly ChatMessage[]
): boolean => {
  const from = messages.findIndex(({ id }) => id === reply.id);
  if (from === -1) {
    return false;
  }
  for (let at = from + 1; at < messages.length; at += 1) {
    const next = messages[at];
    if (next === undefined || next.role === "assistant") {
      return false;
    }
    if (next.role === "result" && next.callId === callId && !next.failed) {
      return true;
    }
  }
  return false;
};

/**
 * The Soul `reply` proposed: once the tool took the call (a good result
 * right after `reply`), or once it was made (`made`, which an older history
 * page may hold without its result).
 */
export const soulOf = (
  reply: ChatMessage,
  messages: readonly ChatMessage[]
): ChatSoul | undefined =>
  reply.role !== "assistant" ||
  reply.soul === undefined ||
  (reply.soul.made === undefined &&
    !wasTaken(reply, reply.soul.callId, messages))
    ? undefined
    : reply.soul;

/**
 * The message whose Soul waits for a yes, while nothing runs: the newest
 * proposed, whatever was said since, which is the one core makes. None in
 * a chat that has ended (`readOnly`).
 */
export const pendingSoul = (
  messages: readonly ChatMessage[],
  running: boolean,
  readOnly = false
): number | undefined =>
  running || readOnly
    ? undefined
    : messages.findLast((message) => soulOf(message, messages) !== undefined)
        ?.id;

/** The yes that makes it. */
const Yes = ({
  chatId,
  messageId,
  name,
  look,
  onMade,
}: {
  chatId: string;
  messageId: number;
  name: string;
  look: Look;
  onMade: (made: SoulMade) => void;
}) => {
  const { busy, failure, run } = useCoreAction();
  return (
    <>
      <CardFoot
        tools={
          <Text as="span" color="muted" size="sm">
            <Trans>Or say in the chat what should be different.</Trans>
          </Text>
        }
      >
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={async () => {
            const made = await run(
              async ({ chats }) =>
                await chats.makeSoul(chatId, { messageId, ...look }),
              undefined,
              { repeatable: true }
            );
            if (made !== undefined) {
              onMade(made);
              void tellDesks();
            }
          }}
          size="sm"
          status={busy ? "loading" : "idle"}
        >
          <Trans>Make {name}</Trans>
        </Button>
      </CardFoot>
      <FailureLine>{failure}</FailureLine>
    </>
  );
};

/** The Soul, as a card: all of it, the yes while it waits (`waiting`), and the way to it once made. */
export const SoulCard = ({
  chatId,
  messageId,
  soul,
  waiting,
}: {
  chatId: string;
  /** The message that proposed it, which names it in the yes. */
  messageId: number;
  soul: ChatSoul;
  waiting: boolean;
}) => {
  const { t } = useLingui();
  const { name, role, starter, playbook } = soul;
  const job = useJobs().find((each) => each.starter === starter);
  /** What the yes made, until the chat itself says so. */
  const [answered, setAnswered] = useState<SoulMade>();
  const title = useRef<HTMLHeadingElement>(null);
  const made = soul.made ?? answered;
  const look = made ?? lookFrom(chatId);
  return (
    <MakeCard label={t`A new Soul: ${name}`} waiting={made === undefined}>
      <div {...stylex.props(styles.who)}>
        <SoulHead look={look} size="lg" />
        <div {...stylex.props(styles.words)}>
          <Heading level={3} ref={title} size="xs" tabIndex={-1}>
            {name}
          </Heading>
          <Text color="muted" size="sm" wrap="anywhere">
            {role}
          </Text>
        </div>
      </div>
      <div {...stylex.props(styles.works)}>
        <Text color="default" size="sm" weight="medium">
          <Trans>How {name} works</Trans>
        </Text>
        <p dir="auto" {...stylex.props(prose.text)}>
          {playbook}
        </p>
      </div>
      {/* What it drafts, where that is more than a reply: prices, or times. */}
      {starter === "answers" ? null : (
        <Text color="muted" size="sm">
          {job?.about}
        </Text>
      )}
      <Text color="muted" size="sm">
        <Trans>Someone checks each mail to people outside the company.</Trans>
      </Text>
      {made === undefined ? null : (
        <CardFoot
          tools={
            <Text as="span" color="muted" size="sm">
              {t`${name} is yours now`}
            </Text>
          }
        >
          <Button asChild size="sm" variant="outline">
            <Link search={{ item: made.teammateId }} to="/souls">
              <Trans>Open {name}</Trans>
            </Link>
          </Button>
        </CardFoot>
      )}
      {made === undefined && waiting ? (
        <Yes
          chatId={chatId}
          look={look}
          messageId={messageId}
          name={name}
          onMade={(yes) => {
            setAnswered(yes);
            // The button that had it goes.
            title.current?.focus();
          }}
        />
      ) : null}
    </MakeCard>
  );
};
