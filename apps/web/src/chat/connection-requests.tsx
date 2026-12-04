import type {
  ChatConnectionRequest,
  ChatWaitsPart,
} from "@grasp-os/shared/chat";
import {
  Confirmation,
  ConfirmationActions,
  ConfirmationRequest,
  ConfirmationTitle,
} from "@grasp-os/ui/components/confirmation";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import { PauseNote } from "../answer-pause.tsx";
import type { AnswersPause } from "../answer-pause.tsx";
import type { Session } from "../core.ts";
import { failureText } from "../error-words.ts";
import { useCoreAction } from "../use-core-action.ts";
import { DecisionButton } from "./decision-button.tsx";
import { FailureLine } from "./failure-line.tsx";

// The connections the chat's agent asked to use in this chat (core's
// chat-connections.ts), each on a card: always the person's own personal
// connection, which they grant or deny here. A shared connection is never
// asked for in a chat: its audience decides who may use it
// (connection-audience.tsx). The card shows the request exactly as stored,
// and granting names only its ID: what is granted is what it shows.

const styles = stylex.create({
  details: {
    display: "grid",
    justifyItems: "start",
    gap: space["2"],
    // A line of its own in the confirmation, under its title.
    flexBasis: "100%",
    minWidth: 0,
  },
  list: { display: "grid", gap: space["2"] },
});

/** The connection a request names: what it reaches and its account, else its ID. */
const nameOf = (request: ChatConnectionRequest): string => {
  const connection = [request.name, request.accountName]
    .filter((part) => part !== null)
    .join(", ");
  return connection === "" ? request.connectionId : connection;
};

/** What the agent asks to do with it, as the person reads it before granting it. */
const RequestDetails = ({ request }: { request: ChatConnectionRequest }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.details)}>
      {request.reason === null ? null : (
        <Text size="sm" wrap="anywhere">
          {request.reason}
        </Text>
      )}
      <KeyValueList
        items={[
          {
            id: "actions",
            label: t`It may`,
            value: request.actions.join(", "),
            mono: true,
          },
          { id: "binding", label: t`As`, value: request.binding, mono: true },
          ...(request.resource === null
            ? []
            : [{ id: "resource", label: t`Only`, value: request.resource }]),
        ]}
      />
      <Text color="muted" size="sm">
        {t`In this chat only, until you delete it. Anything it sends or changes still waits for you to confirm.`}
      </Text>
    </div>
  );
};

const ConnectionRequest = ({
  chatId,
  request,
  pause,
  onDecided,
}: {
  chatId: string;
  request: ChatConnectionRequest;
  /** Held a moment after an answer in the chat moved this card into place. */
  pause: AnswersPause;
  /** Told once it was decided here: whether core took the decision. */
  onDecided: (taken: boolean) => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const router = useRouter();
  const pauseId = useId();
  const pausedBy = pause.held ? pauseId : undefined;
  const note = pause.held ? <PauseNote id={pauseId} /> : null;
  const decide = async (
    decision: (session: Session) => Promise<unknown>
  ): Promise<void> => {
    const taken = await run(async (session) => {
      await decision(session);
      return true;
    });
    onDecided(taken === true);
    // Core notes the decision in the chat, which moves it up the chat
    // list: the list is read again so it shows under its new time.
    await router.invalidate();
  };
  const name = nameOf(request);
  const deny = async (): Promise<void> => {
    await decide(async (session) => {
      await session.chats.denyConnection(chatId, request.id);
    });
  };
  return (
    <Confirmation approval={{ id: request.id }} state="approval-requested">
      {note}
      <ConfirmationTitle>
        <ConfirmationRequest>{t`Use ${name} in this chat`}</ConfirmationRequest>
      </ConfirmationTitle>
      <RequestDetails request={request} />
      <FailureLine>{failure}</FailureLine>
      <ConfirmationActions>
        {/* Named for what each decides, so several requests read apart. */}
        <DecisionButton
          disabled={busy}
          label={t`Deny ${name}`}
          onPress={deny}
          pausedBy={pausedBy}
          variant="outline"
        >
          {t`Deny`}
        </DecisionButton>
        <DecisionButton
          disabled={busy}
          label={t`Grant ${name}`}
          onPress={async () => {
            await decide(async (session) => {
              await session.chats.grantConnection(chatId, request.id);
            });
          }}
          pausedBy={pausedBy}
        >
          {t`Grant`}
        </DecisionButton>
      </ConfirmationActions>
    </Confirmation>
  );
};

/**
 * The chat's connection requests, each with its decision, as core sends
 * them (`ChatWaitingKinds.connection`); none before it has.
 */
export const ConnectionRequests = ({
  chatId,
  requests,
  pause,
}: {
  chatId: string;
  requests: ChatWaitsPart<ChatConnectionRequest[]> | undefined;
  /** The pause the chat's answers share (`WaitingForYou`): each decision here holds them all. */
  pause: AnswersPause;
}) => {
  const { t } = useLingui();
  // Decided here: gone at once, whether or not core sends so.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  if (requests !== undefined && "refused" in requests) {
    // The chat's own requests, read by its person alone.
    return <FailureLine>{failureText(requests.refused, "own")}</FailureLine>;
  }
  const shown = requests?.found.filter(({ id }) => !gone.has(id)) ?? [];
  if (shown.length === 0) {
    return null;
  }
  return (
    <section aria-label={t`Connection requests`} {...stylex.props(styles.list)}>
      {shown.map((request) => (
        <ConnectionRequest
          chatId={chatId}
          key={request.id}
          onDecided={(taken) => {
            pause.hold();
            if (taken) {
              // To the set as it is then: another may have gone meanwhile.
              setGone((before) => new Set([...before, request.id]));
            }
          }}
          pause={pause}
          request={request}
        />
      ))}
    </section>
  );
};
