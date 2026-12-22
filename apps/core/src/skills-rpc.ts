import { agentErrors } from "@grasp-os/shared/agent";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId, ChatRef } from "@grasp-os/shared/ids";
import type {
  ChatSkill,
  ConnectorSkill,
  ListedSkill,
  SkillAudienceAsked,
  SkillProposal,
  SkillShare,
  SkillsApi,
  SkillsOverview,
  SkillText,
} from "@grasp-os/shared/skills";

import { chatAgentId, chatAuthority } from "./agent-scope.ts";
import { heldIn } from "./agent-skills.ts";
import {
  chatSkillsFor,
  connectorSkillsFor,
  skillsReachOf,
} from "./brain/skill-selection.ts";
import { isKeyPart } from "./chat-source-keys.ts";
import { callObject, chatSession, workspace } from "./durable-objects.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import {
  acceptProposal,
  dismissProposal,
  skillProposalsFor,
  suggestedSkill,
} from "./skill-proposals.ts";
import {
  approveShare,
  declineShare,
  readSkill,
  removeOwnSkill,
  retireSkill,
  saveOwnSkill,
  shareOwnSkill,
  skillsOverview,
  waitingShares,
} from "./skill-shares.ts";

// Skills over `/rpc` (`session.skills`), for a member on their own
// session. Who they are comes from the session, never from what they
// send; skill-shares.ts holds every rule, admins' included. No agent
// reaches this: agents only read skills (agent-skills.ts).

/** Whether `personId`'s chat works on a draft, by its own record; no for one not made yet. */
const worksOnDraft = async (
  env: Env,
  personId: string,
  chat: ChatRef
): Promise<boolean> => {
  try {
    const { make } = await workspace(env, chat.workspaceId).chatSummary(
      chat.chatId,
      personId
    );
    return await callObject(
      async () => await chatSession(env, chat).nextOnDraft(personId, make)
    );
  } catch (error) {
    if (agentErrors.codeOf(error) === "agent.chat_not_found") {
      return false;
    }
    throw error;
  }
};

/** Use the same reach, active connections and granted tools as the personal turn.
 * No grants are inferred from the page's list of connections. `building`: the
 * next question makes it a chat that works on a draft, which its own record
 * can't say yet. It only leaves out teams' skills, and the turn never reads it. */
export const chatSkills = async (
  env: Env,
  personId: string,
  chatId: ChatId | undefined,
  building: boolean
): Promise<ChatSkill[]> => {
  const chat = {
    workspaceId: personalWorkspaceId(personId),
    chatId: chatId ?? chatIdSchema.parse(crypto.randomUUID()),
  };
  const onDraft =
    building ||
    (chatId !== undefined && (await worksOnDraft(env, personId, chat)));
  const scope = {
    ...chat,
    agentId: chatAgentId,
    personId,
    ownChat: true,
    ...(onDraft ? { companyBrain: true as const } : {}),
  };
  const reach = skillsReachOf(scope, false);
  return await chatSkillsFor(
    env,
    chatAuthority(scope),
    reach,
    heldIn(env, scope, reach)
  );
};

export class SkillsRpc extends CoreRpcTarget implements SkillsApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async forConnector(connectorId: string): Promise<ConnectorSkill[]> {
    return await withPerson(
      this.#check,
      async (person) =>
        await connectorSkillsFor(this.#env, person.userId, connectorId)
    );
  }

  // A fresh chat has no grants scoped to an existing conversation.
  async forChat(chatId?: string, building = false): Promise<ChatSkill[]> {
    return await withPerson(this.#check, async ({ userId }) => {
      const parsed = chatIdSchema.optional().safeParse(chatId);
      if (!parsed.success) {
        throw agentErrors.create("agent.chat_not_found");
      }
      return await chatSkills(this.#env, userId, parsed.data, building);
    });
  }

  async overview(): Promise<SkillsOverview> {
    return await withPerson(
      this.#check,
      async (person) => await skillsOverview(this.#env, person)
    );
  }

  async read(scope: "own" | "company", name: string): Promise<SkillText> {
    return await withPerson(
      this.#check,
      async (person) => await readSkill(this.#env, person, scope, name)
    );
  }

  async save(text: string): Promise<ListedSkill> {
    return await withPerson(
      this.#check,
      async (person) => await saveOwnSkill(this.#env, person, text)
    );
  }

  async remove(name: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await removeOwnSkill(this.#env, person, name);
    });
  }

  async share(
    name: string,
    version: number,
    audience: SkillAudienceAsked
  ): Promise<SkillShare> {
    return await withPerson(
      this.#check,
      async (person) =>
        await shareOwnSkill(this.#env, person, name, version, audience)
    );
  }

  async approve(id: string): Promise<SkillShare> {
    return await withPerson(
      this.#check,
      async (person) => await approveShare(this.#env, person, id)
    );
  }

  async decline(id: string): Promise<SkillShare> {
    return await withPerson(
      this.#check,
      async (person) => await declineShare(this.#env, person, id)
    );
  }

  async retire(name: string, audience: SkillAudienceAsked): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await retireSkill(this.#env, person, name, audience);
    });
  }

  async suggestedSkill(chatId?: string): Promise<string | null> {
    return await withPerson(this.#check, async (person) => {
      const parsed = chatIdSchema
        .refine(isKeyPart)
        .optional()
        .safeParse(chatId);
      return parsed.success
        ? await suggestedSkill(this.#env, person, parsed.data)
        : null;
    });
  }

  async proposals(): Promise<SkillProposal[]> {
    return await withPerson(
      this.#check,
      async (person) => await skillProposalsFor(this.#env, person)
    );
  }

  async acceptProposal(key: string): Promise<ListedSkill> {
    return await withPerson(
      this.#check,
      async (person) => await acceptProposal(this.#env, person, key)
    );
  }

  async dismissProposal(key: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await dismissProposal(this.#env, person, key);
    });
  }

  /** The shares that wait for an admin, for the waiting feed (waiting-rpc.ts). */
  async waiting(): Promise<SkillShare[]> {
    return await withPerson(
      this.#check,
      async (person) => await waitingShares(this.#env, person)
    );
  }
}
