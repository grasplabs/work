import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// An agent's apps (GRA-1852): whoever manages an agent gives it apps the
// company offers, by hand, kept as settings until agents work again. These
// start from the ways it can fail: an app the company doesn't offer added;
// someone who doesn't manage the agent changing its apps.

const idp = mockIdp();

const slow = { timeout: 60_000 };

const said = (name: string) => ({
  name,
  face: "orb-evergreen",
  job: "Answers HR questions.",
  modelRole: null,
});

describe("an agent's apps", slow, () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM agents"),
      env.DB.prepare("DELETE FROM agent_reach"),
      env.DB.prepare("DELETE FROM agent_tool_classes"),
      env.DB.prepare("DELETE FROM agent_apps"),
      env.DB.prepare("DELETE FROM hidden_connectors"),
    ]);
  });

  it("are given and taken off by whoever manages the agent, only from what the company offers", async () => {
    const admin = await signedInApi(idp, "admin");
    const user = await signedInApi(idp, "user");
    const hr = await admin.api.connections.makeAgent(said("HR"));
    const { connections } = admin.api;

    const refused = {
      byUser: await outcome(
        user.api.connections.setAgentApp(hr.id, "native:google", true)
      ),
      unknown: await outcome(
        connections.setAgentApp(hr.id, "connector:nothing", true)
      ),
      first: await outcome(
        connections.setAgentApp("organization", "native:google", true)
      ),
    };
    await connections.setAgentApp(hr.id, "native:google", true);
    const withGoogle = await connections.agentApps(hr.id);
    await connections.setAgentApp(hr.id, "native:google", false);
    const listed = await connections.agentApps(hr.id);
    const events = await allEvents();

    expect({
      refused,
      withGoogle: withGoogle.map(({ app, state }) => ({ app, state })),
      listed,
      byUser: await outcome(user.api.connections.agentApps(hr.id)),
      recorded: events
        .filter(
          ({ action, target }) =>
            action === "agent.app.changed" && target?.id === hr.id
        )
        .map(({ detail }) => detail),
    }).toStrictEqual({
      refused: {
        byUser: "role.forbidden",
        unknown: "agent.app_unknown",
        first: "agent.app_unknown",
      },
      withGoogle: [{ app: "native:google", state: "on" }],
      listed: [
        {
          app: "native:google",
          name: "Google Workspace",
          state: "removed",
          source: "person",
        },
      ],
      byUser: "role.forbidden",
      recorded: [
        { app: "native:google", on: "true" },
        { app: "native:google", on: "false" },
      ],
    });
  });
});
