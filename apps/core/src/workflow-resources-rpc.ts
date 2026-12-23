import { agentErrors } from "@grasp-os/shared/agent";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { RunFileListing } from "@grasp-os/shared/run-files";
import type {
  PreparedWorkflowAction,
  WorkflowAction,
  WorkflowActionInput,
  WorkflowAppFunction,
} from "@grasp-os/shared/workflow-actions";
import type {
  WorkflowCandidateTrace,
  WorkflowRunTrace,
} from "@grasp-os/shared/workflow-diagrams";
import type {
  AppWorkflowBinding,
  CatalogContractEntry,
  ListedWorkflowResource,
  WorkflowActivity,
  WorkflowCandidateRun,
  WorkflowDraft,
  WorkflowPublishedDiagram,
  WorkflowFile,
  WorkflowInputOf,
  WorkflowItemTest,
  WorkflowParams,
  WorkflowResource,
  WorkflowResourceRun,
  WorkflowResourcesApi,
  WorkflowRunTold,
  WorkflowStart,
  WorkflowStartForm,
  WorkflowStartPeople,
  WorkflowState,
  WorkflowVersionSource,
} from "@grasp-os/shared/workflow-resources";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";

import { listAppWorkflowBindings } from "./app-workflow-bindings.ts";
import type { Acting } from "./auth/identity.ts";
import { askableFor } from "./channels/askable-workflows.ts";
import { EventSourcesRpc } from "./event-sources-rpc.ts";
import { PageFollows } from "./page-follows.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import type { Subscription } from "./subscription.ts";
import { enabledTriggersOf } from "./trigger-resources.ts";
import {
  prepareWorkflowAction,
  workflowActionInput,
  workflowActions,
  workflowAppFunctions,
} from "./workflow-actions.ts";
import {
  catalogContracts,
  publishCatalogContract,
} from "./workflow-catalog.ts";
import { editWorkflowDraft, workflowDraft } from "./workflow-editor.ts";
import { WorkflowMembersRpc } from "./workflow-members.ts";
import { workflowActivity, workflowFiles } from "./workflow-own.ts";
import { setWorkflowParams, workflowParams } from "./workflow-params.ts";
import { pauseWorkflow, resumeWorkflow } from "./workflow-pause.ts";
import {
  createWorkflowResource,
  deleteWorkflowResource,
  getWorkflowResource,
  listWorkflowResources,
  releaseWorkflowName,
  setWorkflowAskable,
  setWorkflowProcess,
  setWorkflowTitle,
  workflowAskable,
  publishedDiagram,
  workflowSource,
} from "./workflow-resources.ts";
import {
  liveInputsOf,
  workflowStartForm,
  workflowStartPeople,
} from "./workflow-start-form.ts";
import { decidedAgain, startWorkflow } from "./workflow-starts.ts";
import { readWorkflowState, resetWorkflowState } from "./workflow-state.ts";
import { WorkflowTriggersRpc } from "./workflow-triggers-rpc.ts";
import {
  candidateRunFor,
  candidateRunTrace,
  readableCandidateRun,
  startCandidateRun,
  terminateCandidateRun,
} from "./workflows/candidate-runs.ts";
import { runObjectOf } from "./workflows/engine.ts";
import { itemTestFor, startItemTest } from "./workflows/item-tests.ts";
import { resourceRunTrace } from "./workflows/resource-run-trace.ts";
import {
  listResourceRuns,
  readableRun,
  resourceRunFor,
  terminateResourceRun,
} from "./workflows/resource-runs.ts";
import { runFilesFor } from "./workflows/run-file-downloads.ts";
import { runFollowUrl, runToldSchema } from "./workflows/run-followers.ts";

// Independent workflows over `/rpc` (workflow-resources.ts, where who may
// do what is decided). A page follows a run as it goes (`watchRun`,
// `watchCandidateRun`) as it follows a chat or a draft (page-follows.ts):
// told, with nothing, each time it changed, by the run's own object
// (run-followers.ts), it reads the run again.

/**
 * Most runs one connection follows at once, as it follows at most so
 * many chats or drafts: a test of the draft follows each of its items.
 */
const maxWatches = 10;

/**
 * The most a slow page's follow holds for it, in UTF-16 code units: a
 * few tellings of `{}`. Past it the follow opens again, and the one
 * telling its object sends as it opens stands for every one it dropped.
 */
const maxQueuedTellings = 128;

/** Independent workflows over `/rpc`, for the signed-in person. */
export class WorkflowResourcesRpc
  extends CoreRpcTarget
  implements WorkflowResourcesApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;
  readonly #members: WorkflowMembersRpc;
  readonly #triggers: WorkflowTriggersRpc;
  readonly #sources: EventSourcesRpc;
  /** This connection's follows of runs, each until it's let go of. */
  readonly #follows: PageFollows;

  /** `closed`: aborted once the connection closes, which lets go of every follow of it. */
  constructor(env: Env, check: SessionCheck, closed: AbortSignal) {
    super();
    this.#env = env;
    this.#check = check;
    this.#members = new WorkflowMembersRpc(env, check);
    this.#triggers = new WorkflowTriggersRpc(env, check);
    this.#sources = new EventSourcesRpc(env, check);
    this.#follows = new PageFollows(closed, maxWatches);
  }

  /**
   * Has the page's `onTold` hear that run `runId` changed, over a socket
   * to the run's object (run-followers.ts), while `readable` lets the
   * person read it, as they are now (the connection's latest reading of
   * them, as its calls read it), before each telling reaches the page:
   * once it doesn't, the telling is refused as `unavailable`, as a read
   * of it would be, and the follow ends.
   */
  async #followRun(
    userId: string,
    runId: string,
    onTold: unknown,
    readable: (by: Acting) => Promise<unknown>,
    unavailable: "workflow.run_unavailable" | "workflow.candidate_unavailable"
  ): Promise<Subscription> {
    return await this.#follows.follow(onTold, {
      stillOpen: async () => {
        try {
          await readable(await this.#check());
          return true;
        } catch (error) {
          if (isExpectedError(error)) {
            return false;
          }
          throw error;
        }
      },
      refusals: {
        invalid: () => agentErrors.create("agent.invalid_request"),
        closed: () => workflowResourceErrors.create(unavailable),
      },
      open: async () =>
        await runObjectOf(this.#env, runId).fetch(runFollowUrl(userId), {
          headers: { Upgrade: "websocket" },
        }),
      parse: (frame) => runToldSchema.parse(frame),
      maxQueued: maxQueuedTellings,
      logged: { purpose: "run", runId },
    });
  }

  get members(): WorkflowMembersRpc {
    return this.#members;
  }

  get triggers(): WorkflowTriggersRpc {
    return this.#triggers;
  }

  get sources(): EventSourcesRpc {
    return this.#sources;
  }

  async create(name: string, title?: string): Promise<WorkflowResource> {
    return await withPerson(
      this.#check,
      async (person) =>
        await createWorkflowResource(this.#env, person, name, title)
    );
  }

  async list(): Promise<ListedWorkflowResource[]> {
    return await withPerson(this.#check, async (person) => {
      const workflows = await listWorkflowResources(this.#env, person);
      const triggers = await enabledTriggersOf(this.#env, workflows);
      // Only where a trigger fills it in: a webhook's event is its input.
      const args = await liveInputsOf(
        this.#env,
        workflows.filter(({ id }) =>
          (triggers.get(id) ?? []).some(({ kind }) => kind !== "webhook")
        )
      );
      return workflows.map((workflow) => ({
        ...workflow,
        triggers: triggers.get(workflow.id) ?? null,
        args: args.get(workflow.id) ?? null,
      }));
    });
  }

  async get(id: string): Promise<WorkflowResource> {
    return await withPerson(
      this.#check,
      async (person) => await getWorkflowResource(this.#env, person, id)
    );
  }

  async pause(id: string): Promise<WorkflowResource> {
    return await withPerson(
      this.#check,
      async (person) => await pauseWorkflow(this.#env, person, id)
    );
  }

  async resume(id: string): Promise<WorkflowResource> {
    return await withPerson(
      this.#check,
      async (person) => await resumeWorkflow(this.#env, person, id)
    );
  }

  async draft(id: string): Promise<WorkflowDraft> {
    return await withPerson(
      this.#check,
      async (person) => await workflowDraft(this.#env, person, id)
    );
  }

  async published(id: string): Promise<WorkflowPublishedDiagram | null> {
    return await withPerson(
      this.#check,
      async (person) => await publishedDiagram(this.#env, person, id)
    );
  }

  async edit(id: string, input: unknown): Promise<WorkflowDraft> {
    return await withPerson(
      this.#check,
      async (person) => await editWorkflowDraft(this.#env, person, id, input)
    );
  }

  async source(id: string, version: number): Promise<WorkflowVersionSource> {
    return await withPerson(
      this.#check,
      async (person) => await workflowSource(this.#env, person, id, version)
    );
  }

  async askable(id: string): Promise<boolean> {
    return await withPerson(
      this.#check,
      async (person) => await workflowAskable(this.#env, person, id)
    );
  }

  async askableWorkflows(): Promise<{ id: string; name: string }[]> {
    return await withPerson(this.#check, async (person) => {
      const listed = await askableFor(this.#env, person);
      return listed.map(({ id, name }) => ({ id, name }));
    });
  }

  async setAskable(id: string, askable: unknown): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await setWorkflowAskable(this.#env, person, id, askable);
    });
  }

  async start(id: string, input: unknown): Promise<WorkflowStart> {
    return await withPerson(
      this.#check,
      async (person) =>
        // Decided again while a decision goes stale (an edit or a member
        // landing mid-start), never told "denied" for a race.
        await decidedAgain(
          async (lastDecision) =>
            await startWorkflow(
              this.#env,
              { type: "person", person },
              id,
              input,
              undefined,
              undefined,
              undefined,
              undefined,
              lastDecision
            )
        )
    );
  }

  async setProcess(id: string, process: unknown): Promise<WorkflowResource> {
    return await withPerson(
      this.#check,
      async (person) => await setWorkflowProcess(this.#env, person, id, process)
    );
  }

  async setTitle(id: string, title: unknown): Promise<WorkflowResource> {
    return await withPerson(
      this.#check,
      async (person) => await setWorkflowTitle(this.#env, person, id, title)
    );
  }

  async run(id: string, runId: string): Promise<WorkflowResourceRun> {
    return await withPerson(
      this.#check,
      async (person) => await resourceRunFor(this.#env, person, id, runId)
    );
  }

  /**
   * Follows run `runId` of workflow `id` for one page, for whoever may
   * read it (`readableRun`: the person it acts for, or one of the
   * workflow's builders): `onTold` hears, with nothing, each time it
   * changed, and the page reads it again. One of the connection's few
   * follows.
   */
  async watchRun(
    id: string,
    runId: string,
    onTold: (told: WorkflowRunTold) => void
  ): Promise<Subscription> {
    return await withPerson(this.#check, async (person) => {
      const row = await readableRun(this.#env, person, id, runId);
      return await this.#followRun(
        person.userId,
        row.id,
        onTold,
        async (by) => await readableRun(this.#env, by, id, runId),
        "workflow.run_unavailable"
      );
    });
  }

  async runs(id: string): Promise<WorkflowResourceRun[]> {
    return await withPerson(
      this.#check,
      async (person) => await listResourceRuns(this.#env, person, id)
    );
  }

  async files(id: string): Promise<WorkflowFile[]> {
    return await withPerson(
      this.#check,
      async (person) => await workflowFiles(this.#env, person, id)
    );
  }

  async activity(id: string): Promise<WorkflowActivity[]> {
    return await withPerson(
      this.#check,
      async (person) => await workflowActivity(this.#env, person, id)
    );
  }

  async startCandidateRun(
    id: string,
    input: unknown
  ): Promise<{ runId: string }> {
    return await withPerson(
      this.#check,
      async (person) => await startCandidateRun(this.#env, person, id, input)
    );
  }

  async candidateRun(id: string, runId: string): Promise<WorkflowCandidateRun> {
    return await withPerson(
      this.#check,
      async (person) => await candidateRunFor(this.#env, person, id, runId)
    );
  }

  /**
   * Follows test run `runId` of workflow `id` for one page, for whoever
   * may read it (`readableCandidateRun`: its builders; a run of a test
   * over real items, its tester alone), as `watchRun` follows a run.
   */
  async watchCandidateRun(
    id: string,
    runId: string,
    onTold: (told: WorkflowRunTold) => void
  ): Promise<Subscription> {
    return await withPerson(this.#check, async (person) => {
      const row = await readableCandidateRun(this.#env, person, id, runId);
      return await this.#followRun(
        person.userId,
        row.id,
        onTold,
        async (by) => await readableCandidateRun(this.#env, by, id, runId),
        "workflow.candidate_unavailable"
      );
    });
  }

  async terminateCandidateRun(
    id: string,
    runId: string
  ): Promise<WorkflowCandidateRun> {
    return await withPerson(
      this.#check,
      async (person) =>
        await terminateCandidateRun(this.#env, person, id, runId)
    );
  }

  async candidateRunTrace(
    id: string,
    runId: string
  ): Promise<WorkflowCandidateTrace> {
    return await withPerson(
      this.#check,
      async (person) => await candidateRunTrace(this.#env, person, id, runId)
    );
  }

  async startItemTest(id: string, input: unknown): Promise<WorkflowItemTest> {
    return await withPerson(
      this.#check,
      async (person) => await startItemTest(this.#env, person, id, input)
    );
  }

  async itemTest(id: string, testId: string): Promise<WorkflowItemTest> {
    return await withPerson(
      this.#check,
      async (person) => await itemTestFor(this.#env, person, id, testId)
    );
  }

  async runTrace(id: string, runId: string): Promise<WorkflowRunTrace> {
    return await withPerson(
      this.#check,
      async (person) => await resourceRunTrace(this.#env, person, id, runId)
    );
  }

  async terminateRun(id: string, runId: string): Promise<WorkflowResourceRun> {
    return await withPerson(
      this.#check,
      async (person) => await terminateResourceRun(this.#env, person, id, runId)
    );
  }

  async runFiles(id: string, runId: string): Promise<RunFileListing[] | null> {
    return await withPerson(
      this.#check,
      async (person) => await runFilesFor(this.#env, person, id, runId)
    );
  }

  async startForm(
    id: string,
    of?: WorkflowInputOf
  ): Promise<WorkflowStartForm> {
    return await withPerson(
      this.#check,
      async (person) => await workflowStartForm(this.#env, person, id, of)
    );
  }

  async startPeople(
    id: string,
    of?: WorkflowInputOf
  ): Promise<WorkflowStartPeople | null> {
    return await withPerson(
      this.#check,
      async (person) => await workflowStartPeople(this.#env, person, id, of)
    );
  }

  async delete(id: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await deleteWorkflowResource(this.#env, person, id);
    });
  }

  async releaseName(name: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await releaseWorkflowName(this.#env, person, name);
    });
  }

  async params(id: string): Promise<WorkflowParams> {
    return await withPerson(
      this.#check,
      async (person) => await workflowParams(this.#env, person, id)
    );
  }

  async setParams(id: string, input: unknown): Promise<WorkflowParams> {
    return await withPerson(
      this.#check,
      async (person) => await setWorkflowParams(this.#env, person, id, input)
    );
  }

  async state(id: string): Promise<WorkflowState> {
    return await withPerson(
      this.#check,
      async (person) => await readWorkflowState(this.#env, person, id)
    );
  }

  async resetState(id: string): Promise<WorkflowState> {
    return await withPerson(
      this.#check,
      async (person) => await resetWorkflowState(this.#env, person, id)
    );
  }

  async appBindings(app: string): Promise<AppWorkflowBinding[]> {
    return await withPerson(
      this.#check,
      async (person) => await listAppWorkflowBindings(this.#env, person, app)
    );
  }

  async catalog(): Promise<CatalogContractEntry[]> {
    return await withPerson(
      this.#check,
      async (person) => await catalogContracts(this.#env, person)
    );
  }

  async actions(): Promise<WorkflowAction[]> {
    return await withPerson(
      this.#check,
      async (person) => await workflowActions(this.#env, person)
    );
  }

  async prepareAction(action: unknown): Promise<PreparedWorkflowAction> {
    return await withPerson(
      this.#check,
      async (person) => await prepareWorkflowAction(this.#env, person, action)
    );
  }

  async actionInput(call: unknown): Promise<WorkflowActionInput> {
    return await withPerson(
      this.#check,
      async (person) => await workflowActionInput(this.#env, person, call)
    );
  }

  async appFunctions(app: string): Promise<WorkflowAppFunction[]> {
    return await withPerson(
      this.#check,
      async (person) => await workflowAppFunctions(this.#env, person, app)
    );
  }

  async publishContract(input: unknown): Promise<CatalogContractEntry> {
    return await withPerson(
      this.#check,
      async (person) => await publishCatalogContract(this.#env, person, input)
    );
  }
}
