import type {
  BrainApi,
  BrainForgetPreview,
  BrainTools,
  Gap,
  TeamGroup,
  TeamGroupInput,
  ThinkingGround,
  Workspace,
} from "@grasp-os/shared/brain";
import type {
  BrainRecordInput,
  BrainRecordsAdded,
} from "@grasp-os/shared/brain-records";
import { isAdmin } from "@grasp-os/shared/roles";
import type { WorkKnowledge } from "@grasp-os/shared/work-knowledge";

import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { CoreRpcTarget } from "../rpc/target.ts";
import { forget, forgetPreview } from "./forget.ts";
import {
  answerGap,
  askAboutGap,
  closeGap,
  gapAnswerOf,
  redactGapAnswer,
} from "./gaps.ts";
import { onboardingHeld } from "./onboarding-facts.ts";
import { addBrainRecords } from "./records.ts";
import { saveTeamGroups } from "./team-groups.ts";
import { askMorePeople, workKnowledge } from "./work-rpc.ts";
import {
  gapAsRead,
  brainTeams,
  readBrainTools,
  knowledgeGround,
  readBrain,
  readThinkingGround,
} from "./workspace.ts";

/**
 * The company brain over `/rpc`: for anyone signed in. It reads nothing
 * from Knowledge. Adding records is audited, with the records it added;
 * taking them out is, by each record's key (brain/forget.ts).
 */
export class BrainRpc extends CoreRpcTarget implements BrainApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async work(id: string): Promise<WorkKnowledge> {
    return await withPerson(
      this.#check,
      async (person) =>
        await workKnowledge(
          this.#env,
          person,
          id,
          async () => await knowledgeGround(this.#env, person)
        )
    );
  }

  async askMorePeople(id: string): Promise<WorkKnowledge> {
    return await withPerson(
      this.#check,
      async (person) =>
        await askMorePeople(
          this.#env,
          person,
          id,
          async () => await knowledgeGround(this.#env, person)
        )
    );
  }

  async read(): Promise<Workspace> {
    return await withPerson(
      this.#check,
      async (person) => await readBrain(this.#env, person)
    );
  }

  async tools(): Promise<BrainTools> {
    return await withPerson(
      this.#check,
      async (person) => await readBrainTools(this.#env, person)
    );
  }

  async thinking(): Promise<ThinkingGround> {
    return await withPerson(
      this.#check,
      async (person) => await readThinkingGround(this.#env, person)
    );
  }

  async addRecords(records: BrainRecordInput[]): Promise<BrainRecordsAdded> {
    return await withPerson(
      this.#check,
      async (person) =>
        await addBrainRecords(
          this.#env,
          person,
          records,
          async () => await onboardingHeld(this.#env)
        )
    );
  }

  async forgetPreview(target: unknown): Promise<BrainForgetPreview> {
    return await withPerson(
      this.#check,
      async (person) => await forgetPreview(this.#env, person, target)
    );
  }

  async forget(target: unknown): Promise<BrainForgetPreview> {
    return await withPerson(
      this.#check,
      async (person) => await forget(this.#env, person, target)
    );
  }

  async askAboutGap(gapId: string): Promise<Gap> {
    return await withPerson(
      this.#check,
      async (person) => await askAboutGap(this.#env, person, gapId)
    );
  }

  async answerGap(gapId: string, answer: string): Promise<Gap> {
    return await withPerson(this.#check, async (person) => {
      // Any member answers: the gap as `brain.read` serves it to them,
      // naming its source and what it is about as they read them
      // (brain/conversations.ts, and nothing taken out of the brain).
      // Read before the answer is written, so nothing after it can fail
      // it, and after the answer is checked, so every reader is refused
      // alike; an admin reads it as added, as `answerGap` gives it.
      const words = gapAnswerOf(answer);
      const read = isAdmin(person.role)
        ? undefined
        : await gapAsRead(this.#env, person, gapId);
      const answered = await answerGap(this.#env, person, gapId, words);
      return { ...answered, ...read };
    });
  }

  async redactGapAnswer(gapId: string): Promise<Gap> {
    return await withPerson(
      this.#check,
      async (person) => await redactGapAnswer(this.#env, person, gapId)
    );
  }

  async closeGap(gapId: string): Promise<Gap> {
    return await withPerson(
      this.#check,
      async (person) => await closeGap(this.#env, person, gapId)
    );
  }

  async saveTeamGroups(
    revision: string | null,
    groups: TeamGroupInput[]
  ): Promise<TeamGroup[]> {
    return await withPerson(
      this.#check,
      async (person) =>
        await saveTeamGroups(
          this.#env,
          person,
          revision,
          groups,
          async () => await brainTeams(this.#env)
        )
    );
  }
}
