import { roleErrors } from "@grasp-os/shared/roles";
import type { Identity, SessionApi } from "@grasp-os/shared/rpc";
import { RpcPromise } from "capnweb";

import type { BoardReportRpc } from "./board-report.ts";
import { membersOnly, openToGuests } from "./guest-access.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { staffAudited } from "./staff-audit.ts";
import type { WaitingRpc } from "./waiting-rpc.ts";

/**
 * `build`, made at its first call: every call, the first's at once
 * included, gets that one promise. One that failed stays failed, as the
 * module system keeps a module whose code threw as it was evaluated
 * (ECMAScript's module records keep their evaluation error): building it
 * again would fail the same way.
 */
const once = <T>(build: () => Promise<T>): (() => Promise<T>) => {
  let built: Promise<T> | undefined;
  return async () => {
    built ??= build();
    return await built;
  };
};

/**
 * What one signed-in connection reaches (`SessionRpc`): the checks of its
 * own methods, and each of its areas by its name there, each built with
 * core's env and the check every area asks, at the first call into it.
 * The one list of the areas: `SessionRpc` hands out each through a getter
 * of its name, and the tests that walk what a browser reaches build each
 * from here (test/target-methods.ts).
 *
 * `connectionCheck`: who is behind the connection (rpc.ts); `sessionId`:
 * the session it is signed in with; `closed`: aborted once it closes,
 * which ends what it follows.
 */
export const sessionAreas = (
  env: Env,
  connectionCheck: SessionCheck,
  sessionId: string,
  closed: AbortSignal
) => {
  // Every view and action of Grasp's staff, in every area, is in the
  // client's audit log (staff-audit.ts): the one check they all ask.
  const audited = staffAudited(env, connectionCheck);
  // A guest's connection is answered as nobody's everywhere but where
  // guest-access.ts opens it to them (`openToGuests`).
  const check = membersOnly(audited);
  const areas = {
    sessions: once(async () => {
      const { SessionsRpc } = await import("./own-sessions.ts");
      return new SessionsRpc(env, check, sessionId);
    }),
    channelAccounts: once(async () => {
      const { ChannelAccountsRpc } = await import("./channels/accounts.ts");
      return new ChannelAccountsRpc(env, check);
    }),
    notifications: once(async () => {
      const { NotificationsRpc } = await import("./notifications.ts");
      return new NotificationsRpc(env, check);
    }),
    heldStarts: once(async () => {
      const { HeldStartsRpc } = await import("./held-starts-rpc.ts");
      return new HeldStartsRpc(env, check);
    }),
    onboarding: once(async () => {
      const { OnboardingRpc } = await import("./onboarding/rpc.ts");
      return new OnboardingRpc(env, check);
    }),
    onboardingGate: once(async () => {
      const { OnboardingGateRpc } = await import("./onboarding/gate-rpc.ts");
      return new OnboardingGateRpc(env, check);
    }),
    chats: once(async () => {
      const { ChatsRpc } = await import("./chats-rpc.ts");
      return new ChatsRpc(env, check, closed);
    }),
    apps: once(async () => {
      const { AppsRpc } = await import("./apps-rpc.ts");
      return new AppsRpc(env, check, sessionId);
    }),
    brain: once(async () => {
      const { BrainRpc } = await import("./brain-rpc.ts");
      return new BrainRpc(env, check);
    }),
    brainSources: once(async () => {
      const { BrainSourcesRpc } = await import("./brain-sources-rpc.ts");
      return new BrainSourcesRpc(env, check);
    }),
    skills: once(async () => {
      const { SkillsRpc } = await import("./skills-rpc.ts");
      return new SkillsRpc(env, check);
    }),
    brainMemories: once(async () => {
      const { BrainMemoriesRpc } = await import("./brain-memories-rpc.ts");
      return new BrainMemoriesRpc(env, check);
    }),
    opportunities: once(async () => {
      const { OpportunitiesRpc } = await import("./opportunities-rpc.ts");
      return new OpportunitiesRpc(env, check);
    }),
    instructions: once(async () => {
      const { InstructionsRpc } = await import("./instructions-rpc.ts");
      return new InstructionsRpc(env, check);
    }),
    permissions: once(async () => {
      const { PermissionsRpc } = await import("./permissions-rpc.ts");
      return new PermissionsRpc(env, check);
    }),
    resourceBindings: once(async () => {
      const { ResourceBindingsRpc } =
        await import("./resource-bindings-rpc.ts");
      return new ResourceBindingsRpc(env, check);
    }),
    connections: once(async () => {
      const { ConnectionsRpc } = await import("./connections.ts");
      return new ConnectionsRpc(env, check);
    }),
    drafts: once(async () => {
      const { DraftsRpc } = await import("./drafts-rpc.ts");
      return new DraftsRpc(env, check, closed);
    }),
    versions: once(async () => {
      const { VersionsRpc } = await import("./versions-rpc.ts");
      return new VersionsRpc(env, check);
    }),
    workflows: once(async () => {
      const { WorkflowsRpc } = await import("./workflows/rpc.ts");
      return new WorkflowsRpc(env, check);
    }),
    workflowResources: once(async () => {
      const { WorkflowResourcesRpc } =
        await import("./workflow-resources-rpc.ts");
      return new WorkflowResourcesRpc(env, check);
    }),
    decisions: once(async () => {
      const { DecisionsRpc } = await import("./decisions/rpc.ts");
      return new DecisionsRpc(env, check);
    }),
    dependencies: once(async () => {
      const { DependenciesRpc } = await import("./packages/rpc.ts");
      return new DependenciesRpc(env, check);
    }),
    pages: once(async () => {
      const { PagesRpc } = await import("./pages-rpc.ts");
      return new PagesRpc(
        env,
        check,
        (method) => openToGuests(audited, method),
        sessionId
      );
    }),
    dataPolicy: once(async () => {
      const { DataPolicyRpc } = await import("./data-policy-rpc.ts");
      return new DataPolicyRpc(env, check);
    }),
    members: once(async () => {
      const { MembersRpc } = await import("./members.ts");
      return new MembersRpc(env, check);
    }),
    directoryGroups: once(async () => {
      const { DirectoryGroupsRpc } = await import("./directory-groups.ts");
      return new DirectoryGroupsRpc(env, check);
    }),
    organization: once(async () => {
      const { OrganizationRpc } = await import("./organization.ts");
      return new OrganizationRpc(env, check);
    }),
    orgSettings: once(async () => {
      const { OrgSettingsRpc } = await import("./org-settings.ts");
      return new OrgSettingsRpc(env, check);
    }),
    stephenRequests: once(async () => {
      const { StephenRequestsRpc } = await import("./stephen-requests.ts");
      return new StephenRequestsRpc(env, check);
    }),
    audit: once(async () => {
      const { AuditRpc } = await import("./audit-rpc.ts");
      return new AuditRpc(env, check);
    }),
    models: once(async () => {
      const { ModelsRpc } = await import("./models-rpc.ts");
      return new ModelsRpc(env, check);
    }),
    aiProviders: once(async () => {
      const { AiProvidersRpc } = await import("./ai-providers.ts");
      return new AiProvidersRpc(env, check);
    }),
    pendingActions: once(async () => {
      const { PendingActionsRpc } = await import("./pending-actions.ts");
      return new PendingActionsRpc(env, check);
    }),
    unknownOutcomes: once(async () => {
      const { UnknownOutcomesRpc } = await import("./unknown-outcomes.ts");
      return new UnknownOutcomesRpc(env, check);
    }),
    signals: once(async () => {
      const { SignalsRpc } = await import("./signals-rpc.ts");
      return new SignalsRpc(env, check);
    }),
    // Read from and acting through the areas above, with their checks.
    waiting: once(async (): Promise<WaitingRpc> => {
      const [
        { WaitingRpc },
        { heldInGrasp },
        pendingActions,
        unknownOutcomes,
        permissions,
        apps,
        notifications,
        connections,
        decisions,
        heldStarts,
        bindings,
        skills,
      ] = await Promise.all([
        import("./waiting-rpc.ts"),
        import("./pending-actions.ts"),
        areas.pendingActions(),
        areas.unknownOutcomes(),
        areas.permissions(),
        areas.apps(),
        areas.notifications(),
        areas.connections(),
        areas.decisions(),
        areas.heldStarts(),
        areas.workflowResources(),
        areas.skills(),
      ]);
      return new WaitingRpc(check, {
        held: async (person) => await heldInGrasp(env, person),
        pendingActions,
        unknownOutcomes,
        permissions,
        apps,
        notifications,
        connections,
        decisions,
        heldStarts,
        bindings,
        skills,
      });
    }),
    // The weekly report, read through the areas above, with their checks.
    boardReport: once(async (): Promise<BoardReportRpc> => {
      const [{ BoardReportRpc }, onboarding, workflows, signals, apps] =
        await Promise.all([
          import("./board-report.ts"),
          areas.onboarding(),
          areas.workflows(),
          areas.signals(),
          areas.apps(),
        ]);
      return new BoardReportRpc(check, {
        onboarding,
        workflows,
        signals,
        apps,
      });
    }),
  };
  return { check, whoami: openToGuests(audited, "whoami"), areas };
};

/** Each area of a session (`sessionAreas`), by its name, and how to build it. */
export type SessionAreas = ReturnType<typeof sessionAreas>["areas"];

/** The class of area `K`, as `sessionAreas` builds it. */
export type SessionArea<K extends keyof SessionAreas> = Awaited<
  ReturnType<SessionAreas[K]>
>;

/**
 * What a signed-in person reaches over `/rpc`. Every API here has the same
 * form: an RpcTarget built once per session with core's env and a session
 * check, holding no identity. Each method runs through `withPerson`, which
 * checks the session first and hands over the identity that check returned,
 * so a method can't reach the person without the check, or use one kept
 * from an earlier call. There's no base class: an RpcTarget's methods,
 * protected ones too, can be called over RPC, so each keeps its env and
 * check in private fields.
 *
 * Each area's code loads at the first call into it, by `await import()`,
 * as core loads each Durable Object's code at its first use (index.ts): a
 * connection answers who is behind it, and the onboarding, without first
 * loading every area. Its getter hands out Cap'n Web's `RpcPromise` of the
 * area (`sessionAreas`), built once for the connection, so a call into it
 * waits until it has loaded and is then delivered, in order, as a call
 * into any promise is
 * (https://github.com/cloudflare/capnweb#constructing-rpcpromise-from-a-promise),
 * to the same object every time, with the same checks.
 */
export class SessionRpc extends CoreRpcTarget implements SessionApi {
  readonly #env: Env;
  readonly #whoami: SessionCheck;
  /** The check every area asks: who is behind the connection. */
  readonly #check: SessionCheck;
  readonly #areas: SessionAreas;

  /** As `sessionAreas` takes them. */
  constructor(
    env: Env,
    connectionCheck: SessionCheck,
    sessionId: string,
    closed: AbortSignal
  ) {
    super();
    const { check, whoami, areas } = sessionAreas(
      env,
      connectionCheck,
      sessionId,
      closed
    );
    this.#env = env;
    this.#check = check;
    this.#whoami = whoami;
    this.#areas = areas;
  }

  get sessions() {
    return new RpcPromise(this.#areas.sessions());
  }

  get channelAccounts() {
    return new RpcPromise(this.#areas.channelAccounts());
  }

  get notifications() {
    return new RpcPromise(this.#areas.notifications());
  }

  get waiting() {
    return new RpcPromise(this.#areas.waiting());
  }

  get heldStarts() {
    return new RpcPromise(this.#areas.heldStarts());
  }

  get onboarding() {
    return new RpcPromise(this.#areas.onboarding());
  }

  get onboardingGate() {
    return new RpcPromise(this.#areas.onboardingGate());
  }

  get chats() {
    return new RpcPromise(this.#areas.chats());
  }

  get boardReport() {
    return new RpcPromise(this.#areas.boardReport());
  }

  get apps() {
    return new RpcPromise(this.#areas.apps());
  }

  get brain() {
    return new RpcPromise(this.#areas.brain());
  }

  get brainSources() {
    return new RpcPromise(this.#areas.brainSources());
  }

  get skills() {
    return new RpcPromise(this.#areas.skills());
  }

  get brainMemories() {
    return new RpcPromise(this.#areas.brainMemories());
  }

  get opportunities() {
    return new RpcPromise(this.#areas.opportunities());
  }

  get instructions() {
    return new RpcPromise(this.#areas.instructions());
  }

  get permissions() {
    return new RpcPromise(this.#areas.permissions());
  }

  get resourceBindings() {
    return new RpcPromise(this.#areas.resourceBindings());
  }

  get connections() {
    return new RpcPromise(this.#areas.connections());
  }

  get drafts() {
    return new RpcPromise(this.#areas.drafts());
  }

  get versions() {
    return new RpcPromise(this.#areas.versions());
  }

  get workflows() {
    return new RpcPromise(this.#areas.workflows());
  }

  get workflowResources() {
    return new RpcPromise(this.#areas.workflowResources());
  }

  get decisions() {
    return new RpcPromise(this.#areas.decisions());
  }

  get dependencies() {
    return new RpcPromise(this.#areas.dependencies());
  }

  get pages() {
    return new RpcPromise(this.#areas.pages());
  }

  get dataPolicy() {
    return new RpcPromise(this.#areas.dataPolicy());
  }

  get members() {
    return new RpcPromise(this.#areas.members());
  }

  get directoryGroups() {
    return new RpcPromise(this.#areas.directoryGroups());
  }

  get organization() {
    return new RpcPromise(this.#areas.organization());
  }

  get orgSettings() {
    return new RpcPromise(this.#areas.orgSettings());
  }

  get stephenRequests() {
    return new RpcPromise(this.#areas.stephenRequests());
  }

  get audit() {
    return new RpcPromise(this.#areas.audit());
  }

  get models() {
    return new RpcPromise(this.#areas.models());
  }

  get aiProviders() {
    return new RpcPromise(this.#areas.aiProviders());
  }

  get pendingActions() {
    return new RpcPromise(this.#areas.pendingActions());
  }

  get unknownOutcomes() {
    return new RpcPromise(this.#areas.unknownOutcomes());
  }

  get signals() {
    return new RpcPromise(this.#areas.signals());
  }

  async whoami(): Promise<Identity> {
    return await withPerson(this.#whoami, (identity) => identity);
  }

  async setName(name: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      // Grasp's staff go by the name Grasp's Workspace gives them, so the
      // company always knows who of Grasp it was.
      if (person.staff) {
        throw roleErrors.create("role.forbidden");
      }
      const { setOwnName } = await import("./own-name.ts");
      await setOwnName(this.#env, person, name);
    });
    // The connection's reading of who they are holds their old name: the
    // next `whoami` reads them again.
    this.#check.forget?.();
  }

  async dictationSetUp(): Promise<boolean> {
    // Everyone signed in, whatever their role, as everyone may dictate.
    // Not a guest: no chat is theirs to dictate into.
    return await withPerson(this.#check, async () => {
      const { dictationSetUp } = await import("./transcription.ts");
      return await dictationSetUp(this.#env);
    });
  }
}
