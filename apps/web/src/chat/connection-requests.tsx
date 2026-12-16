import type {
  ChatConnectionRequest,
  ChatWaitsPart,
} from "@grasp-os/shared/chat";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import { PauseNote } from "../answer-pause.tsx";
import type { AnswersPause } from "../answer-pause.tsx";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { toolWords } from "../connections/tool-choices.ts";
import type { Session } from "../core.ts";
import { failureText } from "../error-words.ts";
import { formatList } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { Facts } from "./approval-parts.tsx";
import { CardFoot, CardHead, ChatCard } from "./chat-card.tsx";
import { DecisionButton } from "./decision-button.tsx";
import { FailureLine } from "./failure-line.tsx";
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
  source,
  pause,
  onDecided,
}: {
  chatId: string;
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
  const titleOf = (app: string) => t`Allow ${app} in this chat`;
  const deny = async (): Promise<void> => {
    await decide(async (session) => {
      await session.chats.denyConnection(chatId, request.id);
    });
  };
  return (
    <ChatCard label={titleOf(name)}>
      {note}
      <CardHead
        mark={
          <ProviderMark
            size="xs"
            id={source?.provider ?? ""}
            name={request.name ?? name}
            logo={source?.logo ?? null}
          />
        }
      >
        {titleOf(request.name ?? name)}
        {request.name === null || request.accountName === null ? null : (
          <Text as="span" size="sm" color="muted" wrap="anywhere">
            {" · "}
            {request.accountName}
          </Text>
        )}
      </CardHead>
      <RequestDetails request={request} />
      <FailureLine>{failure}</FailureLine>
      {/* Named for what each decides, so several requests read apart. */}
      <Collapsible fitContent variant="plain">
        <CardFoot tools={<CollapsibleTrigger aria-label={t`Details: ${name}`}>
          {t`Details`}
        </CollapsibleTrigger>}>
          <DecisionButton
            disabled={busy}
            label={t`Cancel: ${name}`}
            onPress={deny}
            pausedBy={pausedBy}
            variant="ghost"
          >
            {t`Cancel`}
          </DecisionButton>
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
        </CardFoot>
        <CollapsibleContent>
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
        </CollapsibleContent>
      </Collapsible>
    </ChatCard>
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
          source={sourceNames.get(request.connectionId)}
        />
      ))}
    </section>
  );
};
