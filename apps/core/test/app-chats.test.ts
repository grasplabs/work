import type { ChatQuestion, ChatSummary } from "@grasp-os/shared/chat";
import type { ChatAbout, ChatSubject } from "@grasp-os/shared/subject";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  askIn,
  chatObjectOf,
  codeResults,
  codeStep,
  model,
  personalChatsOf,
  refusingCallsOf,
  returnedText,
  says,
  setObjectEnv,
  toolStep,
} from "./agent-chat.ts";
import { followedChat, workedOf } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { answeringProvider } from "./model-provider.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// What a chat is about (`ChatQuestion.about`, chat-binding.ts), through
// `/rpc` as its App's or workflow's page reaches it, and the person's
// chats about one (`chats.listForSubject`). What could go wrong: a chat
// asked on an App's page isn't found there until its agent wrote
// something, or ever, when its person's list couldn't be told; a later
// question, its agent or a build moves a chat to another App; a chat
// about one App changes another; someone who doesn't build an App, or
// another builder of it, is shown its chats; one bound before its person
// lost it goes on reading or writing it; a chat from before is guessed
// to be about what it wrote.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** What a question's note says its chat is about, as the request's JSON has it. */
const aboutNote =
  /This chat is about the (?<kind>App|workflow) \\"(?<name>[^"\\]+)\\" \((?<id>[^)]+)\)/u;

const app = (id: string): ChatSubject => ({ kind: "app", id });

/** Code of the agent's that writes `text` to App `id`'s notes, over its draft as it is. */
const writes = (id: string, text: string): string =>
  `await tools.buildWrite({ app: ${JSON.stringify(id)}, changes: { "notes.md": ${JSON.stringify(text)} }, revision: (await tools.buildFiles({ app: ${JSON.stringify(id)} })).revision }); return "wrote";`;

/** What came of each call: `did` it, refused as another's than the chat's, or why else not. */
const tries = (...calls: string[]) =>
  codeStep(`const what = [];
  for (const call of [${calls.map((call) => `async () => { ${call} }`).join(", ")}]) {
    try { await call(); what.push("did"); }
    catch (error) { what.push(String(error).includes("changes only what it is about") ? "refused" : String(error)); }
  }
  return what;`);

/** Code that adds a step to workflow `workflow`, over its draft as it is. */
const edits = (workflow: string) =>
  `const { revision } = await tools.workflowBuildDraft({ workflow: ${JSON.stringify(workflow)} });
   await tools.workflowBuildEditStep({ workflow: ${JSON.stringify(workflow)}, operation: { kind: "insert", list: "/steps", index: 0, id: "settle", step: { type: "wait", for: "1 second" } }, revision });`;

/** Code that writes to the connector whose ID `connector` evaluates to. */
const connects = (of: string) =>
  `const connector = ${of};
   const { revision } = await tools.connectorBuildFiles({ connector });
   await tools.connectorBuildWrite({ connector, changes: { "notes.md": "from the chat" }, revision });`;

/** App `id`'s notes in its draft now, as `person` reads it. */
const notesOf = async (person: Person, id: string): Promise<unknown> => {
  const files = await person.api.drafts.files(app(id));
  return files["notes.md"];
};

/** A builder's App, and the people around it. */
const anApp = async () => {
  const [builder, other, user] = await Promise.all([
    signedInApi(idp, "builder"),
    signedInApi(idp, "builder"),
    signedInApi(idp, "user"),
  ]);
  const name = `Invoices ${unique()}`;
  const { id } = await builder.api.apps.create({ name });
  return { builder, other, user, id, name };
};

/** Waits for the agent's turn in `chatId` to end. */
const idle = async (person: Person, chatId: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      const { running } = await person.api.chats.summary(chatId);
      expect(running).toBeFalsy();
    },
    { timeout: 20_000 }
  );
};

/** A chat of `person`'s its page starts with `question`, as it names it, once its turn ended. */
const started = async (
  person: Person,
  question: Partial<ChatQuestion> = {}
): Promise<string> => {
  const id = crypto.randomUUID();
  await person.api.chats.send(id, {
    text: "Go on.",
    model,
    ...question,
    start: { key: crypto.randomUUID(), title: "Changes" },
  });
  await idle(person, id);
  return id;
};

/** The IDs of `person`'s chats about `subject`, once there are `count`. */
const listed = async (
  person: Person,
  subject: ChatSubject,
  count: number
): Promise<string[]> =>
  await vi.waitFor(
    async () => {
      const chats = await person.api.chats.listForSubject(subject);
      expect(chats).toHaveLength(count);
      return chats.map(({ id }) => id);
    },
    { timeout: 20_000 }
  );

/** What `who`'s list of chats about `subject` came to: a refusal's code, or `ok`. */
const listedBy = async (who: Person, subject: ChatSubject) =>
  await outcome(who.api.chats.listForSubject(subject));

/** What the page following chat `chatId` is shown it is about. */
const aboutOf = async (
  { stub }: Pick<Awaited<ReturnType<typeof personalChatsOf>>, "stub">,
  chatId: string,
  personId: string
) => {
  const { frames } = await followedChat(chatObjectOf(stub, chatId), personId);
  await expect.poll(() => frames.length).toBeGreaterThan(0);
  return frames[0]?.binding?.about;
};

describe(
  "a person's chats about an App or a workflow",
  { timeout: 120_000 },
  () => {
    it("are found from their first question, changing nothing, the latest first, a page at a time, each its own, archived ones only when asked for", async () => {
      const { builder, id } = await anApp();
      await personalChatsOf(
        builder.userId,
        ...Array.from({ length: 5 }, () => says("Sure."))
      );
      const about = app(id);
      const before = await builder.api.chats.listForSubject(about);
      const first = await started(builder, { about });
      const second = await started(builder, { about });
      const third = await started(builder, { about });
      // One about nothing, which its App's page never lists.
      await started(builder);
      const all = await listed(builder, about, 3);
      // The first is asked again: the latest now.
      await builder.api.chats.send(first, { text: "And?", model });
      await idle(builder, first);
      const list = async (
        options: Parameters<typeof builder.api.chats.listForSubject>[1]
      ): Promise<ChatSummary[]> =>
        await builder.api.chats.listForSubject(about, options);
      const page = await list({});
      const [latest] = page;
      const rest = await list(
        latest === undefined
          ? {}
          : { before: { lastAt: latest.lastAt, id: latest.id } }
      );
      await builder.api.chats.archive(second);
      const open = await list({});
      const archived = await list({ archived: true });
      const { revision } = await builder.api.drafts.get(about);

      expect({
        before,
        all,
        page: page.map((chat) => ({ id: chat.id, about: chat.about })),
        rest: rest.map((chat) => chat.id),
        open: open.map((chat) => chat.id),
        archived: archived.map((chat) => chat.id),
        draft: revision,
      }).toStrictEqual({
        before: [],
        all: [third, second, first],
        page: [
          { id: first, about },
          { id: third, about },
          { id: second, about },
        ],
        rest: [third, second],
        open: [first, third],
        archived: [second],
        draft: 0,
      });
    });

    it("are each person's own, and refused to someone who doesn't build it, for an archived App, and for one that isn't there", async () => {
      const { builder, other, user, id } = await anApp();
      await builder.api.apps.members.add(id, {
        type: "person",
        id: user.userId,
        role: "user",
      });
      await personalChatsOf(builder.userId, says("Sure."));
      const chat = await started(builder, { about: app(id) });
      const mine = await listed(builder, app(id), 1);
      const stranger = await listedBy(other, app(id));
      await builder.api.apps.members.add(id, {
        type: "person",
        id: other.userId,
        role: "builder",
      });
      const theirs = await other.api.chats.listForSubject(app(id));
      const workflow = await builder.api.workflowResources.create(
        `quotes-${unique()}`
      );
      const refused = {
        stranger,
        user: await listedBy(user, app(id)),
        nothing: await listedBy(builder, app(`app-${unique()}`)),
        workflow: await listedBy(user, { kind: "workflow", id: workflow.id }),
      };
      await builder.api.apps.archive(id);
      const { id: stays } = await builder.api.chats.summary(chat);

      expect({
        mine,
        theirs,
        refused: { ...refused, archived: await listedBy(builder, app(id)) },
        // Its own address opens it still, whatever became of the App.
        stays,
      }).toStrictEqual({
        mine: [chat],
        theirs: [],
        refused: {
          stranger: "app.not_found",
          user: "app.not_found",
          nothing: "app.not_found",
          workflow: "workflow.resource_unavailable",
          archived: "app.archived",
        },
        stays: chat,
      });
    });

    it("are found once their person's list can be told again, the chat about it all along", async () => {
      const { builder, id } = await anApp();
      const chats = await personalChatsOf(
        builder.userId,
        says("Sure."),
        says("Ok.")
      );
      const { chat } = await chats.newChat();
      const ask = async (about?: ChatSubject) =>
        await askIn(chats.stub, chat.id, {
          text: "Go on.",
          model,
          ...(about === undefined ? {} : { about }),
        });
      // Its person's object out of reach of the chat's, as across a deploy.
      const restore = await setObjectEnv(chatObjectOf(chats.stub, chat.id), {
        WORKSPACES: refusingCallsOf(env.WORKSPACES, "chatChanged"),
      });
      let untold: ChatSummary[];
      let shown: ChatAbout | null | undefined;
      try {
        await ask(app(id));
        untold = await builder.api.chats.listForSubject(app(id));
        shown = await aboutOf(chats, chat.id, builder.userId);
      } finally {
        await restore();
      }
      await ask();

      expect({
        untold,
        shown,
        told: await listed(builder, app(id), 1),
      }).toStrictEqual({ untold: [], shown: app(id), told: [chat.id] });
    });
  }
);

describe("what a chat is about", { timeout: 120_000 }, () => {
  it("is told its agent with every question, by name, with its App's instructions from the first on, and never moves", async () => {
    const { builder, id, name } = await anApp();
    const { id: another } = await builder.api.apps.create({
      name: `Orders ${unique()}`,
    });
    const instructions = `Dates as ISO ${unique()}`;
    await saveInstructions(
      builder.api,
      { scope: "app", appId: id },
      instructions
    );
    const chats = await personalChatsOf(builder.userId);
    // A model that knows only what the question told it.
    const told: unknown[] = [];
    await answeringProvider((requests) => {
      const body = JSON.stringify(requests.at(-1)?.body);
      const named = aboutNote.exec(body.slice(body.lastIndexOf("Go on.")));
      told.push({
        name: named?.groups?.name,
        id: named?.groups?.id,
        instructed: body.includes(instructions),
      });
      return says("Noted.");
    });
    const chat = await started(builder, { about: app(id) });
    await builder.api.chats.send(chat, { text: "Go on.", model });
    await idle(builder, chat);
    const moved = await outcome(
      builder.api.chats.send(chat, {
        text: "Go on.",
        model,
        about: app(another),
      })
    );
    // One about nothing stays so.
    const general = await started(builder);
    const generalMoved = await outcome(
      builder.api.chats.send(general, {
        text: "Go on.",
        model,
        about: app(id),
      })
    );

    expect({
      told,
      moved,
      generalMoved,
      about: [
        await aboutOf(chats, chat, builder.userId),
        await aboutOf(chats, general, builder.userId),
      ],
    }).toStrictEqual({
      told: [
        { name, id, instructed: true },
        { name, id, instructed: true },
        { name: undefined, id: undefined, instructed: false },
      ],
      moved: "agent.chat_about_other",
      generalMoved: "agent.chat_about_other",
      about: [app(id), null],
    });
  });

  it("tells the agent which workflow, and refuses a first question about one, or an App, the person doesn't build, keeping no subject", async () => {
    const { builder, other, id } = await anApp();
    const workflow = await builder.api.workflowResources.create(
      `intake-${unique()}`
    );
    const about = { kind: "workflow", id: workflow.id } as const;
    await personalChatsOf(builder.userId);
    const told: (string | undefined)[] = [];
    await answeringProvider((requests) => {
      const named = aboutNote.exec(
        JSON.stringify(requests.at(-1)?.body)
      )?.groups;
      told.push(named?.kind, named?.name, named?.id);
      return says("Noted.");
    });
    const chat = await started(builder, { about });
    const theirs = {
      workflow: await outcome(started(other, { about })),
      app: await outcome(started(other, { about: app(id) })),
    };
    await builder.api.apps.archive(id);
    const others = await other.api.chats.list();

    expect({
      told,
      listed: await listed(builder, about, 1),
      theirs,
      archived: await outcome(started(builder, { about: app(id) })),
      // What they started stands, about nothing.
      others: others.map((each) => each.about),
    }).toStrictEqual({
      told: ["workflow", workflow.name, workflow.id],
      listed: [chat],
      theirs: {
        workflow: "workflow.resource_unavailable",
        app: "app.not_found",
      },
      archived: "app.archived",
      others: [null, null],
    });
  });

  it("is all its agent may change, another App refused however its person asks; one about nothing changes what its person may", async () => {
    const { builder, id } = await anApp();
    const { id: another } = await builder.api.apps.create({
      name: `Orders ${unique()}`,
    });
    const { stub } = await personalChatsOf(
      builder.userId,
      codeStep(writes(another, "from the App's chat")),
      codeStep(writes(id, "its own")),
      says("Done."),
      codeStep(writes(another, "from any chat")),
      says("Done.")
    );
    const chat = await started(builder, { about: app(id) });
    const [refused, wrote] = await codeResults(stub, chat);
    const before = {
      own: await notesOf(builder, id),
      another: await notesOf(builder, another),
    };
    const general = await started(builder);
    const worked = await workedOf(builder.api.chats, general);

    expect({
      refused: refused?.isError,
      why: refused?.text.includes("changes only what it is about"),
      wrote: wrote?.isError,
      before,
      after: await notesOf(builder, another),
      worked: worked.map(({ kind, id: subject }) => ({ kind, id: subject })),
      // Writing it makes the chat no more about it than it was.
      about: await builder.api.chats.listForSubject(app(another)),
    }).toStrictEqual({
      refused: true,
      why: true,
      wrote: false,
      before: { own: "its own", another: undefined },
      after: "from any chat",
      worked: [app(another)],
      about: [],
    });
  });

  it("is all its agent may change of any kind: no workflow or connector it didn't make there, and no App in a workflow's chat", async () => {
    const { builder, id } = await anApp();
    const { api } = builder;
    const theirs = await api.workflowResources.create(`intake-${unique()}`);
    const connector = await api.clientConnectors.create(`Stock ${unique()}`);
    const { stub } = await personalChatsOf(builder.userId);
    const made = { workflow: "" };
    const steps = [
      () =>
        tries(
          edits(theirs.id),
          connects(JSON.stringify(connector.id)),
          connects('(await tools.connectorBuildCreate({ title: "Orders" })).id')
        ),
      () =>
        toolStep("proposePlan", {
          parts: [
            { kind: "workflow", name: "Late reminder", does: "It reminds." },
          ],
          who: "Just me",
        }),
      async () => {
        const workflows = await api.workflowResources.list();
        made.workflow =
          workflows.find((each) => each.id !== theirs.id)?.id ?? "";
        return tries(edits(made.workflow), edits(theirs.id));
      },
      () => says("Built."),
      // In the workflow's own chat.
      () => tries(writes(id, "from the workflow's chat"), edits(theirs.id)),
      () => says("Done."),
    ];
    await answeringProvider(
      async (requests) => await steps[requests.length - 1]?.()
    );
    const chat = await started(builder, { about: app(id) });
    const { frames } = await followedChat(
      chatObjectOf(stub, chat),
      builder.userId
    );
    await expect.poll(() => frames.length).toBeGreaterThan(0);
    const planned = frames
      .flatMap(({ messages }) => messages)
      .findLast((message) => message.role === "assistant");
    await api.chats.build(chat, {
      plan: planned?.planned?.callId ?? "",
      text: "Build it",
      model,
    });
    await idle(builder, chat);
    const about = { kind: "workflow", id: theirs.id } as const;
    const workflowChat = await started(builder, { about });
    const textsOf = async (of: string) => {
      const results = await codeResults(stub, of);
      return results.map(({ text }) => text);
    };

    expect({
      app: await textsOf(chat),
      workflow: await textsOf(workflowChat),
      notes: await notesOf(builder, id),
    }).toStrictEqual({
      app: [
        returnedText(["refused", "refused", "did"]),
        returnedText(["did", "refused"]),
      ],
      workflow: [returnedText(["refused", "did"])],
      notes: undefined,
    });
  });

  it("is nothing for a chat with questions from before chats were about something, whatever it wrote", async () => {
    const { builder, id } = await anApp();
    const { stub } = await personalChatsOf(
      builder.userId,
      codeStep(writes(id, "from before")),
      says("Done."),
      says("Still here.")
    );
    const chat = await started(builder, { about: app(id) });
    // As a chat a release before this one kept: no word of what it is about.
    await runInDurableObject(chatObjectOf(stub, chat), (_object, state) => {
      state.storage.sql.exec("DELETE FROM binding");
    });
    await builder.api.chats.send(chat, { text: "Go on.", model });
    await idle(builder, chat);

    expect({
      about: await aboutOf({ stub }, chat, builder.userId),
      moved: await outcome(
        builder.api.chats.send(chat, { text: "Go on.", model, about: app(id) })
      ),
    }).toStrictEqual({ about: null, moved: "agent.chat_about_other" });
  });
});
