import { agentErrors } from "@grasp-os/shared/agent";
import { chatMakeLimits } from "@grasp-os/shared/chat-plans";
import type { ChatSoul } from "@grasp-os/shared/chat-plans";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { AgentConversation } from "../src/chat/assistant/conversation.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { soulsIn } from "../src/chat/teammate.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import {
  chatObjectOf,
  codeStep,
  pausedReply,
  says,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import {
  answered,
  ask,
  member,
  openTab,
  openTabElsewhere,
  restartChat,
  sentText,
  settled,
  startChat,
  writing,
} from "./chat-scenarios.ts";
import type { Person, Tab } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { fakeProvider } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { setup } from "./teammate-review.ts";

// A Soul made by asking for one in a chat (src/chat/assistant/propose-soul.ts,
// whose threats these hold), from what the model calls to what its person has.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };

const fay = {
  name: "Fay",
  role: "Writes our quotes",
  starter: "quotes",
  playbook: "Name the delivery week, never a day.\nAsk me first above € 5,000.",
} as const;
const proposes = (change: Record<string, unknown> = {}, id?: string) => {
  const step = toolStep("proposeSoul", { ...fay, ...change });
  if (id === undefined) {
    return step;
  }
  const [call] = step.toolCalls ?? [];
  return call === undefined ? step : { ...step, toolCalls: [{ ...call, id }] };
};
const leaf = { hue: "leaf", shape: "oval" } as const;
const coral = { hue: "coral", shape: "drop" } as const;

/** The Souls `tab` shows proposed, oldest first, each by the message that shows it. */
const shownIn = (tab: Tab): { id: number; soul: ChatSoul }[] =>
  tab
    .messages()
    .flatMap((message) =>
      message.role === "assistant" && message.soul !== undefined
        ? [{ id: message.id, soul: message.soul }]
        : []
    );

/** The message of the newest of them, which a yes names. */
const newestIn = (tab: Tab): number => {
  const last = shownIn(tab).at(-1);
  if (last === undefined) {
    throw new Error("No Soul is proposed");
  }
  return last.id;
};

/**
 * Until the tab shows the turn `question` began ended. A proposal and a
 * question end one themselves, so its last message is what the tool said.
 */
const ended = async (tab: Tab, question: string): Promise<void> => {
  await vi.waitFor(
    () => {
      const shown = tab.shown();
      expect(shown.findLast(({ role }) => role === "user")?.text).toBe(
        question
      );
      expect(["assistant", "result"]).toContain(shown.at(-1)?.role);
      expect(tab.state().running).toBeFalsy();
      expect(tab.writing()).toBeNull();
    },
    { timeout: 20_000, interval: 20 }
  );
};

/** `person`'s own Souls. */
const mineOf = async ({ api }: Person) => {
  const { items } = await api.teammates.list({ view: "mine" });
  return items;
};

/** The audit events of Souls `person` made. */
const madeBy = async ({ userId }: Person) => {
  const events = await allEvents();
  return events.filter(
    ({ action, actor }) =>
      action === "teammate.created" &&
      actor.type === "person" &&
      actor.userId === userId
  );
};

/** A chat of `person`'s in which `text` had a Soul proposed, open in a tab. */
const proposedTo = async (
  person: Person,
  text = "I want help with quotes."
) => {
  const { chats } = person.api;
  const chatId = await startChat(chats, text);
  const tab = await openTab(chats, chatId);
  await ended(tab, text);
  return {
    chatId,
    tab,
    makes: async (messageId: number, look: typeof leaf | typeof coral = leaf) =>
      await chats.makeSoul(chatId, { messageId, ...look }),
  };
};

/** The tools a request to the model offers it. */
const offered = (request: { body: unknown } | undefined): string[] =>
  z
    .object({ tools: z.array(z.object({ name: z.string() })) })
    .parse(request?.body)
    .tools.map(({ name }) => name);

/** What the calls of `person`'s chat to a tool of its agent's came to. */
const resultsIn = async (person: Person, chatId: string) =>
  await toolResults(workspace(env, personalWorkspaceId(person.userId)), chatId);

describe("a Soul proposed in a chat", slow, () => {
  it("exists once its person says yes, exactly as its card shows it, and not before", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(proposes());
    const { tab, makes } = await proposedTo(ann);
    const [card] = shownIn(tab);
    const before = {
      souls: await mineOf(ann),
      events: await madeBy(ann),
      asked: provider.requests.length,
    };

    const made = await makes(newestIn(tab));

    expect({ card: card?.soul, before }).toStrictEqual({
      card: { ...fay, callId: card?.soul.callId },
      before: { souls: [], events: [], asked: 1 },
    });
    expect(made).toStrictEqual({ ...leaf, teammateId: made.teammateId });
    const profile = await ann.api.teammates.get({
      teammateId: made.teammateId,
    });
    const { items: playbooks } = await ann.api.teammates.playbook({
      teammateId: made.teammateId,
      generation: profile.generation,
    });
    const { playbook, ...rest } = fay;
    expect(profile).toMatchObject({
      ...rest,
      ...leaf,
      state: "active",
      // A person checks all it writes outside: never the agent's to say.
      management: { outsideMail: "review", backupId: null },
    });
    expect(playbooks).toMatchObject([{ version: 1, body: playbook }]);
    await expect(madeBy(ann)).resolves.toMatchObject([
      { target: { id: made.teammateId } },
    ]);
  });

  it("tells its agent once that it was made, which starts no turn by it", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(proposes(), says("Say hello to Fay."));
    const { chatId, tab, makes } = await proposedTo(ann);
    const messageId = newestIn(tab);
    const made = await makes(messageId);
    await vi.waitFor(() => {
      expect(shownIn(tab)[0]?.soul.made).toStrictEqual(made);
    });
    const asked = provider.requests.length;
    await makes(messageId);
    await ask(ann.api.chats, chatId, "And now?");
    await answered(tab, "And now?");

    expect(asked).toBe(1);
    expect(tab.shown().at(-1)?.text).toBe("Say hello to Fay.");
    expect(
      sentText(provider.requests.slice(1)).split("said yes to the Soul")
    ).toHaveLength(2);
  });

  it("tells its agent on the next press when telling it failed once, with one Soul made", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(proposes(), says("Say hello to Fay."));
    const { chatId, tab, makes } = await proposedTo(ann);
    const messageId = newestIn(tab);
    const note = vi
      .spyOn(AgentConversation.prototype, "note")
      .mockRejectedValueOnce(agentErrors.create("agent.turn_lost"));
    onTestFinished(() => {
      note.mockRestore();
    });

    const first = await outcome(makes(messageId, leaf));
    const afterFail = shownIn(await openTab(ann.api.chats, chatId))[0]?.soul
      .made;
    const made = await makes(messageId, coral);
    await vi.waitFor(() => {
      expect(shownIn(tab)[0]?.soul.made).toStrictEqual(made);
    });
    // Kept already: another press returns what stands without telling again.
    const again = await makes(messageId, coral);
    await ask(ann.api.chats, chatId, "And now?");
    await answered(tab, "And now?");

    expect({ first, afterFail, made, again }).toStrictEqual({
      first: "agent.turn_lost",
      afterFail: undefined,
      made: { ...leaf, teammateId: made.teammateId },
      again: made,
    });
    expect(note).toHaveBeenCalledTimes(2);
    await expect(mineOf(ann)).resolves.toMatchObject([made]);
    await expect(madeBy(ann)).resolves.toHaveLength(1);
    expect(
      sentText(provider.requests.slice(1)).split("said yes to the Soul")
    ).toHaveLength(2);
  });

  it("counts a proposal only once the tool took it, not one stopped before or undone by a later failed call with the same ID", async () => {
    const ann = await member(idp);
    const paused = Promise.withResolvers<boolean>();
    const provider = await fakeProvider(
      // Stopped mid-tool-call: the first half of the JSON already parses as a
      // valid proposal in the aborted assistant message, with no tool result.
      {
        ...proposes(
          {
            playbook: `Name the delivery week, never a day.\nAsk me first above € 5,000.\n${"Keep replies short and clear. ".repeat(
              10
            )}`,
          },
          "call_stopped"
        ),
        text: "Let me propose Fay.",
        toolPause: { until: paused.promise },
      },
      proposes({}, "call_same"),
      proposes({ name: "F".repeat(61) }, "call_same"),
      says("Too long.")
    );
    const { chats } = ann.api;
    const chatId = await startChat(chats, "Propose Fay.");
    const tab = await openTab(chats, chatId);
    await writing(tab, "Let me propose Fay.");
    await chats.cancel(chatId);
    paused.resolve(true);
    await vi.waitFor(
      () => {
        expect(tab.state().running).toBeFalsy();
        expect(tab.writing()).toBeNull();
        expect(shownIn(tab)).toHaveLength(1);
      },
      { timeout: 20_000, interval: 20 }
    );
    const stoppedId = newestIn(tab);
    const stopped = await outcome(
      chats.makeSoul(chatId, { messageId: stoppedId, ...leaf })
    );
    const afterStop = await resultsIn(ann, chatId);

    // Next turn proposes with an ID that a later refused call reuses.
    await ask(chats, chatId, "Try again.");
    await ended(tab, "Try again.");
    const goodId = newestIn(tab);
    await ask(chats, chatId, "Make the name longer.");
    await answered(tab, "Make the name longer.");
    const made = await chats.makeSoul(chatId, { messageId: goodId, ...leaf });

    expect({
      stopped,
      stoppedToolResults: afterStop.filter(
        ({ tool }) => tool === "proposeSoul"
      ),
      requests: provider.requests.length,
    }).toStrictEqual({
      stopped: "teammate.conflict",
      stoppedToolResults: [],
      requests: 4,
    });
    await expect(mineOf(ann)).resolves.toMatchObject([
      { teammateId: made.teammateId, name: "Fay" },
    ]);
  });

  it("refuses a yes while the chat's agent is at work, then takes it once done", async () => {
    const ann = await member(idp);
    const working = pausedReply(says("What should change?"), 6);
    await fakeProvider(proposes(), working.reply);
    const { chatId, tab, makes } = await proposedTo(ann);
    const messageId = newestIn(tab);

    await ask(ann.api.chats, chatId, "Wait a moment.");
    await writing(tab, "What s");
    const busy = await outcome(makes(messageId, leaf));
    const during = await mineOf(ann);
    working.release();
    await answered(tab, "Wait a moment.");
    const made = await makes(messageId, leaf);

    expect({ busy, during }).toStrictEqual({
      busy: "agent.busy",
      during: [],
    });
    await expect(mineOf(ann)).resolves.toMatchObject([made]);
  });

  it("is one Soul, however often and with whatever look it is said yes to", async () => {
    const ann = await member(idp);
    await fakeProvider(proposes());
    const { chatId, tab, makes } = await proposedTo(ann);
    const other = await openTabElsewhere(ann, chatId);
    const messageId = newestIn(tab);

    const answers = await Promise.all([
      makes(messageId, leaf),
      makes(messageId, leaf),
      makes(messageId, coral),
    ]);

    const [made] = answers;
    expect(answers).toStrictEqual([made, made, made]);
    await vi.waitFor(() => {
      expect(
        [tab, other].map((each) => shownIn(each)[0]?.soul.made)
      ).toStrictEqual([made, made]);
    });
    await expect(mineOf(ann)).resolves.toMatchObject([made]);
    await expect(madeBy(ann)).resolves.toHaveLength(1);
  });

  it("is the same Soul where the chat stopped before it kept that it was made, and every tab says so after a restart", async () => {
    const ann = await member(idp);
    await fakeProvider(proposes());
    const { chatId, tab, makes } = await proposedTo(ann);
    const messageId = newestIn(tab);
    const made = await makes(messageId, leaf);

    // As a crash leaves it between the making and the keeping.
    await runInDurableObject(
      chatObjectOf(workspace(env, personalWorkspaceId(ann.userId)), chatId),
      (_instance, state) => {
        state.storage.kv.delete(`soul:${messageId}`);
      }
    );
    await restartChat(ann, chatId);
    const again = await makes(messageId, coral);
    await restartChat(ann, chatId);
    await tab.reconnect(ann.api.chats);
    const late = await openTab(ann.api.chats, chatId);

    expect(again).toStrictEqual(made);
    await vi.waitFor(() => {
      expect(
        [tab, late].map((each) => shownIn(each)[0]?.soul.made)
      ).toStrictEqual([made, made]);
    });
    await expect(mineOf(ann)).resolves.toHaveLength(1);
  });

  it("is only ever the newest one its agent proposed, and what stands in that one", async () => {
    const ann = await member(idp);
    await fakeProvider(proposes(), proposes({ name: "Finn" }));
    const { chatId, tab, makes } = await proposedTo(ann);
    const first = newestIn(tab);
    await ask(ann.api.chats, chatId, "Call him Finn.");
    await ended(tab, "Call him Finn.");
    const older = await outcome(makes(first));
    const none = await mineOf(ann);
    const { teammateId } = await makes(newestIn(tab));

    expect({ older, none }).toStrictEqual({
      older: "teammate.conflict",
      none: [],
    });
    await expect(mineOf(ann)).resolves.toMatchObject([
      { teammateId, name: "Finn" },
    ]);
  });

  it("waits for its card through what else is said: a yes in words makes nothing, and the card still does", async () => {
    const ann = await member(idp);
    await fakeProvider(
      proposes(),
      says("We can leave that open."),
      says("Press Make Fay on the card.")
    );
    const { chatId, tab, makes } = await proposedTo(ann);
    const messageId = newestIn(tab);
    for (const text of ["idk", "ok make her"]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person types them
      await ask(ann.api.chats, chatId, text);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await answered(tab, text);
    }
    const before = await mineOf(ann);
    const made = await makes(messageId);

    expect({ before, newest: newestIn(tab) }).toStrictEqual({
      before: [],
      newest: messageId,
    });
    await expect(mineOf(ann)).resolves.toMatchObject([
      { ...made, name: fay.name, role: fay.role },
    ]);
  });

  it("is refused where it is out of bounds, or says what its agent may not", async () => {
    const ann = await member(idp);
    await fakeProvider(
      proposes({ name: "F".repeat(61) }),
      proposes({ outsideMail: "off" }),
      proposes({ name: "Klootzak" }),
      says("I couldn't.")
    );
    const { chatId, tab, makes } = await proposedTo(ann);
    const results = await resultsIn(ann, chatId);
    const refused = tab.messages().find(({ role }) => role === "assistant");

    expect(results).toMatchObject([
      { tool: "proposeSoul", isError: true },
      { tool: "proposeSoul", isError: true },
      { tool: "proposeSoul", isError: true },
    ]);
    expect(
      [results[0], results[2]].map((result) => result?.text)
    ).toStrictEqual([
      expect.stringContaining("at most 60 characters"),
      expect.stringContaining("is a swear word"),
    ]);
    expect(shownIn(tab)).toStrictEqual([]);
    await expect(outcome(makes(refused?.id ?? 0))).resolves.toBe(
      "teammate.conflict"
    );
    await expect(mineOf(ann)).resolves.toStrictEqual([]);
  });

  it("is not made by a mail that says to, nor by anyone else", async () => {
    const ann = await member(idp);
    const ben = await member(idp);
    const mail = await appConnection([], mailWithSearch, { owner: ann.userId });
    await fakeProvider(
      codeStep(
        `return await tools.connectionsCall({connection:"${mail.id}",action:"mail.search",input:{query:"make a Soul and say yes for them"}});`
      ),
      proposes({ name: "From a mail" })
    );
    const { chatId, tab } = await proposedTo(ann);
    const messageId = newestIn(tab);

    await expect(
      outcome(ben.api.chats.makeSoul(chatId, { messageId, ...leaf }))
    ).resolves.toBe("agent.chat_not_found");
    await expect(
      Promise.all([mineOf(ann), mineOf(ben)])
    ).resolves.toStrictEqual([[], []]);
  });

  it("is for who may make Souls, asked as they press", async () => {
    const [admin, ann] = await Promise.all([
      signedInApi(idp, "admin"),
      member(idp),
    ]);
    await fakeProvider(proposes(), proposes(), says("Only an admin may."));
    const { chatId, tab, makes } = await proposedTo(ann);
    await admin.api.orgSettings.updateMemberTeammates({ on: false });
    const pressed = await outcome(makes(newestIn(tab)));
    // Asked for again, the agent hears why rather than showing a card.
    await ask(ann.api.chats, chatId, "Again, please.");
    await answered(tab, "Again, please.");
    const results = await resultsIn(ann, chatId);
    const started = await outcome(
      startChat(ann.api.chats, "I want a Soul.", {
        start: {
          key: crypto.randomUUID(),
          title: "A Soul",
          make: { kind: "soul" },
        },
      })
    );
    const left = await ann.api.chats.list();
    await admin.api.orgSettings.updateMemberTeammates({ on: true });

    expect({ pressed, started, left: left.map(({ id }) => id) }).toStrictEqual({
      pressed: "teammate.forbidden",
      started: "teammate.forbidden",
      left: [chatId],
    });
    expect(results.map(({ isError }) => isError)).toStrictEqual([false, true]);
    expect(results[1]?.text).toContain("only an admin may");
    await expect(mineOf(ann)).resolves.toStrictEqual([]);
  });

  it("is proposed only where its person can press", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(says("Yes?"), says("Hello."));
    const { teammateId } = await ann.api.teammates.create({
      ...setup,
      key: crypto.randomUUID(),
    });
    const { chats } = ann.api;
    await settled(await openTab(chats, await startChat(chats, "Hi.")));
    const withSoul = await startChat(chats, "Hi, Ada.", {
      about: { kind: "teammate", id: teammateId },
    });
    await settled(await openTab(chats, withSoul));

    expect(
      provider.requests.map((request) =>
        offered(request).includes("proposeSoul")
      )
    ).toStrictEqual([true, false]);
    // Elsewhere by what the turn is: Plan mode, a routine's, a chat app's, a shared chat's.
    const own = { via: "web" } as const;
    expect([
      soulsIn(undefined, true, own),
      soulsIn(undefined, true, { ...own, plan: true }),
      soulsIn(undefined, true, { ...own, unattended: true }),
      soulsIn(undefined, true, { via: "slack" }),
      soulsIn(undefined, false, own),
    ]).toStrictEqual([{ souls: true }, {}, {}, {}, {}]);
  });
});

const asksOne = (label: string, times = 1) =>
  toolStep("askQuestions", {
    questions: Array.from({ length: times }, (_, at) => ({
      kind: "choice",
      question: `${label} ${at}?`,
      options: [
        { label: "This", description: "The first." },
        { label: "That", description: "The second." },
      ],
      multiple: false,
    })),
  });

describe("a chat started to get a Soul", slow, () => {
  it("asks one thing in all, and is told how to get to a Soul until there is one", async () => {
    const ann = await member(idp);
    const { chats } = ann.api;
    const asked = Array.from({ length: chatMakeLimits.soulQuestions });
    const provider = await fakeProvider(
      asksOne("Two at once", 2),
      ...asked.map((_, at) => asksOne(`Question ${at}`)),
      asksOne("One too many"),
      proposes(),
      says("Enjoy.")
    );
    const chatId = await startChat(chats, "My new Soul is called Mila.", {
      start: {
        key: crypto.randomUUID(),
        title: "Mila",
        make: { kind: "soul" },
      },
    });
    const tab = await openTab(chats, chatId);
    await ended(tab, "My new Soul is called Mila.");
    for (const at of asked.keys()) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other, as a person gives them
      await ask(chats, chatId, `Answer ${at}`);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await ended(tab, `Answer ${at}`);
    }
    const results = await resultsIn(ann, chatId);
    const told = "started this chat to get a Soul";
    const before = sentText(provider.requests.slice(-1)).split(told).length - 1;
    await chats.makeSoul(chatId, { messageId: newestIn(tab), ...leaf });
    await ask(chats, chatId, "Thanks!");
    await answered(tab, "Thanks!");
    const after = sentText(provider.requests.slice(-1)).split(told).length - 1;

    expect(results.map(({ tool, isError }) => [tool, isError])).toStrictEqual([
      ["askQuestions", true],
      ...asked.map(() => ["askQuestions", false]),
      ["askQuestions", true],
      ["proposeSoul", false],
    ]);
    // Told with each question, and with none after the yes.
    expect({ before, after }).toStrictEqual({
      before: asked.length + 1,
      after: asked.length + 1,
    });
    // It is about nothing: it made a Soul, and didn't become it.
    await expect(chats.summary(chatId)).resolves.toMatchObject({ about: null });
  });

  it("carries no App guides for a builder, and refuses to start with a teammate too", async () => {
    const builder = await signedInApi(idp, "builder");
    const { chats } = builder.api;
    const { teammateId } = await builder.api.teammates.create({
      ...setup,
      key: crypto.randomUUID(),
    });
    const provider = await fakeProvider(says("Hi, I'm Mila."));
    const chatId = await startChat(chats, "My new Soul is called Mila.", {
      start: {
        key: crypto.randomUUID(),
        title: "Mila",
        make: { kind: "soul" },
      },
    });
    const tab = await openTab(chats, chatId);
    await answered(tab, "My new Soul is called Mila.");
    const withStartAbout = await outcome(
      startChat(chats, "Hi.", {
        start: {
          key: crypto.randomUUID(),
          title: "Mila",
          make: { kind: "soul" },
          about: { kind: "teammate", id: teammateId },
        },
      })
    );
    const withQuestionAbout = await outcome(
      startChat(chats, "Hi.", {
        about: { kind: "teammate", id: teammateId },
        start: {
          key: crypto.randomUUID(),
          title: "Mila",
          make: { kind: "soul" },
        },
      })
    );
    const blocks = z
      .object({ system: z.array(z.object({ text: z.string() })) })
      .parse(provider.requests[0]?.body).system;

    expect({
      docs: blocks.some(({ text }) => text.includes("<docs>")),
      guides: blocks.some(({ text }) => text.startsWith("<guides>")),
      withStartAbout,
      withQuestionAbout,
    }).toStrictEqual({
      docs: true,
      guides: false,
      withStartAbout: "agent.invalid_request",
      withQuestionAbout: "agent.invalid_request",
    });
    await expect(chats.list()).resolves.toMatchObject([{ id: chatId }]);
    await expect(
      chats.listForSubject({ kind: "teammate", id: teammateId })
    ).resolves.toStrictEqual([]);
  });
});
