import type { Agent } from "@grasp-os/shared/agents";
import type { ChatToolEvent } from "@grasp-os/shared/chat";
import { useEffect, useState } from "react";

import { loadFromCore, nullIfRefused } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import type { SaveLook } from "./agent-orb-picker.tsx";

/** The agent as read after `call`, the chat's call that last made or changed it. */
interface Made {
  id: string;
  call: number | undefined;
  agent: Agent | null;
}

/** The calls that make the chat's agent or change it (core's agent-setup.ts). */
const setups = new Set(["agentSetup.create", "agentSetup.update"]);

/**
 * The agent a chat from New agent made, as core has it now: read as each
 * call that makes or changes it lands (`tools`, the chat's calls), and as
 * the person renames or recolours it here. None until it is made, and
 * none once it was deleted.
 */
export const useMadeAgent = (tools: readonly ChatToolEvent[]) => {
  const core = useCore();
  const { busy, failure, run } = useCoreAction();
  const last = tools.findLast(
    ({ method, outcome, target }) =>
      setups.has(method) && outcome === "ok" && target?.type === "agent"
  );
  const id = last?.target?.id;
  const call = last?.id;
  const [read, setRead] = useState<Made>();
  useEffect(() => {
    let live = true;
    const follow = async (agentId: string): Promise<void> => {
      const found = await loadFromCore(
        core,
        async (session) =>
          await nullIfRefused(session.connections.agent(agentId))
      );
      if (live && found.state === "ready") {
        setRead({ id: agentId, call, agent: found.data });
      }
    };
    if (id !== undefined) {
      void follow(id);
    }
    return () => {
      live = false;
    };
  }, [core, id, call]);
  const agent =
    id !== undefined && read?.id === id ? (read.agent ?? undefined) : undefined;
  const save: SaveLook = async (said) => {
    if (agent === undefined) {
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
    setRead({ id: agent.id, call, agent: saved });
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
