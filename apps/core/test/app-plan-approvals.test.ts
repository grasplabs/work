import type {
  ChatAppPlanned,
  ChatMessage,
  ChatPlanStanding,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { BuildApi } from "../src/agent-builds.ts";
import { ConnectorBuildApi } from "../src/agent-connector-build.ts";
import type { AgentScope } from "../src/agent-scope.ts";
import { WorkflowBuildApi } from "../src/agent-workflow-build.ts";
import { appDraftedAt } from "../src/app-drafted.ts";
import { writeToObject } from "../src/object-drafts.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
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
import { allEvents } from "./audit-events.ts";
import { followedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// A chat's mode, the plan its person approves and the build of it, kept
// and checked in the chat's own object (chat-binding.ts). Threat model,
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
    const general = await stub.createChat("Questions", userId);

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
            await owner.api.apps.remove(id);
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
