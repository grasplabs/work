import type { ChatMessage, ChatPlan } from "@grasp-os/shared/chat";
import type { DraftBuild, DraftTold } from "@grasp-os/shared/drafts";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { draftWatch } from "../src/durable-objects.ts";
import {
  chatObjectOf,
  codeStep,
  model,
  pausedReply,
  personalChatsOf,
  refusingCallsOf,
  says,
  setObjectEnv,
  steeredObjects,
  toolStep,
} from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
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
// tells it the end when it can; while a build is open, the draft's object
// asks the chat besides whether that turn still runs, 30 seconds after it
// opened and every minute after, and ends it once not. What could go
// wrong: a build left open for good, its page setting up forever, once its
// turn ended while the chat's object restarted, its end couldn't be told,
// it opened for a turn its chat never ran or had over already, or the
// chat was deleted before its agent wrote anything; one ended by what
// another chat does, or while its turn still runs. With it, whether a
// draft of the workflow ever passed with a step at least (`ready`), kept
// for good, so a later build is a change like any other; and a build
// opened again only by the chat that built it, asked about it again (its
// Try again), while it was never ready. The model provider is the one
// outside system, faked; the clock is moved on for the object's checks.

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
 * Runs workflow `id`'s draft object's alarm `ms` from now, as the runtime
 * wakes it then: whether one was set.
 */
const alarmAfter = async (id: string, ms: number): Promise<boolean> => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });
  try {
    return await runDurableObjectAlarm(draftWatch(env, id));
  } finally {
    vi.useRealTimers();
  }
};

/** How long from now workflow `id`'s draft object is woken next; null for not at all. */
const alarmIn = async (id: string): Promise<number | null> => {
  const at = await runInDurableObject(
    draftWatch(env, id),
    async (_object, state) => await state.storage.getAlarm()
  );
  return at === null ? null : at - Date.now();
};

/** The builds' ends `stub`'s chat `chatId` tells the drafts' objects, refused until `restore`. */
const endsRefused = async (stub: WorkspaceStub, chatId: string) => {
  let refused = 0;
  const restore = await setObjectEnv(chatObjectOf(stub, chatId), {
    DRAFT_WATCHES: steeredObjects(env.DRAFT_WATCHES, {
      endBuild: () => async () => {
        await Promise.resolve();
        refused += 1;
        throw new Error("endBuild is away");
      },
    }),
  });
  return { refused: () => refused, restore };
};

/**
 * Lets the turn of `stub`'s chat `chatId` end (`release`) while the
 * drafts' objects can't be told: once it is over and its end was refused,
 * reach is back, nothing told.
 */
const overUntold = async (
  builder: Person,
  stub: WorkspaceStub,
  chatId: string,
  release: () => void
): Promise<void> => {
  const ends = await endsRefused(stub, chatId);
  try {
    release();
    await idle(builder, chatId);
    await vi.waitFor(
      () => {
        expect(ends.refused()).toBeGreaterThan(0);
      },
      { timeout: 20_000, interval: 20 }
    );
  } finally {
    await ends.restore();
  }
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

    it("ends by itself within 30 seconds of its turn being over when the workflow's draft was never told, as when the chat gave its turn up, and wakes nothing after", async () => {
      const cut = pausedReply(says("Drawing the invoice check now."), 3);
      const { builder, chat, stub, subject, buildOf } = await builtFromPlan(
        cut.reply
      );
      await reads(buildOf, { ended: false, ready: false });
      await overUntold(builder, stub, chat.id, cut.release);
      const untold = await buildOf();
      // Told never: the object asks the chat itself.
      const checked = await alarmAfter(subject.id, 30_000);

      expect({
        untold,
        checked,
        over: await buildOf(),
        alarm: await alarmIn(subject.id),
      }).toStrictEqual({
        untold: { ended: false, ready: false },
        checked: true,
        over: { ended: true, ready: false },
        alarm: null,
      });
    });

    it("ends as the chat Build it started is deleted, its end never told and the workflow never kept as the chat's work, and wakes nothing after", async () => {
      const cut = pausedReply(says("I'll need more on the invoices first."), 3);
      // The chat's object refuses to keep what Build it made: the turn
      // alone knows it builds the workflow.
      const { builder, chat, stub, subject, buildOf } = await builtFromPlanWith(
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
      await overUntold(builder, stub, chat.id, cut.release);
      const before = await buildOf();
      await builder.api.chats.remove(chat.id);

      expect({
        before,
        gone: await buildOf(),
        alarm: await alarmIn(subject.id),
      }).toStrictEqual({
        before: { ended: false, ready: false },
        gone: { ended: true, ready: false },
        alarm: null,
      });
    });

    it("ends within 30 seconds once its chat is deleted, when the workflow's draft couldn't be told either time", async () => {
      const cut = pausedReply(says("Drawing the invoice check now."), 3);
      const { builder, chat, stub, subject, buildOf } = await builtFromPlan(
        cut.reply
      );
      await reads(buildOf, { ended: false, ready: false });
      const ends = await endsRefused(stub, chat.id);
      let untold: DraftBuild | undefined;
      try {
        cut.release();
        await idle(builder, chat.id);
        await builder.api.chats.remove(chat.id);
        untold = await buildOf();
      } finally {
        await ends.restore().catch(() => {
          // Its object's state went with the chat.
        });
      }

      expect({
        untold,
        checked: await alarmAfter(subject.id, 30_000),
        gone: await buildOf(),
      }).toStrictEqual({
        untold: { ended: false, ready: false },
        checked: true,
        gone: { ended: true, ready: false },
      });
    });

    it("ends within 30 seconds when it was opened for a turn its chat never ran, as one a restart cut before pi kept it, or had over already", async () => {
      const builder = await signedInApi(idp, "builder");
      const made = await builder.api.workflowResources.create(
        `invoices-${unique()}`
      );
      const { id, newChat } = await personalChatsOf(builder.userId);
      const { chat } = await newChat();
      const buildOf = async () =>
        await buildIn(builder, { kind: "workflow", id: made.id });
      // Told late, or by a chat whose turn never got under way.
      await draftWatch(env, made.id).startBuild(
        { workspaceId: id, chatId: chat.id },
        "turn-never-run"
      );
      const opened = await buildOf();
      const first = await alarmIn(made.id);

      expect({
        opened,
        first: first !== null && first <= 30_000,
        checked: await alarmAfter(made.id, 30_000),
        over: await buildOf(),
        alarm: await alarmIn(made.id),
      }).toStrictEqual({
        opened: { ended: false, ready: false },
        first: true,
        checked: true,
        over: { ended: true, ready: false },
        alarm: null,
      });
    });

    it("stays open while its turn runs past the checks, then ends with it, and wakes nothing after", async () => {
      const cut = pausedReply(says("Drawing the invoice check now."), 3);
      const { builder, chat, subject, buildOf } = await builtFromPlan(
        cut.reply
      );
      await reads(buildOf, { ended: false, ready: false });
      // Its agent at work, as its chat shows it, the reply under way.
      await vi.waitFor(
        async () => {
          const { running } = await builder.api.chats.summary(chat.id);
          expect(running).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      // A long build: asked at 30 seconds, then each minute after.
      const at30 = await alarmAfter(subject.id, 30_000);
      const after30 = await buildOf();
      const next = await alarmIn(subject.id);
      const at90 = await alarmAfter(subject.id, 90_000);
      const after90 = await buildOf();
      cut.release();
      await idle(builder, chat.id);

      expect({
        at30,
        after30,
        // The next check a minute on, from where the clock was moved to.
        next: next !== null && next > 30_000 && next <= 90_000,
        at90,
        after90,
        over: await reads(buildOf, { ended: true, ready: false }),
        alarm: await alarmIn(subject.id),
      }).toStrictEqual({
        at30: true,
        after30: { ended: false, ready: false },
        next: true,
        at90: true,
        after90: { ended: false, ready: false },
        over: { ended: true, ready: false },
        alarm: null,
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

    it("stays ready once a draft of it passed: a later build that leaves it not passing opens and ends, ready all along", async () => {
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
      const changing = await reads(buildOf, { ended: false, ready: true });
      cut.release();
      await idle(builder, chat.id);

      expect({
        drawn,
        changing,
        over: await reads(buildOf, { ended: true, ready: true }),
      }).toStrictEqual({
        drawn: { ended: true, ready: true },
        changing: { ended: false, ready: true },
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
