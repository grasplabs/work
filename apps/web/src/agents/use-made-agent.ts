import type { Agent } from "@grasp-os/shared/agents";
import type { ChatToolEvent } from "@grasp-os/shared/chat";
import { useEffect, useState } from "react";

import { loadFromCore, nullIfRefused } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import type { SaveLook } from "./agent-orb-picker.tsx";

/** The agent of the chat `chatId`, as read after `call`, the last that made or changed it. */
interface Made {
  chatId: string;
  call: number | undefined;
  agent: Agent | null;
}

/** The calls that make the chat's agent or change it (core's agent-setup.ts). */
const setups = new Set(["agentSetup.create", "agentSetup.update"]);

/**
 * The agent the chat `chatId` from New agent made, as core has it now:
 * which one it is, the chat's own record says (`ChatSummary.madeAgentId`).
 * Read as the chat opens, again as each call that makes or changes it lands
 * (`tools`, the chat's latest calls, which only say when), and as the
 * person renames or recolours it here. None until it is made, and none once
 * it was deleted.
 */
export const useMadeAgent = (
  chatId: string | undefined,
  tools: readonly ChatToolEvent[]
) => {
  const core = useCore();
  const { busy, failure, run } = useCoreAction();
  const last = tools.findLast(
    ({ method, outcome }) => setups.has(method) && outcome === "ok"
  );
  const call = last?.id;
  const [read, setRead] = useState<Made>();
  useEffect(() => {
    const left = new AbortController();
    const follow = async (of: string): Promise<void> => {
      const found = await loadFromCore(
        core,
        async (session) => {
          const { madeAgentId } = await session.chats.summary(of);
          return madeAgentId === null
            ? null
            : await nullIfRefused(session.connections.agent(madeAgentId));
        },
        left.signal
      );
      if (found.state === "ready") {
        setRead({ chatId: of, call, agent: found.data });
      }
    };
    if (chatId !== undefined) {
      void follow(chatId);
    }
    return () => {
      left.abort();
    };
  }, [core, chatId, call]);
  const agent =
    chatId !== undefined && read?.chatId === chatId
      ? (read.agent ?? undefined)
      : undefined;
  const save: SaveLook = async (said) => {
    if (agent === undefined || chatId === undefined) {
      return false;
    }
    const { name, job, face, model, modelRole } = agent;
    const saved = await run(async (session) => {
      await session.connections.changeAgent(agent.id, {
        name,
        job,
        face,
        model,
        modelRole,
        ...said,
      });
      return await session.connections.agent(agent.id);
    });
    if (saved === undefined) {
      return false;
    }
    setRead({ chatId, call, agent: saved });
    return true;
  };
  return {
    agent,
    /** Which call the agent is as of: another one, and the Orb nods. */
    call: read?.call,
    /** Whether its making is the last that happened to it. */
    fresh: last?.method === "agentSetup.create",
    busy,
    failure,
    save,
  };
};
