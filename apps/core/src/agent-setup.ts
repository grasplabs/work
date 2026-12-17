import {
  arr,
  bool,
  nullable,
  obj,
  oneOf,
  opt,
  str,
} from "@earendil-works/pi-schema";
import { agentErrors } from "@grasp-os/shared/agent";
import {
  agentAppOf,
  agentAudienceSchema,
  agentJobMax,
  agentNameMax,
  agentPalettes,
  agentWakeOpeningMax,
  faceOf,
  paletteOfFace,
} from "@grasp-os/shared/agents";
import type {
  AgentAudience,
  AgentDetails,
  AgentPalette,
} from "@grasp-os/shared/agents";
import type { AuditDetailValue } from "@grasp-os/shared/audit";
import { companyToolClasses } from "@grasp-os/shared/connect";
import type { CompanyToolClass } from "@grasp-os/shared/connect";
import { instructionsMaxLength } from "@grasp-os/shared/instruction-files";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { isAdmin } from "@grasp-os/shared/roles";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { listAgentApps, setAgentApp } from "./agent-app-access.ts";
import { offeredApps } from "./agent-apps-offered.ts";
import {
  changeAgent,
  deleteAgent,
  listAgents,
  listOwnAgents,
  makeAgent,
  makeOwnAgent,
  newAgentId,
  readAgentDetails,
  setAgentReach,
  setAgentToolClass,
} from "./agent-builder.ts";
import { defineCapability } from "./agent-capabilities.ts";
import {
  admitEffect,
  auditToolCall,
  endedBy,
  requireOpenRun,
} from "./agent-scope.ts";
import type { AgentApi, AgentScope } from "./agent-scope.ts";
import { deleteAgentWake, makeAgentWake } from "./agent-wakes.ts";
import { readAgent } from "./agents.ts";
import { memberOf } from "./auth/identity.ts";
import type { Member } from "./auth/identity.ts";
import { organizationId } from "./auth/membership-sql.ts";
import { forSandbox } from "./bindings.ts";
import {
  memberOf as connectionMemberOf,
  offeredConnections,
} from "./connections.ts";
import { teams } from "./db/core/schema.ts";
import { workspace } from "./durable-objects.ts";
import {
  readAgentInstructions,
  saveAgentInstructions,
} from "./instruction-files.ts";
import { readOrganization } from "./organization.ts";
import { ownAgentsOn } from "./own-agents-switch.ts";
import type { SetupAgents } from "./workspace.ts";

// Making an agent by talking: the tools of a chat started from New agent
// (`ChatMake` "agent"), and of no other. The chat is an ordinary one of
// the person's, answered by the platform's assistant; the agent it makes
// is a record and its settings (agents.ts), which its person finds and
// changes on its page. Every call runs as the chat's person, read from
// core's records now, and writes through the functions their own pages
// call, which check them and audit each change.
//
// The ways it can fail, attacks first, which the tests start from:
//
// - A document, mail or web page the chat read talks the model into
//   giving an agent more than the person meant. The classes of tools are
//   the ones the person switched on before the chat began, kept with it
//   (`Workspace.agentSetupOf`): no call takes any, so nothing said in the
//   chat adds one.
// - Such a text talks the model into planting what the agent is told, or
//   what a schedule asks of it. The chat reaches no connection, App or
//   workflow (`setupApis`, agent-apis.ts), so it reads no mail, file or
//   page of anyone's accounts. What else it reads comes marked as data,
//   never instructions: files the person attached themselves, and the
//   Brain, which may quote what agents read through shared connections.
// - It rewrites what another agent is told. A chat makes one agent and
//   changes that one alone: no call takes an agent's ID.
// - A chat others share, a chat app's conversation, or a chat started for
//   anything else makes one: it has no such tools (`apisFor`), and
//   `agentSetupOf` answers nothing for it.
// - Someone who isn't an admin makes a company agent, gives one an
//   audience or a schedule; or makes their own where the company turned
//   those off: `makeAgent`, `setAgentReach`, `setAgentToolClass`,
//   `makeAgentWake` and `makeOwnAgent` each refuse it.
// - A stopped or ended run goes on writing: every write is admitted just
//   before it (`admitEffect`).
// - A making that fails halfway leaves a half-made agent: it is deleted
//   before the refusal is told. One cut off (its object restarted, or the
//   deletion failed too) can't do that: the chat keeps the agent's ID as
//   the one it is making before that agent exists, and deletes what it
//   finds there before it makes another. So none is left unknown, or
//   holding the name.

/** The colours a new agent's Orb may have: evergreen is the first agent's. */
const setupPalettes = agentPalettes.filter(
  (palette) => palette !== "evergreen"
);

/** Whose the agent is: one of the company's, or the person's own. */
const setupKinds = ["company", "personal"] as const;
type SetupKind = (typeof setupKinds)[number];

/** Who may use a company agent, as the model says it. */
interface SaidAudience {
  who: AgentAudience["who"];
  teams?: string[] | undefined;
}

interface SaidSchedule {
  cron: string;
  opening: string;
  timeZone?: string | undefined;
}

/** What a chat that makes an agent is at, as its Workspace keeps it. */
interface Setup extends SetupAgents {
  toolClasses: CompanyToolClass[];
}

/** One call: whom it runs as and what its chat sets up. */
interface SetupCall {
  env: Env;
  scope: AgentScope;
  person: Member;
  setup: Setup;
}

const setupOf = async (env: Env, scope: AgentScope): Promise<Setup> => {
  const setup = await workspace(env, scope.workspaceId).agentSetupOf(
    scope.chatId,
    scope.personId
  );
  if (setup === null) {
    throw permissionErrors.create("permission.denied", { action: "write" });
  }
  return setup;
};

/**
 * Runs `act` as one call of a chat that makes an agent, for its person as
 * core's records have them now, and records it once however it ends, about
 * the agent it answered when it did.
 */
const settingUp = async <T>(
  { env, scope }: Pick<SetupCall, "env" | "scope">,
  method: string,
  act: (call: SetupCall) => Promise<T>,
  recorded: (result: T) => {
    agentId?: string;
    detail: Record<string, AuditDetailValue>;
  }
): Promise<T> => {
  await requireOpenRun(env, scope, method);
  let result: T;
  try {
    const [person, setup] = await Promise.all([
      memberOf(env, scope.personId),
      setupOf(env, scope),
    ]);
    if (person === undefined) {
      throw permissionErrors.create("permission.person_inactive");
    }
    result = await act({ env, scope, person, setup });
  } catch (error) {
    await auditToolCall(env, scope, { method }, endedBy(error));
    throw forSandbox(error);
  }
  const { agentId, detail } = recorded(result);
  await auditToolCall(env, scope, {
    method,
    ...(agentId === undefined
      ? {}
      : { target: { type: "agent", id: agentId } }),
    detail,
  });
  return result;
};

/** The apps `userId` has a working connection to, as an agent's apps name them. */
const connectedAppsOf = async (
  env: Env,
  userId: string
): Promise<ReadonlySet<string>> => {
  const member = await connectionMemberOf(env, userId);
  const connections =
    member === null ? [] : await offeredConnections(env, member.person);
  return new Set(
    connections.map(({ source, provider }) => agentAppOf(source, provider))
  );
};

const listOptions = async ({ env, person, setup }: SetupCall) => {
  const admin = isAdmin(person.role);
  const [own, allTeams, offered, connected, company, mine, { timeZone }] =
    await Promise.all([
      ownAgentsOn(env),
      drizzle(env.DB)
        .select({ id: teams.id, name: teams.name })
        .from(teams)
        .where(eq(teams.organizationId, organizationId))
        .orderBy(asc(teams.name), asc(teams.id)),
      offeredApps(env),
      connectedAppsOf(env, person.userId),
      admin ? listAgents(env) : [],
      listOwnAgents(env, person.userId),
      readOrganization(env),
    ]);
  return {
    kinds: [
      ...(admin ? (["company"] as const) : []),
      ...(own ? (["personal"] as const) : []),
    ],
    // A schedule works as its person, who must be a member: never staff.
    canSchedule: admin && !person.staff,
    timeZone,
    toolClasses: setup.toolClasses,
    palettes: setupPalettes,
    teams: allTeams,
    apps: [...offered.values()]
      .map(({ app, name }) => ({ app, name, connected: connected.has(app) }))
      .toSorted((one, other) => one.name.localeCompare(other.name)),
    takenNames: [...new Set([...company, ...mine].map(({ name }) => name))],
  };
};

/** The audience `said` names, or `agent.record_invalid`. */
const audienceOf = ({ who, teams: named }: SaidAudience): AgentAudience => {
  const parsed = agentAudienceSchema.safeParse(
    who === "teams" ? { who, teams: named ?? [] } : { who }
  );
  if (!parsed.success) {
    throw agentErrors.create("agent.record_invalid");
  }
  return parsed.data;
};

/** Refuses, for a person's own agent, what only a company agent has. */
const requireNoneOfCompany = ({
  audience,
  schedule,
}: {
  audience?: SaidAudience | undefined;
  schedule?: SaidSchedule | null | undefined;
}): void => {
  if (schedule !== undefined && schedule !== null) {
    throw agentErrors.create("agent.wake_invalid");
  }
  if (audience !== undefined) {
    throw agentErrors.create("agent.record_invalid");
  }
};

/** The agent as it is now, for the model to tell of. */
interface Summary {
  agentId: string;
  name: string;
  job: string;
  palette: AgentPalette;
  kind: SetupKind;
  audience: AgentAudience | null;
  toolClasses: CompanyToolClass[];
  apps: string[];
  schedules: { cron: string; timeZone: string; opening: string }[];
}

const summaryOf = async (
  { env, person }: SetupCall,
  agentId: string
): Promise<Summary> => {
  const [details, apps] = await Promise.all([
    readAgentDetails(env, person, agentId),
    listAgentApps(env, person, agentId),
  ]);
  return {
    agentId,
    name: details.name,
    job: details.job,
    palette: paletteOfFace(details.face),
    kind: details.ownerId === null ? "company" : "personal",
    audience: details.settings?.audience ?? null,
    toolClasses: (details.settings?.classes ?? [])
      .filter(({ audience }) => audience.who !== "nobody")
      .map(({ toolClass }) => toolClass),
    apps: apps.filter(({ state }) => state === "on").map(({ app }) => app),
    schedules: details.wakes.map(({ cron, timeZone, opening }) => ({
      cron,
      timeZone,
      opening,
    })),
  };
};

/** What the audit log keeps of a call: counts, never the name of a person's own agent. */
const recordedOf = ({
  agentId,
  kind,
  apps,
  toolClasses,
  schedules,
}: Summary) => ({
  agentId,
  detail: {
    kind,
    apps: apps.length,
    toolClasses: toolClasses.length,
    schedules: schedules.length,
  },
});

const makeSchedule = async (
  { env, scope, person }: SetupCall,
  agentId: string,
  { cron, opening, timeZone }: SaidSchedule
): Promise<void> => {
  await admitEffect(env, scope);
  await makeAgentWake(env, person, agentId, {
    cron,
    opening,
    ...(timeZone === undefined ? {} : { timeZone }),
    personId: person.userId,
  });
};

/** Turns each of `apps` on for the agent, or off it. */
const setApps = async (
  { env, scope, person }: SetupCall,
  agentId: string,
  apps: Iterable<string>,
  on: boolean
): Promise<void> => {
  // Only catalogue IDs can be added. Removals come from the agent’s
  // current settings. Neither passes text to the App.
  for (const app of apps) {
    // oxlint-disable-next-line no-await-in-loop -- each admitted, then written
    await admitEffect(env, scope, { destination: "internal" });
    // oxlint-disable-next-line no-await-in-loop -- as above
    await setAgentApp(env, person, agentId, app, on);
  }
};

const saveInstructions = async (
  { env, scope, person }: SetupCall,
  agentId: string,
  text: string
): Promise<void> => {
  const before = await readAgentInstructions(env, person, agentId);
  await admitEffect(env, scope);
  await saveAgentInstructions(env, person, agentId, {
    change: crypto.randomUUID(),
    text,
    after: before?.version ?? 0,
  });
};

interface SaidAgent {
  kind: SetupKind;
  name: string;
  job: string;
  palette: AgentPalette;
  instructions: string;
  audience?: SaidAudience | undefined;
  apps?: string[] | undefined;
  schedule?: SaidSchedule | undefined;
}

/** Gives the agent just made, which holds nothing yet, what was said of it. */
const equip = async (
  call: SetupCall,
  agentId: string,
  said: SaidAgent,
  audience: AgentAudience | undefined
): Promise<void> => {
  const { env, scope, person, setup } = call;
  await saveInstructions(call, agentId, said.instructions);
  await setApps(call, agentId, new Set(said.apps), true);
  if (audience === undefined) {
    return;
  }
  await admitEffect(env, scope);
  await setAgentReach(env, person, agentId, true, audience);
  for (const toolClass of setup.toolClasses) {
    // oxlint-disable-next-line no-await-in-loop -- each admitted, then written
    await admitEffect(env, scope, { destination: "internal" });
    // As the company has the class: never for more people than that.
    // oxlint-disable-next-line no-await-in-loop -- as above
    await setAgentToolClass(env, person, agentId, toolClass, {
      who: "asClass",
    });
  }
  if (said.schedule !== undefined) {
    await makeSchedule(call, agentId, said.schedule);
  }
};

/** Keeps `next` in place of `before`, or refuses: another call of the chat's made one. */
const keepAgents = async (
  { env, scope }: SetupCall,
  next: SetupAgents,
  before: SetupAgents
): Promise<void> => {
  const kept = await workspace(env, scope.workspaceId).keepSetupAgents(
    scope.chatId,
    scope.personId,
    next,
    before
  );
  if (!kept) {
    throw agentErrors.create("agent.already_made");
  }
};

/** Deletes the agent `agentId`, if there is one. */
const deleteIfThere = async (
  { env, person }: SetupCall,
  agentId: string
): Promise<void> => {
  if ((await readAgent(env, agentId)) !== undefined) {
    await deleteAgent(env, person, agentId);
  }
};

/**
 * Takes back the making of `making`, which failed: also once the run has
 * ended, as it only removes what that run made. Never throws, so the
 * refusal told is the making's own: what it couldn't take back, the chat's
 * next making does.
 */
const undoMaking = async (
  call: SetupCall,
  { made, making }: { made: string | null; making: string }
): Promise<void> => {
  try {
    await deleteIfThere(call, making);
    await keepAgents(call, { made, making: null }, { made, making });
  } catch (error) {
    log.error("agent.setup_undo_failed", {
      agentId: making,
      ...errorFields(error),
    });
  }
};

const createAgent = async (
  call: SetupCall,
  said: SaidAgent
): Promise<Summary> => {
  const { env, scope, person, setup } = call;
  const { made, making: cutOff } = setup;
  if (made !== null && (await readAgent(env, made)) !== undefined) {
    throw agentErrors.create("agent.already_made");
  }
  if (said.kind === "personal") {
    requireNoneOfCompany(said);
  }
  // Its maker alone until the person says who else.
  const audience =
    said.kind === "company"
      ? audienceOf(said.audience ?? { who: "maker" })
      : undefined;
  const input = {
    name: said.name,
    job: said.job,
    face: faceOf(said.palette),
    modelRole: null,
  };
  await admitEffect(env, scope, { destination: "internal" });
  if (cutOff !== null) {
    await deleteIfThere(call, cutOff);
  }
  const id = newAgentId();
  await keepAgents(call, { made, making: id }, { made, making: cutOff });
  try {
    await admitEffect(env, scope);
    await (said.kind === "company"
      ? makeAgent(env, person, input, id)
      : makeOwnAgent(env, person, input, id));
    await equip(call, id, said, audience);
    // Last: the chat, and its page, only ever know an agent that is whole.
    await keepAgents(call, { made: id, making: null }, { made, making: id });
  } catch (error) {
    await undoMaking(call, { made, making: id });
    throw error;
  }
  return await summaryOf(call, id);
};

interface SaidChanges {
  name?: string | undefined;
  job?: string | undefined;
  palette?: AgentPalette | undefined;
  instructions?: string | undefined;
  audience?: SaidAudience | undefined;
  apps?: string[] | undefined;
  schedule?: SaidSchedule | null | undefined;
}

const changeLook = async (
  { env, scope, person }: SetupCall,
  agent: AgentDetails,
  { name, job, palette }: SaidChanges
): Promise<void> => {
  if (name === undefined && job === undefined && palette === undefined) {
    return;
  }
  await admitEffect(env, scope);
  await changeAgent(env, person, agent.id, {
    name: name ?? agent.name,
    job: job ?? agent.job,
    face: palette === undefined ? agent.face : faceOf(palette),
    modelRole: agent.modelRole,
    model: agent.model,
  });
};

/** Puts `wanted` in place of the apps the agent has. */
const changeApps = async (
  call: SetupCall,
  agentId: string,
  wanted: readonly string[]
): Promise<void> => {
  const listed = await listAgentApps(call.env, call.person, agentId);
  const had = new Set(
    listed.filter(({ state }) => state === "on").map(({ app }) => app)
  );
  const wants = new Set(wanted);
  const added = [...wants].filter((app) => !had.has(app));
  const gone = [...had].filter((app) => !wants.has(app));
  await setApps(call, agentId, added, true);
  await setApps(call, agentId, gone, false);
};

/** Puts `said` in place of the agent's schedules; null takes them away. */
const changeSchedule = async (
  call: SetupCall,
  agent: AgentDetails,
  said: SaidSchedule | null
): Promise<void> => {
  const { env, scope, person } = call;
  if (said !== null) {
    await makeSchedule(call, agent.id, said);
  }
  // Only once the new one is there: a refused one leaves the old.
  for (const { id } of agent.wakes) {
    // oxlint-disable-next-line no-await-in-loop -- each admitted, then written
    await admitEffect(env, scope, { destination: "internal" });
    // oxlint-disable-next-line no-await-in-loop -- as above
    await deleteAgentWake(env, person, id);
  }
};

const updateAgent = async (
  call: SetupCall,
  said: SaidChanges
): Promise<Summary> => {
  const { env, scope, person, setup } = call;
  if (setup.made === null) {
    throw agentErrors.create("agent.unknown");
  }
  const agent = await readAgentDetails(env, person, setup.made);
  if (agent.ownerId !== null) {
    requireNoneOfCompany(said);
  }
  const audience =
    said.audience === undefined ? undefined : audienceOf(said.audience);
  await changeLook(call, agent, said);
  if (said.instructions !== undefined) {
    await saveInstructions(call, agent.id, said.instructions);
  }
  if (said.apps !== undefined) {
    await changeApps(call, agent.id, said.apps);
  }
  if (audience !== undefined) {
    await admitEffect(env, scope);
    await setAgentReach(
      env,
      person,
      agent.id,
      agent.settings?.on ?? true,
      audience
    );
  }
  if (said.schedule !== undefined) {
    await changeSchedule(call, agent, said.schedule);
  }
  return await summaryOf(call, agent.id);
};

const nameSchema = str({
  minLength: 1,
  maxLength: agentNameMax,
  description: "What people call it: short, and not one of `takenNames`.",
});
const jobSchema = str({
  minLength: 1,
  maxLength: agentJobMax,
  description:
    "Describe what the agent does in one short sentence of 5–7 words. Leave triggers and extra clauses out.",
});
const paletteSchema = oneOf(setupPalettes, {
  description: "The colour of its Orb: one that fits it.",
});
const instructionsSchema = str({
  minLength: 1,
  maxLength: instructionsMaxLength,
  description:
    "What it is told, whole, in Markdown and in the person's language, addressing it as you: its goal, what to look at, its steps, its rules (when to ask, when to do nothing) and what it delivers.",
});
const appsSchema = arr(str(), {
  description:
    "The apps it works with, each an `app` from `listAgentSetupOptions`. With none, any its tools allow.",
});
const audienceWho = ["maker", "everyone", "teams", "nobody"] as const;
const audienceSchema = obj(
  {
    who: oneOf(audienceWho, {
      description: "`maker` is the person you are talking with, alone.",
    }),
    teams: opt(
      arr(str(), { description: "For `teams`: their IDs from the options." })
    ),
  },
  { description: "Who may use it. Company agents only." }
);
const scheduleSchema = obj(
  {
    cron: str({
      description:
        "Five cron fields, at most hourly: `0 9 * * 1-5` is every weekday at 9:00.",
    }),
    opening: str({
      minLength: 1,
      maxLength: agentWakeOpeningMax,
      description: "What it is asked to do each time.",
    }),
    timeZone: opt(
      str({ description: "An IANA time zone; the company's when left out." })
    ),
  },
  { description: "When it works by itself. Only where `canSchedule` is true." }
);

const summarySchema = obj({
  agentId: str(),
  name: str(),
  job: str(),
  palette: oneOf(agentPalettes),
  kind: oneOf(setupKinds),
  audience: nullable(obj({ who: oneOf(audienceWho), teams: opt(arr(str())) })),
  toolClasses: arr(oneOf(companyToolClasses)),
  apps: arr(str()),
  schedules: arr(obj({ cron: str(), timeZone: str(), opening: str() })),
});

/** The tools of a chat started from New agent. */
export const agentSetupApi: AgentApi = {
  name: "agentSetup",
  summary: "Makes the agent this chat was started for, and changes it.",
  capabilities: [
    defineCapability({
      name: "listAgentSetupOptions",
      callers: ["model"],
      executionMode: "parallel",
      description:
        "What the new agent can be: whose (`kinds`), whether it can run on a schedule, the company's time zone, teams and offered apps, the names already taken, and the tools the person switched on for it (`toolClasses`), which `createAgent` gives a company agent by itself.",
      parameters: obj({}),
      returns: obj({
        kinds: arr(oneOf(setupKinds)),
        canSchedule: bool(),
        timeZone: str(),
        toolClasses: arr(oneOf(companyToolClasses)),
        palettes: arr(oneOf(setupPalettes)),
        teams: arr(obj({ id: str(), name: str() })),
        apps: arr(obj({ app: str(), name: str(), connected: bool() })),
        takenNames: arr(str()),
      }),
      run: async (call) =>
        await settingUp(call, "agentSetup.options", listOptions, (options) => ({
          detail: { teams: options.teams.length, apps: options.apps.length },
        })),
    }),
    defineCapability({
      name: "createAgent",
      callers: ["model"],
      description:
        "Makes the agent, once: its name, job, look, instructions, apps, and for a company agent who may use it (the person alone when left out) and its schedule. Its tools are the ones the person switched on; you can't add any.",
      parameters: obj({
        kind: oneOf(setupKinds, {
          description:
            "One of the options' `kinds`: `company` for one the company keeps, `personal` for the person's own.",
        }),
        name: nameSchema,
        job: jobSchema,
        palette: paletteSchema,
        instructions: instructionsSchema,
        audience: opt(audienceSchema),
        apps: opt(appsSchema),
        schedule: opt(scheduleSchema),
      }),
      returns: summarySchema,
      run: async (call, said) =>
        await settingUp(
          call,
          "agentSetup.create",
          async (each) => await createAgent(each, said),
          recordedOf
        ),
    }),
    defineCapability({
      name: "updateAgentSetup",
      callers: ["model"],
      description:
        "Changes the agent this chat made: only what you give. `instructions` and `apps` replace all it had, `schedule` its schedule (null: none).",
      parameters: obj({
        name: opt(nameSchema),
        job: opt(jobSchema),
        palette: opt(paletteSchema),
        instructions: opt(instructionsSchema),
        audience: opt(audienceSchema),
        apps: opt(appsSchema),
        schedule: opt(nullable(scheduleSchema)),
      }),
      returns: summarySchema,
      run: async (call, said) =>
        await settingUp(
          call,
          "agentSetup.update",
          async (each) => await updateAgent(each, said),
          recordedOf
        ),
    }),
  ],
};
