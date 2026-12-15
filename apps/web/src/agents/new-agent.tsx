import type { CompanyToolClass } from "@grasp-os/shared/connect";
import { Button } from "@grasp-os/ui/components/button";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { activeChat, setActiveChat, showSlot } from "../chat/active-chat.ts";
import { newAgentSlot } from "../chat/chat-subject.ts";
import { useGlobalChat } from "../chat/global-chat.tsx";
import type { GlobalChat } from "../chat/global-chat.tsx";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { useAnswered } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { pageTransitionAs } from "../navigation.ts";
import { AgentLookCard, useAgentLook } from "./agent-orb-picker.tsx";
import { agentTemplates } from "./agent-templates.ts";
import { SetupChat } from "./new-agent-chat.tsx";
import { haloConnectorLimit } from "./new-agent-connectors.ts";
import type { SetupConnector } from "./new-agent-connectors.ts";
import { StageCorner, StageScene } from "./new-agent-stage.tsx";
import type { SetupStep } from "./new-agent-stage.tsx";
import { MeetStep, ToolsStep } from "./new-agent-steps.tsx";
import { newAgentStyles } from "./new-agent-styles.ts";
import type { OrbState } from "./orb/engine.ts";
import { paletteFrom } from "./orb/palette.ts";
import { stageBeats, useStageBeats } from "./stage-beats.ts";
import type { Beats } from "./stage-beats.ts";
import { useMadeAgent } from "./use-made-agent.ts";

// Making a new agent: a bare canvas with the agent itself on it, the living
// Orb. The person meets it, switches on what it may use, then talks: the
// Orb goes up and the rest of the page is Grasp's chat, which makes the
// agent as they say (new-agent-chat.tsx). There is no form: its name,
// instructions, schedule and look come from the chat, and change there, on
// its Orb, or on its own page. What was switched on goes along as the chat
// starts (`ChatMake`), so nothing said in the chat can add to it.

/** The beats of the stage, and how long the agent seems to type before its hello. */
export interface StageTimes extends Beats {
  typing: number;
}

const stageTimes: StageTimes = { ...stageBeats, typing: durations.work };

/** Under reduced motion each step is simply there. */
const noTimes: StageTimes = { leave: 0, alone: 0, typing: 0 };

/** What the route reads from core for the first two beats. */
export interface NewAgentData {
  /** Whether the company lets people make agents of their own. */
  ownOn: boolean;
  /** Workspace connectors (connected first, then offered), which drift round the Orb. */
  connectors: readonly SetupConnector[];
}

/**
 * Has Grasp's chat be the one this page makes an agent in while it is open:
 * `chatId`'s, as the address has it, or a new one, started with
 * `toolClasses` switched on. The address follows the chat its first
 * question starts, so a reload comes back to it. Answers the chat once it
 * is this page's.
 */
const useSetupChat = (
  chatId: string | undefined,
  toolClasses: readonly CompanyToolClass[]
): GlobalChat | undefined => {
  const navigate = useNavigate();
  const chat = useGlobalChat();
  const { slot, chatId: shown } = chat;
  useEffect(() => {
    showSlot(newAgentSlot, undefined, {
      kind: "agent",
      toolClasses: [...toolClasses],
    });
  }, [toolClasses]);
  useEffect(
    () => () => {
      showSlot("chat");
    },
    []
  );
  useEffect(() => {
    setActiveChat(chatId, newAgentSlot);
  }, [chatId]);
  useEffect(() => {
    // When the address itself changed the render can still show the old slot.
    if (
      slot === newAgentSlot &&
      shown !== chatId &&
      activeChat(newAgentSlot) === shown
    ) {
      void navigate({
        to: "/agents/new",
        search: shown === undefined ? {} : { chat: shown },
        replace: true,
      });
    }
  }, [slot, chatId, shown, navigate]);
  return slot === newAgentSlot ? chat : undefined;
};

/** What the Orb does, from what its chat does. */
const orbStateOf = (chat: GlobalChat | undefined, fresh: boolean): OrbState => {
  if (chat === undefined) {
    return "idle";
  }
  const { view, composer } = chat;
  if (view.running) {
    return (view.partial?.text ?? "") === "" ? "think" : "speak";
  }
  if (composer.text !== "") {
    return "listen";
  }
  return fresh ? "complete" : "idle";
};

/** The stage itself, on screen before core has answered (`data` undefined): the Orb alone, then the first step. */
const NewAgentStage = ({
  template: templateKey,
  chatId,
  company,
  data,
  times,
}: {
  template: string | undefined;
  chatId: string | undefined;
  company: boolean;
  data: NewAgentData | undefined;
  times: StageTimes;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const still = useReducedMotion();
  const { typing, ...beats } = still ? noTimes : times;
  const connectors = data?.connectors ?? [];
  const template = agentTemplates.find(({ key }) => key === templateKey);
  const [toolClasses, setToolClasses] = useState<readonly CompanyToolClass[]>(
    []
  );
  // The chat goes back to the tools only for who came by them.
  const [cameByTools, setCameByTools] = useState(false);
  const { step, phase, goTo, sceneRef } = useStageBeats<SetupStep>(
    // Started from a template, or come back to: straight to the chat.
    template === undefined && chatId === undefined ? "meet" : "chat",
    beats,
    data !== undefined
  );
  const setup = useSetupChat(chatId, toolClasses);
  const chat = step === "chat" ? setup : undefined;
  const made = useMadeAgent(chat?.view.tools ?? []);
  const { agent } = made;
  const look = useAgentLook(agent, !made.busy, made.save);

  const stageRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shownStepRef = useRef<SetupStep>(step);
  // The keyboard goes with the step: to the stage while the Orb is alone on
  // it, then to the new step's heading, or the chat's box, which takes it
  // itself; never as the page opens.
  useEffect(() => {
    if (shownStepRef.current === step) {
      return;
    }
    if (phase !== "here") {
      stageRef.current?.focus();
      return;
    }
    shownStepRef.current = step;
    headingRef.current?.focus();
  }, [step, phase]);

  const toChat = () => {
    goTo("chat");
  };
  const copy = { headingRef, leaving: phase === "leaving" };
  const steps: Record<SetupStep, ReactNode> = {
    meet: (
      <MeetStep
        {...copy}
        onContinue={() => {
          setCameByTools(true);
          goTo("tools");
        }}
      />
    ),
    tools: (
      <ToolsStep
        connectors={connectors}
        forCompany={company}
        {...copy}
        onContinue={toChat}
        onToggle={(toolClass, on) => {
          setToolClasses(
            on
              ? [...toolClasses, toolClass]
              : toolClasses.filter((each) => each !== toolClass)
          );
        }}
        onWithout={() => {
          setToolClasses([]);
          toChat();
        }}
        toolClasses={toolClasses}
      />
    ),
    chat:
      chat === undefined ? null : (
        <SetupChat
          chat={chat}
          failure={made.failure}
          name={agent?.name}
          onTemplate={() => {
            void navigate({ to: "/agents/new", search: {}, replace: true });
          }}
          template={template}
          typing={typing}
        />
      ),
  };
  // Once the chat began, what was switched on is settled: no way back to it.
  const back: Partial<Record<SetupStep, SetupStep>> = {
    tools: "meet",
    ...(cameByTools && chatId === undefined ? { chat: "tools" } : {}),
  };
  const before = back[step];
  return (
    <div {...stylex.props(newAgentStyles.canvas)}>
      <StageCorner
        onBack={
          before === undefined
            ? undefined
            : () => {
                goTo(before);
              }
        }
      />
      {agent === undefined ? null : (
        <div {...stylex.props(newAgentStyles.settings, newAgentStyles.appear)}>
          <Button asChild shape="pill" size="sm" variant="ghost">
            <Link
              params={{ agent: agent.id }}
              to="/agents/$agent"
              {...pageTransitionAs("agent-made")}
            >
              {t`Settings`}
            </Link>
          </Button>
        </div>
      )}
      <div {...stylex.props(newAgentStyles.scroll)}>
        <section
          aria-label={t`New agent`}
          data-phase={phase}
          ref={stageRef}
          tabIndex={-1}
          {...stylex.props(
            newAgentStyles.stage,
            step === "chat" && newAgentStyles.stageChat
          )}
        >
          <StageScene
            connectors={connectors.slice(0, haloConnectorLimit)}
            nodOn={`${String(toolClasses.length)} ${String(made.call)} ${String(look.nods)}`}
            palette={look.palette ?? paletteFrom("")}
            phase={phase}
            ref={sceneRef}
            state={orbStateOf(chat, made.fresh)}
            step={step}
            toolsOn={toolClasses.length > 0}
          >
            {agent === undefined ? null : (
              <AgentLookCard look={look}>
                <button
                  aria-label={t`Change name and look`}
                  disabled={!look.can}
                  type="button"
                  {...stylex.props(newAgentStyles.look, focusRing)}
                />
              </AgentLookCard>
            )}
          </StageScene>
          {phase === "alone" ? null : steps[step]}
        </section>
      </div>
    </div>
  );
};

/**
 * The new agent's page, drawn immediately: the Orb is on its canvas before
 * core answers, so the view transition (`styles.css` `agent-new`) lands on
 * it, and stays the same Orb once the first step's words rise in under it.
 */
export const NewAgent = ({
  page,
  template,
  chat,
  company,
  times = stageTimes,
}: {
  page: Promise<Loaded<NewAgentData>>;
  /** What to start from, by its key: straight to the chat with it. */
  template?: string | undefined;
  /** The chat that makes the agent, once it began. */
  chat?: string | undefined;
  /** Whether they may make one for the company: its admins. */
  company: boolean;
  /** How long each beat lasts; tests may pass none. */
  times?: StageTimes;
}) => {
  const { t } = useLingui();
  const answer = useAnswered(page);
  // Keep the last ready read so sidebar-driven router invalidations never
  // take the person off the stage.
  const [read, setRead] = useState<Loaded<NewAgentData>>();
  const keeps = read?.state === "ready" && answer?.state !== "ready";
  if (answer !== undefined && answer !== read && !keeps) {
    setRead(answer);
  }
  if (read !== undefined && read.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[{ label: t`Agents`, to: "/agents" }, { label: t`New agent` }]}
        page={read}
      />
    );
  }
  if (read !== undefined && !read.data.ownOn && !company) {
    return <Navigate replace to="/agents" />;
  }
  return (
    <NewAgentStage
      chatId={chat}
      company={company}
      data={read?.data}
      template={template}
      times={times}
    />
  );
};
