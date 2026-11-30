import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { channelThreadOf } from "../src/channel-threads.ts";
import { teamsAdapter } from "../src/channels/teams.ts";
import { channelConversation } from "../src/durable-objects.ts";
import { codeStep, pausedReply, says } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { guardNetwork } from "./network-guard.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import {
  member,
  memberAnsweredBy,
  mentionIn,
  messageFrom,
  newGroup,
  onGroupRoster,
  post,
  reached,
  teamsConversationOf,
  watched,
} from "./teams-door.ts";
import {
  carriedOn,
  carriedOnWith,
  heldTurn,
  mailOf,
  pressOn,
  waitingOf,
} from "./teams-press.ts";

// A person's conversation with the assistant in Teams, end to end, as its
// person and the outside systems see it: the posts Teams was sent, the
// model's requests, the mail sent, what waits in the Inbox, and what is
// kept of the conversation. The ways it can fail: a held write sent twice
// or never, an answer posted twice or half, a restart that loses or
// doubles a card, a message resent by Teams answered twice, one person's
// question reaching another's turn, two quick messages answered apart or
// one of them lost, and a conversation that outlives its person or their
// Forget.

const idp = mockIdp();
watched();
guardNetwork();

const slow = { timeout: 90_000 };

/** The words of Stephen's own sorting of a request, not a turn's request. */
const sorting = "You sort one message a person sent to Stephen";

/** Each request the model was sent for a turn, as JSON. */
const turnRequests = (provider: { requests: { body: unknown }[] }) =>
  provider.requests
    .map(({ body }) => JSON.stringify(body))
    .filter((body) => !body.includes(sorting));

/** What each post in Teams' `conversation` shows in the end: its last edit, or itself. */
const shownIn = async (conversation: string): Promise<string[]> => {
  const { sent } = await reached(conversation);
  return sent.flatMap((each) => {
    if (each.editOf !== undefined) {
      return [];
    }
    const last = sent.findLast(({ editOf }) => editOf === each.id);
    return [JSON.stringify((last ?? each).activity)];
  });
};

/** A conversation's object's env, as the test reaches into it. */
const connectOf = (instance: object): object => {
  const objectEnv: unknown = Reflect.get(instance, "env");
  if (typeof objectEnv !== "object" || objectEnv === null) {
    throw new TypeError("The conversation's object has no env");
  }
  return objectEnv;
};

/** Restarts the object `stub` where it is, as an eviction or a deploy does. */
const restarted = async (stub: DurableObjectStub): Promise<void> => {
  await runInDurableObject(stub, (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

/** The rows that name `userId`'s conversations in chat apps. */
const threadsOf = async (userId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT chat_id AS chatId FROM channel_threads WHERE user_id = ?"
  )
    .bind(userId)
    .all<{ chatId: string }>();
  return results;
};

/**
 * Until message `messageId` joined the turn under way in `person`'s
 * conversation in Teams' `conversation`: its request is that turn's. Read
 * from the object only to order the test; what the turn did is read from
 * Teams and the model.
 */
const queuedIn = async (
  person: { userId: string },
  conversation: string,
  direct: boolean,
  messageId: string
) => {
  const adapter = await teamsAdapter(env);
  const ref = await channelThreadOf(env, {
    userId: person.userId,
    platform: "teams",
    threadId: adapter.encodeThreadId({
      conversationId: conversation,
      serviceUrl: "https://smba.trafficmanager.net/emea/",
      conversationType: direct ? "personal" : "groupChat",
    }),
    direct,
  });
  await vi.waitFor(
    async () => {
      const turn = await runInDurableObject(
        channelConversation(env, ref),
        (_instance, state) => state.storage.kv.get("turn")
      );
      expect(JSON.stringify(turn)).toContain(`teams:${messageId}`);
    },
    { timeout: 20_000, interval: 20 }
  );
};

describe("a person's conversation in Teams", slow, () => {
  it("sends a held mail approved on its card once, the model reads how it went, and its answer is posted once: the Inbox lists it meanwhile, not after", async () => {
    const turn = await heldTurn(idp);
    const { teams, provider } = turn.person;
    const meanwhile = await waitingOf(turn.person);
    const asked = provider.requests.length;

    await post(pressOn(teams, turn));
    await carriedOn(teams.conversation, turn.cardId, carriedOnWith);

    const shown = await shownIn(teams.conversation);
    expect({
      meanwhile: meanwhile.length,
      after: await waitingOf(turn.person),
      mail: await mailOf(turn.mail),
      readOutcome: provider.requests.length > asked,
      answers: shown.filter((each) => each.includes(carriedOnWith)).length,
    }).toStrictEqual({
      meanwhile: 2,
      after: [],
      mail: { calls: 2, to: ["ben@acme.test", "cleo@acme.test"] },
      readOutcome: true,
      answers: 1,
    });
  });

  it("leaves one card holding the whole answer when its object restarts mid-answer", async () => {
    const answer =
      "Parental leave lasts sixteen weeks. You take it in one go, or in two parts.";
    const at = answer.indexOf("You take");
    const first = pausedReply(says(answer), at);
    const person = await member(idp, first.reply, says(answer));
    const { conversation } = person.teams;

    const posting = post(
      messageFrom(person.teams, { text: "How does leave work?" })
    );
    // Its card shows the first words, kept by its ID as Teams took it.
    await vi.waitFor(
      async () => {
        const shown = await shownIn(conversation);
        expect(
          shown.some((each) => each.includes(answer.slice(0, at)))
        ).toBeTruthy();
      },
      { timeout: 20_000 }
    );
    const at1 = await teamsConversationOf(
      person.userId,
      { kind: "direct" },
      conversation
    );
    await restarted(at1.object);
    first.release();
    // Its alarm takes the turn up again, as pi's heartbeat would.
    const at2 = await teamsConversationOf(
      person.userId,
      { kind: "direct" },
      conversation
    );
    await runDurableObjectAlarm(at2.object);
    await posting;

    const shownAfter = await shownIn(conversation);
    const cards = shownAfter.filter((each) => each.includes("Parental leave"));
    expect({
      cards: cards.length,
      whole: cards.every((each) => each.includes(answer)),
    }).toStrictEqual({ cards: 1, whole: true });
  });

  it("posts an answer whose turn ended when its object restarts before posting it", async () => {
    const answer = `Sixteen weeks, ${unique()}.`;
    const person = await member(idp, says(answer));
    const at = await teamsConversationOf(person.userId);
    // Teams takes nothing the object sends until it restarts (the objects
    // of a test share one env, so connect is put back after).
    const held = Promise.withResolvers<Response>();
    const real: unknown = await runInDurableObject(at.object, (instance) => {
      const objectEnv = connectOf(instance);
      const connect: unknown = Reflect.get(objectEnv, "CONNECT");
      if (typeof connect !== "object" || connect === null) {
        throw new TypeError("The conversation's object has no connect");
      }
      Reflect.set(
        objectEnv,
        "CONNECT",
        new Proxy(connect, {
          get: (target, key): unknown =>
            key === "channelFetch"
              ? async () => await held.promise
              : Reflect.get(target, key),
        })
      );
      return connect;
    });

    const after = channelConversation(env, at.ref);
    try {
      await at.object.receive({
        personId: person.userId,
        messageId: `1729${unique()}`,
        text: "How long is parental leave?",
        locale: "en",
        request: false,
      });
      // Its turn ended, its answer not yet posted.
      await vi.waitFor(
        async () => {
          const turn = await runInDurableObject(at.object, (_instance, state) =>
            state.storage.kv.get("turn")
          );
          expect(JSON.stringify(turn)).toContain('"end"');
        },
        { timeout: 20_000, interval: 20 }
      );
      await restarted(at.object);
    } finally {
      held.reject(new Error("Restarted"));
      await runInDurableObject(after, (instance) => {
        Reflect.set(connectOf(instance), "CONNECT", real);
      });
    }
    await runDurableObjectAlarm(after);

    await vi.waitFor(
      async () => {
        const { activities } = await reached(at.conversation);
        expect(JSON.stringify(activities)).toContain(answer);
      },
      { timeout: 20_000, interval: 50 }
    );
  });

  it("answers a message Teams sends again once, with one model request", async () => {
    const question = `Say it once, ${unique()}.`;
    const person = await member(idp, says("Once."), says("Twice."));
    const message = messageFrom(person.teams, { text: question });

    await post(message);
    // Teams thinks the delivery failed, and sends it again.
    await post(message);

    const shown = await shownIn(person.teams.conversation);
    expect({
      requests: turnRequests(person.provider).filter((body) =>
        body.includes(question)
      ).length,
      answers: shown.filter((each) => each.includes("Once.")).length,
      again: shown.some((each) => each.includes("Twice.")),
    }).toStrictEqual({ requests: 1, answers: 1, again: false });
  });

  it("keeps two people in one thread apart: neither's question reaches the other's turn", async () => {
    const ann = await member(idp, says("For Ann."), says("For Bo."));
    const bo = await memberAnsweredBy(idp, ann.provider);
    const group = newGroup();
    await onGroupRoster(group, [{ person: ann.teams }, { person: bo.teams }]);
    const annAsks = `Ann asks about ${unique()}`;
    const boAsks = `Bo asks about ${unique()}`;

    await post(mentionIn(ann.teams, group, annAsks));
    await post(mentionIn(bo.teams, group, boAsks));

    const bodies = turnRequests(ann.provider);
    const [annThreads, boThreads] = [
      await threadsOf(ann.userId),
      await threadsOf(bo.userId),
    ];
    expect({
      ann: bodies.some((body) => body.includes(annAsks)),
      bo: bodies.some((body) => body.includes(boAsks)),
      mixed: bodies.some(
        (body) => body.includes(annAsks) && body.includes(boAsks)
      ),
      threads: [annThreads.length, boThreads.length],
    }).toStrictEqual({ ann: true, bo: true, mixed: false, threads: [1, 1] });
  });

  it("is erased with its person: its row and what it kept go, and it takes nothing more", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await member(idp, says("Noted."));
    await post(messageFrom(person.teams, { text: `Remember ${unique()}.` }));
    const [before] = await threadsOf(person.userId);
    const { object } = await teamsConversationOf(
      person.userId,
      { kind: "direct" },
      person.teams.conversation
    );
    // Made again by that call: dropped below with the person.
    const [row] = await threadsOf(person.userId);

    await admin.api.members.remove(person.userId);
    await admin.api.members.erase(person.userId, String(person.person.name));

    const taken = await outcome(
      object.receive({
        personId: person.userId,
        messageId: `1729${unique()}`,
        text: "Still there?",
        locale: "en",
        request: false,
      })
    );
    expect({
      taken,
      kept: before?.chatId === row?.chatId,
      rows: await threadsOf(person.userId),
    }).toStrictEqual({
      taken: "agent.chat_not_found",
      kept: true,
      rows: [],
    });
  });

  it("starts anew once its person forgets their chat apps in Settings, with nothing of before", async () => {
    const codeword = `zq${unique()}`;
    const person = await member(idp, says("Noted."), says("I don't know."));
    await post(
      messageFrom(person.teams, { text: `My codeword is ${codeword}.` })
    );
    const [before] = await threadsOf(person.userId);

    await person.api.channelAccounts.forgetConversations();
    await post(messageFrom(person.teams, { text: "What is my codeword?" }));

    const [after] = await threadsOf(person.userId);
    expect({
      fresh: after !== undefined && after.chatId !== before?.chatId,
      told: turnRequests(person.provider).at(-1)?.includes(codeword),
    }).toStrictEqual({ fresh: true, told: false });
  });

  it("answers two quick messages in a direct message together, once, the model reading both in one turn", async () => {
    const both = "The board meets at ten, and the budget is due Friday.";
    // Its first step says a few words, and is held after the first of them.
    const first = pausedReply(
      {
        ...codeStep('export default async () => "looked";'),
        text: "Let me look.",
      },
      4
    );
    const person = await member(idp, first.reply, says(both));
    const meets = `When does the board meet? ${unique()}`;
    const due = `And when is the budget due? ${unique()}`;
    const { conversation } = person.teams;

    const asking = post(messageFrom(person.teams, { text: meets }));
    await vi.waitFor(
      () => {
        expect(person.provider.requests.length).toBeGreaterThan(0);
      },
      { timeout: 20_000 }
    );
    const second = messageFrom(person.teams, { text: due });
    const adding = post(second);
    await queuedIn(person, conversation, true, second.id);
    first.release();
    await Promise.all([asking, adding]);

    const bodies = turnRequests(person.provider);
    const shown = await shownIn(conversation);
    expect({
      answers: shown.filter((each) => each.includes(both)).length,
      readBoth: bodies.some(
        (body) => body.includes(meets) && body.includes(due)
      ),
      requests: bodies.length,
    }).toStrictEqual({ answers: 1, readBoth: true, requests: 2 });
  });

  it("answers two quick mentions of one person in a group together, once", async () => {
    const both = "The board meets at ten, and the budget is due Friday.";
    // Its first step says a few words, and is held after the first of them.
    const first = pausedReply(
      {
        ...codeStep('export default async () => "looked";'),
        text: "Let me look.",
      },
      4
    );
    const ann = await member(idp, first.reply, says(both));
    const group = newGroup();
    await onGroupRoster(group, [{ person: ann.teams }]);
    const meets = `When does the board meet? ${unique()}`;
    const due = `And when is the budget due? ${unique()}`;

    const asking = post(mentionIn(ann.teams, group, meets));
    await vi.waitFor(
      () => {
        expect(ann.provider.requests.length).toBeGreaterThan(0);
      },
      { timeout: 20_000 }
    );
    const second = mentionIn(ann.teams, group, due);
    const adding = post(second);
    await queuedIn(ann, group, false, second.id);
    first.release();
    await Promise.all([asking, adding]);

    const bodies = turnRequests(ann.provider);
    const shown = await shownIn(group);
    expect({
      answers: shown.filter((each) => each.includes(both)).length,
      readBoth: bodies.some(
        (body) => body.includes(meets) && body.includes(due)
      ),
    }).toStrictEqual({ answers: 1, readBoth: true });
  });
});
