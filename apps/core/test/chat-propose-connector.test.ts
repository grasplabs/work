import type { ChatMessage } from "@grasp-os/shared/chat";
import { roleErrors } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  linearCopyOrigin,
  linearMcpUrl,
} from "../../connect/test/linear-mcp-fake.ts";
import { proposeAddMcp } from "../src/chat/assistant/propose-connector.ts";
import { chatObjectOf, chatOf, says } from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import { followedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import type { Answer } from "./model-provider.ts";
import { signedInApi, signedInWithRole } from "./sign-in.ts";
import { conversationTurn } from "./teams-webhook.ts";

// Proposing a custom MCP server or an app connection from Grasp's web chat
// (chat/assistant/propose-connector.ts). Threat model tested first:
// - Non-admin is never offered `proposeAddMcp`, and direct execution throws
//   `role.forbidden`.
// - `proposeAddMcp` never registers or inserts a connector in connect — it
//   only returns verified card details (`add_mcp`) showing the exact URL
//   and sign-in method until the admin explicitly confirms via `/rpc`.
// - Invalid URLs (plain HTTP outside companyNetwork, query/fragment, etc.)
//   and names with invisible characters are refused back to the model.
// - Already-added servers (both built-ins like Linear and URL-added MCPs)
//   resolve to `existing_mcp` with the real connector ID and name.
// - `proposeConnectApp` resolves offered catalog apps by name, ID, or
//   product name ("Gmail" -> Google Workspace) and refuses unknown apps.
// - An app an admin hid is unknown to everyone else: the refusal never
//   names it, not even as a closest match. Admins get it, as not offered.
// - Chat-app conversations (Teams) are offered neither tool.

const idp = mockIdp();
const slow = { timeout: 90_000 };

const toolStep = (name: string, args: Record<string, unknown>): Answer => ({
  text: "",
  toolCalls: [
    {
      id: `call_${crypto.randomUUID()}`,
      name,
      arguments: args,
    },
  ],
  inputTokens: 200,
  outputTokens: 40,
});

const messagesOf = async (
  stub: WorkspaceStub,
  chatId: string,
  personId: string
): Promise<ChatMessage[]> => {
  const { frames: updates } = await followedChat(
    chatObjectOf(stub, chatId),
    personId
  );
  await expect.poll(() => updates.length).toBeGreaterThan(0);
  return updates.flatMap(({ messages }) => messages);
};

const toolNamesIn = (body: unknown): string[] => {
  if (
    typeof body !== "object" ||
    body === null ||
    !("tools" in body) ||
    !Array.isArray(body.tools)
  ) {
    return [];
  }
  return body.tools.flatMap((tool: unknown) =>
    typeof tool === "object" &&
    tool !== null &&
    "name" in tool &&
    typeof tool.name === "string"
      ? [tool.name]
      : []
  );
};

const systemTextOf = (body: unknown): string => {
  if (typeof body !== "object" || body === null || !("system" in body)) {
    return "";
  }
  return JSON.stringify(body.system);
};

/** What the tool answers `personId` for `app`: its refusal or its card. */
const proposedTo = async (personId: string, app: string) => {
  const step = toolStep("proposeConnectApp", { service: "other", app });
  const { stub, chat, ask } = await chatOf(personId, step, says("Done."));
  await ask(`Connect ${app}`);
  const messages = await messagesOf(stub, chat.id, personId);
  // Its own results only: a turn starts with a look in the Brain.
  return messages.flatMap((message) =>
    message.role === "result" &&
    step.toolCalls?.some(({ id }) => id === message.callId) === true
      ? [message.failed ? message.text : message.connectorProposal]
      : []
  );
};

/** A non-admin's whole refusal: it names nothing but what was asked for. */
const refusal = (app: string) =>
  `No app matching "${app}" was found in the catalog. The person can request it on the Connectors page.`;

describe("proposing custom MCPs and app connections from chat", slow, () => {
  it("offers proposeAddMcp and role awareness to admins, never to non-admins or Teams", async () => {
    const admin = await signedInWithRole(idp, "admin");
    const member = await signedInWithRole(idp, "user");

    const adminChat = await chatOf(admin.userId, says("Happy to help."));
    await adminChat.ask("Hello");
    const adminTools = toolNamesIn(adminChat.provider.requests[0]?.body);
    const adminSystem = systemTextOf(adminChat.provider.requests[0]?.body);

    const memberChat = await chatOf(member.userId, says("Happy to help."));
    await memberChat.ask("Hello");
    const memberTools = toolNamesIn(memberChat.provider.requests[0]?.body);
    const memberSystem = systemTextOf(memberChat.provider.requests[0]?.body);

    expect({
      adminHasAddMcp: adminTools.includes("proposeAddMcp"),
      adminHasConnectApp: adminTools.includes("proposeConnectApp"),
      adminToldRole: adminSystem.includes(
        "They are an admin of this organization"
      ),
      memberHasAddMcp: memberTools.includes("proposeAddMcp"),
      memberHasConnectApp: memberTools.includes("proposeConnectApp"),
      memberToldAdmin: memberSystem.includes(
        "They are an admin of this organization"
      ),
    }).toStrictEqual({
      adminHasAddMcp: true,
      adminHasConnectApp: true,
      adminToldRole: true,
      memberHasAddMcp: false,
      memberHasConnectApp: true,
      memberToldAdmin: false,
    });

    // Direct execution for a non-admin is still refused at core's boundary.
    await expect(
      proposeAddMcp(env, member.userId, {
        name: "Granola",
        url: "https://mcp.granola.example/mcp",
        auth: { kind: "oauth" },
      })
    ).rejects.toThrow(roleErrors.create("role.forbidden").message);

    // Chat app conversations never get web-card proposal tools.
    const teamsAdmin = await signedInWithRole(idp, "admin");
    const teamsChat = await chatOf(teamsAdmin.userId, says("Fine."));
    await conversationTurn(teamsAdmin.userId, "Add Granola MCP", {
      kind: "direct",
    });
    const teamsTools = toolNamesIn(teamsChat.provider.requests.at(-1)?.body);
    expect({
      teamsHasAddMcp: teamsTools.includes("proposeAddMcp"),
      teamsHasConnectApp: teamsTools.includes("proposeConnectApp"),
    }).toStrictEqual({
      teamsHasAddMcp: false,
      teamsHasConnectApp: false,
    });
  });

  it("returns an add_mcp confirmation proposal without registering anything in connect, and refuses invalid URLs", async () => {
    const admin = await signedInApi(idp, "admin");
    const newUrl = "https://mcp.granola-new.example/mcp";
    const { stub, chat, ask } = await chatOf(
      admin.userId,
      toolStep("proposeAddMcp", {
        name: "Granola",
        url: "http://mcp.granola-new.example/mcp",
        auth: { kind: "oauth" },
      }),
      toolStep("proposeAddMcp", {
        name: "Granola",
        url: newUrl,
        auth: { kind: "oauth" },
      }),
      says("Review the card below and click Add MCP when ready.")
    );

    await ask(`Add Granola MCP ${newUrl}`);
    const messages = await messagesOf(stub, chat.id, admin.userId);
    const results = messages.filter((message) => message.role === "result");
    const proposalResult = results.find(
      (message) => message.connectorProposal !== undefined
    );
    const refusedResult = results.find((message) => message.failed);

    // Nothing was silently registered in connect!
    const registered = await env.CONNECT.connectorAt(newUrl);

    expect({
      refusedHttp: refusedResult?.failed,
      proposal: proposalResult?.connectorProposal,
      registered,
    }).toStrictEqual({
      refusedHttp: true,
      proposal: {
        kind: "add_mcp",
        name: "Granola",
        url: newUrl,
        auth: { kind: "oauth" },
      },
      registered: null,
    });
  });

  it("proposes a client ID the vendor issued as it is, for the card to ask the server where it goes before it is added", async () => {
    const admin = await signedInApi(idp, "admin");
    const newUrl = "https://mcp.fabrikam-new.example/mcp";
    const { stub, chat, ask } = await chatOf(
      admin.userId,
      toolStep("proposeAddMcp", {
        name: "Fabrikam",
        url: newUrl,
        auth: { kind: "oauth", clientId: " grasp-client " },
      }),
      says("Review the card below.")
    );

    await ask(`Add Fabrikam MCP ${newUrl} with client ID grasp-client`);
    const messages = await messagesOf(stub, chat.id, admin.userId);
    const proposals = messages.flatMap((message) =>
      message.role === "result" && message.connectorProposal !== undefined
        ? [message.connectorProposal]
        : []
    );

    expect({
      proposals,
      registered: await env.CONNECT.connectorAt(newUrl),
    }).toStrictEqual({
      // No host: the card has none to show until it asked the server.
      proposals: [
        {
          kind: "add_mcp",
          name: "Fabrikam",
          url: newUrl,
          auth: { kind: "oauth", clientId: "grasp-client" },
        },
      ],
      registered: null,
    });
  });

  it("shows a look-alike host as the name it is, and refuses a client ID no vendor issues", async () => {
    const admin = await signedInWithRole(idp, "admin");
    const propose = async (url: string, clientId: string) =>
      await proposeAddMcp(env, admin.userId, {
        name: "Fabrikam",
        url,
        auth: { kind: "oauth", clientId },
      });

    // The second letter is Cyrillic.
    const { text, details } = await propose(
      "https://f\u0430brikam.example/mcp",
      "grasp-client"
    );
    const shown = "https://xn--fbrikam-2fg.example/mcp";
    expect({ details, told: text.includes(shown) }).toStrictEqual({
      details: {
        kind: "add_mcp",
        name: "Fabrikam",
        url: shown,
        auth: { kind: "oauth", clientId: "grasp-client" },
      },
      told: true,
    });
    await expect(
      propose("https://mcp.fabrikam-new.example/mcp", "x".repeat(513))
    ).rejects.toThrow("Check the client ID.");
  });

  it("detects both built-in and already-added URL MCP servers as existing_mcp", async () => {
    const admin = await signedInApi(idp, "admin");
    // 1. Built-in MCP server URL (Linear)
    const builtInChat = await chatOf(
      admin.userId,
      toolStep("proposeAddMcp", {
        name: "Linear",
        url: linearMcpUrl,
        auth: { kind: "oauth" },
      }),
      says("Linear is already in your catalog.")
    );
    await builtInChat.ask(`Add Linear MCP ${linearMcpUrl}`);
    const builtInMessages = await messagesOf(
      builtInChat.stub,
      builtInChat.chat.id,
      admin.userId
    );
    const builtInProposal = builtInMessages.find(
      (message) =>
        message.role === "result" && message.connectorProposal !== undefined
    );

    // 2. Custom URL MCP server previously added by an admin
    const copyUrl = `${linearCopyOrigin}/mcp`;
    const added = await admin.api.connections.addConnector({
      name: "Linear Copy",
      url: copyUrl,
      auth: { kind: "oauth" },
    });
    const customChat = await chatOf(
      admin.userId,
      toolStep("proposeAddMcp", {
        name: "Linear Copy",
        url: `${copyUrl}/`,
        auth: { kind: "oauth" },
      }),
      says("Linear Copy is already added.")
    );
    await customChat.ask(`Add Linear Copy ${copyUrl}/`);
    const customMessages = await messagesOf(
      customChat.stub,
      customChat.chat.id,
      admin.userId
    );
    const customProposal = customMessages.find(
      (message) =>
        message.role === "result" && message.connectorProposal !== undefined
    );

    expect({
      builtIn:
        builtInProposal?.role === "result"
          ? builtInProposal.connectorProposal
          : undefined,
      custom:
        customProposal?.role === "result"
          ? customProposal.connectorProposal
          : undefined,
    }).toStrictEqual({
      builtIn: {
        kind: "existing_mcp",
        id: "linear",
        name: "Linear",
        url: linearMcpUrl,
        offered: true,
        connected: false,
      },
      custom: {
        kind: "existing_mcp",
        id: added.id,
        name: "Linear Copy",
        url: `${copyUrl}/`,
        offered: true,
        connected: false,
      },
    });
  });

  it("resolves catalog apps by name and product name with proposeConnectApp", async () => {
    const member = await signedInWithRole(idp, "user");
    const { stub, chat, ask } = await chatOf(
      member.userId,
      toolStep("proposeConnectApp", { service: "other", app: "Linear" }),
      toolStep("proposeConnectApp", { service: "email", app: "Gmail" }),
      says("You can connect both from the cards below.")
    );

    await ask("Connect Linear and Gmail");
    const messages = await messagesOf(stub, chat.id, member.userId);
    const proposals = messages.flatMap((message) =>
      message.role === "result" && message.connectorProposal !== undefined
        ? [message.connectorProposal]
        : []
    );

    expect(proposals).toStrictEqual([
      {
        kind: "connect_app",
        source: "connector",
        id: "linear",
        name: "Linear",
        offered: true,
        connected: false,
        canConnect: true,
        signsIn: true,
      },
      {
        kind: "connect_app",
        source: "native",
        id: "google",
        name: "Google Workspace",
        offered: true,
        connected: false,
        canConnect: true,
        signsIn: true,
      },
    ]);
  });

  it("keeps a hidden app's name from a non-admin, and offers an admin its page", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInWithRole(idp, "user");
    await admin.api.connections.setOffered("connector", "notion", false);
    const answers = {
      member: await proposedTo(member.userId, "Notion"),
      // Part of the name finds it too, where it may be seen.
      memberByPart: await proposedTo(member.userId, "otio"),
      admin: await proposedTo(admin.userId, "Notion"),
      adminByPart: await proposedTo(admin.userId, "otio"),
    };
    await admin.api.connections.setOffered("connector", "notion", true);

    const proposal = {
      kind: "connect_app",
      source: "connector",
      id: "notion",
      name: "Notion",
      offered: false,
      connected: false,
      canConnect: false,
    };
    expect(answers).toStrictEqual({
      member: [refusal("Notion")],
      memberByPart: [refusal("otio")],
      admin: [proposal],
      adminByPart: [proposal],
    });
  });
});
