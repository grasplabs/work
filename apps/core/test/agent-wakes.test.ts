import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import { mockIdp } from "./idp.ts";
import {
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
  whoami,
} from "./sign-in.ts";

// An agent's wake-ups, as an admin's page makes them over `/rpc`. Agents
// don't work yet, so nothing fires them: they are settings the page keeps.
// These start from the ways it can fail: someone who isn't the company's
// own admin making one; one for someone who isn't a member, or for an
// agent the company doesn't have; a schedule that fires every minute; more
// than an agent may have; one working for one of Grasp's staff, who would
// then act in the company long after their visit.

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** What an admin says of a wake-up for `personId`, with `over` its own. */
const said = (personId: string, over: Record<string, unknown> = {}) => ({
  cron: "0 9 * * *",
  timeZone: "UTC",
  personId,
  opening: "Look for invoices that are overdue and say which.",
  ...over,
});

/** The first agent's wake-ups, as `api` reads them with the agent. */
const kept = async (
  api: Awaited<ReturnType<typeof signedInApi>>["api"]["connections"]
) => {
  const { wakes } = await api.agent(chatAgentId);
  return wakes;
};

/** The company's own admin and a member a wake-up can work for. */
const setUp = async () => {
  const admin = await signedInApi(idp, "admin");
  const person = await signedInApi(idp, "user");
  return { admin, person, wakes: admin.api.connections };
};

describe("an agent's wake-ups", setUpTime, () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM agent_wakes"),
      env.DB.prepare("DELETE FROM agents"),
      env.DB.prepare("DELETE FROM agent_reach"),
      env.DB.prepare("DELETE FROM agent_tool_classes"),
    ]);
  });

  it("work for someone of the company's own, never one of Grasp's staff", async () => {
    const { person, wakes } = await setUp();
    const { userId: staff } = await whoami(
      await signedIn(idp, "grasp-staff", staffPerson())
    );

    expect({
      member: await outcome(
        wakes.makeAgentWake(chatAgentId, said(person.userId))
      ),
      staff: await outcome(wakes.makeAgentWake(chatAgentId, said(staff))),
    }).toStrictEqual({ member: "ok", staff: "agent.wake_staff" });
  });

  it("are the company's admins' alone, never a member's", async () => {
    const { admin, person, wakes } = await setUp();
    const made = await wakes.makeAgentWake(chatAgentId, said(person.userId));

    const tried = async (api: typeof wakes) => ({
      reads: await outcome(api.agent(chatAgentId)),
      makes: await outcome(api.makeAgentWake(chatAgentId, said(admin.userId))),
      pauses: await outcome(api.setAgentWakePaused(made.id, true)),
      deletes: await outcome(api.deleteAgentWake(made.id)),
    });
    const refused = "role.forbidden";
    const all = {
      reads: refused,
      makes: refused,
      pauses: refused,
      deletes: refused,
    };
    await expect(tried(person.api.connections)).resolves.toStrictEqual(all);
    // Still there, on, as it was made: with its agent, and in the list.
    const listed = await wakes.agents();
    expect({
      read: await kept(wakes),
      listed: listed.find(({ id }) => id === chatAgentId)?.wakes,
    }).toMatchObject({
      read: [{ id: made.id, state: "on", personId: person.userId }],
      listed: [{ id: made.id, state: "on", personId: person.userId }],
    });
  });

  it("refuse what isn't a wake-up, and keep nothing of it", async () => {
    const { person, wakes } = await setUp();
    const mine = (over: Record<string, unknown>) => said(person.userId, over);
    await expect(
      Promise.all([
        outcome(wakes.makeAgentWake("agent-there-is-none", mine({}))),
        // Every minute, and every half hour: more often than hourly.
        outcome(wakes.makeAgentWake(chatAgentId, mine({ cron: "* * * * *" }))),
        outcome(
          wakes.makeAgentWake(chatAgentId, mine({ cron: "*/30 * * * *" }))
        ),
        outcome(wakes.makeAgentWake(chatAgentId, mine({ cron: "soon" }))),
        // The 30th of February never comes.
        outcome(wakes.makeAgentWake(chatAgentId, mine({ cron: "0 9 30 2 *" }))),
        outcome(
          wakes.makeAgentWake(chatAgentId, mine({ timeZone: "Mars/Olympus" }))
        ),
        outcome(wakes.makeAgentWake(chatAgentId, mine({ opening: "  " }))),
        outcome(wakes.makeAgentWake(chatAgentId, said("nobody-of-ours"))),
        outcome(wakes.setAgentWakePaused("wake-there-is-none", true)),
        outcome(wakes.deleteAgentWake("wake-there-is-none")),
      ])
    ).resolves.toStrictEqual([
      "agent.unknown",
      "agent.wake_invalid",
      "agent.wake_invalid",
      "agent.wake_invalid",
      "agent.wake_invalid",
      "agent.wake_invalid",
      "agent.wake_invalid",
      "agent.wake_invalid",
      "agent.wake_unknown",
      "agent.wake_unknown",
    ]);
    await expect(kept(wakes)).resolves.toStrictEqual([]);
  });

  it("give one agent no more wake-ups than it may have, however many are made at once", async () => {
    const { person, wakes } = await setUp();
    // One short of all it may have, then three more at the same moment.
    for (let made = 0; made < 19; made += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, as an admin makes them
      await wakes.makeAgentWake(chatAgentId, said(person.userId));
    }
    const outcomes = await Promise.all(
      [1, 2, 3].map(
        async () =>
          await outcome(wakes.makeAgentWake(chatAgentId, said(person.userId)))
      )
    );
    const all = await kept(wakes);
    expect({
      kept: all.length,
      outcomes: outcomes.toSorted(),
    }).toStrictEqual({
      kept: 20,
      outcomes: ["agent.wake_invalid", "agent.wake_invalid", "ok"],
    });
  });
});
