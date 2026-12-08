import type { ChatMessage, ChatPlan } from "@grasp-os/shared/chat";
import type { DraftBuild, DraftTold } from "@grasp-os/shared/drafts";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { draftWatch } from "../src/durable-objects.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import {
  chatObjectOf,
  codeStep,
  model,
  pausedReply,
  personalChatsOf,
  refusingCallsOf,
  says,
  steeredObjects,
  toolStep,
} from "./agent-chat.ts";
import { followedChat } from "./chat-follow.ts";
import { openTab, restartChat, wakeChat, writing } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import type { ProviderReply } from "./model-provider.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// Where a chat's agent building a workflow stands, as the workflow's own
// draft object keeps it (draft-store.ts `build`) and tells its pages:
// being built from the turn Build it starts, or the turn whose agent
// writes the draft, until that turn is over, or the chat is gone. The chat
// keeps each telling owed in the same write as what made it owed and
// tells it, in order, until the object took it. What could go wrong: a
// build left open for good, its page setting up forever, once its turn
// ended while the chat's object restarted, the chat gave its turn up and
// its end couldn't be told, the chat was deleted while it couldn't be
// told, or a build's start reached the object after its end; or one ended
// by what another chat does, or an earlier turn's end told late. With
// it, whether a draft of the workflow ever passed with a step at least
// (`ready`), kept for good, after which no build opens; and a build
// opened again only by the chat that built it, asked about it again (its
// Try again), while it was never ready. The model provider is the one
// outside system, faked; the clock is moved on for an alarm's retry.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const invoicePlan = {
  parts: [
    {
      kind: "workflow",
      name: "Invoice check",
      does: "Checks each invoice that comes in.",
    },
  ],
  who: "Just me",
} as const satisfies ChatPlan;

/** A definition of `steps` that passes its check. */
const definitionOf = (steps: unknown[]): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: { kind: "object", fields: { who: { kind: "string" } } },
    returns: { kind: "object", fields: { status: { kind: "string" } } },
    result: { status: "done" },
    steps,
  });

/** A definition that passes its check and does something. */
const passing = definitionOf([{ id: "pause", type: "wait", for: "1 second" }]);

/** A definition that passes its check and does nothing. */
const empty = definitionOf([]);

/** Code that writes `source` as workflow `id`'s draft, over the revision it reads. */
const writes = (id: string, source: string): string =>
  `export default async (self, env) => {
    const started = await env.workflowBuildDraft({ workflow: ${JSON.stringify(id)} });
    await env.editWorkflow({ workflow: ${JSON.stringify(id)}, source: ${JSON.stringify(source)}, revision: started.revision });
    return "written";
  };`;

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

/** Where the build of `subject` stands, as its builder's page reads it. */
const buildIn = async (
  person: Person,
  subject: { kind: "workflow"; id: string }
): Promise<DraftBuild | undefined> => {
  const { build } = await person.api.drafts.get(subject);
  return build;
};

/** The plan the chat's agent proposed, as its page reads it. */
const plannedIn = async (
  stub: WorkspaceStub,
  chatId: string,
  personId: string
): Promise<string> => {
  const { frames } = await followedChat(chatObjectOf(stub, chatId), personId);
  await expect.poll(() => frames.length).toBeGreaterThan(0);
  const planned = frames
    .flatMap(({ messages }): ChatMessage[] => messages)
    .findLast(
      (message) => message.role === "assistant" && message.planned !== undefined
    );
  if (planned?.role !== "assistant" || planned.planned === undefined) {
    throw new Error("The agent proposed no plan.");
  }
  return planned.planned.callId;
};

/**
 * A builder's chat whose agent proposed a workflow, whose Build it made
 * it (inside `around`), its turn answered by `building` and the rest of
 * `replies`: the workflow, and where its build stands as its page reads
 * it.
 */
const builtFromPlanWith = async (
  around: <T>(build: () => Promise<T>) => Promise<T>,
  building: ProviderReply,
  ...replies: ProviderReply[]
) => {
  const builder = await signedInApi(idp, "builder");
  const chats = await personalChatsOf(
    builder.userId,
    toolStep("proposePlan", invoicePlan),
    building,
    ...replies
  );
  const chat = await startedChat(builder, "Something new");
  await builder.api.chats.send(chat.id, {
    text: "Check each invoice that comes in.",
    model,
  });
  await idle(builder, chat.id);
  const plan = await plannedIn(chats.stub, chat.id, builder.userId);
  const made = await around(
    async () =>
      await builder.api.chats.build(chat.id, {
        plan,
        text: "Build it",
        model,
      })
  );
  const subject = { kind: "workflow", id: made.workflow?.id ?? "" } as const;
  const buildOf = async () => await buildIn(builder, subject);
  return { ...chats, builder, chat, subject, buildOf };
};

/**
 * The drafts' objects refuse `method` from now until `restore`, as when
 * they are out of reach: `refused` waits for the first refusal. (Counted,
 * not settled from the refusal: what awaits a promise an object settled
 * goes on in that object's context.)
 */
const refusing = (method: "startBuild" | "endBuild") => {
  const { DRAFT_WATCHES: watches } = env;
  let count = 0;
  Reflect.set(
    env,
    "DRAFT_WATCHES",
    steeredObjects(watches, {
      [method]: () => async () => {
        await Promise.resolve();
        count += 1;
        throw new Error(`${method} is away`);
      },
    })
  );
  return {
    refused: async () => {
      await vi.waitFor(
        () => {
          expect(count).toBeGreaterThan(0);
        },
        { timeout: 20_000, interval: 20 }
      );
    },
    restore: () => {
      Reflect.set(env, "DRAFT_WATCHES", watches);
    },
  };
};

/**
 * Runs the alarm of `stub`'s object as the runtime would `ms` from now,
 * the clock moved on that far for it.
 */
const alarmAfter = async (
  stub: Parameters<typeof runDurableObjectAlarm>[0],
  ms: number
): Promise<void> => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });
  try {
    await runDurableObjectAlarm(stub);
  } finally {
    vi.useRealTimers();
  }
};

/** Longer than any pause before a telling or a deletion is tried again. */
const retriesDue = 20 * 60 * 1000;

/** Settles once a page following `subject`'s draft is told of revision `revision`. */
const toldRevision = async (
  person: Person,
  subject: { kind: "workflow"; id: string },
  revision: number
): Promise<void> => {
  const told = Promise.withResolvers<boolean>();
  await person.api.drafts.watch(
    subject,
    Object.assign(
      ({ revision: at }: DraftTold) => {
        if (at >= revision) {
          told.resolve(true);
        }
      },
      {
        [Symbol.dispose]: () => {
          // Followed for the test's length.
        },
      }
    )
  );
  await told.promise;
};

/** As `builtFromPlanWith`, Build it as it is. */
const builtFromPlan = async (
  building: ProviderReply,
  ...replies: ProviderReply[]
) =>
  await builtFromPlanWith(async (build) => await build(), building, ...replies);

/** Waits until the build reads `build`. */
const reads = async (
  buildOf: () => Promise<DraftBuild | undefined>,
  build: DraftBuild
): Promise<DraftBuild | undefined> =>
  await vi.waitFor(
    async () => {
      const now = await buildOf();
      expect(now).toStrictEqual(build);
      return now;
    },
    { timeout: 20_000, interval: 20 }
  );

describe(
  "a workflow's build, as its draft keeps it",
  { timeout: 120_000 },
  () => {
    it("is open from the turn Build it starts until it is over, and its page following the draft is told both", async () => {
      const cut = pausedReply(says("Drawing the invoice check now."), 3);
      const { builder, chat, subject, buildOf } = await builtFromPlan(
        cut.reply
      );
      const heard: (DraftBuild | undefined)[] = [];
      await builder.api.drafts.watch(
        subject,
        Object.assign(
          ({ build }: DraftTold) => {
            heard.push(build);
          },
          {
            [Symbol.dispose]: () => {
              // Followed for the test's length.
            },
          }
        )
      );

      const building = await reads(buildOf, { ended: false, ready: false });
      cut.release();
      await idle(builder, chat.id);
      const over = await reads(buildOf, { ended: true, ready: false });
      await vi.waitFor(
        () => {
          expect(heard.at(-1)).toStrictEqual({ ended: true, ready: false });
        },
        { timeout: 20_000, interval: 20 }
      );

      expect({ building, over, heard: heard.at(0) }).toStrictEqual({
        building: { ended: false, ready: false },
        over: { ended: true, ready: false },
        heard: { ended: false, ready: false },
      });
    });

    it("stays open while another chat of its builder's asks and answers a question", async () => {
      const cut = pausedReply(says("Drawing the invoice check now."), 3);
      const { builder, chat, buildOf, newChat } = await builtFromPlan(
        cut.reply,
        says("Invoices come in by email.")
      );
      await reads(buildOf, { ended: false, ready: false });

      const { chat: other } = await newChat();
      await builder.api.chats.send(other.id, {
        text: "How do invoices come in?",
        model,
      });
      await idle(builder, other.id);
      const asked = await buildOf();
      cut.release();
      await idle(builder, chat.id);

      expect({
        asked,
        over: await reads(buildOf, { ended: true, ready: false }),
      }).toStrictEqual({
        asked: { ended: false, ready: false },
        over: { ended: true, ready: false },
      });
    });

    it("ends once the turn is over after its chat's object restarted mid-turn", async () => {
      const cut = pausedReply(says("Drawing the invoice check now."), 3);
      const { builder, chat, buildOf, provider } = await builtFromPlan(
        cut.reply,
        says("Drawn again.")
      );
      const building = await reads(buildOf, { ended: false, ready: false });

      // The model answering Build it, its answer begun.
      const tab = await openTab(builder.api.chats, chat.id);
      await writing(tab, "Dra");
      await restartChat(builder, chat.id);
      await vi.waitFor(
        () => {
          // The restart ends the request it had out.
          expect(
            provider.requests.some(({ signal }) => signal.aborted)
          ).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      cut.release();
      // Nothing calls it: its alarm wakes it, as the runtime would.
      await wakeChat(builder, chat.id);
      await idle(builder, chat.id);

      expect({
        building,
        over: await reads(buildOf, { ended: true, ready: false }),
      }).toStrictEqual({
        building: { ended: false, ready: false },
        over: { ended: true, ready: false },
      });
    });

    it("ends once the chat gave up the turn, its end told from the chat's alarm after the workflow's draft couldn't be told", async () => {
      const cut = pausedReply(says("Drawing the invoice check now."), 3);
      const { builder, chat, stub, buildOf } = await builtFromPlan(cut.reply);
      const building = await reads(buildOf, { ended: false, ready: false });
      const object = () => chatObjectOf(stub, chat.id);
      // The turn dies with its object, and pi can't be opened again: what
      // six opens a reset cut short leave.
      await restartChat(builder, chat.id);
      await runInDurableObject(object(), (_instance, state) => {
        state.storage.kv.put("failedOpens", 6);
      });
      const ends = refusing("endBuild");
      let untold: DraftBuild | undefined;
      try {
        // Its alarm gives the turn up.
        await runDurableObjectAlarm(object());
        await ends.refused();
        untold = await buildOf();
      } finally {
        ends.restore();
      }
      await alarmAfter(object(), retriesDue);

      expect({ building, untold, over: await buildOf() }).toStrictEqual({
        building: { ended: false, ready: false },
        untold: { ended: false, ready: false },
        over: { ended: true, ready: false },
      });
      cut.release();
    });

    it("ends once its chat is deleted, the end refused until the deletion tries again, the workflow never kept as the chat's work", async () => {
      const cut = pausedReply(says("I'll need more on the invoices first."), 3);
      // The chat's object refuses to keep what Build it made: the turn
      // alone knows it builds the workflow.
      const { builder, chat, stub, buildOf } = await builtFromPlanWith(
        async (build) => {
          const { CHAT_SESSIONS: sessions } = env;
          Reflect.set(
            env,
            "CHAT_SESSIONS",
            refusingCallsOf(sessions, "keepMade")
          );
          try {
            return await build();
          } finally {
            Reflect.set(env, "CHAT_SESSIONS", sessions);
          }
        },
        cut.reply
      );
      await reads(buildOf, { ended: false, ready: false });
      const ends = refusing("endBuild");
      let untold: DraftBuild | undefined;
      let deleting: DraftBuild | undefined;
      try {
        cut.release();
        await ends.refused();
        await idle(builder, chat.id);
        untold = await buildOf();
        // Its deletion's first try, refused while the end can't be told.
        await builder.api.chats.remove(chat.id);
        deleting = await buildOf();
      } finally {
        ends.restore();
      }
      // Its person's object tries the deletion again from its alarm.
      await alarmAfter(stub, retriesDue);

      expect({ untold, deleting, gone: await buildOf() }).toStrictEqual({
        untold: { ended: false, ready: false },
        deleting: { ended: false, ready: false },
        gone: { ended: true, ready: false },
      });
    });

    it("ends after its start, told again once the workflow's draft couldn't take it, never before", async () => {
      const cut = pausedReply(says("Drawing the invoice check now."), 3);
      let starts: ReturnType<typeof refusing> | undefined;
      const { builder, chat, stub, buildOf } = await builtFromPlanWith(
        async (build) => {
          starts = refusing("startBuild");
          return await build();
        },
        cut.reply
      );
      let unstarted: DraftBuild | undefined;
      try {
        await starts?.refused();
        cut.release();
        await idle(builder, chat.id);
        // Its end waits behind the start the object couldn't take.
        unstarted = await buildOf();
      } finally {
        starts?.restore();
      }
      await alarmAfter(chatObjectOf(stub, chat.id), retriesDue);

      expect({ unstarted, over: await buildOf() }).toStrictEqual({
        unstarted: undefined,
        over: { ended: true, ready: false },
      });
    });

    it("is taken over by its chat's next turn, an earlier turn's end told late changing nothing, and never by another chat's", async () => {
      const builder = await signedInApi(idp, "builder");
      const made = await builder.api.workflowResources.create(
        `invoices-${unique()}`
      );
      const { id, newChat } = await personalChatsOf(builder.userId);
      const { chat } = await newChat();
      const { chat: other } = await newChat();
      const ours = { workspaceId: id, chatId: chat.id };
      const theirs = { workspaceId: id, chatId: other.id };
      const object = () => draftWatch(env, made.id);
      const buildOf = async () =>
        await buildIn(builder, { kind: "workflow", id: made.id });
      // Turn 1 opened it; a restart lost it, and turn 2 of the same chat
      // builds it now.
      await object().startBuild(ours, "turn-1");
      await object().startBuild(ours, "turn-2");
      // Turn 1's end, told late.
      await object().endBuild(ours, "turn-1");
      const late = await buildOf();
      // Another chat's turn, while it is open.
      await object().startBuild(theirs, "turn-3");
      await object().endBuild(theirs, "turn-3");
      const another = await buildOf();
      await object().endBuild(ours, "turn-2");

      expect({ late, another, over: await buildOf() }).toStrictEqual({
        late: { ended: false, ready: false },
        another: { ended: false, ready: false },
        over: { ended: true, ready: false },
      });
    });

    it("is open while a chat's agent writes the workflow's draft, Build it or not, until its turn is over", async () => {
      const builder = await signedInApi(idp, "builder");
      const made = await builder.api.workflowResources.create(
        `invoices-${unique()}`
      );
      const subject = { kind: "workflow", id: made.id } as const;
      const write = `export default async (self, env) => {
      const started = await env.workflowBuildDraft({ workflow: ${JSON.stringify(made.id)} });
      await env.editWorkflow({ workflow: ${JSON.stringify(made.id)}, source: "{}", revision: started.revision });
      return "written";
    };`;
      const cut = pausedReply(says("Written, checking it now."), 3);
      const { newChat } = await personalChatsOf(
        builder.userId,
        codeStep(write),
        cut.reply
      );
      const { chat } = await newChat();
      const buildOf = async () => await buildIn(builder, subject);
      const before = await buildOf();

      await builder.api.chats.send(chat.id, {
        text: "Draw the invoice check.",
        model,
      });
      const written = await reads(buildOf, { ended: false, ready: false });
      cut.release();
      await idle(builder, chat.id);

      expect({
        before,
        writing: written,
        over: await reads(buildOf, { ended: true, ready: false }),
      }).toStrictEqual({
        before: undefined,
        writing: { ended: false, ready: false },
        over: { ended: true, ready: false },
      });
    });

    it("isn't ready for a draft that passes with no step in it", async () => {
      const builder = await signedInApi(idp, "builder");
      const made = await builder.api.workflowResources.create(
        `invoices-${unique()}`
      );
      const { newChat } = await personalChatsOf(
        builder.userId,
        codeStep(writes(made.id, empty)),
        says("It's drawn.")
      );
      const { chat } = await newChat();
      await builder.api.chats.send(chat.id, {
        text: "Draw the invoice check.",
        model,
      });
      await idle(builder, chat.id);

      await expect(
        reads(
          async () => await buildIn(builder, { kind: "workflow", id: made.id }),
          { ended: true, ready: false }
        )
      ).resolves.toStrictEqual({ ended: true, ready: false });
    });

    it("opens no build once a draft of it passed, as nothing reads one after: a later change that leaves it not passing shows ready all along", async () => {
      const cut = pausedReply(says("Changing it now."), 3);
      const builder = await signedInApi(idp, "builder");
      const made = await builder.api.workflowResources.create(
        `invoices-${unique()}`
      );
      const subject = { kind: "workflow", id: made.id } as const;
      const { newChat } = await personalChatsOf(
        builder.userId,
        codeStep(writes(made.id, passing)),
        says("It's drawn."),
        codeStep(writes(made.id, "{}")),
        cut.reply
      );
      const { chat } = await newChat();
      const buildOf = async () => await buildIn(builder, subject);

      await builder.api.chats.send(chat.id, {
        text: "Draw the invoice check.",
        model,
      });
      await idle(builder, chat.id);
      const drawn = await reads(buildOf, { ended: true, ready: true });
      await builder.api.chats.send(chat.id, {
        text: "Now check the amount too.",
        model,
      });
      // Its agent wrote the change, its turn still under way.
      await toldRevision(builder, subject, 2);
      const changing = await buildOf();
      cut.release();
      await idle(builder, chat.id);

      expect({ drawn, changing, over: await buildOf() }).toStrictEqual({
        drawn: { ended: true, ready: true },
        changing: { ended: true, ready: true },
        over: { ended: true, ready: true },
      });
    });

    it("opens again when the chat that built it is asked about it once its build ended without a draft that passes, never from another chat", async () => {
      const again = pausedReply(says("Trying again."), 3);
      const { builder, chat, subject, buildOf, newChat } = await builtFromPlan(
        says("I couldn't draw this one."),
        says("It's a check of each invoice."),
        again.reply
      );
      await idle(builder, chat.id);
      const failed = await reads(buildOf, { ended: true, ready: false });
      // Another chat asked about it, on its page: nothing opens.
      const { chat: other } = await newChat();
      await builder.api.chats.send(other.id, {
        text: "What does this do?",
        model,
        subject,
      });
      await idle(builder, other.id);
      const asked = await buildOf();
      // Try again, in the chat that built it.
      await builder.api.chats.send(chat.id, {
        text: "Try again to set up Invoice check.",
        model,
        subject,
      });
      const trying = await reads(buildOf, { ended: false, ready: false });
      again.release();
      await idle(builder, chat.id);

      expect({
        failed,
        asked,
        trying,
        over: await reads(buildOf, { ended: true, ready: false }),
      }).toStrictEqual({
        failed: { ended: true, ready: false },
        asked: { ended: true, ready: false },
        trying: { ended: false, ready: false },
        over: { ended: true, ready: false },
      });
    });
  }
);
