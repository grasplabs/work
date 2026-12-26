import { requestErrors } from "@grasp-os/shared/errors";
import {
  assessableRunsSchema,
  assessmentWithdrawalSchema,
  opportunityDismissalSchema,
  opportunityLinkSchema,
  opportunityRestoreSchema,
  runAssessmentSchema,
  versionTrackingSchema,
  workflowProposalSchema,
} from "@grasp-os/shared/opportunities";
import type {
  AssessableRuns,
  OpportunitiesApi,
  Opportunity,
  OpportunityDecision,
  OpportunityDiscovery,
  WorkflowOutcome,
} from "@grasp-os/shared/opportunities";
import { z } from "zod";

import {
  dismissOpportunity,
  discoverOpportunities,
  listOpportunities,
  restoreOpportunity,
} from "./opportunities.ts";
import {
  assessableRuns,
  assessRun,
  linkWorkflow,
  trackVersion,
  withdrawAssessment,
  workflowOutcome,
} from "./opportunity-workflows.ts";
import { CoreRpcTarget } from "./rpc/rpc-target.ts";
import { withPerson } from "./rpc/session-check.ts";
import type { SessionCheck } from "./rpc/session-check.ts";

// Opportunities over `/rpc` (`session.opportunities`, GRA-1750): for
// admins alone (opportunities.ts), as the signed-in person.

/** `input` as `schema` reads it, or not found for anything else. */
const parsed = <T extends z.ZodType>(schema: T, input: unknown): z.infer<T> => {
  const read = schema.safeParse(input);
  if (!read.success) {
    throw requestErrors.create("request.not_found");
  }
  return read.data;
};

export class OpportunitiesRpc
  extends CoreRpcTarget
  implements OpportunitiesApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async discovery(mode: unknown): Promise<OpportunityDiscovery> {
    return await withPerson(
      this.#check,
      async (person) =>
        await discoverOpportunities(
          this.#env,
          person,
          parsed(z.enum(["pending", "highlight"]), mode)
        )
    );
  }

  async list(): Promise<Opportunity[]> {
    return await withPerson(
      this.#check,
      async (person) => await listOpportunities(this.#env, person)
    );
  }

  async linkWorkflow(link: unknown): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await linkWorkflow(
        this.#env,
        person,
        parsed(opportunityLinkSchema, link)
      );
    });
  }

  async workflowOutcome(proposal: unknown): Promise<WorkflowOutcome | null> {
    return await withPerson(
      this.#check,
      async (person) =>
        await workflowOutcome(
          this.#env,
          person,
          parsed(workflowProposalSchema, proposal)
        )
    );
  }

  async assessableRuns(page: unknown): Promise<AssessableRuns> {
    return await withPerson(
      this.#check,
      async (person) =>
        await assessableRuns(
          this.#env,
          person,
          parsed(assessableRunsSchema, page)
        )
    );
  }

  async assessRun(assessment: unknown): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await assessRun(
        this.#env,
        person,
        parsed(runAssessmentSchema, assessment)
      );
    });
  }

  async withdrawAssessment(withdrawal: unknown): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await withdrawAssessment(
        this.#env,
        person,
        parsed(assessmentWithdrawalSchema, withdrawal)
      );
    });
  }

  async trackVersion(tracking: unknown): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await trackVersion(
        this.#env,
        person,
        parsed(versionTrackingSchema, tracking)
      );
    });
  }

  async dismiss(dismissal: unknown): Promise<OpportunityDecision> {
    return await withPerson(
      this.#check,
      async (person) =>
        await dismissOpportunity(
          this.#env,
          person,
          parsed(opportunityDismissalSchema, dismissal)
        )
    );
  }

  async restore(dismissal: unknown): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await restoreOpportunity(
        this.#env,
        person,
        parsed(opportunityRestoreSchema, dismissal)
      );
    });
  }
}
