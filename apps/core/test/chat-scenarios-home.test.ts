import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId } from "@grasp-os/shared/ids";
import type { WaitingItem } from "@grasp-os/shared/waiting";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { codeStep, model, pausedReply, says, toolStep } from "./agent-chat.ts";
import { connectionRequestsOf, routineAskedIn } from "./chat-follow.ts";
import {
  ask,
  connectionOf,
  heldMail,
  member,
  openTab,
  sendMailCode,
  settled,
  startChat,
} from "./chat-scenarios.ts";
import type { Person } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { fakeProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { outcome } from "./sign-in.ts";
import { setup } from "./teammate-review.ts";

// What a person's Home says of a chat they asked a Soul in and left
// (src/chat/workspace.ts `teammateChatNews`), from the page's calls to core's
// feed. The ways it can fail: nobody is told that it ended, stopped short
// or waits on them; it is told twice, beside the change it waits on or the
// routine that asked; it is told of a chat they looked at, or to someone
// whose chat it isn't; a question goes before they answered it, or stays
// after; or it comes back once set aside.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };
const day = 24 * 60 * 60 * 1000;

/** The model refuses the request: the turn ends cut off, with no answer. */
const refused: ProviderReply = {
  status: 400,
  errorType: "invalid_request_error",
};

/** A call for the question form, which a chat with a Soul doesn't offer: a stray one, as a model may still make. */
const strayQuestion = toolStep("askQuestions", {
  questions: [
    {
      kind: "choice",
      question: "Which of the two?",
      options: [{ label: "The first" }, { label: "The second" }],
    },
  ],
});

const own = (person: Person) =>
  workspace(env, personalWorkspaceId(person.userId));

/** An item of Home's as these tests compare it. */
interface Told {
  kind: WaitingItem["kind"];
  id?: string;
  chatId?: string;
  title?: string;
  state?: string;
  soul?: string | null;
}

/** What `person`'s Home says of their chats with a Soul and their routines, and what waits on their yes. */
const homeOf = async (person: Person): Promise<Told[]> => {
  const { items } = await person.api.waiting.list();
  return items.flatMap((item): Told[] => {
    if (item.kind === "teammateChat") {
      const { chatId, title, state } = item.chat;
      const soul = item.teammate?.name ?? null;
      return [{ kind: item.kind, id: item.id, chatId, title, state, soul }];
    }
    return item.kind === "routine" || item.kind === "heldWrite"
      ? [{ kind: item.kind }]
      : [];
  });
};

/** Until `person`'s Home says something of them: all it says then. */
const told = async (person: Person) =>
  await vi.waitFor(
    async () => {
      const said = await homeOf(person);
      expect(said).not.toStrictEqual([]);
      return said;
    },
    { timeout: 20_000, interval: 50 }
  );

/** A Soul of `owner`'s that `person` may ask. */
const soulOf = async (owner: Person) => {
  const { teammateId } = await owner.api.teammates.create({
    ...setup,
    name: "Finn",
    key: crypto.randomUUID(),
  });
  return { kind: "teammate", id: teammateId } as const;
};

/** `person` asks the Soul `about` in a new chat, and closes the page at once. */
const asksAndLeaves = async (
  person: Person,
  about: Awaited<ReturnType<typeof soulOf>>,
  text = "Compare our suppliers."
): Promise<ChatId> => {
  const { chats, drop } = await connectionOf(person);
  const chatId = await startChat(chats, text, { about });
  drop();
  return chatIdSchema.parse(chatId);
};

/** `person` opens the chat, and their page marks it read as it does (web `useMarkRead`). */
const looksAt = async ({ api: { chats } }: Person, chatId: string) => {
  const tab = await openTab(chats, chatId);
  await vi.waitFor(() => {
    expect(tab.shown()).not.toStrictEqual([]);
  });
  await chats.markRead(chatId);
};

const receivedFramesSchema = z.array(
  z.object({ messages: z.array(z.object({ id: z.number() })).optional() })
);

/** The last message ID the tab actually received, as `useMarkRead` passes to `markRead`. */
const lastReceived = (tab: Awaited<ReturnType<typeof openTab>>): number =>
  Math.max(
    0,
    ...receivedFramesSchema
      .parse(JSON.parse(tab.received()))
      .flatMap((frame) => frame.messages?.map(({ id }) => id) ?? [])
  );

describe("a chat with a Soul its person left", slow, () => {
  it("is on Home once it went on by itself, after its person allowed a connection and left", async () => {
    const ann = await member(idp);
    const mail = await appConnection([], mailWithSearch, {
      owner: ann.userId,
    });
    await fakeProvider(
      codeStep(
        `return await tools.requestConnection({ connectionId: ${JSON.stringify(mail.id)}, actions: ["mail.search"], binding: "MAIL", reason: "To look." })`
      ),
      says("It waits for you."),
      says("Found it.")
    );
    const chatId = await asksAndLeaves(ann, await soulOf(ann));
    const asked = await told(ann);
    await looksAt(ann, chatId);
    const looked = await homeOf(ann);
    const [request] = await connectionRequestsOf(ann.api.chats, chatId);
    await ann.api.chats.grantConnection(chatId, request?.id ?? "");
    await settled(await openTab(ann.api.chats, chatId));

    expect({ asked, looked, after: await homeOf(ann) }).toMatchObject({
      asked: [{ state: "done" }],
      looked: [],
      after: [{ chatId, state: "done" }],
    });
  });

  it("is on Home once it is done, not while it works, and until its person opens it", async () => {
    const ann = await member(idp);
    const finn = await soulOf(ann);
    const paused = pausedReply(says("The second is cheapest."), 4);
    await fakeProvider(paused.reply);
    const chatId = await asksAndLeaves(ann, finn);
    await paused.reached;
    const working = await homeOf(ann);
    paused.release();
    const done = await told(ann);
    // A read of its question alone, sent before the answer came.
    await ann.api.chats.markRead(chatId, 1);
    const unseen = await homeOf(ann);
    await looksAt(ann, chatId);

    expect(working).toStrictEqual([]);
    expect(unseen).toStrictEqual(done);
    expect(done).toStrictEqual([
      {
        kind: "teammateChat",
        id: `teammateChat:${chatId}`,
        chatId,
        title: "Compare our suppliers.",
        state: "done",
        soul: "Finn",
      },
    ]);
    await expect(homeOf(ann)).resolves.toStrictEqual([]);
  });

  it("says that it stopped short, also of a question continued after its person had looked", async () => {
    const ann = await member(idp);
    await fakeProvider(refused, refused, says("There."));
    const chatId = await asksAndLeaves(ann, await soulOf(ann));
    const first = await told(ann);
    await looksAt(ann, chatId);
    const looked = await homeOf(ann);
    // Cut off again, with no message its page hasn't shown.
    await ann.api.chats.continueTurn(chatId, { model });
    const second = await told(ann);
    await ann.api.chats.continueTurn(chatId, { model });
    const third = await vi.waitFor(
      async () => {
        const said = await homeOf(ann);
        expect(said).toMatchObject([{ state: "done" }]);
        return said;
      },
      { timeout: 20_000, interval: 50 }
    );

    expect({ first, looked, second, third }).toMatchObject({
      first: [{ state: "stopped" }],
      looked: [],
      second: [{ state: "stopped" }],
      third: [{ chatId }],
    });
  });

  it("says that it stopped where its own object gave the turn up", async () => {
    const ann = await member(idp);
    const paused = pausedReply(says("Never heard."), 4);
    await fakeProvider(paused.reply);
    const chatId = await asksAndLeaves(ann, await soulOf(ann));
    await paused.reached;
    const lost = await vi.waitFor(
      async () => {
        await own(ann).turnLost(chatId);
        const said = await homeOf(ann);
        expect(said).not.toStrictEqual([]);
        return said;
      },
      { timeout: 20_000, interval: 50 }
    );
    paused.release();

    expect(lost).toMatchObject([{ chatId, state: "stopped" }]);
  });

  it("keeps a stopped chat on Home through a late read of an earlier answer, and drops it once its last shown message is read", async () => {
    const ann = await member(idp);
    const paused = pausedReply(says("Never heard."), 4);
    await fakeProvider(says("First."), refused, paused.reply);
    const chatId = await asksAndLeaves(ann, await soulOf(ann));
    await told(ann);
    const firstTab = await openTab(ann.api.chats, chatId);
    await vi.waitFor(() => {
      expect(firstTab.shown()).toHaveLength(2);
    });
    const firstEnd = lastReceived(firstTab);
    await ann.api.chats.markRead(chatId, firstEnd);

    const { chats, drop } = await connectionOf(ann);
    await ask(chats, chatId, "And the second?");
    drop();
    const stopped = await told(ann);
    // A late read from before the second question leaves the stopped card on Home.
    await ann.api.chats.markRead(chatId, firstEnd);
    const afterLateRead = await homeOf(ann);

    const secondTab = await openTab(ann.api.chats, chatId);
    await vi.waitFor(() => {
      expect(secondTab.state().running).toBeFalsy();
      expect(lastReceived(secondTab)).toBeGreaterThan(firstEnd);
    });
    const secondEnd = lastReceived(secondTab);
    await ann.api.chats.markRead(chatId, secondEnd);
    const afterReadingQuestion = await homeOf(ann);

    // A secret card's answer is hidden from the page: if that turn is lost
    // before any reply lands, reading up to the last message the page gets
    // must still clear the card.
    await own(ann).send(
      chatId,
      ann.userId,
      { text: JSON.stringify({ status: "declined" }) },
      `secret-answer:${crypto.randomUUID()}`
    );
    await paused.reached;
    const afterSecretStopped = await vi.waitFor(
      async () => {
        await own(ann).turnLost(chatId);
        const said = await homeOf(ann);
        expect(said).not.toStrictEqual([]);
        return said;
      },
      { timeout: 20_000, interval: 50 }
    );
    await ann.api.chats.markRead(chatId, secondEnd);
    const afterReadingShown = await homeOf(ann);
    paused.release();

    expect({
      stopped,
      afterLateRead,
      afterReadingQuestion,
      afterSecretStopped,
      afterReadingShown,
    }).toMatchObject({
      stopped: [{ chatId, state: "stopped" }],
      afterLateRead: [{ chatId, state: "stopped" }],
      afterReadingQuestion: [],
      afterSecretStopped: [{ chatId, state: "stopped" }],
      afterReadingShown: [],
    });
  });

  it("shows a question it asks in words as its answer, and its next one once its person replied", async () => {
    const ann = await member(idp);
    const paused = pausedReply(says("The first, then."), 4);
    await fakeProvider(says("The first or the second?"), paused.reply);
    const chatId = await asksAndLeaves(ann, await soulOf(ann));
    const asked = await told(ann);
    await looksAt(ann, chatId);
    const looked = await homeOf(ann);
    const { chats, drop } = await connectionOf(ann);
    await ask(chats, chatId, "The first.");
    drop();
    await paused.reached;
    const answered = await homeOf(ann);
    paused.release();
    const done = await told(ann);
    await looksAt(ann, chatId);

    expect(asked).toMatchObject([{ chatId, state: "done" }]);
    expect(looked).toStrictEqual([]);
    expect(answered).toStrictEqual([]);
    expect(done).toMatchObject([{ chatId, state: "done" }]);
    await expect(homeOf(ann)).resolves.toStrictEqual([]);
  });

  it("goes on asking for a yes it can't go on without, though its person looked, until they gave or refused it", async () => {
    const ann = await member(idp);
    await fakeProvider(
      toolStep("proposeRoutine", {
        act: "make",
        name: "Suppliers",
        task: "Compare our suppliers.",
        days: "daily",
        time: "08:00",
      }),
      says("Not then.")
    );
    const chatId = await asksAndLeaves(ann, await soulOf(ann));
    const asked = await told(ann);
    await looksAt(ann, chatId);
    const looked = await homeOf(ann);
    const { id } = await routineAskedIn(ann.api.chats, chatId);
    await ann.api.chats.decideRoutine(chatId, id, false, "Europe/Amsterdam");

    expect(asked).toMatchObject([{ chatId, state: "asks" }]);
    expect(looked).toStrictEqual(asked);
    await vi.waitFor(
      async () => {
        await expect(homeOf(ann)).resolves.toMatchObject([{ state: "done" }]);
      },
      { timeout: 20_000, interval: 50 }
    );
  });

  it("leaves a change it waits on to the change's own card, and says when it is done after that", async () => {
    const ann = await member(idp);
    const binding = `MAIL_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
    await heldMail(idp, binding);
    const mailCall = codeStep(sendMailCode(binding));
    // A stray call beside it is refused, and changes nothing of what waits.
    await fakeProvider(
      {
        ...mailCall,
        toolCalls: [
          ...(mailCall.toolCalls ?? []),
          ...(strayQuestion.toolCalls ?? []),
        ],
      },
      says("Not sent.")
    );
    await asksAndLeaves(ann, await soulOf(ann));
    const waits = await told(ann);
    const { items } = await ann.api.waiting.list();
    const held = items.find((item) => item.kind === "heldWrite");
    await ann.api.waiting.settle({
      kind: "heldWrite",
      id: held?.kind === "heldWrite" ? held.action.id : "",
      verdict: "decline",
    });

    expect(waits).toStrictEqual([{ kind: "heldWrite" }]);
    await vi.waitFor(
      async () => {
        await expect(homeOf(ann)).resolves.toMatchObject([
          { kind: "teammateChat", state: "done" },
        ]);
      },
      { timeout: 20_000, interval: 50 }
    );
  });

  it("is one card where a routine asked, the routine's until its person asks there too", async () => {
    const ann = await member(idp);
    const finn = await soulOf(ann);
    await fakeProvider(says("Two new orders."), says("From Highland."));
    await ann.api.teammates.routines.save({
      id: crypto.randomUUID(),
      teammateId: finn.id,
      name: "Orders",
      task: "What came in?",
      days: "daily",
      time: "08:00",
      timeZone: "Europe/Amsterdam",
    });
    await own(ann).askRoutines(Date.now() + 2 * day);
    const routine = await told(ann);
    const [chat] = await ann.api.chats.listForSubject(finn);
    const { chats, drop } = await connectionOf(ann);
    await ask(chats, chat?.id ?? "", "From whom?");
    drop();

    expect(routine).toStrictEqual([{ kind: "routine" }]);
    await vi.waitFor(
      async () => {
        await expect(homeOf(ann)).resolves.toMatchObject([
          { kind: "teammateChat", chatId: chat?.id, state: "done" },
        ]);
      },
      { timeout: 20_000, interval: 50 }
    );
  });

  it("stays off Home once set aside, though old notices go, until it answers again", async () => {
    const ann = await member(idp);
    await fakeProvider(says("The second."), says("Still the second."));
    const chatId = await asksAndLeaves(ann, await soulOf(ann));
    const { waiting, notifications } = ann.api;
    const [first] = await told(ann);
    const itemId = `teammateChat:${chatId}`;
    await waiting.dismiss({ itemId, kind: "teammateChat" });
    // A notice read long ago goes, and what was set aside of notices with it.
    const long = Date.now() - 100 * day;
    await env.DB.prepare(
      "INSERT INTO notifications (id, person_id, type, created_at, updated_at, read_at) VALUES (?, ?, 'trigger_stopped', ?, ?, ?)"
    )
      .bind(crypto.randomUUID(), ann.userId, long, long, long)
      .run();
    await notifications.markRead([], new Date().toISOString());
    const { itemStates: kept } = await waiting.list();
    const { chats, drop } = await connectionOf(ann);
    await ask(chats, chatId, "And now?");
    drop();
    await vi.waitFor(
      async () => {
        const { itemStates } = await waiting.list();
        expect(itemStates).toStrictEqual({});
        await expect(homeOf(ann)).resolves.toMatchObject([{ state: "done" }]);
      },
      { timeout: 20_000, interval: 50 }
    );

    expect(first).toMatchObject({ id: itemId });
    expect(kept).toMatchObject({ [itemId]: { status: "dismissed" } });
  });

  it("drops off Home after thirty days of quiet, and lets go of what was set aside of it", async () => {
    const ann = await member(idp);
    const finn = await soulOf(ann);
    await fakeProvider(says("One."), says("Two."));
    const first = await asksAndLeaves(ann, finn, "First?");
    await told(ann);
    const second = await asksAndLeaves(ann, finn, "Second?");
    await vi.waitFor(
      async () => {
        await expect(homeOf(ann)).resolves.toHaveLength(2);
      },
      { timeout: 20_000, interval: 50 }
    );
    const now = Date.now();
    const stillShown = await own(ann).teammateChatNews(
      ann.userId,
      now + 29 * day
    );
    const agedOut = await own(ann).teammateChatNews(ann.userId, now + 31 * day);

    const firstItem = `teammateChat:${first}`;
    const secondItem = `teammateChat:${second}`;
    await ann.api.waiting.dismiss({ itemId: firstItem, kind: "teammateChat" });
    await ann.api.waiting.dismiss({ itemId: secondItem, kind: "teammateChat" });
    await env.DB.prepare(
      "UPDATE home_item_state SET updated_at = ? WHERE user_id = ? AND item_id = ?"
    )
      .bind(now - 31 * day, ann.userId, firstItem)
      .run();
    const keptRows = async () => {
      const { results } = await env.DB.prepare(
        "SELECT item_id FROM home_item_state WHERE user_id = ? ORDER BY item_id"
      )
        .bind(ann.userId)
        .all<{ item_id: string }>();
      return results.map(({ item_id }) => item_id);
    };
    const { itemStates: afterRead } = await ann.api.waiting.list();
    await vi.waitFor(
      async () => {
        await expect(keptRows()).resolves.toStrictEqual([secondItem]);
      },
      { timeout: 10_000, interval: 50 }
    );

    // A write prunes stale chat dismissals in the same batch too.
    await env.DB.prepare(
      "INSERT INTO home_item_state (user_id, item_id, status, updated_at) VALUES (?, ?, 'dismissed', ?)"
    )
      .bind(ann.userId, firstItem, now - 31 * day)
      .run();
    await ann.api.waiting.dismiss({ itemId: secondItem, kind: "teammateChat" });

    expect(stillShown).toHaveLength(2);
    expect(agedOut).toStrictEqual([]);
    expect(Object.keys(afterRead)).toStrictEqual([secondItem]);
    await expect(keptRows()).resolves.toStrictEqual([secondItem]);
  });

  it("is its person's alone, never the Soul's owner's, and gone once archived or deleted", async () => {
    const [ann, ben] = [await member(idp), await member(idp)];
    const finn = await soulOf(ben);
    await fakeProvider(says("One."), says("Two."), says("Three."));
    // Grasp's own agent's chats show their dot in the sidebar instead.
    const { chats, drop } = await connectionOf(ann);
    const plain = await startChat(chats, "And without a Soul?");
    const tab = await openTab(ann.api.chats, plain);
    await settled(tab);
    drop();
    const archived = await asksAndLeaves(ann, finn, "Archived?");
    await told(ann);
    const deleted = await asksAndLeaves(ann, finn, "Deleted?");
    const both = await vi.waitFor(
      async () => {
        const said = await homeOf(ann);
        expect(said).toHaveLength(2);
        return said;
      },
      { timeout: 20_000, interval: 50 }
    );
    await ann.api.chats.archive(archived);
    await ann.api.chats.delete(deleted);

    expect(both.map(({ chatId }) => chatId)).toStrictEqual(
      expect.arrayContaining([archived, deleted])
    );
    await expect(homeOf(ben)).resolves.toStrictEqual([]);
    await expect(outcome(own(ben).teammateChatNews(ann.userId))).resolves.toBe(
      "auth.unauthenticated"
    );
    await expect(homeOf(ann)).resolves.toStrictEqual([]);
    await ann.api.chats.unarchive(archived);
    await expect(homeOf(ann)).resolves.toMatchObject([{ chatId: archived }]);
  });
});
