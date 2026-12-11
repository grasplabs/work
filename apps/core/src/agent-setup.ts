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
} from "@grasp-os/shared/agents";
import type { AgentAudience, AgentWake } from "@grasp-os/shared/agents";
import { instructionsMaxLength } from "@grasp-os/shared/instruction-files";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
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
  readAgentDetails,
  setAgentReach,
  setAgentToolClass,
} from "./agent-builder.ts";
import { defineCapability } from "./agent-capabilities.ts";
import { asPerson } from "./agent-person.ts";
import {
  admitEffect,
  auditToolCall,
  endedBy,
  requireOpenRun,
} from "./agent-scope.ts";
import type { AgentApi, AgentScope } from "./agent-scope.ts";
import { deleteAgentWake, makeAgentWake } from "./agent-wakes.ts";
import { organizationId } from "./auth/auth.ts";
import { memberOf } from "./auth/identity.ts";
import type { Member } from "./auth/identity.ts";
import { forSandbox } from "./bindings.ts";
import {
  memberOf as connectionMemberOf,
  offeredConnections,
} from "./connections.ts";
import { teams } from "./db/core/schema.ts";
import {
  readAgentInstructionFile,
  saveAgentInstructionFile,
} from "./instruction-files.ts";
import { readOrganization } from "./organization.ts";
import { ownAgentsOn } from "./own-agents-switch.ts";

// Setting up and refining agents from Grasp's own chat (agent-apis.ts).
// Every call runs as the chat's person read freshly from core's records,
// never in a shared chat, and delegates every write to core's own agent,
// app-access, wake and instruction-file functions so every permission check
// and audit event holds identically to the Settings / Agents pages.
//
// Threat model:
// - Shared chat creating or changing an agent: refused both by `sharedApis`
//   omitting `agentSetup` and by the explicit `scope.shared` guard here.
// - Non-admin creating a company agent or setting company reach/schedules:
//   refused by `isAdmin` here and by `requireAdmin` in `makeAgent`,
//   `setAgentReach`, `setAgentToolClass`, `makeAgentWake` and
//   `deleteAgentWake`.
// - Non-admin creating a personal agent while own agents are off: refused by
//   `ownAgentsOn` here and atomically in `makeOwnAgent`'s insert.
// - Cancelled, timed-out or revoked run creating/modifying an agent:
//   refused by `requireOpenRun` on entry and `admitEffect` right before
//   every write.
// - Half-created agent left behind if apps/reach/schedule fails: cleaned up
//   with `deleteAgent` before the error is returned.
// - Prompt injection modifying company/person/App instruction files:
//   `saveAgentInstructionFile` accepts only `{ scope: "agent", agentId }`
//   and enforces `changeableAgent`; company, person and App files are never
//   reachable here.

const orbPalettes = [
  "evergreen",
  "meadow",
  "ember",
  "amber",
  "ocean",
  "moon",
] as const;

type OrbPalette = (typeof orbPalettes)[number];

/** Safe starting tool classes for a new company agent: reading on, changes off. */
const startingReadClasses = ["read-own", "read-company"] as const;

/** Deterministic palette from a seed, matching web's `lookFromName`. */
const paletteFromSeed = (seed: string): OrbPalette => {
  let hash = 7;
  for (const letter of seed) {
    hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  return orbPalettes[hash % orbPalettes.length] ?? "evergreen";
};

const faceForPalette = (palette: OrbPalette): string => `figure-orb-${palette}`;

interface AudienceInput {
  who: "everyone" | "maker" | "teams" | "nobody";
  teams?: string[] | undefined;
}

interface ScheduleInput {
  cron: string;
  opening: string;
  timeZone?: string | undefined;
}

interface AgentSetupSummary {
  agentId: string;
  name: string;
  job: string;
  face: string;
  scope: "company" | "personal";
  audience: AgentAudience | null;
  apps: string[];
  schedule: {
    id: string;
    cron: string;
    timeZone: string;
    opening: string;
  } | null;
}

const parseAudience = (input: AudienceInput): AgentAudience => {
  const candidate =
    input.who === "teams"
      ? { who: "teams", teams: input.teams ?? [] }
      : { who: input.who };
  const parsed = agentAudienceSchema.safeParse(candidate);
  if (!parsed.success) {
    throw agentErrors.create("agent.record_invalid");
  }
  return parsed.data;
};

const wakeSummary = (wake: AgentWake | undefined) =>
  wake === undefined
    ? null
    : {
        id: wake.id,
        cron: wake.cron,
        timeZone: wake.timeZone,
        opening: wake.opening,
      };

const requireOwnChat = (scope: AgentScope): void => {
  if (scope.shared === true) {
    throw permissionErrors.create("permission.denied", { action: "write" });
  }
};

const setupCapabilitiesOf = async (
  env: Env,
  member: Member
): Promise<{
  canCreateCompanyAgent: boolean;
  canCreatePersonalAgent: boolean;
  canSchedule: boolean;
}> => {
  const ownOn = await ownAgentsOn(env);
  const admin = isAdmin(member.role);
  if (!admin && !ownOn) {
    throw agentErrors.create("agent.own_off");
  }
  return {
    canCreateCompanyAgent: admin,
    canCreatePersonalAgent: ownOn,
    canSchedule: admin && !member.staff,
  };
};

const activeConnectionAppsOf = async (
  env: Env,
  userId: string
): Promise<Set<string>> => {
  try {
    const member = await connectionMemberOf(env, userId);
    if (member === null) {
      return new Set();
    }
    const connections = await offeredConnections(env, member.person);
    return new Set(
      connections
        .filter(({ status }) => status === "active")
        .map(({ source, provider }) => agentAppOf(source, provider))
    );
  } catch {
    return new Set();
  }
};

const listSetupOptions = async (env: Env, scope: AgentScope) => {
  requireOwnChat(scope);
  return await asPerson(env, scope, {
    method: "agentSetup.options",
    read: async (person) => {
      const capabilities = await setupCapabilitiesOf(env, person);
      const db = drizzle(env.DB);
      const [
        allTeams,
        offered,
        connectedApps,
        companyAgents,
        ownAgents,
        organization,
      ] = await Promise.all([
        db
          .select({ id: teams.id, name: teams.name })
          .from(teams)
          .where(eq(teams.organizationId, organizationId))
          .orderBy(asc(teams.name), asc(teams.id)),
        offeredApps(env),
        activeConnectionAppsOf(env, person.userId),
        capabilities.canCreateCompanyAgent ? listAgents(env) : [],
        listOwnAgents(env, person.userId),
        readOrganization(env),
      ]);
      const apps = [...offered.values()]
        .map(({ app, name }) => ({
          app,
          name,
          connected: connectedApps.has(app),
        }))
        .toSorted((a, b) => a.name.localeCompare(b.name));
      const takenNames = [
        ...new Set([...companyAgents, ...ownAgents].map(({ name }) => name)),
      ];
      return {
        ...capabilities,
        timeZone: organization.timeZone,
        palettes: [...orbPalettes],
        teams: allTeams,
        apps,
        takenNames,
      };
    },
    detail: ({ teams: listedTeams, apps }) => ({
      teams: listedTeams.length,
      apps: apps.length,
    }),
  });
};

const configureNewAgent = async (
  env: Env,
  person: Member,
  agentId: string,
  options: {
    scope: "company" | "personal";
    instructions: string;
    apps: readonly string[];
    audience: AgentAudience | null;
    schedule: ScheduleInput | undefined;
  }
): Promise<AgentWake | undefined> => {
  const instructions = options.instructions.trim();
  if (instructions !== "") {
    await saveAgentInstructionFile(env, person, agentId, {
      change: crypto.randomUUID(),
      text: instructions,
      after: 0,
    });
  }
  for (const app of options.apps) {
    // oxlint-disable-next-line no-await-in-loop -- sequential audited D1 writes per app
    await setAgentApp(env, person, agentId, app, true);
  }
  if (options.scope !== "company" || options.audience === null) {
    return undefined;
  }
  await setAgentReach(env, person, agentId, true, options.audience);
  for (const toolClass of startingReadClasses) {
    // oxlint-disable-next-line no-await-in-loop -- sequential audited D1 writes per class
    await setAgentToolClass(env, person, agentId, toolClass, {
      who: "asClass",
    });
  }
  if (options.schedule === undefined) {
    return undefined;
  }
  return await makeAgentWake(env, person, agentId, {
    cron: options.schedule.cron,
    ...(options.schedule.timeZone === undefined
      ? {}
      : { timeZone: options.schedule.timeZone }),
    personId: person.userId,
    opening: options.schedule.opening,
  });
};

const validateCreateInput = (
  capabilities: {
    canCreateCompanyAgent: boolean;
    canCreatePersonalAgent: boolean;
  },
  input: {
    scope: "company" | "personal";
    audience?: AudienceInput | undefined;
    schedule?: ScheduleInput | undefined;
  }
): AgentAudience | null => {
  if (input.scope === "company" && !capabilities.canCreateCompanyAgent) {
    throw roleErrors.create("role.forbidden");
  }
  if (input.scope === "personal" && !capabilities.canCreatePersonalAgent) {
    throw agentErrors.create("agent.own_off");
  }
  if (input.scope === "personal" && input.schedule !== undefined) {
    throw agentErrors.create("agent.wake_invalid");
  }
  if (input.scope === "personal" && input.audience !== undefined) {
    throw agentErrors.create("agent.record_invalid");
  }
  return input.scope === "company"
    ? parseAudience(input.audience ?? { who: "maker" })
    : null;
};

const createSetupAgent = async (
  env: Env,
  scope: AgentScope,
  input: {
    name: string;
    job: string;
    instructions: string;
    scope: "company" | "personal";
    palette?: OrbPalette | undefined;
    audience?: AudienceInput | undefined;
    apps?: string[] | undefined;
    schedule?: ScheduleInput | undefined;
  }
): Promise<AgentSetupSummary> => {
  requireOwnChat(scope);
  await requireOpenRun(env, scope, "agentSetup.create");
  try {
    const person = await memberOf(env, scope.personId);
    if (person === undefined) {
      throw permissionErrors.create("permission.person_inactive");
    }
    const capabilities = await setupCapabilitiesOf(env, person);
    const audience = validateCreateInput(capabilities, input);
    const uniqueApps = [...new Set(input.apps)];
    const palette = input.palette ?? paletteFromSeed(input.name.trim());
    const agentInput = {
      name: input.name,
      job: input.job,
      face: faceForPalette(palette),
      modelRole: null,
      model: null,
    };

    await admitEffect(env, scope, "agentSetup.create");
    const created =
      input.scope === "company"
        ? await makeAgent(env, person, agentInput)
        : await makeOwnAgent(env, person, agentInput);

    let wake: AgentWake | undefined;
    try {
      wake = await configureNewAgent(env, person, created.id, {
        scope: input.scope,
        instructions: input.instructions,
        apps: uniqueApps,
        audience,
        schedule: input.schedule,
      });
    } catch (error) {
      // Never leave a half-configured agent behind if apps, audience or schedule fails.
      try {
        await deleteAgent(env, person, created.id);
      } catch {
        // Keep the original setup error.
      }
      throw error;
    }

    await auditToolCall(env, scope, {
      method: "agentSetup.create",
      target: { type: "agent", id: created.id },
      detail: {
        name: created.name,
        scope: input.scope,
        apps: uniqueApps.length,
        scheduled: wake !== undefined,
      },
    });
    return {
      agentId: created.id,
      name: created.name,
      job: created.job,
      face: created.face,
      scope: input.scope,
      audience,
      apps: uniqueApps,
      schedule: wakeSummary(wake),
    };
  } catch (error) {
    await auditToolCall(
      env,
      scope,
      { method: "agentSetup.create" },
      endedBy(error)
    );
    throw forSandbox(error);
  }
};

const syncAgentApps = async (
  env: Env,
  person: Member,
  agentId: string,
  apps: string[] | undefined
): Promise<string[]> => {
  const listed = await listAgentApps(env, person, agentId);
  const active = new Set(
    listed.filter(({ state }) => state === "on").map(({ app }) => app)
  );
  if (apps === undefined) {
    return [...active];
  }
  const desired = new Set(apps);
  for (const app of desired) {
    if (!active.has(app)) {
      // oxlint-disable-next-line no-await-in-loop -- sequential audited D1 writes
      await setAgentApp(env, person, agentId, app, true);
    }
  }
  for (const app of active) {
    if (!desired.has(app)) {
      // oxlint-disable-next-line no-await-in-loop -- sequential audited D1 writes
      await setAgentApp(env, person, agentId, app, false);
    }
  }
  return [...desired];
};

const syncAgentSchedule = async (
  env: Env,
  person: Member,
  agentId: string,
  existingWakes: readonly AgentWake[],
  schedule: ScheduleInput | null | undefined
): Promise<AgentWake | undefined> => {
  if (schedule === undefined) {
    return existingWakes[0];
  }
  const madeWake =
    schedule === null
      ? undefined
      : await makeAgentWake(env, person, agentId, {
          cron: schedule.cron,
          ...(schedule.timeZone === undefined
            ? {}
            : { timeZone: schedule.timeZone }),
          personId: person.userId,
          opening: schedule.opening,
        });
  for (const existingWake of existingWakes) {
    // oxlint-disable-next-line no-await-in-loop -- sequential audited D1 deletes
    await deleteAgentWake(env, person, existingWake.id);
  }
  return madeWake;
};

const syncAgentIdentity = async (
  env: Env,
  person: Member,
  current: Awaited<ReturnType<typeof readAgentDetails>>,
  input: {
    name?: string | undefined;
    job?: string | undefined;
    palette?: OrbPalette | undefined;
  }
): Promise<{ name: string; job: string; face: string }> => {
  const name = input.name ?? current.name;
  const job = input.job ?? current.job;
  const face =
    input.palette === undefined ? current.face : faceForPalette(input.palette);
  if (name !== current.name || job !== current.job || face !== current.face) {
    await changeAgent(env, person, current.id, {
      name,
      job,
      face,
      modelRole: current.modelRole,
      model: current.model,
    });
  }
  return { name, job, face };
};

const syncAgentAudience = async (
  env: Env,
  person: Member,
  current: Awaited<ReturnType<typeof readAgentDetails>>,
  audience: AudienceInput | undefined
): Promise<AgentAudience | null> => {
  if (current.ownerId !== null) {
    if (audience !== undefined) {
      throw agentErrors.create("agent.record_invalid");
    }
    return null;
  }
  if (audience === undefined) {
    return current.settings?.audience ?? null;
  }
  const next = parseAudience(audience);
  await setAgentReach(
    env,
    person,
    current.id,
    current.settings?.on ?? true,
    next
  );
  return next;
};

const updateSetupAgent = async (
  env: Env,
  scope: AgentScope,
  input: {
    agentId: string;
    name?: string | undefined;
    job?: string | undefined;
    palette?: OrbPalette | undefined;
    instructions?: string | undefined;
    audience?: AudienceInput | undefined;
    apps?: string[] | undefined;
    schedule?: ScheduleInput | null | undefined;
  }
): Promise<AgentSetupSummary> => {
  requireOwnChat(scope);
  return await asPerson(env, scope, {
    method: "agentSetup.update",
    target: { type: "agent", id: input.agentId },
    read: async (person) => {
      await admitEffect(env, scope, "agentSetup.update");
      const current = await readAgentDetails(env, person, input.agentId);
      const isCompany = current.ownerId === null;
      if (!isCompany && input.schedule !== undefined) {
        throw agentErrors.create("agent.wake_invalid");
      }

      const identity = await syncAgentIdentity(env, person, current, input);

      if (input.instructions !== undefined) {
        const existing = await readAgentInstructionFile(
          env,
          person,
          current.id
        );
        await saveAgentInstructionFile(env, person, current.id, {
          change: crypto.randomUUID(),
          text: input.instructions.trim(),
          after: existing?.version ?? 0,
        });
      }

      const currentApps = await syncAgentApps(
        env,
        person,
        current.id,
        input.apps
      );
      const nextAudience = await syncAgentAudience(
        env,
        person,
        current,
        input.audience
      );
      const nextWake = isCompany
        ? await syncAgentSchedule(
            env,
            person,
            current.id,
            current.wakes,
            input.schedule
          )
        : undefined;

      return {
        agentId: current.id,
        ...identity,
        scope: isCompany ? ("company" as const) : ("personal" as const),
        audience: nextAudience,
        apps: currentApps,
        schedule: wakeSummary(nextWake),
      };
    },
    detail: ({ name, apps, schedule }) => ({
      name,
      apps: apps.length,
      scheduled: schedule !== null,
    }),
  });
};

const audienceParamSchema = obj({
  who: oneOf(["everyone", "maker", "teams", "nobody"]),
  teams: opt(
    arr(str({ description: "Team IDs from listAgentSetupOptions." }), {
      description: 'Required when who is "teams".',
    })
  ),
});

const scheduleParamSchema = obj({
  cron: str({
    description:
      '5-field cron expression, firing at most hourly (e.g. "0 9 * * 1-5" for weekdays at 9:00).',
  }),
  opening: str({
    minLength: 1,
    maxLength: 500,
    description: "What the agent checks and delivers when this schedule runs.",
  }),
  timeZone: opt(
    str({
      description:
        "IANA time zone; defaults to the organization's timeZone from listAgentSetupOptions.",
    })
  ),
});

const summaryReturnSchema = obj({
  agentId: str(),
  name: str(),
  job: str(),
  face: str(),
  scope: oneOf(["company", "personal"]),
  audience: nullable(
    obj({
      who: oneOf(["everyone", "maker", "teams", "nobody"]),
      teams: opt(arr(str())),
    })
  ),
  apps: arr(str()),
  schedule: nullable(
    obj({
      id: str(),
      cron: str(),
      timeZone: str(),
      opening: str(),
    })
  ),
});

/** Capabilities for creating and refining agents in Grasp's own chat. */
export const agentSetupApi: AgentApi = {
  name: "agentSetup",
  summary:
    "Inspect teams, offered apps and existing agent names, and create or update an agent with its instructions, apps, audience and schedule.",
  capabilities: [
    defineCapability({
      name: "listAgentSetupOptions",
      callers: ["model"],
      executionMode: "parallel",
      description:
        "Lists every team in the organization, every offered app (with whether it is connected), taken agent names, organization timeZone, available orb palettes, and whether the person can create company agents, personal agents, or schedules. Always call this first before asking questions or creating an agent.",
      parameters: obj({}),
      returns: obj({
        canCreateCompanyAgent: bool(),
        canCreatePersonalAgent: bool(),
        canSchedule: bool(),
        timeZone: str(),
        palettes: arr(oneOf(orbPalettes)),
        teams: arr(obj({ id: str(), name: str() })),
        apps: arr(obj({ app: str(), name: str(), connected: bool() })),
        takenNames: arr(str()),
      }),
      run: async ({ env, scope }) => await listSetupOptions(env, scope),
    }),
    defineCapability({
      name: "createAgent",
      callers: ["model"],
      description:
        "Creates a new Grasp agent with its name, one-sentence job, Markdown instructions, orb palette, apps, audience (company agents), and optional cron schedule (company agents when canSchedule is true). Pick a name not in takenNames.",
      parameters: obj({
        name: str({
          minLength: 1,
          maxLength: agentNameMax,
          description: "Short memorable agent name, not already in takenNames.",
        }),
        job: str({
          minLength: 1,
          maxLength: agentJobMax,
          description: "One plain sentence saying what the agent does.",
        }),
        instructions: str({
          maxLength: instructionsMaxLength,
          description:
            "Tailored Markdown playbook with ## Goal, ## What to look at, ## Steps, ## Rules, and ## What to deliver. Address the agent as you.",
        }),
        scope: oneOf(["company", "personal"], {
          description:
            '"company" for a shared organization agent (requires canCreateCompanyAgent), or "personal" for the person alone (requires canCreatePersonalAgent).',
        }),
        palette: opt(
          oneOf(orbPalettes, {
            description: "Orb colour palette from listAgentSetupOptions.",
          })
        ),
        audience: opt(audienceParamSchema),
        apps: opt(
          arr(str(), {
            description:
              'App keys from listAgentSetupOptions (e.g. "native:microsoft", "composio:slack").',
          })
        ),
        schedule: opt(scheduleParamSchema),
      }),
      returns: summaryReturnSchema,
      run: async ({ env, scope }, input) =>
        await createSetupAgent(env, scope, input),
    }),
    defineCapability({
      name: "updateAgentSetup",
      callers: ["model"],
      description:
        "Updates an existing agent's name, job, palette, Markdown instructions, apps, audience, or schedule (pass schedule: null to remove a schedule).",
      parameters: obj({
        agentId: str({
          minLength: 1,
          description: "The agent's ID returned by createAgent.",
        }),
        name: opt(str({ minLength: 1, maxLength: agentNameMax })),
        job: opt(str({ minLength: 1, maxLength: agentJobMax })),
        palette: opt(oneOf(orbPalettes)),
        instructions: opt(str({ maxLength: instructionsMaxLength })),
        audience: opt(audienceParamSchema),
        apps: opt(arr(str())),
        schedule: opt(nullable(scheduleParamSchema)),
      }),
      returns: summaryReturnSchema,
      run: async ({ env, scope }, input) =>
        await updateSetupAgent(env, scope, input),
    }),
  ],
};
