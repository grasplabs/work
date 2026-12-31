import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { refusalOf } from "../src/channels/answer.ts";
import { inTeams } from "../src/channels/inert-text.ts";
import { say } from "../src/channels/words.ts";
import { ChatTranscript } from "../src/chat/transcript.ts";
import { DeliveryMarks } from "../src/platform/delivery-marks.ts";
import { codeStep, keptAnswersOf, pausedReply, says } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { attacks, ordinary } from "./inert-answers.ts";
import { objectIn } from "./loaded-object.ts";
import { fakeProvider } from "./model-provider.ts";
import { unique } from "./sign-in.ts";
import {
  failsOnce,
  handOver,
  member,
  memberAnsweredBy,
  mentionIn,
  messageFrom,
  newGroup,
  onGroupRoster,
  post,
  reached,
  refusedIn,
  retriedUntil,
  teamsConversationOf,
  throttles,
  turnOverIn,
  watched,
} from "./teams-webhook.ts";

// A member's Teams message answered by the organization's agent in their
// own Teams chat in Grasp (src/channels/answer.ts): the turn runs in their
// own Workspace object, with the model provider faked behind connect, and the
// answer goes back through connect to the fake Bot Connector
// (test/bot-connector-fake.ts) on one card, the model's words as written,
// with every link form Teams reads broken (src/channels/inert-text.ts).

const idp = mockIdp();

watched();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/**
 * The person's conversations in chat apps (channels/threads.ts), with where
 * they are.
 */
const chatsOf = async (userId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT chat_id AS id, platform, direct FROM channel_threads WHERE user_id = ?"
  )
    .bind(userId)
    .all<{ id: string; platform: string; direct: number }>();
  return results;
};

/** The answers posted in `conversation`: each message's whole activity, as JSON. */
const answersIn = async (conversation: string): Promise<string[]> => {
  const { activities } = await reached(conversation);
  return (
    activities
      .filter(({ type }) => type === "message")
      .map((activity) => JSON.stringify(activity))
      // Not the card offering their own Microsoft 365 (connect-own.ts).
      .filter((activity) => !activity.includes("/connect-microsoft"))
  );
};

/**
 * A conversation's delivery mark (platform/delivery-marks.ts), as far as the
 * tests here read it.
 */
const markSchema = z.looseObject({ at: z.number() });

/**
 * Sets the time `object`'s retry of a refused post waits for an hour
 * ahead, a wait the test holds rather than core's own short pause: set
 * again after its alarm ran out the delivery under way, should a try
 * Teams refused meanwhile have set a time of its own.
 */
const retryAhead = async (
  object: Awaited<ReturnType<typeof teamsConversationOf>>["object"]
): Promise<void> => {
  for (let round = 1; round <= 50; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one round after another
    const held = await runInDurableObject(object, async (instance, state) => {
      const at = Date.now() + 60 * 60_000;
      const mark = markSchema.parse(state.storage.kv.get("delivery:posts"));
      state.storage.kv.put("delivery:posts", { ...mark, at });
      // The delivery under way, if any, goes first.
      await instance.alarm();
      const now = markSchema.parse(state.storage.kv.get("delivery:posts"));
      return now.at === at;
    });
    if (held) {
      return;
    }
  }
  throw new Error(
    "Expected delivery to try Teams no more before the time its retry waits for"
  );
};

/** A paragraph of `words`, a third of what one Teams message takes. */
const part = (words: string): string => `${words}. `.repeat(300).trim();

/**
 * Until `person`'s direct message's object kept `said` and holds no turn:
 * its last turn over there, whatever Teams has been sent. Its object.
 */
const turnOver = async (
  person: Awaited<ReturnType<typeof member>>,
  said: string
) => {
  const { object } = await teamsConversationOf(
    person.userId,
    { kind: "direct" },
    person.teams.conversation
  );
  await turnOverIn(object, async () => {
    const kept = await keptAnswersOf(person.userId);
    expect(kept.flat().join("\n")).toContain(said);
  });
  return object;
};

// Each answer, by its words: not the thumbs that follow a streamed one.
const answersSaid = async (conversation: string) => {
  const answers = await answersIn(conversation);
  return answers.flatMap((answer) =>
    ["Hi, Ann.", "Hi, Bo.", "Still here."].filter((text) =>
      answer.includes(text)
    )
  );
};

describe("a member's question", setUpTime, () => {
  it("is answered in their own Teams chat, labelled as made by AI", async () => {
    const { userId, teams } = await member(
      idp,
      says("Leave lasts sixteen weeks.")
    );

    await post(messageFrom(teams, { text: "How long is parental leave?" }));

    const chats = await chatsOf(userId);
    expect(chats).toMatchObject([{ platform: "teams", direct: 1 }]);
    // The answer, on its card.
    const answers = await answersIn(teams.conversation);
    const answer = answers.join("\n");
    expect({
      answered: answer.includes("Leave lasts sixteen weeks"),
      // Labelled as made by AI, as Teams shows it.
      aiLabel: answer.includes("AIGeneratedContent"),
    }).toStrictEqual({
      answered: true,
      aiLabel: true,
    });
  });

  it("goes on in the same chat, and another person's stays apart", async () => {
    const provider = await fakeProvider(
      says("Hi, Ann."),
      says("Hi, Bo."),
      says("Still here.")
    );
    const ann = await memberAnsweredBy(idp, provider);
    const bo = await memberAnsweredBy(idp, provider);

    await post(messageFrom(ann.teams, { text: "Hello" }));
    await post(messageFrom(bo.teams, { text: "Hello" }));
    await post(messageFrom(ann.teams, { text: "Are you there?" }));

    const [annChats, boChats] = await Promise.all([
      chatsOf(ann.userId),
      chatsOf(bo.userId),
    ]);
    expect(annChats).toHaveLength(1);
    expect(boChats).toHaveLength(1);
    expect(annChats[0]?.id).not.toBe(boChats[0]?.id);
    await expect(answersSaid(ann.teams.conversation)).resolves.toStrictEqual([
      "Hi, Ann.",
      "Still here.",
    ]);
    await expect(answersSaid(bo.teams.conversation)).resolves.toStrictEqual([
      "Hi, Bo.",
    ]);
  });

  it("shows Stephen typing while the turn runs, before the answer", async () => {
    const { reply, release } = pausedReply(says("All done."), 3);
    const { teams } = await member(idp, reply);

    const posting = post(messageFrom(teams));
    // Typing is shown at once, and again every few seconds.
    await expect
      .poll(
        async () => {
          const { activities } = await reached(teams.conversation);
          return activities;
        },
        {
          timeout: 10_000,
        }
      )
      .toContainEqual(expect.objectContaining({ type: "typing" }));
    release();
    await posting;

    const { activities } = await reached(teams.conversation);
    const types = activities.map(({ type }) => type);
    expect(types.at(-1)).toBe("message");
    expect(types.indexOf("typing")).toBeLessThan(types.indexOf("message"));
  });
});

/** A file shared in a private chat, as Teams sends one. */
const leaveFile = {
  contentType: "application/vnd.microsoft.teams.file.download.info",
  contentUrl: "https://acme.sharepoint.test/leave.pdf",
  name: "leave.pdf",
  content: {
    downloadUrl: "https://acme.sharepoint.test/leave.pdf",
    uniqueId: "leave",
    fileType: "pdf",
  },
};

describe("a turn that can't answer", setUpTime, () => {
  it("ends in Stephen's line, in the language the question was asked in", async () => {
    const { teams } = await member(idp, {
      status: 500,
      errorType: "api_error",
    });

    await post(
      messageFrom(teams, { text: "Wat staat er morgen in mijn agenda?" })
    );

    const { lines } = await reached(teams.conversation);
    expect(lines).toStrictEqual([
      "Het AI-model reageert nu niet. Probeer het later opnieuw.",
    ]);
  });

  it("ends in Stephen's line, never the words it said before it failed", async () => {
    const { teams } = await member(
      idp,
      {
        ...codeStep("return (await tools.chatInfo()).now;"),
        text: "Let me look that up for you.",
      },
      { status: 500, errorType: "api_error" }
    );

    await post(messageFrom(teams, { text: "What's on tomorrow?" }));

    const { activities, lines } = await reached(teams.conversation);
    expect({
      lines: lines.filter((line) => line !== undefined),
      partial: JSON.stringify(activities).includes("Let me look"),
    }).toStrictEqual({
      lines: [say("aiDown", "en")],
      partial: false,
    });
  });

  it("ends in the line that the AI model is busy when the AI provider keeps limiting requests", async () => {
    const limited = {
      status: 429,
      errorType: "rate_limit_error",
      headers: { "retry-after": "1" },
    };
    // Refused for its rate, the provider's SDK retries and all.
    const { teams } = await member(idp, limited, limited, limited);

    await post(messageFrom(teams, { text: "What's on tomorrow?" }));

    const { lines } = await reached(teams.conversation);
    expect(lines.filter((line) => line !== undefined)).toStrictEqual([
      say("busy", "en"),
    ]);
  });

  it("ends in the line that the company's AI account reached its limit, never that the model is busy, when the AI provider's account has no credit left", async () => {
    // OpenAI's refusal for an account out of credit: a 429, never a wait
    // that passes.
    const { teams } = await member(idp, {
      status: 429,
      errorType: "insufficient_quota",
    });

    await post(messageFrom(teams, { text: "What's on tomorrow?" }));

    const { lines } = await reached(teams.conversation);
    expect(lines.filter((line) => line !== undefined)).toStrictEqual([
      say("accountLimit", "en"),
    ]);
  });

  it("ends in the line that the company's AI provider refuses its key, never that something went wrong, when the provider refuses the key", async () => {
    const { teams } = await member(idp, {
      status: 401,
      errorType: "authentication_error",
    });

    await post(messageFrom(teams, { text: "What's on tomorrow?" }));

    const { lines } = await reached(teams.conversation);
    expect(lines.filter((line) => line !== undefined)).toStrictEqual([
      say("keyRefused", "en"),
    ]);
  });

  it("asks for text when a message has none", async () => {
    const { teams, provider } = await member(idp);

    await post(messageFrom(teams, { text: "" }));

    const { lines } = await reached(teams.conversation);
    expect(lines).toStrictEqual([
      "I can only read text for now. Type your question, and I'll answer it.",
    ]);
    expect(provider.requests).toHaveLength(0);
  });

  it("says it can't read a file, alone or before it answers what the message with it says", async () => {
    const answer = `Leave lasts sixteen weeks ${unique()}.`;
    const { teams } = await member(idp, says(answer));
    await post(messageFrom(teams, { text: "", attachments: [leaveFile] }));
    await post(
      messageFrom(teams, {
        text: "How long is parental leave?",
        attachments: [leaveFile],
      })
    );

    const { activities } = await reached(teams.conversation);
    const said = activities
      .filter(({ type }) => type === "message")
      .map((activity) => JSON.stringify(activity))
      .flatMap((activity) => {
        if (activity.includes(answer)) {
          return ["answer"];
        }
        return activity.includes(say("filesUnread", "en")) ? ["file"] : [];
      });
    expect(said).toStrictEqual(["file", "file", "answer"]);
  });

  it("answers what a message with a file says though Teams refused the line about the file", async () => {
    const answer = `Leave lasts sixteen weeks ${unique()}.`;
    const { teams } = await member(idp, says(answer));
    await failsOnce(teams.conversation, say("filesUnread", "en"), 400);

    await post(
      messageFrom(teams, {
        text: "How long is parental leave?",
        attachments: [leaveFile],
      })
    );

    const { activities, refused } = await reached(teams.conversation);
    expect({
      refused,
      answered: activities.some((activity) =>
        JSON.stringify(activity).includes(answer)
      ),
    }).toStrictEqual({ refused: [say("filesUnread", "en")], answered: true });
  });
});

/** What a Teams activity carries that these tests read. */
const activitySchema = z
  .object({
    text: z.string().optional(),
    attachments: z
      .array(
        z
          .object({
            content: z
              .object({
                body: z
                  .array(z.object({ text: z.string().optional() }).loose())
                  .optional(),
              })
              .loose()
              .optional(),
          })
          .loose()
      )
      .optional(),
    entities: z
      .array(z.object({ streamType: z.string().optional() }).loose())
      .optional(),
  })
  .loose();

/** What Teams was sent in `conversation`, each activity as read here. */
const activitiesIn = async (conversation: string) => {
  const { activities } = await reached(conversation);
  return activities.map((activity) => activitySchema.parse(activity));
};

/** The first `TextBlock` of each card Teams was sent in `conversation`. */
const cardTextsIn = async (conversation: string): Promise<string[]> => {
  const activities = await activitiesIn(conversation);
  return activities.flatMap(({ attachments = [] }) =>
    attachments.flatMap(({ content }) => {
      const text = content?.body?.[0]?.text;
      return text === undefined ? [] : [text];
    })
  );
};

/** Where a card's text would still read as an inline link or a definition. */
const linkForm = /\]\(|\]:/u;

const readAnswers = async (conversation: string) => {
  const texts = await cardTextsIn(conversation);
  return texts.filter((text) => text.startsWith("Read"));
};

describe("a member's answer with links the model wrote", setUpTime, () => {
  it("is only ever a card showing them as written, every link form broken, in a private chat and a group chat, and kept as written", async () => {
    const ann = await member(idp, says(attacks), says(attacks));
    const group = newGroup();
    await onGroupRoster(group, [{ person: ann.teams }]);

    await post(messageFrom(ann.teams, { text: "How does leave work?" }));
    await post(mentionIn(ann.teams, group, "How does leave work?"));

    const [inPrivate, inGroup] = [
      await readAnswers(ann.teams.conversation),
      await readAnswers(group),
    ];
    const activities = [
      ...(await activitiesIn(ann.teams.conversation)),
      ...(await activitiesIn(group)),
    ];
    expect({
      // Never Teams' own stream, nor message text, which renders HTML,
      // images and links: only the card's `TextBlock`, which reads no
      // HTML or images.
      streamed: activities.some(({ entities = [] }) =>
        entities.some(({ streamType }) => streamType !== undefined)
      ),
      inText: activities.some(
        ({ text }) => text?.includes("evil.com") === true
      ),
      // The card as it ends: the model's words, each link form broken.
      cards: [inPrivate.at(-1), inGroup.at(-1)],
      // Nothing posted, the cards updated while written included, holds
      // a form a card reads as a link.
      linkForms: [...inPrivate, ...inGroup].filter((text) =>
        linkForm.test(text)
      ),
      kept: await keptAnswersOf(ann.userId),
    }).toStrictEqual({
      streamed: false,
      inText: false,
      cards: [inTeams(attacks), inTeams(attacks)],
      linkForms: [],
      kept: [[attacks], [attacks]],
    });
  });

  it("keeps an ordinary answer's words and formatting, nothing escaped", async () => {
    const { teams } = await member(idp, says(ordinary));

    await post(messageFrom(teams, { text: "How does leave work?" }));

    const cards = await cardTextsIn(teams.conversation);
    expect(cards.findLast((text) => text.includes("Leave"))).toBe(ordinary);
  });
});

/** What Teams' adapter throws for a post Teams answered with HTTP `code`. */
const status = (code: number) => ({
  name: "NetworkError",
  originalError: { status: code },
});

/** What Slack's client throws for a call Slack refused with `error`. */
const slack = (error: string) => ({
  code: "slack_webapi_platform_error",
  data: { error },
});

describe("a post Teams or Slack refuses", () => {
  it("is tried again when it may pass, given up where nobody can read it, and refused for what it says", () => {
    expect({
      throttled: refusalOf({ name: "AdapterRateLimitError", retryAfter: 60 }),
      throttledUnsaid: refusalOf({ name: "AdapterRateLimitError" }),
      // Microsoft retries a failed precondition as it does a 429.
      precondition: refusalOf(status(412)),
      timeout: refusalOf(status(408)),
      tooMany: refusalOf(status(429)),
      gateway: refusalOf(status(502)),
      network: refusalOf(new TypeError("fetch failed")),
      uninstalled: refusalOf({ name: "PermissionError" }),
      missing: refusalOf(status(404)),
      bad: refusalOf(status(400)),
      slackGone: refusalOf(slack("channel_not_found")),
      slackPassing: refusalOf(slack("internal_error")),
      slackBad: refusalOf(slack("msg_too_long")),
    }).toStrictEqual({
      throttled: { afterMs: 60_000 },
      throttledUnsaid: { afterMs: undefined },
      precondition: { afterMs: undefined },
      timeout: { afterMs: undefined },
      tooMany: { afterMs: undefined },
      gateway: { afterMs: undefined },
      network: { afterMs: undefined },
      uninstalled: "gone",
      missing: "gone",
      bad: "refused",
      slackGone: "gone",
      slackPassing: { afterMs: undefined },
      slackBad: "refused",
    });
  });
});

describe("a member's answer Teams throttles", setUpTime, () => {
  it("posts an answer given while a retry was under way, asked for after one asked for while it waited", async () => {
    const first = `First answer ${unique()}.`;
    const second = `Second answer ${unique()}.`;
    const third = `Third answer ${unique()}.`;
    const person = await member(idp, says(first), says(second), says(third));
    const { conversation } = person.teams;
    // Teams throttles the first answer until let go: however often core
    // tries it again meanwhile, nothing is posted before the retry below.
    const teams = await throttles(conversation, first);
    // Each ask for delivery, counted; told by flags, the object runs in
    // its own context.
    const flags = { asks: 0, armed: false, held: false, released: false };
    // oxlint-disable-next-line typescript/unbound-method -- called with its marks below
    const { due } = DeliveryMarks.prototype;
    const asks = vi
      .spyOn(DeliveryMarks.prototype, "due")
      .mockImplementation(function counted(
        this: DeliveryMarks,
        ...args: Parameters<DeliveryMarks["due"]>
      ) {
        flags.asks += 1;
        due.apply(this, args);
      });
    // Once armed, the next delivery waits once it read how far the
    // transcript went.
    // oxlint-disable-next-line typescript/unbound-method -- called with its transcript below
    const { lastId } = ChatTranscript.prototype;
    const held = vi
      .spyOn(ChatTranscript.prototype, "lastId")
      .mockImplementation(async function read(this: ChatTranscript) {
        const last = await lastId.apply(this);
        if (flags.armed) {
          flags.armed = false;
          flags.held = true;
          while (!flags.released) {
            // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
            await scheduler.wait(10);
          }
        }
        return last;
      });
    onTestFinished(() => {
      flags.released = true;
      asks.mockRestore();
      held.mockRestore();
    });

    const asked = await handOver(
      messageFrom(person.teams, { text: "What is the first thing?" })
    );
    await refusedIn(conversation, first);
    const { object } = await teamsConversationOf(
      person.userId,
      { kind: "direct" },
      conversation
    );
    await retryAhead(object);
    const { refused: refusedBefore } = await reached(conversation);
    // Answered while the refused post waits: asked for, and Teams not
    // tried before the time its retry waits for.
    const before = flags.asks;
    const next = await handOver(
      messageFrom(person.teams, { text: "And the second thing?" })
    );
    await turnOver(person, second);
    await vi.waitFor(() => {
      expect(flags.asks).toBeGreaterThan(before);
    });
    // Its turn settled, with delivery asked for as it did
    // (`AgentConversation`'s `show`); then every delivery asked for by
    // then goes before its alarm's own (`#delivering`), and Teams has
    // refused all they tried.
    await vi.waitFor(async () => {
      const settled = await runInDurableObject(object, (instance: object) => {
        const { shown } = z
          .object({ shown: z.object({ running: z.boolean().optional() }) })
          .parse(Reflect.get(objectIn(instance), "conversation"));
        return shown.running === false;
      });
      expect(settled).toBeTruthy();
    });
    await runInDurableObject(object, async (instance) => {
      await instance.alarm();
    });
    const { refused: refusedAfter } = await reached(conversation);
    const triedEarly = refusedAfter.length - refusedBefore.length;
    // Only a try Teams takes reads how far the transcript went: armed
    // first, the next try Teams takes waits there.
    flags.armed = true;
    await teams.letGo();
    // The retry's time come, without waiting it out: nothing tried
    // since the count, the next try is this one.
    await runInDurableObject(
      object,
      (_: unknown, state: DurableObjectState) => {
        const mark = markSchema.parse(state.storage.kv.get("delivery:posts"));
        state.storage.kv.put("delivery:posts", { ...mark, at: Date.now() });
      }
    );
    const woken = runDurableObjectAlarm(object);
    await vi.waitFor(() => {
      expect(flags.held).toBeTruthy();
    });
    // Answered while that retry is under way: asked for again.
    const during = flags.asks;
    const last = await handOver(
      messageFrom(person.teams, { text: "And the third thing?" })
    );
    await turnOver(person, third);
    await vi.waitFor(() => {
      expect(flags.asks).toBeGreaterThan(during);
    });
    flags.released = true;
    await woken;

    await vi.waitFor(
      async () => {
        const shown = await answersIn(conversation);
        expect(shown.some((answer) => answer.includes(third))).toBeTruthy();
      },
      { timeout: 20_000, interval: 50 }
    );
    await Promise.all([asked.settled(), next.settled(), last.settled()]);
    const answers = await answersIn(conversation);
    const shown = answers.join("\n");
    expect({
      triedEarly,
      first: shown.split(first).length - 1,
      second: shown.split(second).length - 1,
      third: shown.split(third).length - 1,
      inOrder:
        shown.indexOf(first) < shown.indexOf(second) &&
        shown.indexOf(second) < shown.indexOf(third),
    }).toStrictEqual({
      triedEarly: 0,
      first: 1,
      second: 1,
      third: 1,
      inOrder: true,
    });
  });

  it("posts an answer given while the rest of a long one waited out Teams, after that rest", async () => {
    // Three messages' worth, the second holding the marker.
    const long = [
      part("The first part of a long answer"),
      part("The first part again"),
      part("The second part, SECOND-PART"),
      part("The third part of it"),
      part("The third part again"),
    ].join("\n\n");
    const second = `Second answer ${unique()}.`;
    const person = await member(idp, says(long), says(second));
    const { conversation } = person.teams;
    await failsOnce(conversation, "SECOND-PART", 429);

    const asked = await handOver(
      messageFrom(person.teams, { text: "Tell me everything." })
    );
    await refusedIn(conversation, "SECOND-PART");
    const later = await handOver(
      messageFrom(person.teams, { text: "And the second thing?" })
    );
    const object = await turnOver(person, second);
    await retriedUntil(object, async () => {
      const shown = await answersIn(conversation);
      expect(shown.some((answer) => answer.includes(second))).toBeTruthy();
    });
    await Promise.all([asked.settled(), later.settled()]);

    const answers = await answersIn(conversation);
    const shown = answers.join("\n");
    expect({
      rest: answers.filter((answer) => answer.includes("SECOND-PART")).length,
      second: shown.split(second).length - 1,
      inOrder: shown.indexOf("The third part") < shown.indexOf(second),
    }).toStrictEqual({ rest: 1, second: 1, inOrder: true });
  });

  it("posts Stephen's line for a turn that failed after saying something, though another answered before Teams took it", async () => {
    // A provider failing with a 500 is down: its own line.
    const failed = say("aiDown", "en");
    const second = `Second answer ${unique()}.`;
    const person = await member(
      idp,
      {
        ...codeStep("return (await tools.chatInfo()).now;"),
        text: "Let me look that up for you.",
      },
      { status: 500, errorType: "api_error" },
      says(second)
    );
    const { conversation } = person.teams;
    await failsOnce(conversation, failed, 429);

    const asked = await handOver(
      messageFrom(person.teams, { text: "What's on tomorrow?" })
    );
    await refusedIn(conversation, failed);
    const later = await handOver(
      messageFrom(person.teams, { text: "And the day after?" })
    );
    const object = await turnOver(person, second);
    await retriedUntil(object, async () => {
      const shown = await answersIn(conversation);
      expect(shown.some((answer) => answer.includes(second))).toBeTruthy();
    });
    await Promise.all([asked.settled(), later.settled()]);

    const answers = await answersIn(conversation);
    const shown = answers.join("\n");
    expect({
      partial: shown.includes("Let me look"),
      failed: shown.split(failed).length - 1,
      inOrder: shown.indexOf(failed) < shown.indexOf(second),
    }).toStrictEqual({ partial: false, failed: 1, inOrder: true });
  });
});
