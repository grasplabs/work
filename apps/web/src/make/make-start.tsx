import type { ChatPlanKind } from "@grasp-os/shared/chat";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useId } from "react";

import { chatLink } from "../chat/chat-link.ts";
import { openedStarting } from "../chat/chat-starts.ts";
import { Composer } from "../chat/composer.tsx";
import { useGlobalChat } from "../chat/global-chat.tsx";
import {
  ModelsUnavailableNotice,
  unavailableText,
} from "../chat/models-unavailable.tsx";
import { useAsk } from "../chat/use-ask.ts";
import { pageTransitionAs } from "../navigation.ts";
import { appIdeas, examplesFor } from "./examples.ts";
import { StartColumn, StartRows } from "./start-rows.tsx";
import { useIdeaPicker } from "./use-idea-picker.ts";

const styles = stylex.create({ box: { maxWidth: "100%" } });
const starterIdeas = { app: appIdeas, workflow: examplesFor([]) };

/** A builder can describe a request or edit an example before sending. */
export const MakeStart = ({ kind }: { kind: ChatPlanKind }) => {
  const { t, i18n } = useLingui();
  const id = useId();
  const navigate = useNavigate();
  const { offered, modelsUnavailable, retry } = useGlobalChat();
  const unavailable = unavailableText(modelsUnavailable);
  const draft = `make.${kind}`;
  const { composer } = useAsk(
    undefined,
    offered?.models,
    offered?.efforts,
    undefined,
    {
      onChat: (chatId) => {
        openedStarting(chatId);
        void navigate({ ...chatLink(chatId), ...pageTransitionAs("chat-ask") });
      },
      make: { kind },
      draft,
    }
  );
  const picker = useIdeaPicker(composer, draft);
  return (
    <StartColumn
      id={id}
      line={
        kind === "app" ? (
          <Trans>Build your first App</Trans>
        ) : (
          <Trans>Let routine work run itself</Trans>
        )
      }
    >
      <div data-slot="chat-start-ask">
        <Composer
          style={styles.box}
          placeholder={
            kind === "app" ? t`Describe an App` : t`Describe a workflow`
          }
          {...(unavailable === undefined ? {} : { unavailable })}
          {...composer}
          onText={picker.handleText}
        />
      </div>
      <ModelsUnavailableNotice onRetry={retry} why={modelsUnavailable} />
      <StartRows
        label={t`Ways to start`}
        rows={starterIdeas[kind].map((idea) => ({
          key: idea.process,
          icon: idea.icon,
          words: i18n._(idea.title),
          handlePick:
            composer.busy || picker.handlePick === undefined
              ? undefined
              : () => picker.handlePick?.(i18n._(idea.idea)),
        }))}
      />
    </StartColumn>
  );
};
