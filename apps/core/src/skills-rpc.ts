import { agentErrors } from "@grasp-os/shared/agent";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId } from "@grasp-os/shared/ids";
import type {
  ChatSkill,
  ConnectorSkill,
  ListedSkill,
  SkillAudienceAsked,
  SkillProposal,
  SkillShare,
  SkillsApi,
  SkillsOverview,
  SkillTestCase,
  SkillTestResult,
  SkillText,
  SkillUpdate,
} from "@grasp-os/shared/skills";

import { chatAgentId, chatAuthority } from "./agent-scope.ts";
import { heldIn } from "./agent-skills.ts";
import { chatSkillsFor, connectorSkillsFor } from "./brain-skills.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import {
  acceptProposal,
  dismissProposal,
  skillProposalsFor,
} from "./skill-proposals.ts";
import {
  approveShare,
  declineShare,
  readSkill,
  removeOwnSkill,
  restoreOwnSkill,
  retireSkill,
  saveOwnSkill,
  shareOwnSkill,
  skillsOverview,
  waitingShares,
} from "./skill-shares.ts";
import { compareProposal, testProposal } from "./skill-updates.ts";

// Skills over `/rpc` (`session.skills`), for a member on their own
// session. Who they are comes from the session, never from what they
// send; skill-shares.ts holds every rule, admins' included. No agent
// reaches this: agents only read skills (agent-skills.ts).

/** Use the same reach, active connections and granted tools as the personal turn.
 * No grants are inferred from the page's list of connections. */
export const chatSkills = async (
  env: Env,
  personId: string,
  chatId: ChatId
): Promise<ChatSkill[]> => {
  const scope = {
    agentId: chatAgentId,
    personId,
    ownChat: true,
    workspaceId: personalWorkspaceId(personId),
    chatId,
  };
  return await chatSkillsFor(
    env,
    chatAuthority(scope),
    heldIn(env, scope, "person")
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
  async forChat(chatId: string = crypto.randomUUID()): Promise<ChatSkill[]> {
    return await withPerson(this.#check, async ({ userId }) => {
      const parsed = chatIdSchema.safeParse(chatId);
      if (!parsed.success) {
        throw agentErrors.create("agent.chat_not_found");
      }
      return await chatSkills(this.#env, userId, parsed.data);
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

  async compareProposal(key: string, name: string): Promise<SkillUpdate> {
    return await withPerson(
      this.#check,
      async (person) => await compareProposal(this.#env, person, key, name)
    );
  }

  async testProposal(
    key: string,
    name: string,
    version: number,
    cases: SkillTestCase[],
    apply: boolean
  ): Promise<SkillTestResult> {
    return await withPerson(
      this.#check,
      async (person) =>
        await testProposal(this.#env, person, key, name, {
          version,
          cases,
          apply,
        })
    );
  }

  async restore(
    name: string,
    version: number,
    after: number
  ): Promise<ListedSkill> {
    return await withPerson(
      this.#check,
      async (person) =>
        await restoreOwnSkill(this.#env, person, name, version, after)
    );
  }

  /** The shares that wait for an admin, for the waiting feed (waiting-rpc.ts). */
  async waiting(): Promise<SkillShare[]> {
    return await withPerson(
      this.#check,
      async (person) => await waitingShares(this.#env, person)
    );
  }
}
