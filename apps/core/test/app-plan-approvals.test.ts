import { agentErrors } from "@grasp-os/shared/agent";
import type {
  ChatMessage,
  ChatPlanStanding,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import type { ChatAppPlanned } from "@grasp-os/shared/chat-plans";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { appDraftedAt } from "../src/apps/drafts/drafted.ts";
import { writeToObject } from "../src/apps/drafts/object-drafts.ts";
import { callAppFunction } from "../src/apps/functions/functions.ts";
import { loadRelease } from "../src/apps/versions/releases.ts";
import { BuildApi } from "../src/chat/assistant/builds.ts";
import { ConnectorBuildApi } from "../src/chat/assistant/connector-build.ts";
import { admitEffect } from "../src/chat/assistant/scope.ts";
import type { AgentScope } from "../src/chat/assistant/scope.ts";
import { WorkflowBuildApi } from "../src/chat/assistant/workflow-build.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import {
  chatObjectOf,
  codeResults,
  codeStep,
  conversationIn,
  model,
  openTestRun,
  pausedReply,
  personalChatsOf,
  restartObject,
  says,
  steeredObjects,
  toolStep,
} from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import { testApp } from "./app-definitions.ts";
import { commitApp, requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { followedChat } from "./chat-follow.ts";
import { chatIn } from "./contexts.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// A chat's mode, the plan its person approves and the build of it, kept
// and checked in the chat's own object (chat/binding.ts). Threat model,
// tested first:
// - Plan mode ends without its person ending it: a reload, another tab, a
//   restart, a question that says nothing of it; or it holds in another
//   chat about the same App.
// - A plan is approved that its person no longer sees: an earlier one, one
//   they left Plan mode on, one over a draft that changed since, or by
//   someone who lost the App.
// - A question that asks for Plan mode and is refused, or fails, leaves
//   the chat in it.
// - An approval counts twice, or is lost with a restart: before its build
//   starts, or after, as its person continues it.
// - An approved build only reads, as its person chose Plan mode before it
//   started.
// - The build of an approved plan writes over what someone else changed,
//   with its first write or a later one, however late the change comes, or
//   goes on after it was told, elsewhere, or with what was on its way.
// - An ordinary change made from a draft that moved is written over it.
// - A turn goes on reading or writing an App its person lost, or that was
//   removed, as it ran, a restart between included; or the chat with it
//   can't be read any more.

const idp = mockIdp();

const slow = { timeout: 120_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

const app = (id: string): ChatSubject => ({ kind: "app", id });

/** A Notes App's files: a mutation that writes a note, and a query that lists them. */
const notesFiles = testApp(
  {
    tables: {
      notes: {
        fields: { title: "v.string().min(1).max(200)" },
        access: { read: "appMembers", write: "appMembers" },
      },
    },
  },
  {
    "server/notes.ts": `import { v } from "@grasp-os/sdk/app";
import { mutation, query } from "@server/_generated/server";

export const create = mutation({
  args: { title: v.string().min(1).max(200) },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});

export const titles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => (await ctx.db.query("notes").take(100)).map((note) => note.title),
});
`,
  }
);

/** The model writes a plan called `title` (`writeAppPlan`). */
const plans = (title: string): ProviderReply =>
  toolStep("writeAppPlan", {
    title,
    markdown: `## What you'll get\n\n${title}.`,
  });

/** Code of the agent's that writes `text` to file `path` of App `id`, over its draft as it is. */
const writes = (id: string, path: string, text: string): ProviderReply =>
  codeStep(
    `await tools.buildWrite({ app: ${JSON.stringify(id)}, changes: { ${JSON.stringify(path)}: ${JSON.stringify(text)} }, revision: (await tools.buildFiles({ app: ${JSON.stringify(id)} })).revision }); return "wrote";`
  );

/** Code of the agent's that reads App `id`'s files. */
const reads = (id: string): ProviderReply =>
  codeStep(
    `return (await tools.buildFiles({ app: ${JSON.stringify(id)} })).files;`
  );

/** What App `id`'s draft holds of `paths` now, as `person` reads it. */
const draftOf = async (
  person: Person,
  id: string,
  ...paths: string[]
): Promise<(string | undefined)[]> => {
  const files = await person.api.drafts.files(app(id));
  return paths.map((path) => files[path]);
};

/** `person` changes file `path` of App `id`'s draft themselves, in no chat. */
const changes = async (person: Person, id: string, path: string) => {
  const { revision } = await person.api.drafts.get(app(id));
  await writeToObject(
    await appDraftedAt(env, appIdSchema.parse(id)),
    await person.api.whoami(),
    { revision, changes: { [path]: "theirs" }, detail: {} }
  );
};

/** Waits for the agent's turn in `chatId` to end. */
const idle = async (person: Person, chatId: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      const { running } = await person.api.chats.summary(chatId);
      expect(running).toBeFalsy();
    },
    { timeout: 30_000 }
  );
};

/** Chat `chatId` as a page that opens it now is first shown it. */
const opened = async (
  stub: WorkspaceStub,
  chatId: string,
  personId: string
): Promise<{ first: ChatUpdate; messages: ChatMessage[] }> => {
  const { frames } = await followedChat(chatObjectOf(stub, chatId), personId);
  await expect.poll(() => frames.length).toBeGreaterThan(0);
  const [first] = frames;
  if (first === undefined) {
    throw new Error("The chat's page was shown nothing.");
  }
  return { first, messages: first.messages };
};

/** The plans `messages` show, oldest first. */
const plansIn = (messages: readonly ChatMessage[]): ChatAppPlanned[] =>
  messages.flatMap((message) =>
    message.role === "assistant" && message.appPlan !== undefined
      ? [message.appPlan]
      : []
  );

/** The plan a chat's binding shows: refused for none. */
const planOf = ({ plan }: { plan: ChatPlanStanding | null }) => {
  if (plan === null) {
    throw new Error("The chat has no plan.");
  }
  return plan;
};

/** A builder's App, and their chats answered by `replies`. */
const aBuilder = async (...replies: ProviderReply[]) => {
  const builder = await signedInApi(idp, "builder");
  const { id } = await builder.api.apps.create({ name: `Board ${unique()}` });
  const chats = await personalChatsOf(builder.userId, ...replies);
  const { userId } = builder;
  /** The chat's binding, as a page that opens it is shown it. */
  const shown = async (chat: string) => {
    const { first } = await opened(chats.stub, chat, userId);
    if (first.binding === undefined) {
      throw new Error("The chat's page was shown no binding.");
    }
    return first.binding;
  };
  /** A chat its page starts about the App with `question`, once its turn ended. */
  const start = async (question: { planMode?: true } = {}) => {
    const chat = crypto.randomUUID();
    await builder.api.chats.send(chat, {
      text: "Add a board.",
      model,
      about: app(id),
      ...question,
      start: { key: crypto.randomUUID(), title: "Changes" },
    });
    await idle(builder, chat);
    return chat;
  };
  const ask = async (chat: string, text: string) => {
    await builder.api.chats.send(chat, { text, model });
    await idle(builder, chat);
  };
  /** Approves `plan`, as the card shows it. */
  const approve = async (
    chat: string,
    plan: Pick<ChatPlanStanding, "callId" | "revision">
  ) => {
    await builder.api.chats.approvePlan(chat, {
      plan: plan.callId,
      revision: plan.revision,
      text: "Approved. Build it.",
      model,
    });
  };
  /**
   * A chat whose plan is approved, its build's first turn over, with the
   * scope of a code run of that build still open, as its turn's is.
   */
  const approved = async () => {
    await personalChatsOf(userId, plans("A board"), says("Built."));
    const chat = await start({ planMode: true });
    await approve(chat, planOf(await shown(chat)));
    await idle(builder, chat);
    const approval = await runInDurableObject(
      chatObjectOf(chats.stub, chat),
      (instance) => conversationIn(instance).binding.approval()
    );
    if (approval === undefined) {
      throw new Error("The chat's plan isn't approved.");
    }
    /** A code run of the chat's turn `turnId`, still open. */
    const runOf = async (turnId: string): Promise<AgentScope> => {
      const chatId = chatIdSchema.parse(chat);
      return {
        workspaceId: chats.id,
        agentId: chats.agent.agentId,
        chatId,
        personId: userId,
        runId: await openTestRun(chats.stub, chatId, userId, turnId),
      };
    };
    const scope = await runOf(approval);
    return {
      chat,
      scope: { ...scope, approved: approval, targets: [app(id)] },
      runOf,
      /** Someone else's change, found: the build is paused. */
      pause: async () => {
        await chatObjectOf(chats.stub, chat).pauseApproved(
          userId,
          approval,
          id,
          1,
          ["theirs.md"]
        );
      },
    };
  };
  return { ...chats, builder, id, shown, start, ask, approve, approved };
};

/** The model refuses the request: the turn ends failed, cut off. */
const refused: ProviderReply = {
  status: 400,
  errorType: "invalid_request_error",
};

/** What came of each code step of the chat: `wrote`, or that it was told its plan is paused. */
const stepsOf = async (stub: WorkspaceStub, chatId: string) => {
  const results = await codeResults(stub, chatId);
  return results.map(({ isError, text }) => {
    if (!isError) {
      return "wrote";
    }
    return text.includes("approve the plan again to go on") ? "paused" : text;
  });
};

/** `env`, each call of `method` on a chat's object with `before` done first. */
const withBefore = (method: string, before: () => Promise<void>): Env => ({
  ...env,
  // SAFETY: a namespace steered keeps its namespace's shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  CHAT_SESSIONS: steeredObjects(env.CHAT_SESSIONS, {
    [method]:
      (own) =>
      async (...args) => {
        await before();
        return await own(...args);
      },
  }) as Env["CHAT_SESSIONS"],
});

/**
 * `base`, with `before` done first as the `nth` statement whose SQL holds
 * `sql` is run against core's database: a change that lands while a read
 * of it is on its way.
 */
const withBeforeStatement = (
  base: Env,
  sql: string,
  nth: number,
  before: () => Promise<void>
): Env => {
  let seen = 0;
  const steered = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get: (target, name): unknown => {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== "function") {
          return value;
        }
        if (name === "bind") {
          return (...args: unknown[]) =>
            // SAFETY: a statement's `bind` answers a statement.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            steered(Reflect.apply(value, target, args) as D1PreparedStatement);
        }
        if (["all", "first", "raw", "run"].includes(String(name))) {
          return async (...args: unknown[]): Promise<unknown> => {
            seen += 1;
            if (seen === nth) {
              await before();
            }
            return await Reflect.apply(value, target, args);
          };
        }
        return (...args: unknown[]): unknown =>
          Reflect.apply(value, target, args);
      },
    });
  const DB = new Proxy(base.DB, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (name === "prepare") {
        return (query: string) => {
          const prepared = target.prepare(query);
          return query.includes(sql) ? steered(prepared) : prepared;
        };
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return { ...base, DB };
};

describe("a chat's mode", slow, () => {
  it("stays Plan mode for a question that says nothing of it, through a restart, until its person leaves it, in that chat alone", async () => {
    const { builder, id, stub, provider, shown, start, ask } = await aBuilder(
      plans("A board"),
      says("Sure."),
      says("Cards move."),
      says("On it.")
    );
    const { userId } = builder;
    const planning = await start({ planMode: true });
    const other = await start();
    const asked = provider.requests.length;
    await ask(planning, "And the cards?");
    await restartObject(chatObjectOf(stub, planning));
    const after = await shown(planning);
    const list = await vi.waitFor(
      async () => {
        const found = await builder.api.chats.listForSubject(app(id));
        expect(found).toHaveLength(2);
        return found;
      },
      { timeout: 10_000 }
    );
    await builder.api.chats.setMode(planning, "default");
    const left = await shown(planning);
    await ask(planning, "Go on then.");
    // Whether each request could write, by the tools it was offered.
    const couldWrite = provider.requests
      .slice(asked)
      .map(({ body }) => JSON.stringify(body).includes('"writeFile"'));
    const stranger = await signedInApi(idp, "builder");
    const general = await chatIn(stub, "Questions", userId);

    expect({
      after,
      other: await shown(other),
      list: new Map(list.map((chat) => [chat.id, chat.planMode])),
      couldWrite,
      left: { mode: left.mode, plan: left.plan?.state },
      approve: await outcome(
        builder.api.chats.approvePlan(planning, {
          plan: planOf(after).callId,
          revision: 0,
          text: "Build it.",
          model,
        })
      ),
      stranger: await outcome(stranger.api.chats.setMode(planning, "plan")),
      notBound: await outcome(builder.api.chats.setMode(general.id, "plan")),
    }).toStrictEqual({
      after: {
        about: app(id),
        mode: "plan",
        plan: {
          callId: planOf(after).callId,
          state: "pending",
          revision: 0,
          changed: [],
        },
      },
      other: { about: app(id), mode: "default", plan: null },
      list: new Map([
        [planning, true],
        [other, false],
      ]),
      couldWrite: [false, true],
      left: { mode: "default", plan: "cancelled" },
      approve: "agent.plan_outdated",
      stranger: "agent.chat_not_found",
      notBound: "agent.invalid_request",
    });
  });

  it("stays as it was when the question that asks for Plan mode is refused, as a turn that may change things runs", async () => {
    const thinking = pausedReply(says("Let me think it over."), 5);
    const { builder, shown, start } = await aBuilder(
      says("Sure."),
      thinking.reply
    );
    const chat = await start();
    await builder.api.chats.send(chat, { text: "Why?", model });
    await thinking.reached;
    const planning = await outcome(
      builder.api.chats.send(chat, { text: "Plan it.", model, planMode: true })
    );
    const during = await shown(chat);
    thinking.release();
    await idle(builder, chat);
    const after = await shown(chat);

    expect({
      planning,
      modes: [during.mode, after.mode],
    }).toStrictEqual({ planning: "agent.busy", modes: ["default", "default"] });
  });
});

describe("approving a chat's plan", slow, () => {
  it("builds the latest plan once, however often it is pressed, each write over the one before, and leaves Plan mode", async () => {
    const setUp = await aBuilder();
    const { builder, id, stub, shown, start, ask, approve } = setUp;
    await personalChatsOf(
      builder.userId,
      plans("A board"),
      plans("A better board"),
      writes(id, "one.md", "one"),
      writes(id, "two.md", "two"),
      says("It's ready to try.")
    );
    const chat = await start({ planMode: true });
    const earlier = planOf(await shown(chat));
    await ask(chat, "Make it better.");
    const plan = planOf(await shown(chat));
    const outdated = await outcome(approve(chat, earlier));
    const pressed = await Promise.all([
      outcome(approve(chat, plan)),
      outcome(approve(chat, plan)),
    ]);
    await idle(builder, chat);
    // The same press again, its answer lost: nothing more is built.
    const again = await outcome(approve(chat, plan));
    await idle(builder, chat);
    const { messages } = await opened(stub, chat, builder.userId);
    const events = await vi.waitFor(async () => {
      const all = await allEvents();
      const approved = all.filter(
        ({ action, target }) =>
          action === "chat.plan_approved" && target?.id.includes(chat) === true
      );
      expect(approved).not.toHaveLength(0);
      return approved;
    });

    expect({
      outdated,
      pressed,
      again,
      plans: plansIn(messages).map(({ title }) => title),
      asked: messages.flatMap((message) =>
        message.role === "user" ? [message.text] : []
      ),
      files: await draftOf(builder, id, "one.md", "two.md"),
      binding: await shown(chat),
      events: events.map(({ actor, detail }) => ({ actor, detail })),
    }).toStrictEqual({
      outdated: "agent.plan_outdated",
      pressed: ["ok", "ok"],
      again: "ok",
      plans: ["A board", "A better board"],
      asked: ["Add a board.", "Make it better.", "Approved. Build it."],
      files: ["one", "two"],
      binding: {
        about: app(id),
        mode: "default",
        plan: { ...plan, state: "approved" },
      },
      events: [
        {
          actor: { type: "person", userId: builder.userId },
          detail: {
            app: id,
            plan: plan.callId,
            revision: 0,
            workspace: personalWorkspaceId(builder.userId),
          },
        },
      ],
    });
  });

  it("is refused once the draft changed, showing what did, until it is approved at the draft as it is now", async () => {
    const { builder, id, shown, start, approve } = await aBuilder();
    await personalChatsOf(
      builder.userId,
      plans("A board"),
      writes(id, "one.md", "one"),
      says("It's ready to try.")
    );
    const chat = await start({ planMode: true });
    const seen = planOf(await shown(chat));
    await changes(builder, id, "theirs.md");
    const moved = await outcome(approve(chat, seen));
    // From a page that hasn't heard what changed: refused the same.
    const unheard = await outcome(approve(chat, seen));
    const waiting = await shown(chat);
    const untouched = await draftOf(builder, id, "one.md", "theirs.md");
    await approve(chat, planOf(waiting));
    await idle(builder, chat);
    const { plan: after } = await shown(chat);

    expect({
      moved,
      unheard,
      waiting,
      untouched,
      files: await draftOf(builder, id, "one.md", "theirs.md"),
      after,
    }).toStrictEqual({
      moved: "agent.plan_draft_moved",
      unheard: "agent.plan_draft_moved",
      waiting: {
        about: app(id),
        mode: "plan",
        plan: {
          ...seen,
          revision: seen.revision + 1,
          changed: ["theirs.md"],
        },
      },
      untouched: [undefined, "theirs"],
      files: ["one", "theirs"],
      after: {
        ...seen,
        state: "approved",
        revision: seen.revision + 1,
      },
    });
  });

  it("is refused to someone who lost the App, while the agent works, and for a chat of anyone else's, approving nothing", async () => {
    const owner = await signedInApi(idp, "builder");
    const { id } = await owner.api.apps.create({ name: `Desk ${unique()}` });
    const { builder, stub } = await aBuilder();
    const thinking = pausedReply(says("Let me think it over."), 5);
    await personalChatsOf(builder.userId, plans("A desk"), thinking.reply);
    const member = { type: "person", id: builder.userId } as const;
    await owner.api.apps.members.add(id, { ...member, role: "builder" });
    const chat = crypto.randomUUID();
    await builder.api.chats.send(chat, {
      text: "Plan a desk.",
      model,
      about: app(id),
      planMode: true,
      start: { key: crypto.randomUUID(), title: "Desk" },
    });
    await idle(builder, chat);
    const { first } = await opened(stub, chat, builder.userId);
    const { callId: plan, revision } = planOf(first.binding ?? { plan: null });
    const approve = async (who: Person) =>
      await outcome(
        who.api.chats.approvePlan(chat, {
          plan,
          revision,
          text: "Build it.",
          model,
        })
      );
    const stranger = await approve(owner);
    await builder.api.chats.send(chat, { text: "Wait, why?", model });
    await thinking.reached;
    const busy = await approve(builder);
    thinking.release();
    await idle(builder, chat);
    await owner.api.apps.members.remove(id, member);
    const lost = await approve(builder);
    const { first: after } = await opened(stub, chat, builder.userId);

    expect({
      stranger,
      busy,
      lost,
      binding: after.binding,
    }).toStrictEqual({
      stranger: "agent.chat_not_found",
      busy: "agent.busy",
      lost: "app.not_found",
      binding: first.binding,
    });
  });

  it("starts its build, once, after a restart that came before it did and before its alarm was set, as its page opens", async () => {
    const { builder, id, stub, shown, start } = await aBuilder();
    await personalChatsOf(
      builder.userId,
      plans("A board"),
      writes(id, "one.md", "one"),
      says("It's ready to try.")
    );
    const chat = await start({ planMode: true });
    const plan = planOf(await shown(chat));
    const object = () => chatObjectOf(stub, chat);
    // As the approval leaves it, its object gone before its build starts.
    await runInDurableObject(object(), async (instance) => {
      const conversation = conversationIn(instance);
      conversation.binding.approve(
        {
          callId: plan.callId,
          revision: plan.revision,
          now: plan.revision,
          changed: [],
          question: { text: "Approved. Build it.", model },
        },
        () => {}
      );
      await Promise.resolve();
    });
    await restartObject(object());
    await shown(chat);
    await vi.waitFor(
      async () => {
        await expect(draftOf(builder, id, "one.md")).resolves.toStrictEqual([
          "one",
        ]);
      },
      { timeout: 30_000 }
    );
    await idle(builder, chat);
    const { messages } = await opened(stub, chat, builder.userId);

    expect(
      messages.flatMap((message) =>
        message.role === "user" ? [message.text] : []
      )
    ).toStrictEqual(["Add a board.", "Approved. Build it."]);
  });

  it("starts its build before the chat takes the mode its person chose meanwhile, which stands from then on", async () => {
    const { builder, id, stub, shown, start } = await aBuilder();
    await personalChatsOf(
      builder.userId,
      plans("A board"),
      writes(id, "one.md", "one"),
      says("It's ready to try.")
    );
    const chat = await start({ planMode: true });
    const plan = planOf(await shown(chat));
    // Approved, its build yet to start.
    await runInDurableObject(chatObjectOf(stub, chat), async (instance) => {
      conversationIn(instance).binding.approve(
        {
          callId: plan.callId,
          revision: plan.revision,
          now: plan.revision,
          changed: [],
          question: { text: "Approved. Build it.", model },
        },
        () => {}
      );
      await Promise.resolve();
    });
    await builder.api.chats.setMode(chat, "plan");
    await idle(builder, chat);
    const { mode } = await shown(chat);

    expect({
      steps: await stepsOf(stub, chat),
      file: await draftOf(builder, id, "one.md"),
      mode,
    }).toStrictEqual({ steps: ["wrote"], file: ["one"], mode: "plan" });
  });

  it("holds its build to the approval as its person continues it or asks it again, also after a restart that came as pi took it", async () => {
    const { builder, id, stub, shown, start, approve } = await aBuilder();
    let reached = 0;
    const steps = [
      plans("A board"),
      writes(id, "one.md", "one"),
      refused,
      // Continued, over its own write.
      writes(id, "two.md", "two"),
      refused,
      // Asked again, after someone else changed the draft.
      writes(id, "three.md", "three"),
      says("Paused: approve it again."),
    ];
    await answeringProvider(async () => {
      reached += 1;
      if (reached === 6) {
        await changes(builder, id, "theirs.md");
      }
      return steps[reached - 1];
    });
    const chat = await start({ planMode: true });
    await approve(chat, planOf(await shown(chat)));
    await idle(builder, chat);
    // What the object held had it stopped before it noted that pi has the
    // build: the question still owed.
    await runInDurableObject(chatObjectOf(stub, chat), (_object, state) => {
      state.storage.sql.exec(
        "UPDATE app_plan SET question = ?",
        JSON.stringify({ text: "Approved. Build it.", model })
      );
    });
    await restartObject(chatObjectOf(stub, chat));
    await builder.api.chats.continueTurn(chat, { model });
    await idle(builder, chat);
    await builder.api.chats.askAgain(chat, { model });
    await idle(builder, chat);
    const { plan, mode } = await shown(chat);
    const { messages } = await opened(stub, chat, builder.userId);

    expect({
      steps: await stepsOf(stub, chat),
      files: await draftOf(builder, id, "one.md", "two.md", "three.md"),
      paused: { mode, state: plan?.state, changed: plan?.changed },
      asked: messages.flatMap((message) =>
        message.role === "user" ? [message.text] : []
      ),
      // Its approval covers nothing more: asked again only once approved.
      again: await outcome(builder.api.chats.askAgain(chat, { model })),
    }).toStrictEqual({
      steps: ["wrote", "wrote", "paused"],
      files: ["one", "two", undefined],
      paused: { mode: "plan", state: "pending", changed: ["theirs.md"] },
      asked: ["Add a board.", "Approved. Build it.", "Approved. Build it."],
      again: "agent.plan_outdated",
    });
  });

  it("goes on over a write of its own whose end it wasn't told, and over no other of its chat's", async () => {
    const { id, shown, approved } = await aBuilder();
    const { chat, scope, runOf } = await approved();
    const untold = new BuildApi(
      {
        ...env,
        // SAFETY: a namespace steered keeps its namespace's shape.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        CHAT_SESSIONS: steeredObjects(env.CHAT_SESSIONS, {
          draftWritten: () => async () => {
            await Promise.reject(new Error("The chat's object is away."));
          },
        }) as Env["CHAT_SESSIONS"],
      },
      scope
    );
    const own = new BuildApi(env, scope);
    const write = async (by: BuildApi, path: string, revision: number) =>
      await outcome(by.write(id, { [path]: "text" }, { revision }));
    const wrote = [
      await write(untold, "one.md", 0),
      await write(own, "two.md", 1),
    ];
    // A turn from before the approval, its write late.
    const late = await runOf(crypto.randomUUID());
    const others = await write(new BuildApi(env, late), "late.md", 2);
    const after = await write(own, "three.md", 3);
    const { plan } = await shown(chat);

    expect({ wrote, others, after, changed: plan?.changed }).toStrictEqual({
      wrote: ["ok", "ok"],
      others: "ok",
      after: "agent.plan_paused",
      changed: ["late.md"],
    });
  });

  it("writes nothing over a change that lands as its own write is on its way, nor over a revision it read before its last", async () => {
    const { builder, id, shown, approved } = await aBuilder();
    const { chat, scope } = await approved();
    let changed = false;
    // Between what lets the write in and the write itself.
    const racing = new BuildApi(
      withBefore("codeRunOf", async () => {
        if (!changed) {
          changed = true;
          await changes(builder, id, "theirs.md");
        }
      }),
      scope
    );
    const first = await outcome(
      new BuildApi(env, scope).write(id, { "one.md": "one" }, { revision: 0 })
    );
    const stale = await outcome(
      new BuildApi(env, scope).write(id, { "one.md": "again" }, { revision: 0 })
    );
    const raced = await outcome(
      racing.write(id, { "two.md": "two" }, { revision: 1 })
    );
    const { mode, plan } = await shown(chat);

    expect({
      first,
      stale,
      raced,
      files: await draftOf(builder, id, "one.md", "two.md", "theirs.md"),
      paused: { mode, state: plan?.state, changed: plan?.changed },
    }).toStrictEqual({
      first: "ok",
      stale: "draft.conflict",
      raced: "agent.plan_paused",
      files: ["one", undefined, "theirs"],
      paused: { mode: "plan", state: "pending", changed: ["theirs.md"] },
    });
  });

  it("changes nothing more anywhere once its build is paused, what was on its way included, also once the plan is approved anew", async () => {
    const { builder, shown, approve, approved } = await aBuilder();
    const { chat, scope, pause } = await approved();
    const workflow = await builder.api.workflowResources.create(
      `intake-${unique()}`
    );
    const subject = { kind: "workflow", id: workflow.id } as const;
    const steered = { ...scope, targets: [...scope.targets, subject] };
    const before = await builder.api.drafts.get(subject);
    const title = `Stock ${unique()}`;
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Deals", version: "1" },
      servers: [{ url: "https://api.example.test/v1" }],
      paths: {
        "/deals": {
          get: {
            operationId: "listDeals",
            responses: { "200": { description: "The deals." } },
          },
        },
      },
    });
    // Paused once each was let in: as its turn and step are read, after
    // its checks and, from a spec, the tools it generates.
    const pausing = withBefore("codeRunOf", pause);
    const edited = await outcome(
      new WorkflowBuildApi(pausing, steered).write(
        workflow.id,
        JSON.stringify({ steps: [] }),
        { revision: before.revision }
      )
    );
    const connectors = {
      created: await outcome(new ConnectorBuildApi(env, steered).create(title)),
      fromSpec: await outcome(
        new ConnectorBuildApi(env, steered).fromSpec({
          title,
          spec,
          url: "https://api.example.test/openapi.json",
        })
      ),
    };
    await personalChatsOf(builder.userId, says("Built."));
    // Back to the draft as it is, which nobody changed after all.
    const waiting = await outcome(approve(chat, planOf(await shown(chat))));
    const anew = await outcome(approve(chat, planOf(await shown(chat))));
    await idle(builder, chat);
    const { state } = planOf(await shown(chat));
    const listed = await builder.api.clientConnectors.list();
    const after = await builder.api.drafts.get(subject);

    expect({
      edited,
      connectors,
      approved: { waiting, anew, state },
      late: await outcome(new ConnectorBuildApi(env, steered).create(title)),
      made: listed.filter((each) => each.title === title),
      revision: after.revision,
    }).toStrictEqual({
      edited: "agent.plan_paused",
      connectors: {
        created: "agent.plan_paused",
        fromSpec: "agent.plan_paused",
      },
      approved: {
        waiting: "agent.plan_draft_moved",
        anew: "ok",
        state: "approved",
      },
      late: "agent.plan_paused",
      made: [],
      revision: before.revision,
    });
  });

  it("makes and changes no connector once its build is paused as its write is on its way, after every lookup", async () => {
    const { builder, stub, approved } = await aBuilder();
    const { scope, pause } = await approved();
    const title = `Stock ${unique()}`;
    const existing = await builder.api.clientConnectors.create(title);
    const subject = { kind: "connector", id: existing.id } as const;
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Deals", version: "1" },
      servers: [{ url: "https://api.example.test/v1" }],
      paths: {
        "/deals": {
          get: {
            operationId: "listDeals",
            responses: { "200": { description: "The deals." } },
          },
        },
      },
    });
    // Paused once its new draft is kept, before its row lands.
    let staged = false;
    const stagedThenPaused: Env = {
      ...env,
      // SAFETY: a namespace steered keeps its namespace's shape.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      CONNECTOR_DRAFTS: steeredObjects(env.CONNECTOR_DRAFTS, {
        write:
          (own) =>
          async (...args) => {
            const written = await own(...args);
            if (!staged) {
              staged = true;
              await pause();
            }
            return written;
          },
      }) as Env["CONNECTOR_DRAFTS"],
    };
    const created = await outcome(
      new ConnectorBuildApi(stagedThenPaused, scope).fromSpec({
        title,
        spec,
        url: "https://api.example.test/openapi.json",
      })
    );
    // Fresh unpaused approval for the edit lookup race, so the call passes
    // initial admission and pauses only on the second lookup before writing.
    const {
      chat: editChat,
      scope: editScope,
      pause: pauseEdit,
    } = await approved();
    await chatObjectOf(stub, editChat).agentMade(builder.userId, subject);
    let pausedOnLookup = false;
    const edited = await outcome(
      new ConnectorBuildApi(
        withBeforeStatement(
          env,
          'select "draft_generation" from "client_connectors"',
          2,
          async () => {
            pausedOnLookup = true;
            await pauseEdit();
          }
        ),
        editScope
      ).write(existing.id, 0, { "connector.ts": "export {};\n" })
    );
    const listed = await builder.api.clientConnectors.list();

    expect({
      staged,
      pausedOnLookup,
      created,
      edited,
      made: listed.filter((each) => each.title === title).map(({ id }) => id),
      draft: await builder.api.drafts.files(subject),
    }).toStrictEqual({
      staged: true,
      pausedOnLookup: true,
      created: "agent.plan_paused",
      edited: "agent.plan_paused",
      made: [existing.id],
      draft: {},
    });
  });

  it("holds no App write once its build is paused, in the hold's own step", async () => {
    const { builder, stub, approved } = await aBuilder();
    const { chat, scope, pause } = await approved();
    const object = chatObjectOf(stub, chat);
    const hold = async (title: string) =>
      await outcome(
        object.holdAppCall(
          builder.userId,
          {
            agentId: scope.agentId,
            appId: crypto.randomUUID(),
            function: "notes.create",
            kind: "mutation",
            request: title,
            requestHash: await sha256Hex(title),
          },
          Date.now(),
          { runId: scope.runId, approved: scope.approved }
        )
      );
    const before = await hold("one");
    await pause();
    const after = await hold("two");
    const waiting = await object.heldAppCalls(
      builder.userId,
      "web",
      Date.now()
    );

    expect({
      before,
      after,
      waiting: waiting.map(({ request }) => request),
    }).toStrictEqual({
      before: "ok",
      after: "agent.plan_paused",
      waiting: ["one"],
    });
  });

  it("writes nothing through an App's function once its build is paused while its person's role is read for the write", async () => {
    const { builder, approved } = await aBuilder();
    const { scope, pause } = await approved();
    const { id } = await builder.api.apps.create({ name: `Notes ${unique()}` });
    const { version } = await commitApp(builder.api, id, notesFiles);
    await makeLive(env, await builder.api.whoami(), id, version);
    const release = await loadRelease(env, id, version);
    // The agent's write grant: what the App's sources are read for.
    await requestGranted(idp, builder, {
      subject: { type: "agent", agentId: scope.agentId },
      object: { type: "app", appId: id },
      actions: ["write"],
      binding: "NOTES",
    });
    const call = (title: string) =>
      JSON.stringify({
        reference: {
          name: "notes.create",
          kind: release.app.functions["notes.create"]?.kind,
        },
        args: { title },
      });
    const person = {
      userId: builder.userId,
      role: "builder" as const,
      teams: [],
    };
    const admitted = async () => {
      await admitEffect(env, scope);
    };
    // The App's sources are walked as the call is admitted, as it starts,
    // and as its write commits: paused as that last walk is on its way.
    const { result } = await callAppFunction(
      withBeforeStatement(env, "WITH frontier", 3, pause),
      person,
      id,
      call("raced"),
      "code_mode",
      { deadline: Date.now() + 30_000, stillAllowed: admitted }
    );
    const { result: titles } = await callAppFunction(
      env,
      person,
      id,
      JSON.stringify({
        reference: {
          name: "notes.titles",
          kind: release.app.functions["notes.titles"]?.kind,
        },
        args: {},
      }),
      "workflow"
    );

    expect({
      raced: result.ok ? "ok" : result.error.code,
      titles,
    }).toStrictEqual({
      raced: "agent.plan_paused",
      titles: { ok: true, value: [] },
    });
  });

  it("goes on over no write it can't show is its own: a draft another writer changes while the build finds none of its checkpoints", async () => {
    const { builder, id, shown, approved } = await aBuilder();
    const { chat, scope } = await approved();
    let changed = false;
    // Another writer's revision 1, as the build has read the draft's
    // checkpoints and found none, before it reads the draft's revision.
    const racing = new BuildApi(
      {
        ...env,
        // SAFETY: a namespace steered keeps its namespace's shape.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        APP_PREVIEWS: steeredObjects(env.APP_PREVIEWS, {
          checkpoints:
            (own) =>
            async (...args) => {
              const page = await own(...args);
              if (!changed && Array.isArray(page) && page.length === 0) {
                changed = true;
                await changes(builder, id, "theirs.md");
              }
              return page;
            },
        }) as Env["APP_PREVIEWS"],
      },
      scope
    );
    const raced = await outcome(
      racing.write(id, { "one.md": "one" }, { revision: 1 })
    );
    const { mode, plan } = await shown(chat);

    expect({
      changed,
      raced,
      files: await draftOf(builder, id, "one.md", "theirs.md"),
      paused: { mode, state: plan?.state },
    }).toStrictEqual({
      changed: true,
      raced: "agent.plan_paused",
      files: [undefined, "theirs"],
      paused: { mode: "plan", state: "pending" },
    });
  });

  it("keeps an approved build owed through a start that fails short of a refusal, and starts it once that passes", async () => {
    const { builder, id, stub, shown, start } = await aBuilder();
    await personalChatsOf(
      builder.userId,
      plans("A board"),
      writes(id, "one.md", "one"),
      says("It's ready to try.")
    );
    const chat = await start({ planMode: true });
    const plan = planOf(await shown(chat));
    const object = () => chatObjectOf(stub, chat);
    // Approved, its build yet to start, which fails once as its turn is
    // set up: its store away for a moment.
    await runInDurableObject(object(), async (instance) => {
      const conversation = conversationIn(instance);
      conversation.binding.approve(
        {
          callId: plan.callId,
          revision: plan.revision,
          now: plan.revision,
          changed: [],
          question: { text: "Approved. Build it.", model },
        },
        () => {}
      );
      const own = conversation.turnChat.bind(conversation);
      conversation.turnChat = async () => {
        conversation.turnChat = own;
        await Promise.resolve();
        throw new Error("The chat's store is away.");
      };
      await Promise.resolve();
    });
    const failed = await outcome(builder.api.chats.setMode(chat, "plan"));
    const owed = await runInDurableObject(object(), (instance) =>
      conversationIn(instance).binding.owedBuild()
    );
    const waiting = planOf(await shown(chat)).state;
    await builder.api.chats.setMode(chat, "plan");
    await idle(builder, chat);
    const { mode: after } = await shown(chat);

    expect({
      failed,
      owed: owed?.question.text,
      waiting,
      file: await draftOf(builder, id, "one.md"),
      after,
    }).toStrictEqual({
      failed: "agent.busy",
      owed: "Approved. Build it.",
      waiting: "approved",
      file: ["one"],
      after: "plan",
    });
  });

  it("keeps an approved build owed through coded transient guard and storage failures, while a permanent refusal returns the plan to pending", async () => {
    const { builder, id, stub, shown, start } = await aBuilder();
    await personalChatsOf(
      builder.userId,
      plans("A board"),
      writes(id, "one.md", "one"),
      says("It's ready to try.")
    );
    const chat = await start({ planMode: true });
    const plan = planOf(await shown(chat));
    const object = () => chatObjectOf(stub, chat);
    const failOnceWith = async (
      code: "agent.turn_unchecked" | "agent.turn_lost"
    ) => {
      await runInDurableObject(object(), async (instance) => {
        const conversation = conversationIn(instance);
        const own = conversation.turnChat.bind(conversation);
        conversation.turnChat = async () => {
          conversation.turnChat = own;
          await Promise.resolve();
          throw agentErrors.create(code);
        };
        await Promise.resolve();
      });
    };
    await runInDurableObject(object(), (instance) => {
      conversationIn(instance).binding.approve(
        {
          callId: plan.callId,
          revision: plan.revision,
          now: plan.revision,
          changed: [],
          question: { text: "Approved. Build it.", model },
        },
        () => {}
      );
    });
    // Coded transient guard failure (`agent.turn_unchecked`) leaves the build owed.
    await failOnceWith("agent.turn_unchecked");
    const first = await outcome(builder.api.chats.setMode(chat, "plan"));
    const owedAfterUnchecked = await runInDurableObject(
      object(),
      (instance) => conversationIn(instance).binding.owedBuild()?.question.text
    );
    // Coded transient storage failure (`agent.turn_lost`) before acceptance also leaves it owed.
    await failOnceWith("agent.turn_lost");
    const second = await outcome(builder.api.chats.setMode(chat, "plan"));
    const owedAfterLost = await runInDurableObject(
      object(),
      (instance) => conversationIn(instance).binding.owedBuild()?.question.text
    );
    const waiting = planOf(await shown(chat)).state;
    await builder.api.chats.setMode(chat, "plan");
    await idle(builder, chat);

    // Permanent refusal clears the owed build and returns the plan to pending.
    await personalChatsOf(builder.userId, plans("Second board"));
    const secondChat = await start({ planMode: true });
    const secondPlan = planOf(await shown(secondChat));
    const secondObject = () => chatObjectOf(stub, secondChat);
    await runInDurableObject(secondObject(), async (instance) => {
      const conversation = conversationIn(instance);
      conversation.binding.approve(
        {
          callId: secondPlan.callId,
          revision: secondPlan.revision,
          now: secondPlan.revision,
          changed: [],
          question: { text: "Approved. Build it.", model },
        },
        () => {}
      );
      const own = conversation.turnChat.bind(conversation);
      conversation.turnChat = async () => {
        conversation.turnChat = own;
        await Promise.resolve();
        throw agentErrors.create("agent.chat_full");
      };
      await Promise.resolve();
    });
    const afterRefusal = await outcome(
      builder.api.chats.setMode(secondChat, "plan")
    );
    const owedAfterRefusal = await runInDurableObject(
      secondObject(),
      (instance) => conversationIn(instance).binding.owedBuild()
    );
    const planAfterRefusal = planOf(await shown(secondChat)).state;

    expect({
      first,
      owedAfterUnchecked,
      second,
      owedAfterLost,
      waiting,
      file: await draftOf(builder, id, "one.md"),
      afterRefusal,
      owedAfterRefusal,
      planAfterRefusal,
    }).toStrictEqual({
      first: "agent.busy",
      owedAfterUnchecked: "Approved. Build it.",
      second: "agent.busy",
      owedAfterLost: "Approved. Build it.",
      waiting: "approved",
      file: ["one"],
      afterRefusal: "ok",
      owedAfterRefusal: undefined,
      planAfterRefusal: "pending",
    });
  });

  it("pauses its build once someone else changes the draft under it, writing nothing more over them, until it is approved again", async () => {
    const { builder, id, stub, shown, start, approve } = await aBuilder();
    const { id: another } = await builder.api.apps.create({
      name: `Orders ${unique()}`,
    });
    const steps = [
      plans("A board"),
      writes(id, "one.md", "one"),
      writes(id, "two.md", "two"),
      // Told it is paused, it tries all the same: again, and elsewhere.
      writes(id, "two.md", "two"),
      writes(another, "two.md", "two"),
      says("Paused: approve it again."),
      writes(id, "two.md", "two, approved"),
      says("It's ready to try."),
    ];
    await answeringProvider(async (requests) => {
      if (requests.length === 3) {
        // Between the build's first write and its second.
        await changes(builder, id, "theirs.md");
      }
      return steps[requests.length - 1];
    });
    const chat = await start({ planMode: true });
    const plan = planOf(await shown(chat));
    await approve(chat, plan);
    await idle(builder, chat);
    const results = await codeResults(stub, chat);
    const paused = await shown(chat);
    const files = await draftOf(builder, id, "one.md", "two.md", "theirs.md");
    await approve(chat, planOf(paused));
    await idle(builder, chat);

    expect({
      wrote: results.map(({ isError }) => !isError),
      told: results
        .slice(1)
        .map(({ text }) => text.includes("approve the plan again to go on")),
      paused,
      files,
      another: await draftOf(builder, another, "two.md"),
      again: await draftOf(builder, id, "one.md", "two.md", "theirs.md"),
    }).toStrictEqual({
      wrote: [true, false, false, false],
      told: [true, true, true],
      paused: {
        about: app(id),
        mode: "plan",
        plan: { ...plan, revision: 2, changed: ["theirs.md"] },
      },
      files: ["one", undefined, "theirs"],
      another: [undefined],
      again: ["one", "two, approved", "theirs"],
    });
  });
});

describe("a change made from a draft that moved", slow, () => {
  it("is refused, the other chat's kept, and lands once it was read again", async () => {
    const { builder, id, stub, start } = await aBuilder();
    const first = await start();
    const over = (text: string, revision: string) =>
      codeStep(
        `await tools.buildWrite({ app: ${JSON.stringify(id)}, changes: { "notes.md": ${JSON.stringify(text)} }, revision: ${revision} }); return "wrote";`
      );
    const now = `(await tools.buildFiles({ app: ${JSON.stringify(id)} })).revision`;
    const { revision } = await builder.api.drafts.get(app(id));
    await personalChatsOf(
      builder.userId,
      over("from the second chat", now),
      says("Done."),
      // The first chat read the draft before the second wrote it.
      over("from the first chat", String(revision)),
      over("from both", now),
      says("Done.")
    );
    const second = await start();
    const between = await draftOf(builder, id, "notes.md");
    await builder.api.chats.send(first, { text: "Note it.", model });
    await idle(builder, first);
    const [stale, reread] = await codeResults(stub, first);
    const seconds = await codeResults(stub, second);

    expect({
      second: seconds.map(({ isError }) => isError),
      between,
      stale: {
        failed: stale?.isError,
        // Told it moved, and nothing retried for it.
        moved: stale?.text.includes("changed this at the same time"),
      },
      reread: reread?.isError,
      after: await draftOf(builder, id, "notes.md"),
    }).toStrictEqual({
      second: [false],
      between: ["from the second chat"],
      stale: { failed: true, moved: true },
      reread: false,
      after: ["from both"],
    });
  });
});

describe("an App its person lost as the turn ran", slow, () => {
  it.each([["their access"], ["the App"]])(
    "is read and written no more from the next call on, also past a restart, the chat readable still, once %s is gone",
    async (gone) => {
      const owner = await signedInApi(idp, "builder");
      const { builder, stub } = await aBuilder();
      const { id } = await owner.api.apps.create({ name: `Desk ${unique()}` });
      const member = { type: "person", id: builder.userId } as const;
      await owner.api.apps.members.add(id, { ...member, role: "builder" });
      const chat = crypto.randomUUID();
      const held = Promise.withResolvers<null>();
      const steps = [
        writes(id, "one.md", "one"),
        writes(id, "two.md", "two"),
        reads(id),
        writes(id, "three.md", "three"),
        says("I can't reach it."),
      ];
      let at = 0;
      let restarted = false;
      await answeringProvider(async () => {
        if (at === 1) {
          if (gone === "the App") {
            await owner.api.apps.archive(id);
            await owner.api.apps.delete(id);
          } else {
            await owner.api.apps.members.remove(id, member);
          }
        }
        if (at === 2 && !restarted) {
          // This request goes with the restart, and is made again after it.
          restarted = true;
          held.resolve(null);
          return await Promise.withResolvers<never>().promise;
        }
        at += 1;
        return steps[at - 1];
      });
      await builder.api.chats.send(chat, {
        text: "Add notes.",
        model,
        about: app(id),
        start: { key: crypto.randomUUID(), title: "Desk" },
      });
      await held.promise;
      await restartObject(chatObjectOf(stub, chat));
      await vi.waitFor(
        async () => {
          await runDurableObjectAlarm(chatObjectOf(stub, chat));
          expect(at).toBe(steps.length);
        },
        { timeout: 60_000 }
      );
      await idle(builder, chat);
      const results = await codeResults(stub, chat);
      const { first, messages } = await opened(stub, chat, builder.userId);

      expect({
        wrote: results.map(({ isError }) => !isError),
        // As its owner finds it, where it is there still.
        files:
          gone === "the App"
            ? null
            : await draftOf(owner, id, "one.md", "two.md", "three.md"),
        said: messages.flatMap((message) =>
          message.role === "user" ||
          (message.role === "assistant" && message.text !== "")
            ? [message.text]
            : []
        ),
        about: first.binding?.about,
      }).toStrictEqual({
        wrote: [true, false, false, false],
        files: gone === "the App" ? null : ["one", undefined, undefined],
        said: ["Add notes.", "I can't reach it."],
        about: app(id),
      });
    }
  );
});
