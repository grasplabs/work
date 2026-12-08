import { brainOf } from "@grasp-os/brain-next/contract";
import { v } from "@grasp-os/runtime/app";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { agentApis } from "../src/agent-apis.ts";
import { definitionAnswer } from "../src/agent-builds.ts";
import { callableBy } from "../src/agent-capabilities.ts";
import { memberOf } from "../src/auth/identity.ts";
import { addOwnSkill } from "../src/brain-next.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { inJurisdiction, workspace } from "../src/durable-objects.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { setWorkflowAskable } from "../src/workflow-resources.ts";
import {
  askIn,
  chatOf,
  codeResults,
  codeStep,
  model,
  readResult,
  says,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { release, requestGranted } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import { fakeProvider } from "./model-provider.ts";
import { liveNotes } from "./notes-app.ts";
import { named, plain, publish } from "./npm.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { conversationTurn } from "./teams-door.ts";
import { publishDefinition, publishAs } from "./workflow-publishing.ts";

// Every answer a capability gives is what its `returns` declares: pi's
// code mode holds each tool's structured output to its schema, and core
// logs one that drifts (agent-capabilities.ts `answered`) rather than fail
// a call that may have written. So this test calls every capability the
// chat's code may call, and every one the model calls as a tool, on its
// success path through the real bridge and tools, and reads the same
// check's log: a capability added without a call here fails it too. Each
// call that answers a list answers it non-empty, from data seeded for it,
// so the check reads its items' shape too.

const idp = mockIdp();

/** Signing people in, uploading and test-running a workflow can be slow on CI. */
const setUpTime = { timeout: 120_000 };

/**
 * What answers only in a chat app's conversation (Microsoft Teams), whose
 * code the second test runs: anywhere else there is nothing to offer.
 */
const inChatAppOnly = ["workflowsAskable", "workflowsOffer"];

/** A word no other test's uploads or memories hold: letters only. */
const word = () =>
  `zq${crypto
    .randomUUID()
    .replaceAll(/[^a-f]/gu, "")
    .slice(0, 12)}`;

/** The drift `answered` logged, of `console.error`'s calls, by capability: none, when each answer is what it declares. */
const driftIn = (logged: readonly unknown[][]): string[] =>
  logged.flatMap((args) => {
    const [fields] = args;
    return typeof fields === "object" &&
      fields !== null &&
      Reflect.get(fields, "event") === "agent.capability_answer_invalid"
      ? [String(Reflect.get(fields, "capability"))]
      : [];
  });

/** The tools whose answer is a definition change's: `ok: false` is a refusal. */
const definitionTools = new Set(
  agentApis.flatMap(({ capabilities }) =>
    capabilities
      .filter(({ returns }) => returns === definitionAnswer)
      .map(({ name }) => name)
  )
);

/** What a tool returned, as the model read it: null for a text that isn't a result. */
const toolReturned = (text: string): unknown => {
  try {
    return readResult(text).returned;
  } catch {
    return null;
  }
};

/** A definition change made: refused, it answers `ok: false`. */
const changeMade = z.looseObject({ ok: z.literal(true) });

/** What `searchBrain` answers when it found something: a passage at least. */
const evidenceFound = z.looseObject({
  evidence: z.array(z.unknown()).min(1),
});

/** A workflow that passes and answers with who it was started for. */
const flowSource = JSON.stringify({
  $schema: workflowSchemaUrl,
  args: { kind: "object", fields: { who: { kind: "string" } } },
  returns: { kind: "object", fields: { status: { kind: "string" } } },
  result: { status: "done" },
  steps: [],
});

/** A vendor's spec of one deal's route, as JSON text, for a connector made from it. */
const dealsSpec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Deals", version: "1" },
  servers: [{ url: "https://api.example.test/v1" }],
  paths: {
    "/deals/{id}": {
      get: {
        operationId: "getDeal",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "integer" },
          },
        ],
        responses: { "200": { description: "The deal." } },
      },
    },
  },
});

/**
 * The module that exports a connector made from {@link dealsSpec}, as an
 * agent may first write it: without its sign-in, which its check names,
 * so the problems it answers are read too.
 */
const dealsConnector = `import { defineConnector } from "@grasp-os/sdk/connector";

import { base, hosts, openapi, tools } from "./tools.gen.ts";

export default defineConnector({ name: "deals", title: "Deals", hosts, base, openapi, tools });
`;

/** The code that calls every capability the chat's code may call, each named with how it ended. */
const everyCodeCall = ({
  app,
  flow,
  shared,
  own,
  pkg,
  skill,
  topic,
  customer,
}: Record<
  "app" | "flow" | "shared" | "own" | "pkg" | "skill" | "topic" | "customer",
  string
>) => {
  const q = JSON.stringify;
  return `export default async (self, env) => {
  const results = {};
  // Each call's answer, held to \`filled\` when it has one: a list
  // answered empty, or a change refused, isn't its success path.
  const ok = async (name, call, filled = () => true) => {
    try {
      const answer = await call();
      results[name] = filled(answer) ? "ok" : "unfilled: " + JSON.stringify(answer).slice(0, 300);
      return answer;
    } catch (error) {
      results[name] = String(error?.message ?? error);
      return undefined;
    }
  };
  const some = (list) => Array.isArray(list) && list.length > 0;
  await ok("chatInfo", () => env.chatInfo());
  const files = await ok("chatFiles", () => env.chatFiles(), some);
  await ok("chatReadFile", () => env.chatReadFile({ id: files[0].id }), ({ text }) => text.includes("Lunch is at noon"));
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
  await ok("buildBlueprints", () => env.buildBlueprints(), (listed) => listed.some(({ permissions }) => some(permissions)));
  const draft = await ok("buildFiles", () => env.buildFiles({ app: ${q(app)} }));
  await ok("buildWrite", () => env.buildWrite({ app: ${q(app)}, changes: { "docs/notes.md": "# Notes\\n" }, revision: draft.revision }));
  await ok("buildCall", () => env.buildCall({ app: ${q(app)}, method: "notes.titles", args: {} }));
  await ok("buildCalls", () => env.buildCalls({ app: ${q(app)}, calls: [{ method: "notes.titles", args: {} }] }));
  await ok("buildCheck", () => env.buildCheck({ app: ${q(app)} }));
  await ok("buildRequestPermission", () => env.buildRequestPermission({ app: ${q(app)}, request: { object: { type: "connection", connectionId: ${q(shared)} }, actions: ["mail.search"], binding: "MAIL" } }));
  await ok("buildResolveDependencies", () => env.buildResolveDependencies({ app: ${q(app)}, purpose: "Format dates.", dependencies: [{ name: ${q(pkg)}, range: "^1.0.0" }] }));
  await ok("changeDefinition", () => env.changeDefinition({ app: ${q(app)}, changes: [{ op: "addTable", name: "tags", fields: { label: "v.string()" } }] }), ({ ok }) => ok === true);
  await ok("workflowsIndependent", () => env.workflowsIndependent(), some);
  await ok("workflowsIndependentRuns", () => env.workflowsIndependentRuns({ workflow: ${q(flow)} }), some);
  await ok("workflowsStart", () => env.workflowsStart({ workflow: ${q(flow)}, args: { who: "Ada" }, key: "first" }));
  await ok("workflowBuildCatalog", () => env.workflowBuildCatalog(), (contracts) => ["model", "connector", "decision"].every((kind) => contracts.some((each) => each.kind === kind)));
  const flowDraft = await ok("workflowBuildDraft", () => env.workflowBuildDraft({ workflow: ${q(flow)} }));
  const saved = await ok("editWorkflow", () => env.editWorkflow({ workflow: ${q(flow)}, revision: flowDraft.revision, source: ${q(flowSource)} }));
  const defined = await ok("workflowBuildDefine", () => env.workflowBuildDefine({ workflow: ${q(flow)}, revision: saved.revision, operation: { kind: "insert", list: "/steps", index: 0, id: "settle", step: { type: "wait", for: "1 second" } } }));
  const test = await ok("workflowBuildStartTest", () => env.workflowBuildStartTest({ workflow: ${q(flow)}, revision: defined.revision, args: { who: "Ada" }, fixtures: {} }));
  await ok("workflowBuildTestRun", async () => {
    let run = await env.workflowBuildTestRun({ workflow: ${q(flow)}, run: test.runId });
    for (let tries = 0; tries < 150 && (run.status === "starting" || run.status === "running"); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      run = await env.workflowBuildTestRun({ workflow: ${q(flow)}, run: test.runId });
    }
    return run;
  }, ({ status }) => status === "completed");
  const connector = await ok("connectorBuildFromSpec", () => env.connectorBuildFromSpec({ title: "Deals", spec: ${q(dealsSpec)}, url: "https://api.example.test/openapi.json", reach: "company" }), ({ ok }) => ok === true);
  await ok("connectorBuildCreate", () => env.connectorBuildCreate({ title: "Stock" }));
  await ok("connectorBuildList", () => env.connectorBuildList(), some);
  const connectorDraft = await ok("connectorBuildFiles", () => env.connectorBuildFiles({ connector: connector.connector.id }), ({ files }) => "tools.gen.ts" in files);
  await ok("connectorBuildWrite", () => env.connectorBuildWrite({ connector: connector.connector.id, revision: connectorDraft.revision, changes: { "connector.ts": ${q(dealsConnector)} } }));
  await ok("connectorBuildCheck", () => env.connectorBuildCheck({ connector: connector.connector.id }), ({ problems }) => some(problems));
  await ok("workflowBuildRequestPermission", () => env.workflowBuildRequestPermission({ workflow: ${q(flow)}, request: { object: { type: "connection", connectionId: ${q(shared)} }, actions: ["mail.search"], binding: "MAIL" } }));
  const selected = await ok("skillsSelect", () => env.skillsSelect({ task: ${q(`File ${skill} receipts`)} }));
  await ok("skillsRead", () => env.skillsRead({ skill: selected.skills[0] }));
  await ok("brainRecall", () => env.brainRecall({ question: ${q(topic)}, budget: { tokens: 4000 } }), ({ items }) => some(items));
  await ok("brainWhoKnows", () => env.brainWhoKnows({ question: ${q(topic)}, budget: { tokens: 4000 } }), ({ people }) => some(people));
  const found = await ok("brainFindEntities", () => env.brainFindEntities({ name: ${q(customer)} }), ({ entities }) => some(entities));
  await ok("brainGetEntity", () => env.brainGetEntity({ entity: found.entities[0].id }), (card) => card !== null && (some(card.notes) || card.attributes.some(({ memories }) => some(memories))));
  await ok("brainGaps", () => env.brainGaps(), some);
  return results;
};`;
};

/** Each tool the model calls of its own, called once, in an order each can answer. */
const everyDirectCall = (
  app: string,
  flow: string,
  own: string,
  untouched: string,
  topic: string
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
  toolStep("addPermission", {
    app,
    permission:
      'permission.workflow("flow", { args: v.object({ who: v.string() }), returns: v.object({ status: v.string() }) })',
  }),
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
  toolStep("searchBrain", { question: topic }),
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

describe("what the agent's capabilities answer", setUpTime, () => {
  it("is what each declares, for every one the chat's code calls and every tool the model calls, on their success path", async () => {
    const logged = vi.spyOn(console, "error");
    const admin = await signedInApi(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const colleague = await signedInApi(idp, "user");
    const { app } = await liveNotes(builder);
    const { id: ledger } = await builder.api.apps.create({ name: "Ledger" });
    const ledgerVersion = await release(builder, ledger, {
      "notes.md": "ledger",
    });
    // Granted before it is marked: a permission its blueprint declares.
    await requestGranted(idp, builder, {
      subject: { type: "app", appId: ledger },
      object: { type: "platform" },
      actions: ["statistics"],
      binding: "STATS",
    });
    await builder.api.apps.blueprints.mark(ledger, ledgerVersion);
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
    await publishAs(builder, flow, flowSource);
    await builder.api.workflowResources.start(flow, {
      expected: 1,
      args: { who: "Ada" },
      key: unique(),
    });
    // Made and never saved over: its draft is the starting one, revision 0.
    const { id: untouched } = await builder.api.workflowResources.create(
      `untouched-${unique()}`
    );
    const by = await admin.api.whoami();
    await publishCatalogContract(env, by, {
      key: `summary-${unique()}`,
      kind: "model",
    });
    await publishCatalogContract(env, by, {
      key: `mail-${unique()}`,
      kind: "connector",
      operations: {
        "mail.send": {
          input: JSON.stringify(
            v.object({ to: v.string(), subject: v.string() }).descriptor
          ),
          output: JSON.stringify(
            v.object({ messageId: v.string() }).descriptor
          ),
        },
      },
    });
    await publishCatalogContract(env, by, {
      key: `approval-${unique()}`,
      kind: "decision",
      input: JSON.stringify(v.object({ who: v.string() }).descriptor),
      response: JSON.stringify(v.null().descriptor),
    });
    const pkg = named("dates");
    await publish(plain(pkg));
    const skill = `skill${unique()}`;
    await addOwnSkill(env, builder.userId, {
      change: crypto.randomUUID(),
      text: `---\nname: ${skill}\ndescription: Filing ${skill} receipts.\n---\n\nFile ${skill} receipts by Friday.\n`,
    });
    // What the brain answers from: a colleague's upload the whole company
    // reads, a customer it remembers, and a question still open.
    const topic = word();
    await colleague.api.brainSources.upload(
      {
        name: `Notes ${word()}.vtt`,
        bytes: new TextEncoder().encode(
          `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nThe ${topic} depot opens at seven.\n`
        ),
      },
      { kind: "everyone" },
      crypto.randomUUID()
    );
    const customer = `Customer ${word()}`;
    await brainOf(inJurisdiction(env, env.BRAIN_STORE)).addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: "company" },
      entities: [{ key: "c", kind: "customer", names: [customer] }],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: `${customer} pays within thirty days.`,
          speaker: { kind: "system" },
          basis: { kind: "writer", writer: "crm" },
        },
      ],
    });
    const source = `src-${unique()}`;
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "interview",
        title: "Finance interview",
        date: "2026-10-20",
      },
      {
        type: "gap",
        id: `gap-${unique()}`,
        question: "How many invoices come in a month?",
        owner: "Head of finance",
        sourceId: source,
        about: [],
      },
    ]);
    const direct = everyDirectCall(app, flow, second.id, untouched, topic);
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
          topic,
          customer,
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
    const notes = await builder.api.chats.attachFile(chat.chat.id, {
      name: "notes.md",
      bytes: new TextEncoder().encode("# Notes\n\nLunch is at noon.\n"),
    });

    await askIn(chat.stub, chat.chat.id, {
      text: "Use everything once.",
      model,
      files: [notes.id],
    });

    const [fromCode] = await codeResults(chat.stub, chat.chat.id);
    const coded = returnedOf(fromCode?.text);
    const results = await toolResults(chat.stub, chat.chat.id);
    const tools = results.filter(({ tool }) =>
      direct.some(({ toolCalls }) => toolCalls?.[0]?.name === tool)
    );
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
      ...inChatAppOnly,
    ]);
    expect({
      failedFromCode: Object.entries(coded).filter(([, how]) => how !== "ok"),
      failedTools: tools.filter(({ isError }) => isError),
      refusedChanges: tools.filter(
        ({ tool, text }) =>
          definitionTools.has(tool) &&
          !changeMade.safeParse(toolReturned(text)).success
      ),
      searchedEvidence: evidenceFound.safeParse(
        toolReturned(
          tools.find(({ tool }) => tool === "searchBrain")?.text ?? ""
        )
      ).success,
      drifted: driftIn(logged.mock.calls),
      uncalled: [...offered].filter((name) => !called.has(name)),
    }).toStrictEqual({
      failedFromCode: [],
      failedTools: [],
      refusedChanges: [],
      searchedEvidence: true,
      drifted: [],
      uncalled: [],
    });
  });

  it("is what each declares in a chat app's conversation, for what answers only there", async () => {
    const logged = vi.spyOn(console, "error");
    const builder = await signedInApi(idp, "builder");
    const by = await memberOf(env, builder.userId);
    if (by === undefined) {
      throw new Error("Expected the builder to be a member");
    }
    const { id: flow } = await builder.api.workflowResources.create(
      `askable-${unique()}`
    );
    await publishDefinition(env, by, flow, flowSource);
    await setWorkflowAskable(env, by, flow, true);
    await fakeProvider(
      codeStep(`export default async (self, env) => {
  const askable = await env.workflowsAskable();
  const offered = await env.workflowsOffer({ workflow: askable[0].id, args: { who: "Ada" } });
  return { askable: askable.map(({ id }) => id), offered: offered.workflow };
};`),
      says("There's a card for it.")
    );

    const { chatId } = await conversationTurn(
      builder.userId,
      "Start the workflow for Ada"
    );

    const [result] = await codeResults(
      workspace(env, personalWorkspaceId(builder.userId)),
      chatId
    );
    expect({
      returned: readResult(result?.text).returned,
      drifted: driftIn(logged.mock.calls),
    }).toStrictEqual({
      returned: { askable: [flow], offered: flow },
      drifted: [],
    });
  });
});
