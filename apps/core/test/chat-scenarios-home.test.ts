import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId } from "@grasp-os/shared/ids";
import type { WaitingItem } from "@grasp-os/shared/waiting";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { workspace } from "../src/durable-objects.ts";
import { codeStep, model, pausedReply, says, toolStep } from "./agent-chat.ts";
import { routineAskedIn } from "./chat-follow.ts";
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
import { fakeProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { outcome } from "./sign-in.ts";
import { setup } from "./teammate-review.ts";

// What a person's Home says of a chat they asked a Soul in and left
// (src/workspace.ts `teammateChatNews`), from the page's calls to core's
// feed. The ways it can fail: nobody is told that it ended, stopped short
// or waits on them; it is told twice, beside the change it waits on or the
// routine that asked; it is told of a chat they looked at, or to someone
// whose chat it isn't; or it comes back once set aside.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };
const day = 24 * 60 * 60 * 1000;

/** The model refuses the request: the turn ends cut off, with no answer. */
const refused: ProviderReply = {
  status: 400,
  errorType: "invalid_request_error",
};

/** The Soul asks its person which of two they mean, which ends its turn. */
const asksBack = toolStep("askQuestions", {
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

describe("a chat with a Soul its person left", slow, () => {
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

  it("says that it asks something, until its person looked", async () => {
    const ann = await member(idp);
    await fakeProvider(asksBack, says("The first, then."));
    const chatId = await asksAndLeaves(ann, await soulOf(ann));
    const asked = await told(ann);
    await looksAt(ann, chatId);
    const looked = await homeOf(ann);
    const { chats, drop } = await connectionOf(ann);
    await ask(chats, chatId, "The first.");
    drop();

    expect(asked).toMatchObject([{ chatId, state: "asks" }]);
    expect(looked).toStrictEqual([]);
    await expect(told(ann)).resolves.toMatchObject([{ state: "done" }]);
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
    await fakeProvider(codeStep(sendMailCode(binding)), says("Not sent."));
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
    await ann.api.chats.remove(deleted);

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
