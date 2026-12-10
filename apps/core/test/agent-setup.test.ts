import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { offersPlans } from "../src/agent.ts";
import { newTeam } from "./admin-teams.ts";
import {
  chatOf,
  readResult,
  says,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";

// Setting up and refining agents from Grasp's own chat (agent-setup.ts):
// real `listAgentSetupOptions`, `createAgent`, and `updateAgentSetup` calls
// running inside a real chat turn, enforcing admin vs personal agent rules,
// safe starting tool classes, instruction storage, and rollback on failure.

const idp = mockIdp();

const slow = { timeout: 60_000 };

const optionsSchema = z.object({
  canCreateCompanyAgent: z.boolean(),
  canCreatePersonalAgent: z.boolean(),
  canSchedule: z.boolean(),
  teams: z.array(z.object({ id: z.string(), name: z.string() })),
  apps: z.array(
    z.object({ app: z.string(), name: z.string(), connected: z.boolean() })
  ),
});

const summarySchema = z.object({
  agentId: z.string(),
  name: z.string(),
  face: z.string(),
  scope: z.enum(["company", "personal"]),
  audience: z
    .object({
      who: z.string(),
      teams: z.array(z.string()).optional(),
    })
    .nullable(),
  schedule: z
    .object({
      id: z.string(),
      cron: z.string(),
      opening: z.string(),
    })
    .nullable(),
});

describe("agent setup in Grasp's own chat", slow, () => {
  it("lists all teams and offered apps, creates a company agent with safe starting classes, instructions and schedule, and updates it in a follow-up", async () => {
    const admin = await signedInApi(idp, "admin");
    const financeId = await newTeam(admin, []);
    const opsId = await newTeam(admin, []);
    const agentName = `Invoice-${unique()}`;
    const renamed = `Billing-${unique()}`;

    const { stub, chat, ask } = await chatOf(
      admin.userId,
      toolStep("listAgentSetupOptions", {}),
      toolStep("createAgent", {
        name: agentName,
        job: "Chases overdue invoices and drafts friendly reminders.",
        instructions: "## Goal\n\nKeep overdue invoices under 30 days.\n",
        scope: "company",
        palette: "amber",
        audience: { who: "teams", teams: [financeId] },
        schedule: {
          cron: "0 9 * * 1-5",
          opening: "Check invoices overdue by more than 14 days.",
        },
      }),
      says("Your agent is ready.")
    );

    await ask("Build an invoice chaser for Finance.");

    const results = await toolResults(stub, chat.id);
    const options = optionsSchema.parse(
      readResult(
        results.find(({ tool }) => tool === "listAgentSetupOptions")?.text
      ).returned
    );
    const created = summarySchema.parse(
      readResult(results.find(({ tool }) => tool === "createAgent")?.text)
        .returned
    );

    const details = await admin.api.connections.agent(created.agentId);
    const readClasses = details.settings?.classes.filter(
      ({ toolClass }) =>
        toolClass === "read-own" || toolClass === "read-company"
    );
    const changeClasses = details.settings?.classes.filter(
      ({ toolClass }) =>
        toolClass !== "read-own" && toolClass !== "read-company"
    );
    const file = await admin.api.instructions.read({
      scope: "agent",
      agentId: created.agentId,
    });

    expect({
      canCreateCompanyAgent: options.canCreateCompanyAgent,
      canSchedule: options.canSchedule,
      hasBothTeams: [financeId, opsId].every((id) =>
        options.teams.some((team) => team.id === id)
      ),
      created: {
        name: created.name,
        face: created.face,
        scope: created.scope,
        audience: created.audience,
        cron: created.schedule?.cron,
      },
      stored: {
        audience: details.settings?.audience,
        readsOn: readClasses?.every(
          ({ audience }) => audience.who === "asClass"
        ),
        changesOff: changeClasses?.every(
          ({ audience }) => audience.who === "nobody"
        ),
        wakes: details.wakes.length,
        hasInstructions: file?.text.includes(
          "Keep overdue invoices under 30 days."
        ),
      },
    }).toStrictEqual({
      canCreateCompanyAgent: true,
      canSchedule: true,
      hasBothTeams: true,
      created: {
        name: agentName,
        face: "figure-orb-amber",
        scope: "company",
        audience: { who: "teams", teams: [financeId] },
        cron: "0 9 * * 1-5",
      },
      stored: {
        audience: { who: "teams", teams: [financeId] },
        readsOn: true,
        changesOff: true,
        wakes: 1,
        hasInstructions: true,
      },
    });

    // Follow-up refinement via `updateAgentSetup` in a chat turn.
    const follow = await chatOf(
      admin.userId,
      toolStep("updateAgentSetup", {
        agentId: created.agentId,
        name: renamed,
        palette: "ocean",
        instructions: "## Goal\n\nTrack billing and overdue invoices.\n",
        audience: { who: "everyone" },
        schedule: null,
      }),
      says("Updated.")
    );
    await follow.ask("Rename it and make it on demand for everyone.");

    const after = await admin.api.connections.agent(created.agentId);
    const afterFile = await admin.api.instructions.read({
      scope: "agent",
      agentId: created.agentId,
    });
    expect({
      name: after.name,
      face: after.face,
      audience: after.settings?.audience,
      wakes: after.wakes.length,
      hasUpdatedInstructions: afterFile?.text.includes(
        "Track billing and overdue invoices."
      ),
    }).toStrictEqual({
      name: renamed,
      face: "figure-orb-ocean",
      audience: { who: "everyone" },
      wakes: 0,
      hasUpdatedInstructions: true,
    });
  });

  it("enforces personal vs company agent permissions and rolls back if setup fails", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const ownName = `Personal-${unique()}`;
    const rollbackName = `Rollback-${unique()}`;

    // Regular member cannot create a company agent, but can create a personal one.
    const memberChat = await chatOf(
      member.userId,
      toolStep("createAgent", {
        name: `Forbidden-${unique()}`,
        job: "Tries to make a company agent.",
        instructions: "## Goal\n\nForbidden.\n",
        scope: "company",
      }),
      toolStep("createAgent", {
        name: ownName,
        job: "Summarizes my morning emails.",
        instructions: "## Goal\n\nSummarize my unread emails each morning.\n",
        scope: "personal",
        palette: "meadow",
      }),
      says("Done.")
    );
    await memberChat.ask("Make me a personal inbox assistant.");

    const memberResults = await toolResults(
      memberChat.stub,
      memberChat.chat.id
    );
    const [companyTry, ownTry] = memberResults.filter(
      ({ tool }) => tool === "createAgent"
    );
    const ownCreated = summarySchema.parse(readResult(ownTry?.text).returned);

    // Unknown app causes rollback so no orphan agent remains.
    const failChat = await chatOf(
      admin.userId,
      toolStep("createAgent", {
        name: rollbackName,
        job: "Should roll back on bad app.",
        instructions: "## Goal\n\nTest rollback.\n",
        scope: "company",
        apps: ["native:does-not-exist"],
      }),
      says("That app isn't offered.")
    );
    await failChat.ask("Create with a bad app.");

    const failResults = await toolResults(failChat.stub, failChat.chat.id);
    const listed = await admin.api.connections.agents();

    // Turning own agents off blocks non-admins from listing options or creating.
    await admin.api.orgSettings.updateOwnAgents({ on: false });
    let blockedStatus: string | undefined;
    try {
      const blocked = await chatOf(
        member.userId,
        toolStep("listAgentSetupOptions", {}),
        says("Personal agents are turned off.")
      );
      await blocked.ask("Make an agent.");
      const blockedResults = await toolResults(blocked.stub, blocked.chat.id);
      blockedStatus = readResult(
        blockedResults.find(({ tool }) => tool === "listAgentSetupOptions")
          ?.text
      ).status;
    } finally {
      await admin.api.orgSettings.updateOwnAgents({ on: true });
    }

    expect({
      companyTryStatus: readResult(companyTry?.text).status,
      ownCreated: { name: ownCreated.name, scope: ownCreated.scope },
      rollbackStatus: readResult(
        failResults.find(({ tool }) => tool === "createAgent")?.text
      ).status,
      orphanExists: listed.some(({ name }) => name === rollbackName),
      blockedStatus,
    }).toStrictEqual({
      companyTryStatus: "threw",
      ownCreated: { name: ownName, scope: "personal" },
      rollbackStatus: "threw",
      orphanExists: false,
      blockedStatus: "threw",
    });
  });

  it("never offers proposePlan in an agent-setup chat", () => {
    expect({
      agent: offersPlans({ builds: true, skills: [], make: { kind: "agent" } }),
      app: offersPlans({ builds: true, skills: [], make: { kind: "app" } }),
    }).toStrictEqual({ agent: false, app: true });
  });
});
