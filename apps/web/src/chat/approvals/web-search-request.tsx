import type { ChatWaitingKinds } from "@grasp-os/shared/chat";
import { Text } from "@grasp-os/ui/components/text";
import { GlobeIcon, Icon } from "@grasp-os/ui/lib/icons";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { useCoreAction } from "../../core/use-core-action.ts";
import { CardDisc, CardFoot } from "../cards/chat-card.tsx";
import { FailureLine } from "../failure-line.tsx";
import { PauseNote } from "./answer-pause.tsx";
import type { AnswersPause } from "./answer-pause.tsx";
import { DecisionButton } from "./decision-button.tsx";
import { RequestCard } from "./request-card.tsx";

const styles = stylex.create({
  query: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

export const WebSearchRequest = ({
  chatId,
  search,
  pause,
}: {
  chatId: string;
  search: ChatWaitingKinds["webSearch"];
  pause: AnswersPause;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const [answered, setAnswered] = useState(false);
  const pauseId = useId();
  const pausedBy = pause.held ? pauseId : undefined;
  const decide = async (approve: boolean) => {
    const taken = await run(async (session) => {
      await session.chats.decideWebSearch(chatId, search.id, approve);
      return true;
    });
    setAnswered(taken === true);
  };
  const title = t`Review web search`;
  const freshness = {
    day: t`Past day`,
    week: t`Past week`,
    month: t`Past month`,
  };
  return (
    <RequestCard
      label={title}
      lead={title}
      warning
      mark={
        <CardDisc>
          <Icon icon={GlobeIcon} />
        </CardDisc>
      }
    >
      {pause.held ? <PauseNote id={pauseId} /> : null}
      <Text size="sm">
        <Trans>
          This chat includes restricted information and outside content. Check
          what Grasp will send to the search provider.
        </Trans>
      </Text>
      {search.queries.map((query) => (
        <bdi key={query} {...stylex.props(styles.query)}>
          {query}
        </bdi>
      ))}
      {search.freshness && (
        <Text color="muted" size="sm">
          {freshness[search.freshness]}
        </Text>
      )}
      <FailureLine>{failure}</FailureLine>
      <CardFoot>
        <DecisionButton
          disabled={busy || answered}
          label={t`Decline`}
          onPress={async () => {
            await decide(false);
          }}
          pausedBy={pausedBy}
          variant="ghost"
        >
          <Trans>Decline</Trans>
        </DecisionButton>
        <DecisionButton
          disabled={busy || answered}
          label={t`Search the web`}
          onPress={async () => {
            await decide(true);
          }}
          pausedBy={pausedBy}
        >
          <Trans>Search the web</Trans>
        </DecisionButton>
      </CardFoot>
    </RequestCard>
  );
};
