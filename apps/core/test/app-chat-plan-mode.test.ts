import type { ChatMessage } from "@grasp-os/shared/chat";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { BuildApi, buildApi } from "../src/chat/assistant/builds.ts";
import { runCapability } from "../src/chat/assistant/capabilities.ts";
import type { Capability } from "../src/chat/assistant/capabilities.ts";
import {
  askIn,
  buildingApisIn,
  chatObjectOf,
  chatOf,
  codeResults,
  codeStep,
  model,
  personalChatsOf,
  returnedOf,
  says,
  toolResults,
  toldAllowed,
  toolStep,
  turnEnded,
} from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import { followedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// Plan mode in an App's chat (`ChatQuestion.planMode`): the agent reads
// the App and writes a plan (`writeAppPlan`), and changes nothing until
// the person approves it. Threat model, tested first:
// - A turn in Plan mode is offered a tool that writes (a file, the App's
//   definition, a connection's tool, a proposal, a memory) and changes the
//   App before anyone approved the plan.
// - The model calls a write tool by name though it wasn't offered.
// - A script in code mode reaches a write API (`tools.buildWrite`,
//   `tools.appsCall`, `tools.connectionsCall`) the turn's tools leave out.
// - A capability that writes runs anyway, however it was reached
//   (`runCapability`), or an effect commits from an API a turn reached
//   (`admitEffect`): both refuse in Plan mode, whatever the offer was.
// - `writeAppPlan` itself writes the App's files or its draft.
// - Plan mode is asked for outside an App's chat, where no page shows the
//   plan, and so is never seen through to an approval.

const idp = mockIdp();

/** The names of the tools a request to the model offered, sorted. */
const toolNamesIn = (body: unknown): string[] =>
  typeof body === "object" &&
  body !== null &&
  "tools" in body &&
  Array.isArray(body.tools)
    ? body.tools
        .flatMap((tool: unknown) =>
          typeof tool === "object" &&
          tool !== null &&
          "name" in tool &&
          typeof tool.name === "string"
            ? [tool.name]
            : []
        )
        .toSorted()
    : [];

/** The messages of chat `chatId` as its person's page is sent them. */
const messagesOf = async (
  stub: WorkspaceStub,
  chatId: string,
  personId: string
): Promise<ChatMessage[]> => {
  const { frames } = await followedChat(chatObjectOf(stub, chatId), personId);
  await expect.poll(() => frames.length).toBeGreaterThan(0);
  return frames.flatMap(({ messages }) => messages);
};

/** The build API's capability `name`. */
const buildCapability = (name: string): Capability => {
  const found = buildApi.capabilities.find((each) => each.name === name);
  if (found === undefined) {
    throw new Error(`No capability ${name}`);
  }
  return found;
};

/** The plan the tests' model writes. */
const plan = {
  title: "A kanban board",
  markdown:
    "## What you'll get\n\nA board of cards in four columns.\n\n## Verification\n\n- Move a card.",
};

/** A file a write would add, which no turn in Plan mode may. */
const change = { "src/lib/note.ts": "export const note = 1;\n" };

describe("an App's chat in Plan mode", { timeout: 120_000 }, () => {
  it("is offered only what reads, refuses every write however it is asked for, and shows the plan with the App unchanged", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await builder.api.apps.create({ name: `Board ${unique()}` });
    const appId = JSON.stringify(app.id);
    const { stub, provider } = await personalChatsOf(
      builder.userId,
      codeStep(
        `const read = await tools.buildFiles({ app: ${appId} });
        const named = ["buildWrite", "buildDefine", "buildCall", "buildCalls", "buildCheck", "buildRequestPermission", "buildResolveDependencies", "appsCall", "connectionsCall", "workflowsOffer"];
        return { read: typeof read.revision, reachable: named.filter((name) => name in tools) };`
      ),
      codeStep(
        `const read = await tools.buildFiles({ app: ${appId} });
        await tools.buildWrite({ app: ${appId}, changes: ${JSON.stringify(change)}, revision: read.revision });
        return "wrote";`
      ),
      toolStep("searchFiles", { app: app.id, text: "export" }),
      toolStep("writeFile", { app: app.id, files: change }),
      toolStep("addTable", {
        app: app.id,
        name: "cards",
        fields: { title: "v.string()" },
        access: { read: "appMembers", write: "appMembers" },
      }),
      toolStep("proposePlan", { title: "Build it", steps: ["Build"] }),
      toolStep("buildWrite", { app: app.id, changes: change, revision: 0 }),
      toolStep("writeAppPlan", plan),
      // Never asked for: the plan ends the turn.
      says("Built.")
    );
    const chat = await startedChat(builder, "App changes");

    const asked = await askIn(stub, chat.id, {
      text: "Plan a kanban board.",
      model,
      about: { kind: "app", id: app.id },
      planMode: true,
    });

    const offered = provider.requests.map(({ body }) => toolNamesIn(body));
    const [listed, wrote] = await codeResults(stub, chat.id);
    const results = await toolResults(stub, chat.id);
    const messages = await messagesOf(stub, chat.id, builder.userId);
    const draft = await builder.api.drafts.get({ kind: "app", id: app.id });
    expect({
      outcome: asked.outcome,
      // Every request of the turn, each offered the tools that read and
      // the plan's, nothing that writes or proposes a change.
      offered: [...new Set(offered.map((names) => names.join(",")))],
      requests: offered.length,
      // Code mode reaches the reads, none of the writes.
      listed: returnedOf(listed?.text),
      wrote: {
        failed: wrote?.isError,
        missing: wrote?.text.includes("tools.buildWrite does not exist"),
      },
      results: results.map(({ tool, isError, text }) => ({
        tool,
        isError,
        ...(tool === "writeAppPlan" ? { text } : {}),
        // Never sent on to code, which can't write here either.
        ...(tool === "buildWrite" ? { toCode: text.includes("codemode") } : {}),
      })),
    }).toStrictEqual({
      outcome: "answered",
      offered: [
        [
          "askQuestions",
          "codemode",
          "connectionsDescribe",
          "connectionsList",
          "connectionsSearch",
          "readAlone",
          "readDocs",
          "readFile",
          "searchBrain",
          "searchDocs",
          "searchFiles",
          "show_thinking",
          "skillsRead",
          "skillsSelect",
          "writeAppPlan",
        ].join(","),
      ],
      // The plan ended the turn: its model was not asked again.
      requests: 8,
      listed: { read: "number", reachable: [] },
      wrote: { failed: true, missing: true },
      results: [
        { tool: "codemode", isError: false },
        { tool: "codemode", isError: true },
        { tool: "searchFiles", isError: false },
        { tool: "writeFile", isError: true },
        { tool: "addTable", isError: true },
        { tool: "proposePlan", isError: true },
        { tool: "buildWrite", isError: true, toCode: false },
        {
          tool: "writeAppPlan",
          isError: false,
          text: "Shown. Nothing is built until the person approves the plan; their comments or approval come as their next message.",
        },
      ],
    });
    expect({
      // The question, marked as asked in Plan mode; the plan, as a card.
      question: messages.flatMap((message) =>
        message.role === "user"
          ? [{ text: message.text, planMode: message.planMode }]
          : []
      ),
      plans: messages.flatMap((message) =>
        message.role === "assistant" && message.appPlan !== undefined
          ? [
              {
                title: message.appPlan.title,
                markdown: message.appPlan.markdown,
                // The card's call: the one its result answers.
                call: messages.some(
                  (each) =>
                    each.role === "result" &&
                    each.callId === message.appPlan?.callId
                ),
              },
            ]
          : []
      ),
      // Nothing written: the draft is where it started.
      draft: { revision: draft.revision, changed: draft.changed },
    }).toStrictEqual({
      question: [{ text: "Plan a kanban board.", planMode: true }],
      plans: [{ ...plan, call: true }],
      draft: { revision: 0, changed: [] },
    });
  });

  it("still only plans as it goes on by itself once its person allowed what it asked for", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await builder.api.apps.create({ name: `Board ${unique()}` });
    const chats = await personalChatsOf(
      builder.userId,
      says("I asked for your mail."),
      toolStep("writeFile", { app: app.id, files: change }),
      says("I may only plan.")
    );
    const chat = await startedChat(builder, "App changes");
    await askIn(chats.stub, chat.id, {
      text: "Plan a kanban board.",
      model,
      about: { kind: "app", id: app.id },
      planMode: true,
    });
    await toldAllowed(chats.stub, chat.id, builder.userId);
    await turnEnded({ ...chats, chat });

    const [wrote] = await toolResults(chats.stub, chat.id);
    const draft = await builder.api.drafts.get({ kind: "app", id: app.id });
    expect({
      requests: chats.provider.requests.length,
      wrote: { tool: wrote?.tool, refused: wrote?.isError },
      offered: toolNamesIn(chats.provider.requests[1]?.body).includes(
        "writeFile"
      ),
      changed: draft.changed,
    }).toStrictEqual({
      requests: 3,
      wrote: { tool: "writeFile", refused: true },
      offered: false,
      changed: [],
    });
  });

  it("refuses a capability that writes and every effect of a turn in Plan mode, however they were reached, and runs the reads", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await builder.api.apps.create({ name: `Notes ${unique()}` });
    const { scope } = await buildingApisIn(await chatOf(builder.userId));
    const planning = { ...scope, plan: true as const };
    const turn = { guard: () => {}, known: new Map<string, string>() };

    const refused = {
      capability: await outcome(
        runCapability(
          buildCapability("buildWrite"),
          { env, scope: planning },
          { app: app.id, changes: change, revision: 0 },
          turn
        )
      ),
      api: await outcome(
        new BuildApi(env, planning).write(app.id, change, { revision: 0 })
      ),
      read: await outcome(
        runCapability(
          buildCapability("buildFiles"),
          { env, scope: planning },
          { app: app.id },
          turn
        )
      ),
    };
    const untouched = await builder.api.drafts.get({ kind: "app", id: app.id });
    // The same write out of Plan mode: what Plan mode alone refused.
    const written = await outcome(
      new BuildApi(env, scope).write(app.id, change, { revision: 0 })
    );
    const after = await builder.api.drafts.get({ kind: "app", id: app.id });

    expect({
      refused,
      untouched: untouched.changed,
      written,
      after: after.changed.includes("src/lib/note.ts"),
    }).toStrictEqual({
      refused: {
        capability: "agent.plan_mode_read_only",
        api: "agent.plan_mode_read_only",
        read: "ok",
      },
      untouched: [],
      written: "ok",
      after: true,
    });
  });

  it("is asked for only about an App, as its page asks it", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await builder.api.apps.create({ name: `Board ${unique()}` });
    const { newChat } = await personalChatsOf(
      builder.userId,
      toolStep("writeAppPlan", plan)
    );
    const { chat } = await newChat();
    const ask = async (about?: { kind: "app"; id: string }) =>
      await outcome(
        builder.api.chats.send(chat.id, {
          text: "Plan a board.",
          model,
          planMode: true,
          ...(about === undefined ? {} : { about }),
        })
      );

    const asked = {
      chat: await ask(),
      app: await ask({ kind: "app", id: app.id }),
    };
    await vi.waitFor(
      async () => {
        const chats = await builder.api.chats.list();
        expect(chats.find(({ id }) => id === chat.id)?.running).toBeFalsy();
      },
      { timeout: 20_000 }
    );

    expect(asked).toStrictEqual({ chat: "agent.invalid_question", app: "ok" });
  });
});
