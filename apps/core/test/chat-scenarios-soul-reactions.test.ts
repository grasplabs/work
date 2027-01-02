import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { allowedKeyPrefix } from "../src/chat/entries.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { reactsIn } from "../src/chat/teammate.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { codeStep, model, says, toldAllowed, toolStep } from "./agent-chat.ts";
import {
  ask,
  member,
  openTab,
  openTabElsewhere,
  restartChat,
  sentText,
  startChat,
} from "./chat-scenarios.ts";
import type { Person, Tab } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { setup } from "./teammate-review.ts";

// The emoji a Soul puts on what its person wrote (src/chat/assistant/react.ts,
// whose threats these hold), from what the model calls to what every tab shows.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };
const day = 24 * 60 * 60 * 1000;

const reacts = (emoji: string) => toolStep("react", { emoji });
/** Several calls in one response, after the words `text`. */
const together = (text: string, ...steps: ReturnType<typeof reacts>[]) => ({
  ...says(text),
  toolCalls: steps.flatMap(({ toolCalls = [] }) => toolCalls),
});

/** A Soul of `owner`'s, as a chat is about it. */
const soulOf = async (owner: Person) => {
  const { teammateId } = await owner.api.teammates.create({
    ...setup,
    key: crypto.randomUUID(),
  });
  return { kind: "teammate", id: teammateId } as const;
};

/** Until `tab` shows the turn `question` began ended, by words or by an emoji alone. */
const over = async (tab: Tab, question: string): Promise<void> => {
  await vi.waitFor(
    () => {
      const shown = tab.shown();
      expect(shown.findLast(({ role }) => role === "user")?.text).toBe(
        question
      );
      expect(["assistant", "result"]).toContain(shown.at(-1)?.role);
      expect(tab.state()).toStrictEqual({ running: false, stopped: null });
      expect(tab.writing()).toBeNull();
    },
    { timeout: 20_000, interval: 20 }
  );
};

/** What `tab` shows after `question`: the words said, and the emoji put on it. */
const after = (tab: Tab, question: string) => {
  const messages = tab.messages();
  const asked = messages.findLastIndex(
    (message) => message.role === "user" && message.text === question
  );
  const since = messages.slice(asked + 1);
  return {
    said: since.flatMap((message) =>
      message.role === "assistant" && message.text !== "" ? [message.text] : []
    ),
    emoji: since.flatMap((message) =>
      message.role === "result" && message.reacted !== undefined
        ? [message.reacted]
        : []
    ),
  };
};

/** A new chat of Ann's with her Soul, which answers `text`. */
const withSoul = async (text: string) => {
  const ann = await member(idp);
  const { chats } = ann.api;
  const chatId = await startChat(chats, text, { about: await soulOf(ann) });
  const tab = await openTab(chats, chatId);
  await over(tab, text);
  return {
    ann,
    chatId,
    tab,
    goesOn: async (then: string) => {
      await ask(chats, chatId, then);
      await over(tab, then);
    },
  };
};

/** The person asks the last question of their chat `chatId` again, answered `text`. */
const asksAgain = async (
  chats: Person["api"]["chats"],
  chatId: string,
  text: string
): Promise<void> => {
  const tab = await openTab(chats, chatId);
  await chats.askAgain(chatId, { model });
  await vi.waitFor(() => {
    expect(tab.shown().at(-1)?.text).toBe(text);
    expect(tab.state().running).toBeFalsy();
  }, slow);
};

/** Whether a request to the model offers it the tool. */
const offers = (request: { body: unknown } | undefined): boolean =>
  z
    .object({ tools: z.array(z.object({ name: z.string() })) })
    .parse(request?.body)
    .tools.some(({ name }) => name === "react");

describe("an emoji a Soul puts on its person's message", slow, () => {
  it("is a whole answer, at one request to the model, on the message it was for in every tab", async () => {
    const provider = await fakeProvider(
      says("All 12 went out."),
      reacts("👍"),
      says("Monday.")
    );
    const { ann, chatId, tab, goesOn } = await withSoul("Did they go out?");
    await goesOn("Thanks!");
    const thanked = {
      shown: after(tab, "Thanks!"),
      requests: provider.requests.length,
      // No step is shown for it.
      steps: tab.received().includes('"name":"react"'),
    };
    await goesOn("And the next?");
    await restartChat(ann, chatId);
    const again = await openTabElsewhere(ann, chatId);
    await over(again, "And the next?");

    expect(thanked).toStrictEqual({
      shown: { said: [], emoji: ["👍"] },
      requests: 2,
      steps: false,
    });
    expect(after(tab, "And the next?")).toStrictEqual({
      said: ["Monday."],
      emoji: [],
    });
    expect(again.messages()).toStrictEqual(tab.messages());
  });

  it("stands beside what it says in the same response, which ends the turn too", async () => {
    const provider = await fakeProvider(
      together("Oh lovely, congratulations!", reacts("🎉"))
    );
    const { tab } = await withSoul("We got the order!");

    expect(after(tab, "We got the order!")).toStrictEqual({
      said: ["Oh lovely, congratulations!"],
      emoji: ["🎉"],
    });
    expect(provider.requests).toHaveLength(1);
  });

  it("leaves the turn to go on with what it called beside it", async () => {
    const provider = await fakeProvider(
      together("", reacts("👀"), codeStep("return 6 * 7;")),
      says("It is 42.")
    );
    const { tab } = await withSoul("Work this out for me?");

    expect(after(tab, "Work this out for me?")).toStrictEqual({
      said: ["It is 42."],
      emoji: ["👀"],
    });
    expect(provider.requests).toHaveLength(2);
  });

  it("is one standard emoji, however many characters it takes, and anything else is refused", async () => {
    const taken = ["👨‍👩‍👧‍👦", "👍🏽", "❤️", "🇳🇱"];
    const refused = [
      "ok",
      "👍👍",
      "👍 ",
      "\u{202E}👍",
      "",
      "https://a.example",
    ];
    const provider = await fakeProvider(
      together("", ...refused.map(reacts)),
      together("", ...taken.map(reacts))
    );
    const { tab } = await withSoul("Put an emoji on this.");
    const results = tab
      .messages()
      .flatMap((message) => (message.role === "result" ? [message] : []));

    expect(after(tab, "Put an emoji on this.")).toStrictEqual({
      said: [],
      emoji: taken,
    });
    expect(results.filter(({ failed }) => failed)).toHaveLength(refused.length);
    expect(provider.requests).toHaveLength(2);
    expect(sentText(provider.requests.slice(1))).toContain(
      "One standard emoji and nothing else"
    );
  });

  it("is a finished answer: what its person allows next is gone on with, in words", async () => {
    const provider = await fakeProvider(reacts("👍"), says("It is in."));
    const { ann, chatId, tab } = await withSoul("Ok!");
    await toldAllowed(
      workspace(env, personalWorkspaceId(ann.userId)),
      chatId,
      ann.userId
    );
    await vi.waitFor(() => {
      expect(after(tab, "Ok!").said).toStrictEqual(["It is in."]);
    }, slow);

    // They wrote nothing there to put one on.
    expect(provider.requests.map(offers)).toStrictEqual([true, false]);
  });

  it("is no end to a turn cut off and continued: it is for the work, in words", async () => {
    const question = "What is 1 + 1?";
    const provider = await fakeProvider(
      codeStep("return 1 + 1;"),
      // The model refuses the request: the turn ends cut off.
      { status: 400, errorType: "invalid_request_error" },
      says("It is two."),
      says("Two.")
    );
    const ann = await member(idp);
    const { chats } = ann.api;
    const chatId = await startChat(chats, question, {
      about: await soulOf(ann),
    });
    const tab = await openTab(chats, chatId);
    await vi.waitFor(() => {
      expect(tab.state().running).toBeFalsy();
      expect(tab.cutOff()).toBeTruthy();
    }, slow);
    await chats.continueTurn(chatId, { model });
    await vi.waitFor(() => {
      expect(after(tab, question).said).toStrictEqual(["It is two."]);
      expect(tab.state().running).toBeFalsy();
    }, slow);
    // Asked again it is answered anew, and their own words are what it is for.
    await asksAgain(chats, chatId, "Two.");

    expect(provider.requests.map(offers)).toStrictEqual([
      true,
      true,
      false,
      true,
    ]);
  });

  it("is offered where its person wrote to it themselves, and nowhere else", async () => {
    const ann = await member(idp);
    const { chats, teammates } = ann.api;
    const about = await soulOf(ann);
    const provider = await fakeProvider(
      toolStep("askSoul", { soul: setup.name, task: "Name the day" }),
      says("Monday."),
      says("It is Monday."),
      says("Monday it is."),
      says("Nothing came in."),
      says("Still nothing."),
      says("Hello.")
    );
    // Grasp's own chat, which has the Soul do a part of its work.
    const asking = await openTab(chats, await startChat(chats, "Which day?"));
    await over(asking, "Which day?");
    // What Grasp asked of it, asked again by the person, as the routine's below.
    const before = await chats.listForSubject(about);
    await asksAgain(chats, before[0]?.id ?? "", "Monday it is.");
    // A routine's turn, and then its person's own in that chat.
    await teammates.routines.save({
      id: crypto.randomUUID(),
      teammateId: about.id,
      name: "Morning inbox",
      task: "Sum up what came in overnight.",
      days: "daily",
      time: "08:00",
      timeZone: "Europe/Amsterdam",
    });
    await workspace(env, personalWorkspaceId(ann.userId)).askRoutines(
      Date.now() + 2 * day
    );
    const routine = await vi.waitFor(async () => {
      const now = await chats.listForSubject(about);
      const made = now.find(({ id }) => before.every((each) => each.id !== id));
      if (made === undefined) {
        throw new Error("The routine hasn't asked yet");
      }
      return await openTab(chats, made.id);
    }, slow);
    await vi.waitFor(() => {
      expect(routine.shown().at(-1)?.text).toBe("Nothing came in.");
      expect(routine.state().running).toBeFalsy();
    }, slow);
    const [made] = await chats.listForSubject(about);
    await asksAgain(chats, made?.id ?? "", "Still nothing.");
    await ask(chats, made?.id ?? "", "Hi.");
    await over(routine, "Hi.");

    expect(provider.requests.map(offers)).toStrictEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    // Elsewhere by what the turn is: Plan mode, a chat app's, a shared chat's, a card's answer, a build.
    const ada = {
      id: about.id,
      name: "Ada",
      role: "",
      ownerName: null,
      state: "active",
      starter: "answers",
      reviews: true,
      manages: true,
      theirs: true,
    } as const;
    const own = { via: "web" } as const;
    const key = crypto.randomUUID();
    const wrote = { key, continues: false, question: {} };
    expect([
      reactsIn(ada, true, own, wrote),
      reactsIn(undefined, true, own, wrote),
      reactsIn(ada, true, { ...own, plan: true }, wrote),
      reactsIn(ada, true, { ...own, unattended: true }, wrote),
      reactsIn(ada, true, { via: "slack" }, wrote),
      reactsIn(ada, false, own, wrote),
      reactsIn(ada, true, own, { ...wrote, key: `${allowedKeyPrefix}${key}` }),
      reactsIn(ada, true, own, {
        ...wrote,
        question: { built: { plan: "1" } },
      }),
    ]).toStrictEqual([{ reacts: true }, {}, {}, {}, {}, {}, {}, {}]);
  });
});
