import { brainOf } from "@grasp-os/brain/contract";
import { v } from "@grasp-os/runtime/app";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { agentApis } from "../src/agent-apis.ts";
import { definitionAnswer } from "../src/agent-builds.ts";
import { callableBy } from "../src/agent-capabilities.ts";
import { memberOf } from "../src/auth/identity.ts";
import { addOwnSkill } from "../src/brain/index.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { inJurisdiction, workspace } from "../src/durable-objects.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { setWorkflowAskable } from "../src/workflow-resources.ts";
import { newTeam } from "./admin-teams.ts";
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
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { fakeProvider } from "./model-provider.ts";
import { liveNotes } from "./notes-app.ts";
import { named, plain, publish } from "./npm.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";
import { conversationTurn } from "./teams-door.ts";
import {
  idleStep,
  publishAs,
  publishDefinition,
} from "./workflow-publishing.ts";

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
 * code the chat app conversation test runs: anywhere else there is nothing
 * to offer.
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
  steps: [idleStep],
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

export default defineConnector({ id: "deals", name: "Deals", hosts, base, openapi, tools });
`;

/**
 * Wraps `body` in a code step script whose `ok(name, call, filled)` records
 * each capability's result as `"ok"`, `"unfilled: …"` or its thrown message:
 * a list answered empty, or a change refused, isn't its success path.
 */
const codeRunner = (body: string): string => `const results = {};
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
  ${body}
  return results;`;

/**
 * Each capability covered by the cases below, split by caller so every
 * `codemode` execution stays well under `codeModeWallMs` (30 s) and every
 * `askIn` turn runs only a handful of App draft builds on loaded CI runners.
 * The coverage test below checks these lists against `agentApis`, and each
 * case checks that every capability it lists was actually called and passed.
 */
const coverage = {
  chatConnectionsSkillsBrain: {
    code: [
      "chatInfo",
      "chatFiles",
      "chatReadFile",
      "connectionsList",
      "connectionsSearch",
      "connectionsDescribe",
      "connectionsAvailable",
      "requestConnection",
      "connectionsCall",
      "skillsSelect",
      "skillsRead",
      "brainRecall",
      "brainWhoKnows",
      "brainFindEntities",
      "brainGetEntity",
      "brainGaps",
    ],
    tools: [
      "searchBrain",
      "connectionsList",
      "connectionsSearch",
      "connectionsDescribe",
      "skillsSelect",
      "skillsRead",
      "requestConnection",
    ],
  },
  appsAndBuilds: {
    code: [
      "appsList",
      "appsFiles",
      "appsVersions",
      "appsCall",
      "buildBlueprints",
      "buildFiles",
      "buildWrite",
      "buildCall",
      "buildCalls",
      "buildCheck",
      "buildRequestPermission",
      "buildResolveDependencies",
      "buildDefine",
    ],
    tools: ["readFile", "searchFiles", "writeFile", "editFile"],
  },
  appSchemaDefinitions: {
    code: [],
    tools: [
      "addTable",
      "addField",
      "changeField",
      "renameField",
      "renameTable",
      "setAccess",
      "addIndex",
      "addSearchIndex",
      "moveField",
      "removeIndex",
      "removeSearchIndex",
      "removeField",
      "removeTable",
    ],
  },
  appBindingDefinitions: {
    code: [],
    tools: [
      "addBinding",
      "bindWorkflow",
      "renameFunction",
      "removeBinding",
      "changeDefinition",
    ],
  },
  workflowsAndBuilds: {
    code: [
      "workflowsIndependent",
      "workflowsIndependentRuns",
      "workflowsStart",
      "workflowBuildCatalog",
      "workflowBuildPrepareAction",
      "workflowBuildAppFunctions",
      "workflowBuildActionInput",
      "workflowBuildStarts",
      "workflowBuildPrepareStart",
      "workflowBuildDraft",
      "editWorkflow",
      "workflowBuildEditStep",
      "workflowBuildStartTest",
      "workflowBuildTestRun",
      "workflowBuildRequestPermission",
    ],
    tools: ["editWorkflow"],
  },
  connectorBuilds: {
    code: [
      "connectorBuildFromSpec",
      "connectorBuildCreate",
      "connectorBuildList",
      "connectorBuildFiles",
      "connectorBuildWrite",
      "connectorBuildCheck",
    ],
    tools: [],
  },
  agentSetup: {
    code: [],
    tools: ["listAgentSetupOptions", "createAgent", "updateAgentSetup"],
  },
} as const;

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

/** The clean answer summary every case expects. */
const cleanAnswers = {
  failedFromCode: [],
  missingFromCode: [],
  failedTools: [],
  refusedChanges: [],
  missingTools: [],
  drifted: [],
};

/** Summarizes how every expected code and model call in `chat` ended, with any schema drift. */
const caseAnswers = async ({
  chat,
  expected,
  logged,
}: {
  chat: {
    stub: Parameters<typeof codeResults>[0];
    chat: { id: string };
  };
  expected: { code: readonly string[]; tools: readonly string[] };
  logged: { mock: { calls: readonly unknown[][] } };
}) => {
  const coded: Record<string, string> = {};
  for (const fromCode of await codeResults(chat.stub, chat.chat.id)) {
    Object.assign(coded, returnedOf(fromCode.text));
  }
  const results = await toolResults(chat.stub, chat.chat.id);
  const tools = results.filter(({ tool }) => tool !== "codemode");
  return {
    summary: {
      failedFromCode: Object.entries(coded).filter(([, how]) => how !== "ok"),
      missingFromCode: expected.code.filter((name) => !(name in coded)),
      failedTools: tools.filter(({ isError }) => isError),
      refusedChanges: tools.filter(
        ({ tool, text }) =>
          definitionTools.has(tool) &&
          !changeMade.safeParse(toolReturned(text)).success
      ),
      missingTools: expected.tools.filter(
        (name) => !tools.some(({ tool }) => tool === name)
      ),
      drifted: driftIn(logged.mock.calls),
    },
    tools,
  };
};

describe("what the agent's capabilities answer", setUpTime, () => {
  it("covers every capability the chat's code and the model may call", () => {
    const coveredCode = new Set<string>([
      ...Object.values(coverage).flatMap(({ code }) => code),
      ...inChatAppOnly,
    ]);
    const coveredTools = new Set<string>(
      Object.values(coverage).flatMap(({ tools }) => tools)
    );
    const offeredCode = agentApis.flatMap(({ capabilities }) =>
      capabilities
        .filter((each) => callableBy(each, "code"))
        .map(({ name }) => name)
    );
    const offeredTools = agentApis.flatMap(({ capabilities }) =>
      capabilities
        .filter((each) => callableBy(each, "model"))
        .map(({ name }) => name)
    );
    expect({
      uncalledCode: offeredCode.filter((name) => !coveredCode.has(name)),
      uncalledTools: offeredTools.filter((name) => !coveredTools.has(name)),
    }).toStrictEqual({
      uncalledCode: [],
      uncalledTools: [],
    });
  });

  it("is what each declares for chat, connections, skills and the Brain", async () => {
    const logged = vi.spyOn(console, "error");
    try {
      const admin = await signedInApi(idp, "admin");
      const builder = await signedInApi(idp, "builder");
      const colleague = await signedInApi(idp, "user");
      const shared = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const own = await appConnection([], ["mail.send"], {
        owner: builder.userId,
      });
      const second = await appConnection([], ["mail.send"], {
        owner: builder.userId,
      });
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
      const q = JSON.stringify;
      const chat = await chatOf(
        builder.userId,
        codeStep(
          codeRunner(`
            await ok("chatInfo", () => tools.chatInfo());
            const files = await ok("chatFiles", () => tools.chatFiles(), some);
            await ok("chatReadFile", () => tools.chatReadFile({ id: files[0].id }), ({ text }) => text.includes("Lunch is at noon"));
            await ok("connectionsList", () => tools.connectionsList());
            await ok("connectionsSearch", () => tools.connectionsSearch({ queries: ["search mail"] }));
            await ok("connectionsDescribe", () => tools.connectionsDescribe({ connection: ${q(shared.id)}, actions: ["mail.search"] }));
            await ok("connectionsAvailable", () => tools.connectionsAvailable());
            await ok("requestConnection", () => tools.requestConnection({ connectionId: ${q(own.id)}, actions: ["mail.send"], binding: "OWNMAIL", reason: "To send your mail." }));
            await ok("connectionsCall", () => tools.connectionsCall({ connection: ${q(shared.id)}, action: "mail.search", input: { query: "lunch" } }));
            const selected = await ok("skillsSelect", () => tools.skillsSelect({ task: ${q(`File ${skill} receipts`)} }));
            await ok("skillsRead", () => tools.skillsRead({ skill: selected.skills[0] }));
            await ok("brainRecall", () => tools.brainRecall({ question: ${q(topic)}, budget: { tokens: 4000 } }), ({ items }) => some(items));
            await ok("brainWhoKnows", () => tools.brainWhoKnows({ question: ${q(topic)}, budget: { tokens: 4000 } }), ({ people }) => some(people));
            const found = await ok("brainFindEntities", () => tools.brainFindEntities({ name: ${q(customer)} }), ({ entities }) => some(entities));
            await ok("brainGetEntity", () => tools.brainGetEntity({ entity: found.entities[0].id }), (card) => card !== null && (some(card.notes) || card.attributes.some(({ memories }) => some(memories))));
            await ok("brainGaps", () => tools.brainGaps(), some);
          `)
        ),
        toolStep("searchBrain", { question: topic }),
        toolStep("connectionsList", {}),
        toolStep("connectionsSearch", { queries: ["search mail"] }),
        toolStep("connectionsDescribe", {
          connection: shared.id,
          actions: ["mail.search"],
        }),
        toolStep("skillsSelect", { task: `File ${skill} receipts` }),
        toolStep("skillsRead", {
          skill: { scope: "person", name: skill, version: 1 },
        }),
        toolStep("requestConnection", {
          connectionId: second.id,
          actions: ["mail.send"],
          binding: "SECONDMAIL",
          reason: "To send your mail.",
        }),
        says("Done.")
      );
      const notes = await builder.api.chats.attachFile(chat.chat.id, {
        name: "notes.md",
        bytes: new TextEncoder().encode("# Notes\n\nLunch is at noon.\n"),
      });

      await askIn(chat.stub, chat.chat.id, {
        text: "Check chat, connections, skills and the Brain.",
        model,
        files: [notes.id],
      });

      const { summary, tools } = await caseAnswers({
        chat,
        expected: coverage.chatConnectionsSkillsBrain,
        logged,
      });
      expect({
        ...summary,
        searchedEvidence: evidenceFound.safeParse(
          toolReturned(
            tools.find(({ tool }) => tool === "searchBrain")?.text ?? ""
          )
        ).success,
      }).toStrictEqual({
        ...cleanAnswers,
        searchedEvidence: true,
      });
    } finally {
      logged.mockRestore();
    }
  });

  it("is what each declares for Apps, their builds and their file tools", async () => {
    const logged = vi.spyOn(console, "error");
    try {
      const builder = await signedInApi(idp, "builder");
      const { app } = await liveNotes(builder);
      const { id: ledger } = await builder.api.apps.create({ name: "Ledger" });
      const ledgerVersion = await release(builder, ledger, {
        "notes.md": "ledger",
      });
      // Granted before it is marked: a permission its blueprint declares.
      await requestGranted(idp, builder, {
        subject: { type: "app", appId: ledger },
        object: { type: "platform" },
        actions: ["brain"],
        binding: "BRAIN",
      });
      await builder.api.apps.blueprints.mark(ledger, ledgerVersion);
      const shared = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const pkg = named("dates");
      await publish(plain(pkg));
      const q = JSON.stringify;
      const chat = await chatOf(
        builder.userId,
        codeStep(
          codeRunner(`
            await ok("appsList", () => tools.appsList());
            await ok("appsFiles", () => tools.appsFiles({ app: ${q(app)} }));
            await ok("appsVersions", () => tools.appsVersions({ app: ${q(app)} }));
            await ok("appsCall", () => tools.appsCall({ app: ${q(app)}, request: { reference: { name: "notes.titles", kind: "query" }, args: {} } }));
            await ok("buildBlueprints", () => tools.buildBlueprints(), (listed) => listed.some(({ permissions }) => some(permissions)));
            const draft = await ok("buildFiles", () => tools.buildFiles({ app: ${q(app)} }));
            await ok("buildWrite", () => tools.buildWrite({ app: ${q(app)}, changes: { "docs/notes.md": "# Notes\\n" }, revision: draft.revision }));
            await ok("buildCall", () => tools.buildCall({ app: ${q(app)}, method: "notes.titles", args: {} }));
            await ok("buildCalls", () => tools.buildCalls({ app: ${q(app)}, calls: [{ method: "notes.titles", args: {} }] }));
            await ok("buildCheck", () => tools.buildCheck({ app: ${q(app)} }));
            await ok("buildRequestPermission", () => tools.buildRequestPermission({ app: ${q(app)}, request: { object: { type: "connection", connectionId: ${q(shared.id)} }, actions: ["mail.search"], binding: "MAIL" } }));
            await ok("buildResolveDependencies", () => tools.buildResolveDependencies({ app: ${q(app)}, purpose: "Format dates.", dependencies: [{ name: ${q(pkg)}, range: "^1.0.0" }] }));
            await ok("buildDefine", async () => tools.buildDefine({ app: ${q(app)}, changes: [{ op: "addTable", name: "tags", fields: { label: "v.string()" } }], revision: (await tools.buildFiles({ app: ${q(app)} })).revision }), ({ ok }) => ok === true);
          `)
        ),
        says("Done with code."),
        toolStep("readFile", { app, path: "server/notes.ts" }),
        toolStep("searchFiles", { app, text: "query" }),
        toolStep("writeFile", { app, files: { "docs/extra.md": "# Extra\n" } }),
        toolStep("editFile", {
          app,
          path: "docs/extra.md",
          oldText: "Extra",
          newText: "More",
        }),
        says("Done with files.")
      );
      await requestGranted(idp, builder, {
        subject: chat.agent,
        object: { type: "app", appId: app },
        actions: ["read"],
        binding: "NOTES",
      });

      await askIn(chat.stub, chat.chat.id, {
        text: "Exercise App code capabilities.",
        model,
      });
      await askIn(chat.stub, chat.chat.id, {
        text: "Exercise App file tools.",
        model,
      });

      const { summary } = await caseAnswers({
        chat,
        expected: coverage.appsAndBuilds,
        logged,
      });
      expect(summary).toStrictEqual(cleanAnswers);
    } finally {
      logged.mockRestore();
    }
  });

  it("is what each declares for App schema definition tools", async () => {
    const logged = vi.spyOn(console, "error");
    try {
      const builder = await signedInApi(idp, "builder");
      const { app } = await liveNotes(builder);
      const chat = await chatOf(
        builder.userId,
        // Split across three short turns so each turn runs only 4-5 App
        // draft builds and finishes well under the turn wait on loaded CI.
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
        says("Table renamed."),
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
        toolStep("addSearchIndex", {
          app,
          table: "palettes",
          fields: ["name"],
        }),
        toolStep("moveField", { app, table: "palettes", field: "hue", to: 0 }),
        says("Indexes and order set."),
        toolStep("removeIndex", { app, table: "palettes", name: "by_name" }),
        toolStep("removeSearchIndex", { app, table: "palettes" }),
        toolStep("removeField", { app, table: "palettes", field: "hue" }),
        toolStep("removeTable", { app, table: "palettes" }),
        says("Table removed.")
      );

      await askIn(chat.stub, chat.chat.id, {
        text: "Create and rename table.",
        model,
      });
      await askIn(chat.stub, chat.chat.id, {
        text: "Set access, indexes and field order.",
        model,
      });
      await askIn(chat.stub, chat.chat.id, {
        text: "Remove indexes, field and table.",
        model,
      });

      const { summary } = await caseAnswers({
        chat,
        expected: coverage.appSchemaDefinitions,
        logged,
      });
      expect(summary).toStrictEqual(cleanAnswers);
    } finally {
      logged.mockRestore();
    }
  });

  it("is what each declares for App binding, function and batch definition tools", async () => {
    const logged = vi.spyOn(console, "error");
    try {
      const builder = await signedInApi(idp, "builder");
      const { app } = await liveNotes(builder);
      const { id: flow } = await builder.api.workflowResources.create(
        `answers-bind-${unique()}`
      );
      await publishAs(builder, flow, flowSource);
      const chat = await chatOf(
        builder.userId,
        toolStep("addBinding", { app, binding: "people" }),
        toolStep("addBinding", {
          app,
          binding:
            'binding.workflow("flow", { args: v.object({ who: v.string() }), returns: v.object({ status: v.string() }) })',
        }),
        toolStep("bindWorkflow", { app, alias: "flow", workflow: flow }),
        toolStep("renameFunction", {
          app,
          from: "notes.titles",
          to: "notes.allTitles",
        }),
        toolStep("removeBinding", { app, alias: "people" }),
        toolStep("changeDefinition", {
          app,
          changes: [{ op: "addTable", name: "marks" }],
        }),
        says("Done.")
      );

      await askIn(chat.stub, chat.chat.id, {
        text: "Bind workflow, rename function and batch-change definition.",
        model,
      });

      const { summary } = await caseAnswers({
        chat,
        expected: coverage.appBindingDefinitions,
        logged,
      });
      expect(summary).toStrictEqual(cleanAnswers);
    } finally {
      logged.mockRestore();
    }
  });

  it("is what each declares for workflows and workflow building", async () => {
    const logged = vi.spyOn(console, "error");
    try {
      const admin = await signedInApi(idp, "admin");
      const builder = await signedInApi(idp, "builder");
      const shared = await appConnection([], mailWithSearch, {
        audience: "everyone",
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
      const q = JSON.stringify;
      const chat = await chatOf(
        builder.userId,
        codeStep(
          codeRunner(`
            await ok("workflowsIndependent", () => tools.workflowsIndependent(), some);
            await ok("workflowsIndependentRuns", () => tools.workflowsIndependentRuns({ workflow: ${q(flow)} }), some);
            await ok("workflowsStart", () => tools.workflowsStart({ workflow: ${q(flow)}, args: { who: "Ada" }, key: "first" }));
            await ok("workflowBuildCatalog", () => tools.workflowBuildCatalog({ find: "send email" }), ({ contracts, actions }) => actions.some(({ action }) => action === "users.sendMail") && ["model", "connector", "decision"].every((kind) => contracts.some((each) => each.kind === kind)));
            const prepared = await ok("workflowBuildPrepareAction", () => tools.workflowBuildPrepareAction({ source: "native", connector: "microsoft", action: "users.sendMail" }));
            await ok("workflowBuildAppFunctions", () => tools.workflowBuildAppFunctions({ app: "none" }), (functions) => functions.length === 0);
            await ok("workflowBuildActionInput", () => tools.workflowBuildActionInput({ contract: prepared.contract, action: "users.sendMail" }));
            await ok("workflowBuildStarts", () => tools.workflowBuildStarts({ workflow: ${q(flow)} }));
            await ok("workflowBuildPrepareStart", () => tools.workflowBuildPrepareStart({ workflow: ${q(flow)}, start: { kind: "schedule", cron: "0 9 * * 1", timeZone: "UTC" } }), ({ left }) => left.fields.join() === "who");
            const flowDraft = await ok("workflowBuildDraft", () => tools.workflowBuildDraft({ workflow: ${q(flow)} }));
            const saved = await ok("editWorkflow", () => tools.editWorkflow({ workflow: ${q(flow)}, revision: flowDraft.revision, source: ${q(flowSource)} }));
            const defined = await ok("workflowBuildEditStep", () => tools.workflowBuildEditStep({ workflow: ${q(flow)}, revision: saved.revision, operation: { kind: "insert", list: "/steps", index: 0, id: "settle", step: { type: "wait", for: "1 second" } } }));
            const test = await ok("workflowBuildStartTest", () => tools.workflowBuildStartTest({ workflow: ${q(flow)}, revision: defined.revision, args: { who: "Ada" }, fixtures: {} }));
            // A script can't wait: how the test run stands, whatever that is now.
            await ok("workflowBuildTestRun", () => tools.workflowBuildTestRun({ workflow: ${q(flow)}, run: test.runId }), ({ status }) => ["starting", "running", "completed"].includes(status));
            await ok("workflowBuildRequestPermission", () => tools.workflowBuildRequestPermission({ workflow: ${q(flow)}, request: { object: { type: "connection", connectionId: ${q(shared.id)} }, actions: ["mail.search"], binding: "MAIL" } }));
          `)
        ),
        toolStep("editWorkflow", {
          workflow: untouched,
          revision: 0,
          source: flowSource,
        }),
        says("Done.")
      );
      await requestGranted(idp, builder, {
        subject: chat.agent,
        object: { type: "workflow", workflowId: flow },
        actions: ["read", "start"],
        binding: "FLOW",
      });

      await askIn(chat.stub, chat.chat.id, {
        text: "Exercise workflow capabilities.",
        model,
      });

      const { summary } = await caseAnswers({
        chat,
        expected: coverage.workflowsAndBuilds,
        logged,
      });
      expect(summary).toStrictEqual(cleanAnswers);
    } finally {
      logged.mockRestore();
    }
  });

  it("is what each declares for connector building", async () => {
    const logged = vi.spyOn(console, "error");
    try {
      const builder = await signedInApi(idp, "builder");
      const q = JSON.stringify;
      const chat = await chatOf(
        builder.userId,
        codeStep(
          codeRunner(`
            const connector = await ok("connectorBuildFromSpec", () => tools.connectorBuildFromSpec({ title: "Deals", spec: ${q(dealsSpec)}, url: "https://api.example.test/openapi.json", reach: "company" }), ({ ok }) => ok === true);
            await ok("connectorBuildCreate", () => tools.connectorBuildCreate({ title: "Stock" }));
            await ok("connectorBuildList", () => tools.connectorBuildList(), some);
            const connectorDraft = await ok("connectorBuildFiles", () => tools.connectorBuildFiles({ connector: connector.connector.id }), ({ files }) => "tools.gen.ts" in files);
            await ok("connectorBuildWrite", () => tools.connectorBuildWrite({ connector: connector.connector.id, revision: connectorDraft.revision, changes: { "connector.ts": ${q(dealsConnector)} } }));
            await ok("connectorBuildCheck", () => tools.connectorBuildCheck({ connector: connector.connector.id }), ({ problems }) => some(problems));
          `)
        ),
        says("Done.")
      );

      await askIn(chat.stub, chat.chat.id, {
        text: "Exercise connector build capabilities.",
        model,
      });

      const { summary } = await caseAnswers({
        chat,
        expected: coverage.connectorBuilds,
        logged,
      });
      expect(summary).toStrictEqual(cleanAnswers);
    } finally {
      logged.mockRestore();
    }
  });

  it("is what each declares for making an agent, in a chat from New agent", async () => {
    const logged = vi.spyOn(console, "error");
    try {
      const admin = await signedInApi(idp, "admin");
      const team = await newTeam(admin, []);
      const stub = workspace(env, personalWorkspaceId(admin.userId));
      const chat = await startedChat(admin, "New agent", {
        make: { kind: "agent", toolClasses: ["read-own"] },
      });
      const agent = {
        audience: { who: "teams", teams: [team] },
        apps: ["native:google"],
        schedule: { cron: "0 9 * * 1-5", opening: "Check the invoices." },
      };
      await fakeProvider(
        toolStep("listAgentSetupOptions", {}),
        toolStep("createAgent", {
          ...agent,
          kind: "company",
          name: `Answers ${unique()}`,
          job: "Chases overdue invoices.",
          palette: "amber",
          instructions: "Keep invoices under 30 days.",
        }),
        toolStep("updateAgentSetup", agent),
        says("Done.")
      );
      await askIn(stub, chat.id, { text: "Handle my invoices.", model });

      const { summary } = await caseAnswers({
        chat: { stub, chat },
        expected: coverage.agentSetup,
        logged,
      });
      expect(summary).toStrictEqual(cleanAnswers);
    } finally {
      logged.mockRestore();
    }
  });

  it("is what each declares in a chat app's conversation, for what answers only there", async () => {
    const logged = vi.spyOn(console, "error");
    try {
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
        codeStep(`const askable = await tools.workflowsAskable();
  const offered = await tools.workflowsOffer({ workflow: askable[0].id, args: { who: "Ada" } });
  return { askable: askable.map(({ id }) => id), offered: offered.workflow };`),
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
    } finally {
      logged.mockRestore();
    }
  });
});
