import type { BackdropLook } from "@grasp-os/shared/backdrop";
import { authErrors } from "@grasp-os/shared/errors";
import { roleErrors } from "@grasp-os/shared/roles";
import type { Identity, SessionApi } from "@grasp-os/shared/rpc";
import { RpcPromise } from "capnweb";

import type { BoardReportRpc } from "./board-report.ts";
import { membersOnly, openToGuests } from "./guest-access.ts";
import type { HomeBriefRpc } from "./home-brief-rpc.ts";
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
 * again would fail the same way. Nothing is handed out once what the
 * connection may do has ended (`ended`: its session ended, or can't be
 * read), also what finished building after: a call queued on an area still
 * loading then is refused as one made signed out.
 */
const once = <T>(
  ended: AbortSignal,
  build: () => Promise<T>
): (() => Promise<T>) => {
  let built: Promise<T> | undefined;
  const open = (): void => {
    if (ended.aborted) {
      throw authErrors.create("auth.unauthenticated");
    }
  };
  return async () => {
    open();
    built ??= build();
    const area = await built;
    open();
    return area;
  };
};

/** What every area is: a target a browser may call, bounded (rpc-target.ts). */
type Bounded = InstanceType<typeof CoreRpcTarget>;

/**
 * The areas of a signed-in connection's session, by their names on
 * `SessionRpc`: its getters are made from this list, each handing out the
 * area `sessionAreas` builds under its name, and `sessionAreas` must build
 * exactly these (its `satisfies`).
 */
export const sessionAreaNames = [
  "sessions",
  "channelAccounts",
  "notifications",
  "heldStarts",
  "onboarding",
  "onboardingGate",
  "chats",
  "apps",
  "brain",
  "brainSources",
  "documentAi",
  "skills",
  "brainMemories",
  "opportunities",
  "instructions",
  "permissions",
  "resourceBindings",
  "connections",
  "drafts",
  "clientConnectors",
  "versions",
  "workflows",
  "workflowResources",
  "decisions",
  "dependencies",
  "pages",
  "dataPolicy",
  "members",
  "directoryGroups",
  "organization",
  "orgSettings",
  "stephenRequests",
  "audit",
  "models",
  "aiProviders",
  "pendingActions",
  "unknownOutcomes",
  "signals",
  "waiting",
  "home",
  "boardReport",
] as const;

/** The name of an area of a session. */
export type SessionAreaName = (typeof sessionAreaNames)[number];

/**
 * What one signed-in connection reaches (`SessionRpc`): the checks of its
 * own methods, and each of its areas by its name there, each built with
 * core's env and the check every area asks, at the first call into it.
 * The one list of the areas: `SessionRpc` hands out each through a getter
 * of its name, and the tests that walk what a browser reaches build each
 * from here (test/target-methods.ts).
 *
 * `connectionCheck`: who is behind the connection (rpc.ts); `sessionId`:
 * the session it is signed in with; `closed`: aborted once the connection
 * closes, which ends what it follows (and starts no more following);
 * `ended`: aborted once what it may do ended, its session ended or
 * unreadable, which hands out no more areas (`once`). A connection's end
 * alone ends no call already made on it: what that writes commits, its
 * answer going nowhere (rpc.ts).
 */
export const sessionAreas = (
  env: Env,
  connectionCheck: SessionCheck,
  sessionId: string,
  closed: AbortSignal,
  ended: AbortSignal = closed
) => {
  // Every view and action of Grasp's staff, in every area, is in the
  // client's audit log (staff-audit.ts): the one check they all ask.
  const audited = staffAudited(env, connectionCheck);
  // A guest's connection is answered as nobody's everywhere but where
  // guest-access.ts opens it to them (`openToGuests`).
  const check = membersOnly(audited);
  const areas = {
    sessions: once(ended, async () => {
      const { SessionsRpc } = await import("./own-sessions.ts");
      return new SessionsRpc(env, check, sessionId);
    }),
    channelAccounts: once(ended, async () => {
      const { ChannelAccountsRpc } = await import("./channels/accounts.ts");
      return new ChannelAccountsRpc(env, check);
    }),
    notifications: once(ended, async () => {
      const { NotificationsRpc } = await import("./notifications.ts");
      return new NotificationsRpc(env, check);
    }),
    heldStarts: once(ended, async () => {
      const { HeldStartsRpc } = await import("./held-starts-rpc.ts");
      return new HeldStartsRpc(env, check);
    }),
    onboarding: once(ended, async () => {
      const { OnboardingRpc } = await import("./onboarding/rpc.ts");
      return new OnboardingRpc(env, check);
    }),
    onboardingGate: once(ended, async () => {
      const { OnboardingGateRpc } = await import("./onboarding/gate-rpc.ts");
      return new OnboardingGateRpc(env, check);
    }),
    chats: once(ended, async () => {
      const { ChatsRpc } = await import("./chats-rpc.ts");
      return new ChatsRpc(env, check, closed);
    }),
    apps: once(ended, async () => {
      const { AppsRpc } = await import("./apps-rpc.ts");
      return new AppsRpc(env, check, sessionId);
    }),
    brain: once(ended, async () => {
      const { BrainRpc } = await import("./brain-rpc.ts");
      return new BrainRpc(env, check);
    }),
    brainSources: once(ended, async () => {
      const { BrainSourcesRpc } = await import("./brain-sources-rpc.ts");
      return new BrainSourcesRpc(env, check);
    }),
    documentAi: once(ended, async () => {
      const { DocumentAiRpc } = await import("./document-ai-rpc.ts");
      return new DocumentAiRpc(env, check);
    }),
    skills: once(ended, async () => {
      const { SkillsRpc } = await import("./skills-rpc.ts");
      return new SkillsRpc(env, check);
    }),
    brainMemories: once(ended, async () => {
      const { BrainMemoriesRpc } = await import("./brain-memories-rpc.ts");
      return new BrainMemoriesRpc(env, check);
    }),
    opportunities: once(ended, async () => {
      const { OpportunitiesRpc } = await import("./opportunities-rpc.ts");
      return new OpportunitiesRpc(env, check);
    }),
    instructions: once(ended, async () => {
      const { InstructionsRpc } = await import("./instructions-rpc.ts");
      return new InstructionsRpc(env, check);
    }),
    permissions: once(ended, async () => {
      const { PermissionsRpc } = await import("./permissions-rpc.ts");
      return new PermissionsRpc(env, check);
    }),
    resourceBindings: once(ended, async () => {
      const { ResourceBindingsRpc } =
        await import("./resource-bindings-rpc.ts");
      return new ResourceBindingsRpc(env, check);
    }),
    connections: once(ended, async () => {
      const { ConnectionsRpc } = await import("./connections.ts");
      return new ConnectionsRpc(env, check);
    }),
    drafts: once(ended, async () => {
      const { DraftsRpc } = await import("./drafts-rpc.ts");
      return new DraftsRpc(env, check, closed);
    }),
    clientConnectors: once(ended, async () => {
      const { ClientConnectorsRpc } =
        await import("./client-connectors-rpc.ts");
      return new ClientConnectorsRpc(env, check);
    }),
    versions: once(ended, async () => {
      const { VersionsRpc } = await import("./versions-rpc.ts");
      return new VersionsRpc(env, check);
    }),
    workflows: once(ended, async () => {
      const { WorkflowsRpc } = await import("./workflows/rpc.ts");
      return new WorkflowsRpc(env, check);
    }),
    workflowResources: once(ended, async () => {
      const { WorkflowResourcesRpc } =
        await import("./workflow-resources-rpc.ts");
      return new WorkflowResourcesRpc(env, check, closed);
    }),
    decisions: once(ended, async () => {
      const { DecisionsRpc } = await import("./decisions/rpc.ts");
      return new DecisionsRpc(env, check);
    }),
    dependencies: once(ended, async () => {
      const { DependenciesRpc } = await import("./packages/rpc.ts");
      return new DependenciesRpc(env, check);
    }),
    pages: once(ended, async () => {
      const { PagesRpc } = await import("./pages-rpc.ts");
      return new PagesRpc(
        env,
        check,
        (method) => openToGuests(audited, method),
        sessionId
      );
    }),
    dataPolicy: once(ended, async () => {
      const { DataPolicyRpc } = await import("./data-policy-rpc.ts");
      return new DataPolicyRpc(env, check);
    }),
    members: once(ended, async () => {
      const { MembersRpc } = await import("./members.ts");
      return new MembersRpc(env, check);
    }),
    directoryGroups: once(ended, async () => {
      const { DirectoryGroupsRpc } = await import("./directory-groups.ts");
      return new DirectoryGroupsRpc(env, check);
    }),
    organization: once(ended, async () => {
      const { OrganizationRpc } = await import("./organization.ts");
      return new OrganizationRpc(env, check);
    }),
    orgSettings: once(ended, async () => {
      const { OrgSettingsRpc } = await import("./org-settings.ts");
      return new OrgSettingsRpc(env, check);
    }),
    stephenRequests: once(ended, async () => {
      const { StephenRequestsRpc } = await import("./stephen-requests.ts");
      return new StephenRequestsRpc(env, check);
    }),
    audit: once(ended, async () => {
      const { AuditRpc } = await import("./audit-rpc.ts");
      return new AuditRpc(env, check);
    }),
    models: once(ended, async () => {
      const { ModelsRpc } = await import("./models-rpc.ts");
      return new ModelsRpc(env, check);
    }),
    aiProviders: once(ended, async () => {
      const { AiProvidersRpc } = await import("./ai-providers.ts");
      return new AiProvidersRpc(env, check);
    }),
    pendingActions: once(ended, async () => {
      const { PendingActionsRpc } = await import("./pending-actions.ts");
      return new PendingActionsRpc(env, check);
    }),
    unknownOutcomes: once(ended, async () => {
      const { UnknownOutcomesRpc } = await import("./unknown-outcomes.ts");
      return new UnknownOutcomesRpc(env, check);
    }),
    signals: once(ended, async () => {
      const { SignalsRpc } = await import("./signals-rpc.ts");
      return new SignalsRpc(env, check);
    }),
    // Read from and acting through the areas above, with their checks.
    waiting: once(ended, async (): Promise<WaitingRpc> => {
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
      return new WaitingRpc(env, check, {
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
    // The person's Home brief, reading what they use through the
    // connections above, with its checks.
    home: once(ended, async (): Promise<HomeBriefRpc> => {
      const [{ HomeBriefRpc }, connections] = await Promise.all([
        import("./home-brief-rpc.ts"),
        areas.connections(),
      ]);
      return new HomeBriefRpc(env, check, { connections });
    }),
    // The weekly report, read through the areas above, with their checks.
    boardReport: once(ended, async (): Promise<BoardReportRpc> => {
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
  } satisfies Record<SessionAreaName, () => Promise<Bounded>>;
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
/** Each area's getter (`SessionRpc`'s static block), as a caller reaches it. */
type SessionAreaGetters = {
  readonly [K in SessionAreaName]: RpcPromise<SessionArea<K>>;
};

export class SessionRpc
  extends CoreRpcTarget
  implements SessionApi, SessionAreaGetters
{
  // Each area's getter, as the static block below defines it on the
  // class's prototype: declared only (`declare` emits nothing, so no
  // field hides the getter), and each one there by
  // `implements SessionAreaGetters`, which is made from the one list.
  declare readonly sessions: RpcPromise<SessionArea<"sessions">>;
  declare readonly channelAccounts: RpcPromise<SessionArea<"channelAccounts">>;
  declare readonly notifications: RpcPromise<SessionArea<"notifications">>;
  declare readonly heldStarts: RpcPromise<SessionArea<"heldStarts">>;
  declare readonly onboarding: RpcPromise<SessionArea<"onboarding">>;
  declare readonly onboardingGate: RpcPromise<SessionArea<"onboardingGate">>;
  declare readonly chats: RpcPromise<SessionArea<"chats">>;
  declare readonly apps: RpcPromise<SessionArea<"apps">>;
  declare readonly brain: RpcPromise<SessionArea<"brain">>;
  declare readonly brainSources: RpcPromise<SessionArea<"brainSources">>;
  declare readonly documentAi: RpcPromise<SessionArea<"documentAi">>;
  declare readonly skills: RpcPromise<SessionArea<"skills">>;
  declare readonly brainMemories: RpcPromise<SessionArea<"brainMemories">>;
  declare readonly opportunities: RpcPromise<SessionArea<"opportunities">>;
  declare readonly instructions: RpcPromise<SessionArea<"instructions">>;
  declare readonly permissions: RpcPromise<SessionArea<"permissions">>;
  declare readonly resourceBindings: RpcPromise<
    SessionArea<"resourceBindings">
  >;
  declare readonly connections: RpcPromise<SessionArea<"connections">>;
  declare readonly drafts: RpcPromise<SessionArea<"drafts">>;
  declare readonly clientConnectors: RpcPromise<
    SessionArea<"clientConnectors">
  >;
  declare readonly versions: RpcPromise<SessionArea<"versions">>;
  declare readonly workflows: RpcPromise<SessionArea<"workflows">>;
  declare readonly workflowResources: RpcPromise<
    SessionArea<"workflowResources">
  >;
  declare readonly decisions: RpcPromise<SessionArea<"decisions">>;
  declare readonly dependencies: RpcPromise<SessionArea<"dependencies">>;
  declare readonly pages: RpcPromise<SessionArea<"pages">>;
  declare readonly dataPolicy: RpcPromise<SessionArea<"dataPolicy">>;
  declare readonly members: RpcPromise<SessionArea<"members">>;
  declare readonly directoryGroups: RpcPromise<SessionArea<"directoryGroups">>;
  declare readonly organization: RpcPromise<SessionArea<"organization">>;
  declare readonly orgSettings: RpcPromise<SessionArea<"orgSettings">>;
  declare readonly stephenRequests: RpcPromise<SessionArea<"stephenRequests">>;
  declare readonly audit: RpcPromise<SessionArea<"audit">>;
  declare readonly models: RpcPromise<SessionArea<"models">>;
  declare readonly aiProviders: RpcPromise<SessionArea<"aiProviders">>;
  declare readonly pendingActions: RpcPromise<SessionArea<"pendingActions">>;
  declare readonly unknownOutcomes: RpcPromise<SessionArea<"unknownOutcomes">>;
  declare readonly signals: RpcPromise<SessionArea<"signals">>;
  declare readonly waiting: RpcPromise<SessionArea<"waiting">>;
  declare readonly home: RpcPromise<SessionArea<"home">>;
  declare readonly boardReport: RpcPromise<SessionArea<"boardReport">>;

  readonly #env: Env;
  readonly #whoami: SessionCheck;
  /** The check every area asks: who is behind the connection. */
  readonly #check: SessionCheck;
  readonly #areas: SessionAreas;

  // Each area's getter, made once from the one list of them
  // (`sessionAreaNames`) on the class's prototype, where Cap'n Web reads
  // getters: it hands out Cap'n Web's promise of the area `sessionAreas`
  // built under its name, and nothing else can.
  static {
    for (const name of sessionAreaNames) {
      Object.defineProperty(this.prototype, name, {
        configurable: false,
        enumerable: false,
        // Cap'n Web's promise as it is, which a caller pipelines into: an
        // async getter would hand out a plain promise in its place.
        get(this: SessionRpc): RpcPromise<Bounded> {
          const area: Promise<Bounded> = this.#areas[name]();
          return new RpcPromise(area);
        },
      });
    }
  }

  /** As `sessionAreas` takes them. */
  constructor(
    env: Env,
    connectionCheck: SessionCheck,
    sessionId: string,
    closed: AbortSignal,
    ended: AbortSignal = closed
  ) {
    super();
    const { check, whoami, areas } = sessionAreas(
      env,
      connectionCheck,
      sessionId,
      closed,
      ended
    );
    this.#env = env;
    this.#check = check;
    this.#whoami = whoami;
    this.#areas = areas;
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

  async backdrop(): Promise<BackdropLook> {
    return await withPerson(this.#check, async (person) => {
      const { ownBackdrop } = await import("./own-backdrop.ts");
      return await ownBackdrop(this.#env, person);
    });
  }

  async setBackdrop(look: BackdropLook): Promise<void> {
    // Anyone signed in, Grasp's staff too, for themselves: how their own
    // page looks. Never a guest, whose connection reaches neither.
    await withPerson(this.#check, async (person) => {
      const { setOwnBackdrop } = await import("./own-backdrop.ts");
      await setOwnBackdrop(this.#env, person, look);
    });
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
