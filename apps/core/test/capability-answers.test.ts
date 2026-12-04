import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { agentApis } from "../src/agent-apis.ts";
import { callableBy } from "../src/agent-capabilities.ts";
import { addOwnSkill } from "../src/brain-next.ts";
import {
  chatOf,
  codeResults,
  codeStep,
  says,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import { liveNotes } from "./notes-app.ts";
import { named, plain, publish } from "./npm.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { publishOverRpc } from "./workflow-publishing.ts";

// Every answer a capability gives is what its `returns` declares: pi's
// code mode holds each tool's structured output to its schema, and core
// logs one that drifts (agent-capabilities.ts `answered`) rather than fail
// a call that may have written. So this test calls every capability the
// chat's code may call, and every one the model calls as a tool, on its
// success path through the real bridge and tools, and reads the same
// check's log: a capability added without a call here fails it too.

const idp = mockIdp();

/**
 * What can't be called on its success path here, and why: each with a
 * test of its own that answers it.
 */
const notCalled: Readonly<Record<string, string>> = {
  // Offers a start on a chat app's card: a Teams conversation alone has
  // one (channels-workflows.test.ts).
  workflowsOffer: "only in a chat app's conversation",
  // Reads a file a question carried, which only the chat's upload of an
  // attachment makes (chat-files.test.ts).
  chatReadFile: "only for a file a question carried",
};

/** A workflow that passes and answers with who it was started for. */
const flowSource = JSON.stringify({
  $schema: workflowSchemaUrl,
  args: { kind: "object", fields: { who: { kind: "string" } } },
  returns: { kind: "object", fields: { status: { kind: "string" } } },
  result: { status: "done" },
  steps: [],
});

/** The code that calls every capability the chat's code may call, each named with how it ended. */
const everyCodeCall = ({
  app,
  flow,
  shared,
  own,
  pkg,
  skill,
}: Record<"app" | "flow" | "shared" | "own" | "pkg" | "skill", string>) => {
  const q = JSON.stringify;
  return `export default async (self, env) => {
  const results = {};
  const ok = async (name, call) => {
    try {
      const answer = await call();
      results[name] = "ok";
      return answer;
    } catch (error) {
      results[name] = String(error?.message ?? error);
      return undefined;
    }
  };
  await ok("chatInfo", () => env.chatInfo());
  await ok("chatFiles", () => env.chatFiles());
  await ok("connectionsList", () => env.connectionsList());
  await ok("connectionsSearch", () => env.connectionsSearch({ queries: ["search mail"] }));
  await ok("connectionsDescribe", () => env.connectionsDescribe({ connection: ${q(shared)}, actions: ["mail.search"] }));
  await ok("connectionsAvailable", () => env.connectionsAvailable());
  await ok("requestConnection", () => env.requestConnection({ connectionId: ${q(own)}, actions: ["mail.send"], binding: "OWNMAIL", reason: "To send your mail." }));
  await ok("connectionsCall", () => env.connectionsCall({ connection: ${q(shared)}, action: "mail.search", input: { query: "lunch" } }));
  await ok("appsList", () => env.appsList());
  await ok("appsFiles", () => env.appsFiles({ app: ${q(app)} }));
  await ok("appsVersions", () => env.appsVersions({ app: ${q(app)} }));
  await ok("appsCall", () => env.appsCall({ app: ${q(app)}, request: { reference: { name: "notes.titles", kind: "query" }, args: {} } }));
  await ok("buildBlueprints", () => env.buildBlueprints());
  const draft = await ok("buildFiles", () => env.buildFiles({ app: ${q(app)} }));
  await ok("buildWrite", () => env.buildWrite({ app: ${q(app)}, changes: { "docs/notes.md": "# Notes\\n" }, revision: draft.revision }));
  await ok("buildCall", () => env.buildCall({ app: ${q(app)}, method: "notes.titles", args: {} }));
  await ok("buildCalls", () => env.buildCalls({ app: ${q(app)}, calls: [{ method: "notes.titles", args: {} }] }));
  await ok("buildCheck", () => env.buildCheck({ app: ${q(app)} }));
  await ok("buildRequestPermission", () => env.buildRequestPermission({ app: ${q(app)}, request: { object: { type: "connection", connectionId: ${q(shared)} }, actions: ["mail.search"], binding: "MAIL" } }));
  await ok("buildResolveDependencies", () => env.buildResolveDependencies({ app: ${q(app)}, purpose: "Format dates.", dependencies: [{ name: ${q(pkg)}, range: "^1.0.0" }] }));
  await ok("changeDefinition", () => env.changeDefinition({ app: ${q(app)}, changes: [{ op: "addTable", name: "tags", fields: { label: "v.string()" } }] }));
  await ok("workflowsAskable", () => env.workflowsAskable());
  await ok("workflowsIndependent", () => env.workflowsIndependent());
  await ok("workflowsIndependentRuns", () => env.workflowsIndependentRuns({ workflow: ${q(flow)} }));
  await ok("workflowsStart", () => env.workflowsStart({ workflow: ${q(flow)}, args: { who: "Ada" }, key: "first" }));
  await ok("workflowBuildCatalog", () => env.workflowBuildCatalog());
  const flowDraft = await ok("workflowBuildDraft", () => env.workflowBuildDraft({ workflow: ${q(flow)} }));
  const saved = await ok("editWorkflow", () => env.editWorkflow({ workflow: ${q(flow)}, revision: flowDraft.revision, source: ${q(flowSource)} }));
  const defined = await ok("workflowBuildDefine", () => env.workflowBuildDefine({ workflow: ${q(flow)}, revision: saved.revision, operation: { kind: "insert", list: "/steps", index: 0, id: "settle", step: { type: "wait", for: "1 second" } } }));
  const test = await ok("workflowBuildStartTest", () => env.workflowBuildStartTest({ workflow: ${q(flow)}, revision: defined.revision, args: { who: "Ada" }, fixtures: {} }));
  await ok("workflowBuildTestRun", () => env.workflowBuildTestRun({ workflow: ${q(flow)}, run: test.runId }));
  await ok("workflowBuildRequestPermission", () => env.workflowBuildRequestPermission({ workflow: ${q(flow)}, request: { object: { type: "connection", connectionId: ${q(shared)} }, actions: ["mail.search"], binding: "MAIL" } }));
  const selected = await ok("skillsSelect", () => env.skillsSelect({ task: ${q(`File ${skill} receipts`)} }));
  await ok("skillsRead", () => env.skillsRead({ skill: selected.skills[0] }));
  await ok("brainRecall", () => env.brainRecall({ question: "depot hours", budget: { tokens: 800 } }));
  await ok("brainWhoKnows", () => env.brainWhoKnows({ question: "depot hours", budget: { tokens: 800 } }));
  await ok("brainFindEntities", () => env.brainFindEntities({ name: "Ada" }));
  await ok("brainGetEntity", () => env.brainGetEntity({ entity: ${q(crypto.randomUUID())} }));
  await ok("brainGaps", () => env.brainGaps());
  return results;
};`;
};

/** Each tool the model calls of its own, called once, in an order each can answer. */
const everyDirectCall = (
  app: string,
  flow: string,
  own: string,
  untouched: string
) => [
  toolStep("readFile", { app, path: "server/notes.ts" }),
  toolStep("searchFiles", { app, text: "query" }),
  toolStep("writeFile", { app, files: { "docs/extra.md": "# Extra\n" } }),
  toolStep("editFile", {
    app,
    path: "docs/extra.md",
    oldText: "Extra",
    newText: "More",
  }),
  toolStep("addTable", {
    app,
    name: "labels",
    fields: { name: "v.string()" },
    access: { read: "appMembers", write: "appMembers" },
  }),
  toolStep("addField", {
    app,
    table: "labels",
    name: "color",
    type: "v.string().optional()",
  }),
  toolStep("changeField", {
    app,
    table: "labels",
    field: "color",
    type: "v.string().max(20).optional()",
  }),
  toolStep("renameField", {
    app,
    table: "labels",
    field: "color",
    name: "hue",
  }),
  toolStep("renameTable", { app, table: "labels", name: "palettes" }),
  toolStep("setAccess", {
    app,
    table: "palettes",
    access: { read: "appMembers", write: "appBuilders" },
  }),
  toolStep("addIndex", {
    app,
    table: "palettes",
    name: "by_name",
    fields: ["name"],
  }),
  toolStep("addPermission", { app, permission: "people" }),
  toolStep("bindWorkflow", { app, alias: "flow", workflow: flow }),
  toolStep("moveField", { app, table: "palettes", field: "hue", to: 0 }),
  toolStep("renameFunction", {
    app,
    function: "notes.titles",
    name: "notes.allTitles",
  }),
  toolStep("removeIndex", { app, table: "palettes", name: "by_name" }),
  toolStep("removeField", { app, table: "palettes", field: "hue" }),
  toolStep("removeTable", { app, table: "palettes" }),
  toolStep("removePermission", { app, alias: "people" }),
  toolStep("changeDefinition", {
    app,
    changes: [{ op: "addTable", name: "marks" }],
  }),
  toolStep("searchBrain", { question: "depot hours" }),
  toolStep("requestConnection", {
    connectionId: own,
    actions: ["mail.send"],
    binding: "SECONDMAIL",
    reason: "To send your mail.",
  }),
  toolStep("editWorkflow", {
    workflow: untouched,
    revision: 0,
    source: flowSource,
  }),
];

/** What the code step returned: each capability's name, with how its call ended. */
const returnedOf = (text: string | undefined): Record<string, string> => {
  const result: unknown = JSON.parse(text ?? "{}");
  const returned: unknown =
    typeof result === "object" && result !== null
      ? Reflect.get(result, "returned")
      : undefined;
  return typeof returned === "object" && returned !== null
    ? Object.fromEntries(
        Object.entries(returned).map(([name, how]) => [name, String(how)])
      )
    : {};
};

describe("what the agent's capabilities answer", () => {
  it("is what each declares, for every one the chat's code calls and every tool the model calls, on their success path", async () => {
    const logged = vi.spyOn(console, "error");
    const builder = await signedInApi(idp, "builder");
    const { app } = await liveNotes(builder);
    const shared = await mailConnection([], mailWithSearch, {
      audience: "everyone",
    });
    const own = await mailConnection([], ["mail.send"], {
      owner: builder.userId,
    });
    const second = await mailConnection([], ["mail.send"], {
      owner: builder.userId,
    });
    const { id: flow } = await builder.api.workflowResources.create(
      `answers-${unique()}`
    );
    await publishOverRpc(builder.api, flow, flowSource);
    // Made and never saved over: its draft is the starting one, revision 0.
    const { id: untouched } = await builder.api.workflowResources.create(
      `untouched-${unique()}`
    );
    const pkg = named("dates");
    await publish(plain(pkg));
    const skill = `skill${unique()}`;
    await addOwnSkill(env, builder.userId, {
      change: crypto.randomUUID(),
      text: `---\nname: ${skill}\ndescription: Filing ${skill} receipts.\n---\n\nFile ${skill} receipts by Friday.\n`,
    });
    const direct = everyDirectCall(app, flow, second.id, untouched);
    const chat = await chatOf(
      builder.userId,
      codeStep(
        everyCodeCall({
          app,
          flow,
          shared: shared.id,
          own: own.id,
          pkg,
          skill,
        })
      ),
      ...direct,
      says("Done.")
    );
    for (const [object, actions, binding] of [
      [{ type: "app", appId: app }, ["read"], "NOTES"],
      [{ type: "workflow", workflowId: flow }, ["read", "start"], "FLOW"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one grant after another
      await requestGranted(idp, builder, {
        subject: chat.agent,
        object,
        actions: [...actions],
        binding,
      });
    }

    await chat.ask("Use everything once.");

    const [fromCode] = await codeResults(chat.stub, chat.chat.id);
    const coded = returnedOf(fromCode?.text);
    const results = await toolResults(chat.stub, chat.chat.id);
    const tools = results.filter(({ tool }) =>
      direct.some(({ toolCalls }) => toolCalls?.[0]?.name === tool)
    );
    const drifted = logged.mock.calls.flatMap((args: unknown[]) => {
      const [fields] = args;
      return typeof fields === "object" &&
        fields !== null &&
        Reflect.get(fields, "event") === "agent.capability_answer_invalid"
        ? [String(Reflect.get(fields, "capability"))]
        : [];
    });
    const offered = new Set(
      agentApis.flatMap(({ capabilities }) =>
        capabilities
          .filter(
            (each) => callableBy(each, "code") || callableBy(each, "model")
          )
          .map(({ name }) => name)
      )
    );
    const called = new Set([
      ...Object.keys(coded),
      ...tools.map(({ tool }) => tool),
      ...Object.keys(notCalled),
    ]);
    expect({
      failedFromCode: Object.entries(coded).filter(([, how]) => how !== "ok"),
      failedTools: tools.filter(({ isError }) => isError),
      drifted,
      uncalled: [...offered].filter((name) => !called.has(name)),
    }).toStrictEqual({
      failedFromCode: [],
      failedTools: [],
      drifted: [],
      uncalled: [],
    });
  });
});
