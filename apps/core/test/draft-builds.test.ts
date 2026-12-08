import type { ChatMessage, ChatPlan } from "@grasp-os/shared/chat";
import type { DraftBuild, DraftTold } from "@grasp-os/shared/drafts";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  chatObjectOf,
  codeStep,
  model,
  pausedReply,
  personalChatsOf,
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
// writes the draft, until that turn is over, or the chat is gone. What
// could go wrong: a build left open for good, its page setting up forever,
// once its turn ended while the chat's object restarted, or its end
// couldn't be told and the chat was deleted; or one ended by what another
// chat does. With it, whether a draft of the workflow ever passed
// (`ready`), kept for good, so a later build is a change like any other;
// and a build opened again only by the chat that built it, asked about it
// again (its Try again), while it was never ready. The model provider is
// the one outside system, faked.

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

/** A definition that passes its check. */
const passing = JSON.stringify({
  $schema: workflowSchemaUrl,
  args: { kind: "object", fields: { who: { kind: "string" } } },
  returns: { kind: "object", fields: { status: { kind: "string" } } },
  result: { status: "done" },
  steps: [],
});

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
 * it, its turn answered by `building` and the rest of `replies`: the
 * workflow, and where its build stands as its page reads it.
 */
const builtFromPlan = async (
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
  const made = await builder.api.chats.build(chat.id, {
    plan,
    text: "Build it",
    model,
  });
  const subject = { kind: "workflow", id: made.workflow?.id ?? "" } as const;
  const buildOf = async () => await buildIn(builder, subject);
  return { ...chats, builder, chat, subject, buildOf };
};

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

    it("ends as its chat is deleted, when the workflow's draft couldn't be told the turn was over", async () => {
      const cut = pausedReply(says("Drawing the invoice check now."), 3);
      const { builder, chat, stub, buildOf } = await builtFromPlan(cut.reply);
      await reads(buildOf, { ended: false, ready: false });
      let refused = 0;
      const restore = await setObjectEnv(chatObjectOf(stub, chat.id), {
        DRAFT_WATCHES: steeredObjects(env.DRAFT_WATCHES, {
          endBuild: () => async () => {
            await Promise.resolve();
            refused += 1;
            throw new Error("endBuild is away");
          },
        }),
      });
      let untold: DraftBuild | undefined;
      try {
        cut.release();
        await idle(builder, chat.id);
        await vi.waitFor(
          () => {
            expect(refused).toBeGreaterThan(0);
          },
          { timeout: 20_000, interval: 20 }
        );
        untold = await buildOf();
      } finally {
        await restore();
      }

      await builder.api.chats.remove(chat.id);

      expect({ untold, gone: await buildOf() }).toStrictEqual({
        untold: { ended: false, ready: false },
        gone: { ended: true, ready: false },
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
