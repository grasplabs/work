import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Message, MessageContent } from "@grasp-os/ui/components/message";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  boxOf,
  ChatConversation,
  chatColumn,
  ChatFooter,
  preloadThread,
} from "../chat/chat-body.tsx";
import type { GlobalChat } from "../chat/global-chat.tsx";
import { useStarterReason } from "../chat/starter-tip.tsx";
import { firstStartingPoints } from "./agent-empty.tsx";
import { AgentFailure } from "./agent-facts.tsx";
import { agentTemplates } from "./agent-templates.ts";
import type { AgentTemplate } from "./agent-templates.ts";
import { newAgentStyles } from "./new-agent-styles.ts";

// The last beat of the New agent stage: Grasp's own chat (global-chat.tsx),
// in the slot of a chat that makes an agent, under the Orb. The page says
// hello as the agent and offers a few things to start from; from the first
// question on, the agent is made and changed by talking, by the tools core
// gives that chat alone (core's agent-setup.ts).

const starters = agentTemplates.filter(({ key }) =>
  firstStartingPoints.includes(key)
);

/** The agent's hello: it seems to type for a moment, then says it. */
const Greeting = ({ typing }: { typing: boolean }) => {
  const { t } = useLingui();
  return (
    <div aria-live="polite" data-slot="new-agent-greeting">
      <Message>
        <MessageContent>
          {typing ? (
            <span
              aria-hidden="true"
              data-slot="new-agent-typing"
              {...stylex.props(newAgentStyles.typing)}
            >
              <span {...stylex.props(newAgentStyles.dot)} />
              <span
                {...stylex.props(newAgentStyles.dot, newAgentStyles.dotSecond)}
              />
              <span
                {...stylex.props(newAgentStyles.dot, newAgentStyles.dotThird)}
              />
            </span>
          ) : (
            <div {...stylex.props(newAgentStyles.appear)}>
              <Text as="p" size="default">
                {t`Hi! I'm your new agent. Want to give me a name and tell me what you'd like me to handle?`}
              </Text>
            </div>
          )}
        </MessageContent>
      </Message>
    </div>
  );
};

/** A few things to start from; a press says it to the agent. */
const Starters = ({
  chat,
  onPick,
}: {
  chat: GlobalChat;
  onPick: (template: AgentTemplate) => void;
}) => {
  const { t, i18n } = useLingui();
  const { composer, modelsUnavailable } = chat;
  const reason = useStarterReason(
    modelsUnavailable,
    composer.models === undefined,
    composer.busy
  );
  return (
    <fieldset {...stylex.props(newAgentStyles.starters, newAgentStyles.appear)}>
      <legend {...stylex.props(visuallyHidden)}>{t`Start from an idea`}</legend>
      {starters.map((template) => (
        <Button
          disabled={reason !== undefined}
          focusableWhenDisabled
          key={template.key}
          onClick={() => {
            onPick(template);
          }}
          shape="pill"
          size="sm"
          tooltip={reason}
          variant="secondary"
        >
          {i18n._(template.label)}
        </Button>
      ))}
    </fieldset>
  );
};

/** The new agent's chat, under its Orb. */
export const SetupChat = ({
  chat,
  name,
  failure,
  template,
  onTemplate,
  typing: typingFor,
}: {
  chat: GlobalChat;
  /** The agent's name, once it is made. */
  name: string | undefined;
  /** Why its name or look wasn't changed. */
  failure: string | undefined;
  /** What the person chose to start from before they came: put in the box, to finish and send. */
  template: AgentTemplate | undefined;
  /** Told once it is in the box. */
  onTemplate: () => void;
  /** How long the agent seems to type before it says hello, in ms. */
  typing: number;
}) => {
  const { t, i18n } = useLingui();
  const still = useReducedMotion();
  const body = useRef<HTMLElement>(null);
  const { chatId, composer } = chat;
  // A chat come back to has said hello already.
  const [greeted, setGreeted] = useState(chatId !== undefined);
  const typing = !greeted && !still && typingFor > 0;
  useEffect(() => {
    if (!typing) {
      return nothing;
    }
    const timer = setTimeout(() => {
      setGreeted(true);
    }, typingFor);
    return () => {
      clearTimeout(timer);
    };
  }, [typing, typingFor]);
  const focusBox = () => {
    boxOf(body.current)?.focus();
  };
  // Once the models are known, so a link fills no box that turns out to be
  // off; a draft the person left here stays.
  const loading = composer.models === undefined;
  const fill = useEffectEvent((chosen: AgentTemplate) => {
    if (composer.text.trim() === "" && chat.modelsUnavailable === undefined) {
      composer.onText(i18n._(chosen.ask));
    }
    onTemplate();
  });
  useEffect(() => {
    if (template !== undefined && !loading) {
      fill(template);
    }
  }, [template, loading]);
  const focus = useEffectEvent(focusBox);
  useEffect(() => {
    focus();
    // The conversation's code is there when the first question is sent.
    void preloadThread();
  }, []);
  return (
    <div {...stylex.props(newAgentStyles.chat, newAgentStyles.rise)}>
      <div {...stylex.props(newAgentStyles.chatHead)}>
        <div key={name} {...stylex.props(newAgentStyles.appear)}>
          <Heading level={1} size="default">
            {name ?? t`New agent`}
          </Heading>
        </div>
        <AgentFailure>{failure}</AgentFailure>
      </div>
      <section
        aria-label={t`Chat`}
        ref={body}
        {...stylex.props(chatColumn.column)}
      >
        <ChatConversation
          chat={chat}
          compact
          focusBox={focusBox}
          greeting={<Greeting typing={typing} />}
          key={chatId}
          seen
        />
        {chatId === undefined && !typing ? (
          <Starters
            chat={chat}
            onPick={({ ask }) => {
              // As from the box: one that isn't sent comes back into it.
              void chat.ask(i18n._(ask), [], [], "box");
              focusBox();
            }}
          />
        ) : null}
        <ChatFooter chat={chat} inColumn listening />
      </section>
    </div>
  );
};
