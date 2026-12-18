import type {
  ApproveProposalInput,
  CreateTeammateInput,
  CursorQueryInput,
  DismissProposalInput,
  FollowUpRunView,
  ReconcileUnknownOutcomeInput,
  RedraftProposalInput,
  RehearseShadowInput,
  RetryProposalInput,
  ShadowRehearsalResult,
  SimulatedInboundResult,
  SimulateInboundInput,
  StartFollowUpInput,
  TeammateCursorPage,
  TeammatePlaybook,
  TeammateProfile,
  TeammateProposal,
  TeammatesApi,
  TeammateThreadMessage,
  TeammateThreadSummary,
  TeammateWaitingProposal,
  UndoProposalInput,
  UpdatePlaybookInput,
  UpdateTeammateInput,
} from "@grasp-os/shared/teammates";

import { CoreRpcTarget } from "../rpc-target.ts";
import { withPerson } from "../session-check.ts";
import type { SessionCheck } from "../session-check.ts";
import {
  acknowledgeTeammateProposal,
  approveTeammateProposal,
  createTeammate,
  demoteTeammateTrust,
  dismissTeammateProposal,
  eraseTeammate,
  getTeammate,
  getTeammatePlaybook,
  getTeammateProposal,
  listTeammateFollowUps,
  listTeammates,
  pauseTeammate,
  pendingForSponsor,
  promoteTeammateTrust,
  reconcileTeammateProposal,
  redraftTeammateProposal,
  rehearseTeammateShadow,
  resumeTeammate,
  retryTeammateProposal,
  simulateTeammateInbound,
  startTeammateFollowUp,
  teammateHistory,
  teammateMailbox,
  teammateThreadMessages,
  undoTeammateProposal,
  updateTeammate,
  updateTeammatePlaybook,
} from "./service.ts";

/** Cap'n Web RPC area for autonomous Teammates (`session.teammates`). */
export class TeammatesRpc extends CoreRpcTarget implements TeammatesApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(): Promise<TeammateProfile[]> {
    return await withPerson(
      this.#check,
      async (person) => await listTeammates(this.#env, person)
    );
  }

  async get(teammateId: string): Promise<TeammateProfile> {
    return await withPerson(
      this.#check,
      async (person) => await getTeammate(this.#env, person, teammateId)
    );
  }

  async create(input: CreateTeammateInput): Promise<TeammateProfile> {
    return await withPerson(
      this.#check,
      async (person) => await createTeammate(this.#env, person, input)
    );
  }

  async update(input: UpdateTeammateInput): Promise<TeammateProfile> {
    return await withPerson(
      this.#check,
      async (person) => await updateTeammate(this.#env, person, input)
    );
  }

  async pause(teammateId: string): Promise<TeammateProfile> {
    return await withPerson(
      this.#check,
      async (person) => await pauseTeammate(this.#env, person, teammateId)
    );
  }

  async resume(teammateId: string): Promise<TeammateProfile> {
    return await withPerson(
      this.#check,
      async (person) => await resumeTeammate(this.#env, person, teammateId)
    );
  }

  async promoteTrust(teammateId: string): Promise<TeammateProfile> {
    return await withPerson(
      this.#check,
      async (person) =>
        await promoteTeammateTrust(this.#env, person, teammateId)
    );
  }

  async demoteTrust(teammateId: string): Promise<TeammateProfile> {
    return await withPerson(
      this.#check,
      async (person) => await demoteTeammateTrust(this.#env, person, teammateId)
    );
  }

  async erase(teammateId: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await eraseTeammate(this.#env, person, teammateId);
    });
  }

  async pendingForSponsor(): Promise<TeammateWaitingProposal[]> {
    return await withPerson(
      this.#check,
      async (person) => await pendingForSponsor(this.#env, person)
    );
  }

  async proposal(
    teammateId: string,
    proposalId: string
  ): Promise<TeammateProposal> {
    return await withPerson(
      this.#check,
      async (person) =>
        await getTeammateProposal(this.#env, person, teammateId, proposalId)
    );
  }

  async approveProposal(
    input: ApproveProposalInput
  ): Promise<TeammateProposal> {
    return await withPerson(
      this.#check,
      async (person) => await approveTeammateProposal(this.#env, person, input)
    );
  }

  async dismissProposal(
    input: DismissProposalInput
  ): Promise<TeammateProposal> {
    return await withPerson(
      this.#check,
      async (person) => await dismissTeammateProposal(this.#env, person, input)
    );
  }

  async acknowledgeProposal(
    input: DismissProposalInput
  ): Promise<TeammateProposal> {
    return await withPerson(
      this.#check,
      async (person) =>
        await acknowledgeTeammateProposal(this.#env, person, input)
    );
  }

  async undoProposal(input: UndoProposalInput): Promise<TeammateProposal> {
    return await withPerson(
      this.#check,
      async (person) => await undoTeammateProposal(this.#env, person, input)
    );
  }

  async retryProposal(input: RetryProposalInput): Promise<TeammateProposal> {
    return await withPerson(
      this.#check,
      async (person) => await retryTeammateProposal(this.#env, person, input)
    );
  }

  async redraftProposal(
    input: RedraftProposalInput
  ): Promise<TeammateProposal> {
    return await withPerson(
      this.#check,
      async (person) => await redraftTeammateProposal(this.#env, person, input)
    );
  }

  async reconcileUnknownOutcome(
    input: ReconcileUnknownOutcomeInput
  ): Promise<TeammateProposal> {
    return await withPerson(
      this.#check,
      async (person) =>
        await reconcileTeammateProposal(this.#env, person, input)
    );
  }

  async playbook(teammateId: string): Promise<TeammatePlaybook> {
    return await withPerson(
      this.#check,
      async (person) => await getTeammatePlaybook(this.#env, person, teammateId)
    );
  }

  async updatePlaybook(input: UpdatePlaybookInput): Promise<TeammatePlaybook> {
    return await withPerson(
      this.#check,
      async (person) => await updateTeammatePlaybook(this.#env, person, input)
    );
  }

  async mailbox(
    input: CursorQueryInput
  ): Promise<TeammateCursorPage<TeammateThreadSummary>> {
    return await withPerson(
      this.#check,
      async (person) => await teammateMailbox(this.#env, person, input)
    );
  }

  async threadMessages(
    teammateId: string,
    threadId: string
  ): Promise<TeammateThreadMessage[]> {
    return await withPerson(
      this.#check,
      async (person) =>
        await teammateThreadMessages(this.#env, person, teammateId, threadId)
    );
  }

  async history(
    input: CursorQueryInput
  ): Promise<TeammateCursorPage<TeammateProposal>> {
    return await withPerson(
      this.#check,
      async (person) => await teammateHistory(this.#env, person, input)
    );
  }

  async rehearseShadow(
    input: RehearseShadowInput
  ): Promise<ShadowRehearsalResult> {
    return await withPerson(
      this.#check,
      async (person) => await rehearseTeammateShadow(this.#env, person, input)
    );
  }

  async startFollowUp(input: StartFollowUpInput): Promise<FollowUpRunView> {
    return await withPerson(
      this.#check,
      async (person) => await startTeammateFollowUp(this.#env, person, input)
    );
  }

  async followUps(teammateId: string): Promise<FollowUpRunView[]> {
    return await withPerson(
      this.#check,
      async (person) =>
        await listTeammateFollowUps(this.#env, person, teammateId)
    );
  }

  async simulateInbound(
    input: SimulateInboundInput
  ): Promise<SimulatedInboundResult> {
    if (!import.meta.env.DEV) {
      const { teammateErrors } = await import("@grasp-os/shared/teammates");
      throw teammateErrors.create("teammate.dev_only");
    }
    return await withPerson(
      this.#check,
      async (person) => await simulateTeammateInbound(this.#env, person, input)
    );
  }
}
