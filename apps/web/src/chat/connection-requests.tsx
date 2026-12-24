import type {
  ChatConnectionRequest,
  ChatWaitsPart,
} from "@grasp-os/shared/chat";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import { PauseNote } from "../answer-pause.tsx";
import type { AnswersPause } from "../answer-pause.tsx";
import { toolWords } from "../connections/tool-choices.ts";
import type { Session } from "../core.ts";
import { failureText } from "../error-words.ts";
import { formatList } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { Facts } from "./approval-parts.tsx";
import { DraftFoot } from "./call-foot.tsx";
import { DraftMark } from "./call-head.tsx";
import { DecisionButton } from "./decision-button.tsx";
import { FailureLine } from "./failure-line.tsx";
import { RequestCard, useRequestNames } from "./request-card.tsx";
import type { SourceName } from "./sources.tsx";

// The connections the chat's agent asked to use in this chat (core's
// chat-connections.ts), each on a card: always the person's own personal
// connection, which they grant or deny here. A shared connection is never
// asked for in a chat: its audience decides who may use it
// (connection-audience.tsx). The card shows the request exactly as stored,
// and granting names only its ID: what is granted is what it shows.

const styles = stylex.create({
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
  const actions = formatList(
    request.actions.map((action) => toolWords(action, request.name ?? ""))
  );
  const { resource } = request;
  return (
    <>
      {request.reason === null ? null : (
        <Text size="sm" wrap="anywhere">
          {request.reason}
        </Text>
      )}
      <Facts
        items={[
          { id: "actions", label: t`Access`, value: actions },
          ...(resource === null
            ? []
            : [{ id: "resource", label: t`Only`, value: resource }]),
        ]}
      />
      <Text color="muted" size="xs">
        {t`Access ends when you delete this chat. You still confirm what Grasp sends or changes.`}
      </Text>
    </>
  );
};

const ConnectionRequest = ({
  chatId,
  request,
  name,
  source,
  pause,
  onDecided,
}: {
  chatId: string;
  name: string;
  request: ChatConnectionRequest;
  source: SourceName | undefined;
  /** Held a moment after an answer in the chat moved this card into place. */
  pause: AnswersPause;
  /** Told once it was decided here: whether core took the decision. */
  onDecided: (taken: boolean) => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const router = useRouter();
  const pauseId = useId();
  const [details, setDetails] = useState(false);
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
  const titleOf = (app: string) => t`Allow ${app} in this chat`;
  const deny = async (): Promise<void> => {
    await decide(async (session) => {
      await session.chats.denyConnection(chatId, request.id);
    });
  };
  return (
    <RequestCard
      label={titleOf(name)}
      lead={titleOf(request.name ?? name)}
      rest={
        request.name === null ? undefined : (request.accountName ?? undefined)
      }
      mark={
        <DraftMark
          where={{
            name: request.name ?? name,
            provider: source?.provider ?? request.name ?? "",
            logo: source?.logo ?? null,
          }}
        />
      }
    >
      {note}
      {request.accountName === null ? null : (
        <Text size="sm" wrap="anywhere">
          {request.accountName}
        </Text>
      )}
      <RequestDetails request={request} />
      <FailureLine>{failure}</FailureLine>
      <DraftFoot
        name={name}
        copy={formatList(request.actions)}
        details={{ open: details, onChange: setDetails }}
        cancel={
          <DecisionButton
            disabled={busy}
            label={t`Cancel: ${name}`}
            onPress={deny}
            pausedBy={pausedBy}
            variant="ghost"
          >
            {t`Cancel`}
          </DecisionButton>
        }
        primary={
          <DecisionButton
            disabled={busy}
            label={t`Allow ${name}`}
            onPress={async () => {
              await decide(async (session) => {
                await session.chats.grantConnection(chatId, request.id);
              });
            }}
            pausedBy={pausedBy}
          >
            {t`Allow`}
          </DecisionButton>
        }
      >
        <Facts
          items={[
            {
              id: "tools",
              label: t`Tools`,
              value: formatList(request.actions),
            },
            { id: "binding", label: t`As`, value: request.binding },
          ]}
        />
      </DraftFoot>
    </RequestCard>
  );
};

/**
 * The chat's connection requests, each with its decision, as core sends
 * them (`ChatWaitingKinds.connection`); none before it has.
 */
export const ConnectionRequests = ({
  chatId,
  requests,
  sourceNames,
  pause,
}: {
  chatId: string;
  sourceNames: ReadonlyMap<string, SourceName>;
  requests: ChatWaitsPart<ChatConnectionRequest[]> | undefined;
  /** The pause the chat's answers share (`useAnswersPause`): each decision here holds them all. */
  pause: AnswersPause;
}) => {
  const { t } = useLingui();
  const named = useRequestNames();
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
      {named(shown, nameOf).map(({ request, name }) => (
        <ConnectionRequest
          chatId={chatId}
          key={request.id}
          name={name}
          onDecided={(taken) => {
            pause.hold();
            if (taken) {
              // To the set as it is then: another may have gone meanwhile.
              setGone((before) => new Set([...before, request.id]));
            }
          }}
          pause={pause}
          request={request}
          source={sourceNames.get(request.connectionId)}
        />
      ))}
    </section>
  );
};
