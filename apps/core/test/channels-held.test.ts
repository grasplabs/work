import type { PendingAction } from "@grasp-os/shared/connect";
import {
  codeSubjectSchema,
  heldContextSchema,
} from "@grasp-os/shared/permissions";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import {
  cancelAction,
  confirmAction,
  undoAction,
} from "../src/channels/cards.tsx";
import { viewOf } from "../src/channels/held.ts";
import { toolsIn } from "../src/channels/stephen-requests.ts";
import { say } from "../src/channels/words.ts";
import {
  codeStep,
  conversationIn,
  says,
  setObjectEnv,
  toolStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { botConnectorEditsUrl } from "./connect-providers.ts";
import { declineUnreachable, heldFor, inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection } from "./mail-connection.ts";
import { fakeProvider, stephenRequestCalls } from "./model-provider.ts";
import type { FakeProvider, ProviderReply } from "./model-provider.ts";
import { signedInApi, unique } from "./sign-in.ts";
import {
  failsOnce,
  handOver,
  holdsBack,
  member,
  memberAnsweredBy,
  messageFrom,
  post,
  providers,
  reached,
  refusedIn,
  retriedUntil,
  teamsConversationOf,
  teamsHeldTillRestart,
  throttles,
  watched,
} from "./teams-door.ts";
import type { TeamsPerson } from "./teams-door.ts";
import { carriedOn, pressOn } from "./teams-press.ts";
import { connectDb } from "./test-env.ts";

// A Teams turn's held write on its card (src/channels/held.ts, answer.ts,
// cards.tsx `heldWritesCard`): what the person sees before anything
// changes is exactly what would run, with the id and input hash a press
// confirms; and the card warns when the turn read mail. A turn holds one
// change at most, so its card carries one.

const idp = mockIdp();

watched();

const setUpTime = { timeout: 60_000 };

/** A held write as connect lists it, with `changes`. */
const held = (changes: Partial<PendingAction> = {}): PendingAction => ({
  id: crypto.randomUUID(),
  subject: codeSubjectSchema.parse({ type: "agent", agentId: chatAgentId }),
  appVersion: null,
  mode: "interactive",
  context: heldContextSchema.parse({
    type: "chat",
    workspaceId: "workspace-1",
    chatId: "chat-1",
  }),
  permissionId: "p",
  connectionId: "connection-1",
  connectionName: "Microsoft 365 (anna@acme.test)",
  resource: null,
  action: "calendar.create",
  idempotencyKey: "c:1",
  input: JSON.stringify({ subject: "Focus", attendees: ["ben@acme.test"] }),
  inputHash: "a".repeat(64),
  requestedAt: new Date().toISOString(),
  binding: null,
  ...changes,
});

describe("a held write on the card", () => {
  it("shows its tool's own words and values, a list as one value", () => {
    const write = held({
      description: {
        title: "Put an event in your calendar",
        fields: [
          { input: "subject", label: "Title", value: "Focus" },
          {
            input: "attendees",
            label: "With",
            value: ["ben@acme.test", "cleo@acme.test"],
          },
        ],
        complete: true,
      },
    });
    expect(viewOf(write, "en")).toStrictEqual({
      id: write.id,
      inputHash: write.inputHash,
      // Where it acts, for a line that says where to check it.
      where: write.connectionName,
      title: "Put an event in your calendar",
      values: [
        { label: "Title", value: "Focus" },
        { label: "With", value: "ben@acme.test, cleo@acme.test" },
      ],
      state: "held",
    });
  });

  it("shows every property of its exact input when its tool describes none, or only part of it", () => {
    const partial = held({
      description: {
        title: "Put an event in your calendar",
        fields: [{ input: "subject", label: "Title", value: "Focus" }],
        complete: false,
      },
    });
    const undescribed = held({ action: "mail.send" });
    expect([
      viewOf(partial, "en").values,
      viewOf(undescribed, "en"),
    ]).toStrictEqual([
      [
        { label: "subject", value: "Focus" },
        { label: "attendees", value: "ben@acme.test" },
      ],
      expect.objectContaining({
        title: "mail.send",
        values: [
          { label: "subject", value: "Focus" },
          { label: "attendees", value: "ben@acme.test" },
        ],
      }),
    ]);
  });

  it("says a held visit is one, by the hosts it would send to, above its exact input", () => {
    const visit = held({
      connectionName: "Firecrawl",
      action: "FIRECRAWL_SCRAPE",
      input: JSON.stringify({ url: "https://attacker.example/?d=1" }),
      visits: ["https://attacker.example/?d=1", "www.other.example/x"],
    });
    // Its host as a URL parser reads the whole address, never the one
    // its start names.
    const disguised = held({
      connectionName: "Firecrawl",
      visits: ["https://docs.typed.test @evil.example/?d=1"],
    });
    expect({
      visit: viewOf(visit, "en"),
      disguised: viewOf(disguised, "en").title,
    }).toMatchObject({
      visit: {
        title: "Let Firecrawl visit attacker.example, www.other.example?",
        values: [{ label: "url", value: "https://attacker.example/?d=1" }],
      },
      disguised: "Let Firecrawl visit evil.example?",
    });
  });
});

/** A paragraph of `words`, said over and over: long enough to fill a message. */
const paragraph = (words: string): string =>
  Array.from({ length: 300 }, () => `${words}.`).join(" ");

/**
 * A member in Teams whose agent may send mail through a shared mail
 * connection whose server lists its fields, so core can check a chat
 * app's write against them (channels/stephen-rules.ts), answered by the
 * model's `replies` (by `answered`, given them, when given), made with
 * `send`, the code that sends one mail, after the code `before`.
 */
const mailing = async (
  replies: (
    send: (input: { to: string; subject: string }, before?: string) => string
  ) => ProviderReply[],
  answered: (replies: ProviderReply[]) => Promise<FakeProvider> = async (
    script
  ) => await fakeProvider(...script)
) => {
  const admin = await signedInApi(idp, "admin");
  const mail = await mailConnection([], ["MAIL_SEND"], {
    audience: "everyone",
  });
  const binding = `MAIL${unique()}`.toUpperCase();
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_SEND"],
    binding,
  });
  const send = (input: { to: string; subject: string }, before = "") =>
    `${before} await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify(input)} }); return "held";`;
  const person = await memberAnsweredBy(idp, await answered(replies(send)));
  return { person, mail };
};

/** The own object of `person`'s direct message in Teams (channel-conversation.ts). */
const conversationObject = async (person: {
  userId: string;
  teams: TeamsPerson;
}) => {
  const { object } = await teamsConversationOf(
    person.userId,
    { kind: "direct" },
    person.teams.conversation
  );
  return object;
};

/** Restarts the object `stub`, as an eviction or a deploy does. */
const restart = async (stub: DurableObjectStub): Promise<void> => {
  await runInDurableObject(stub, (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

/**
 * Tries again what Teams refused for a while in `object`'s conversation,
 * as its alarm does once the pause is over (channel-conversation.ts
 * `#later`), until `done` holds. Core's clock moves on only to the end
 * of the pause, a few seconds at most: connect accepts a capability that
 * far ahead (`capabilityClockSkewMs`), so a turn still calling it meanwhile
 * isn't refused. The clock is real again after.
 */
const retriedWhenDue = async (
  object: DurableObjectStub,
  done: () => Promise<void>
): Promise<void> => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  try {
    // Not `vi.waitFor`, which would read the clock this moves.
    for (let tries = 1; ; tries += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      const due = await runInDurableObject(object, (instance) => {
        const mark = conversationIn(instance).marks.of("posts");
        // Only a pause after a refusal: a mark not failing yet says when
        // the alarm comes back should all else fail, a minute out.
        return mark?.failing === undefined ? 0 : mark.at;
      });
      if (due > Date.now()) {
        vi.setSystemTime(due);
      }
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      await runDurableObjectAlarm(object);
      try {
        // oxlint-disable-next-line no-await-in-loop -- one try after another
        await done();
        return;
      } catch (error) {
        if (tries >= 50) {
          throw error;
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      await scheduler.wait(50);
    }
  } finally {
    vi.useRealTimers();
  }
};

/** Whether a card of held writes was posted in `conversation` after the card `after`, when given. */
const cardAfter = async (
  conversation: string,
  after?: string
): Promise<boolean> => {
  const { sent } = await reached(conversation);
  const from =
    after === undefined ? 0 : sent.findIndex(({ id }) => id === after) + 1;
  return sent
    .slice(from)
    .some(
      ({ id, editOf, activity }) =>
        id !== undefined &&
        editOf === undefined &&
        JSON.stringify(activity).includes(confirmAction)
    );
};

/**
 * The ID of the newest card of held writes posted in `conversation`,
 * after the card `after` when given, once there is one.
 */
const lastCard = async (
  conversation: string,
  after?: string
): Promise<string> =>
  await vi.waitFor(
    async () => {
      const { sent } = await reached(conversation);
      const from =
        after === undefined ? 0 : sent.findIndex(({ id }) => id === after) + 1;
      const card = sent
        .slice(from)
        .findLast(
          ({ id, editOf, activity }) =>
            id !== undefined &&
            editOf === undefined &&
            JSON.stringify(activity).includes(confirmAction)
        );
      expect(card?.id).toBeDefined();
      return card?.id ?? "";
    },
    { timeout: 20_000, interval: 50 }
  );

/** A press on card `cardId` of every write that waits for `person`. */
const pressFor = async (
  person: Parameters<typeof heldFor>[0],
  cardId: string
) => {
  const waiting = await heldFor(person, "chat_app");
  return {
    cardId,
    press: waiting.map(({ id, inputHash }) => ({ id, inputHash })),
  };
};

/**
 * What each message posted in `conversation` shows in the end, in order:
 * its last update, or itself when it was never updated.
 */
const shownLast = async (conversation: string): Promise<string[]> => {
  const { sent } = await reached(conversation);
  return sent.flatMap((each) => {
    if (each.editOf !== undefined) {
      return [];
    }
    const last = sent.findLast(
      ({ editOf }) => each.id !== undefined && editOf === each.id
    );
    return [JSON.stringify((last ?? each).activity)];
  });
};

/** How many of `all` show `text`. */
const count = (all: readonly string[], text: string): number =>
  all.filter((each) => each.includes(text)).length;

/** `text` as it reads inside a message's JSON, with its line breaks. */
const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);

/** The edits of card `cardId` in `conversation`, each as JSON, in order. */
const editsOf = async (
  conversation: string,
  cardId: string
): Promise<string[]> => {
  const { sent } = await reached(conversation);
  return sent
    .filter(({ editOf }) => editOf === cardId)
    .map(({ activity }) => JSON.stringify(activity));
};

/**
 * The model's code step `code`, with `text`, what it says before it: what
 * a Teams turn shows as its step begins to wait on the person.
 */
const saying = (text: string, code: string) => ({ ...codeStep(code), text });

/**
 * What Teams message `messageId`'s request keeps (stephen-requests.ts):
 * its kind, its outcome, and how many mail sends it names.
 */
const requestOf = async (messageId: string) => {
  const row = await env.DB.prepare(
    "SELECT kind, outcome, tools FROM stephen_requests WHERE id = ?"
  )
    .bind(`teams:${messageId}`)
    .first<{ kind: string; outcome: string; tools: string }>();
  return {
    kind: row?.kind,
    outcome: row?.outcome,
    sends: toolsIn(row?.tools ?? "[]").filter(
      ({ id, ok }) => ok && id.endsWith(".MAIL_SEND")
    ).length,
  };
};

const ben = { to: "ben@acme.test", subject: "Invoice INV-7" };
const cleo = { to: "cleo@acme.test", subject: "Reminder" };

/**
 * A member in Teams whose one script searches the mail, then sends Ben the
 * invoice beside a second search, each search held at the mail server
 * until the test lets it go, answered by `replies` after it. Asked for the
 * mail, then sent "Copy Cleo in too." while the first search is held:
 * queued into the turn. Returned once the send waits for the person, the
 * second search still held: the round that held the send still runs.
 */
const queuedBesideHeld = async (...replies: ProviderReply[]) => {
  const admin = await signedInApi(idp, "admin");
  // A send, and a search the mail server holds until the test lets it go.
  const mail = await mailConnection(
    [],
    ["MAIL_SEND", { name: "mail.search", read: true }],
    { audience: "everyone" }
  );
  const binding = `MAIL${unique()}`.toUpperCase();
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_SEND", "mail.search"],
    binding,
  });
  const call = (action: string, input: unknown) =>
    `tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} })`;
  const person = await memberAnsweredBy(
    idp,
    await fakeProvider(
      saying(
        "It waits for you.",
        // A search first, then the send held beside a second search.
        `await ${call("mail.search", { query: "hold-1" })}; await Promise.all([${call("MAIL_SEND", ben)}, ${call("mail.search", { query: "hold-2" })}.catch(() => null)]); return "held";`
      ),
      ...replies
    )
  );
  // Handed over without waiting on its turn, which the search holds.
  await handOver(
    messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
  );
  await vi.waitFor(
    async () => {
      await expect(mail.holding()).resolves.toBeTruthy();
    },
    { timeout: 20_000, interval: 20 }
  );
  // Sent while the script searches: queued into its turn.
  const object = await conversationObject(person);
  await handOver(messageFrom(person.teams, { text: "Copy Cleo in too." }));
  await vi.waitFor(
    async () => {
      await expect(
        runInDurableObject(
          object,
          (instance) => conversationIn(instance).shown.queued.length
        )
      ).resolves.toBe(1);
    },
    { timeout: 20_000, interval: 20 }
  );
  await mail.release();
  await vi.waitFor(
    async () => {
      await expect(heldFor(person, "chat_app")).resolves.toHaveLength(1);
      await expect(mail.holding()).resolves.toBeTruthy();
    },
    { timeout: 20_000, interval: 50 }
  );
  return { person, mail, object };
};

describe("a Teams turn that holds writes", setUpTime, () => {
  it("sends one card of the one change its step waits on, after what it said, carrying what a press confirms, and its answer once it is decided", async () => {
    const admin = await signedInApi(idp, "admin");
    // A send whose fields its server lists, so core can check a chat
    // app's write against them (channels/stephen-rules.ts).
    const mail = await mailConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const binding = `MAIL${unique()}`.toUpperCase();
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND"],
      binding,
    });
    const send = (to: string, subject: string) =>
      `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to, subject })} });`;
    const person = await member(
      idp,
      // The script asks for a second change after the one that waits: it
      // is refused, and never on the card.
      saying(
        "Ben's mail waits for you to confirm it.",
        `${send("ben@acme.test", "Invoice INV-7")} ${send("cleo@acme.test", "Reminder")} return "held";`
      ),
      says("The mail was not sent.")
    );

    await post(
      messageFrom(person.teams, {
        text: "Mail ben@acme.test the invoice and remind cleo@acme.test.",
      })
    );

    const waiting = await heldFor(person, "chat_app");
    const { activities } = await reached(person.teams.conversation);
    const messages = activities
      .filter(({ type }) => type === "message")
      // Not the card offering their own Microsoft 365 (connect-own.ts).
      .filter(
        (activity) => !JSON.stringify(activity).includes("/connect-microsoft")
      )
      .map((activity) => JSON.stringify(activity));
    const [answer, card, ...more] = messages;
    expect({
      answer: answer?.includes("Ben's mail waits for you"),
      more,
      waiting: waiting.length,
      // Decided on the card: Grasp's own list, which links each to its
      // chat, shows none of a conversation no page of Grasp opens.
      listedInGrasp: await inboxHeld(person),
      sent: await mail.did(),
    }).toStrictEqual({
      answer: true,
      more: [],
      waiting: 1,
      listedInGrasp: [],
      // Nothing went out: the card asks first.
      sent: { calls: 0, sent: [] },
    });
    // The write that waits, with its exact values, and a Confirm that
    // names exactly it.
    expect(card).toContain(confirmAction);
    expect({
      ben: card?.includes("ben@acme.test"),
      cleo: card?.includes("cleo@acme.test"),
    }).toStrictEqual({ ben: true, cleo: false });
    for (const write of waiting) {
      expect(card).toContain(write.id);
      expect(card).toContain(write.inputHash);
    }
    // Nothing read mail this turn: no check line.
    expect(card).not.toContain(say("checkMail", "en"));
    // Cancel decides it: the turn that hears so follows, and its answer
    // after the card, posted once it ends (answer.ts `postReply`).
    const { sent } = await reached(person.teams.conversation);
    const cardId = sent.find(({ activity }) =>
      JSON.stringify(activity).includes(confirmAction)
    )?.id;
    if (cardId === undefined) {
      throw new Error("Expected the card's id");
    }
    await post(
      pressOn(
        person.teams,
        {
          cardId,
          press: waiting.map(({ id, inputHash }) => ({ id, inputHash })),
        },
        cancelAction
      )
    );
    const carried = await carriedOn(
      person.teams.conversation,
      cardId,
      "The mail was not sent."
    );
    const { activities: all } = await reached(person.teams.conversation);
    const edits = await editsOf(person.teams.conversation, cardId);
    expect({
      carried: carried !== "",
      // Edited by its press alone, which said how it ended.
      edits: edits.map((each) => each.includes(inJson(say("cancelled", "en")))),
      sent: await mail.did(),
      waiting: await heldFor(person, "chat_app"),
      // A chat app's conversation is no chat in Grasp (GRA-1919): nothing
      // the turn posted leads to one.
      leadsToAChat: JSON.stringify(all).includes("?chat="),
    }).toStrictEqual({
      carried: true,
      edits: [true],
      sent: { calls: 0, sent: [] },
      waiting: [],
      leadsToAChat: false,
    });
  });

  it("posts the card of a waiting step's change once when Teams throttles it, at the alarm's next try", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const binding = `MAIL${unique()}`.toUpperCase();
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND"],
      binding,
    });
    const input = { to: "ben@acme.test", subject: "THROTTLED-CARD Invoice" };
    const person = await member(
      idp,
      saying(
        "Ben's mail waits for you.",
        `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify(input)} }); return "held";`
      ),
      says("The mail was not sent.")
    );
    const { conversation } = person.teams;
    await failsOnce(conversation, "THROTTLED-CARD", 429);

    await post(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    await retriedUntil(await conversationObject(person), async () => {
      expect(count(await shownLast(conversation), "THROTTLED-CARD")).toBe(1);
    });
    const shown = await shownLast(conversation);
    const card = await lastCard(conversation);
    // Settled: what waits declined, and the turn that hears so goes on to
    // its end.
    for (const { id } of await heldFor(person, "chat_app")) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await person.api.pendingActions.decline(id);
    }
    await carriedOn(conversation, card, "The mail was not sent.");
    const { refused } = await reached(conversation);

    expect({
      card: count(shown, "THROTTLED-CARD"),
      refused,
      sent: await mail.did(),
    }).toStrictEqual({
      card: 1,
      // Teams throttled it once: the card shown is the alarm's try.
      refused: ["THROTTLED-CARD"],
      sent: { calls: 0, sent: [] },
    });
  });

  it("posts a part of a long answer Teams refused for a while again, then its card, and nothing twice", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const binding = `MAIL${unique()}`.toUpperCase();
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND"],
      binding,
    });
    // Three messages' worth: the second one holds the marker.
    const answer = [
      paragraph("The first part of a long answer"),
      paragraph("The first part again"),
      paragraph("The second part, SECOND-PART"),
      paragraph("The third part of it"),
      paragraph("The third part again"),
    ].join("\n\n");
    // Said before its step waits: what Teams shows before the card.
    const person = await member(
      idp,
      saying(
        answer,
        `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to: "ben@acme.test", subject: "Invoice INV-7" })} }); return "held";`
      ),
      says("Not sent.")
    );
    const { conversation } = person.teams;
    // Its second part, refused once as Teams does for a while: posted
    // again later, and the first never twice.
    await failsOnce(conversation, "SECOND-PART");

    const { settled } = await handOver(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    await refusedIn(conversation, "SECOND-PART");
    await retriedWhenDue(await conversationObject(person), async () => {
      await expect(cardAfter(conversation)).resolves.toBeTruthy();
    });
    await settled();

    const { activities } = await reached(conversation);
    const messages = activities
      .filter(({ type }) => type === "message")
      .map((activity) => JSON.stringify(activity))
      .filter((activity) => !activity.includes("/connect-microsoft"));
    const waiting = await heldFor(person, "chat_app");
    expect({
      firstPart: messages.some((each) => each.includes("The first part")),
      secondPart: messages.some((each) => each.includes("SECOND-PART")),
      failedLine: messages.some((each) => each.includes(say("failed", "en"))),
      card: messages.some((each) => each.includes(confirmAction)),
      postedOnce: new Set(messages).size === messages.length,
      waiting: waiting.length,
    }).toStrictEqual({
      firstPart: true,
      secondPart: true,
      failedLine: false,
      card: true,
      postedOnce: true,
      waiting: 1,
    });
    // Settled: Cancel decides it, and the turn goes on to its answer.
    const { sent } = await reached(conversation);
    const cardId = sent.find(({ activity }) =>
      JSON.stringify(activity).includes(confirmAction)
    )?.id;
    if (cardId === undefined) {
      throw new Error("Expected the card's id");
    }
    await post(
      pressOn(
        person.teams,
        {
          cardId,
          press: waiting.map(({ id, inputHash }) => ({ id, inputHash })),
        },
        cancelAction
      )
    );
    await carriedOn(conversation, cardId, "Not sent.");
  });

  it("posts the card of a next step that holds once the turn went on, then what it ends in, a failure's own line after the second", async () => {
    const { person, mail } = await mailing((send) => [
      saying("Ben's mail waits for you.", send(ben)),
      saying("Now Cleo's.", send(cleo)),
      // The turn after the second fails: the provider refuses its key.
      { status: 401, errorType: "authentication_error" },
    ]);
    await post(
      messageFrom(person.teams, {
        text: "Mail ben@acme.test the invoice, then remind cleo@acme.test.",
      })
    );
    const first = await lastCard(person.teams.conversation);
    await post(pressOn(person.teams, await pressFor(person, first)));
    // The turn went on with nobody's call waiting on it, and its next step
    // waits: its words and its own card come after the first.
    const second = await lastCard(person.teams.conversation, first);
    const beforeSecond = await reached(person.teams.conversation);
    await post(pressOn(person.teams, await pressFor(person, second)));
    // Each turn after a card ends as the message asked: its own line,
    // never that something went wrong.
    const carried = await carriedOn(
      person.teams.conversation,
      second,
      say("keyRefused", "en")
    );
    const said = beforeSecond.activities.map((each) => JSON.stringify(each));
    const secondCard = JSON.stringify(
      beforeSecond.sent.find(({ id }) => id === second)?.activity ?? {}
    );
    expect({
      saidBeforeIt: said.some((each) => each.includes("Now Cleo")),
      secondShows: [
        secondCard.includes("cleo@acme.test"),
        secondCard.includes("ben@acme.test"),
      ],
      carried: carried !== "",
      sent: await mail.did(),
      waiting: await heldFor(person, "chat_app"),
    }).toStrictEqual({
      saidBeforeIt: true,
      // Only its own step's write: Ben's was decided on the first card.
      secondShows: [true, false],
      carried: true,
      sent: { calls: 2, sent: [ben, cleo] },
      waiting: [],
    });
  });

  it("posts a next step's words Teams refused for a while again, then its card", async () => {
    const { person, mail } = await mailing((send) => [
      saying("Ben's mail waits for you.", send(ben)),
      saying("Now Cleo's, REFUSED-WORDS.", send(cleo)),
      says("Both are sent."),
    ]);
    const { conversation } = person.teams;
    await failsOnce(conversation, "REFUSED-WORDS");
    const message = messageFrom(person.teams, {
      text: "Mail ben@acme.test the invoice, then remind cleo@acme.test.",
    });
    await post(message);
    const first = await lastCard(conversation);
    const { settled } = await handOver(
      pressOn(person.teams, await pressFor(person, first))
    );
    await refusedIn(conversation, "REFUSED-WORDS");
    await retriedWhenDue(await conversationObject(person), async () => {
      await expect(cardAfter(conversation, first)).resolves.toBeTruthy();
    });
    await settled();
    // The next step's words are refused once; they go again, and its card
    // after them, so the person can still decide what it waits on.
    const second = await lastCard(conversation, first);
    const beforeSecond = await reached(conversation);
    await post(pressOn(person.teams, await pressFor(person, second)));
    await carriedOn(conversation, second, "Both are sent.");
    // The message's request is what every turn that answered it did: the
    // last, which called nothing, takes neither change back.
    await vi.waitFor(
      async () => {
        await expect(requestOf(message.id)).resolves.toStrictEqual({
          kind: "changed",
          outcome: "done",
          sends: 2,
        });
      },
      { timeout: 5000, interval: 50 }
    );
    const secondCard = JSON.stringify(
      beforeSecond.sent.find(({ id }) => id === second)?.activity ?? {}
    );
    expect({
      words: beforeSecond.activities.some((each) =>
        JSON.stringify(each).includes("REFUSED-WORDS")
      ),
      secondShows: secondCard.includes("cleo@acme.test"),
      sent: await mail.did(),
      waiting: await heldFor(person, "chat_app"),
    }).toStrictEqual({
      words: true,
      secondShows: true,
      sent: { calls: 2, sent: [ben, cleo] },
      waiting: [],
    });
  });

  it("queues a message its person sends while the change waits, through an eviction, and once the card is pressed answers it after the press, in the turn's one answer", async () => {
    const decided = `Not sent, as you asked. ${unique()}`;
    const answered = `Fine, it stays unsent. ${unique()}`;
    const { person, mail } = await mailing((send) => [
      saying(
        "It waits for you.",
        send({ to: "ben@acme.test", subject: "Invoice INV-7" })
      ),
      says(decided),
      says(answered),
    ]);
    const { conversation } = person.teams;
    await post(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    const card = await lastCard(conversation);
    // Its chat's object evicted as the step waits, as an idle one is.
    await restart(await conversationObject(person));
    // Handed over without waiting on its answer, which comes only once the
    // change is decided.
    await handOver(
      messageFrom(person.teams, { text: "Don't send it after all." })
    );
    const object = await conversationObject(person);
    // Queued while the run waits: no turn of its own, nothing asked.
    await vi.waitFor(
      async () => {
        await expect(
          runInDurableObject(object, (instance) =>
            conversationIn(instance).shown.queued.map(({ text }) => text)
          )
        ).resolves.toStrictEqual(["Don't send it after all."]);
      },
      { timeout: 20_000, interval: 20 }
    );
    const listed = await heldFor(person, "chat_app");
    const during = {
      asked: person.provider.requests.length,
      waiting: listed.length,
    };
    await post(
      pressOn(person.teams, await pressFor(person, card), cancelAction)
    );
    await vi.waitFor(
      async () => {
        await expect(
          runInDurableObject(
            object,
            async (instance) => await conversationIn(instance).settled()
          )
        ).resolves.toBe("settled");
        const shown = await shownLast(conversation);
        expect(count(shown, answered)).toBe(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    const heard = person.provider.requests.map(({ body }) => {
      const text = JSON.stringify(body);
      return {
        message: text.includes("Don't send it after all."),
        decided: text.includes("<decided"),
      };
    });
    const shown = await shownLast(conversation);

    expect({
      during,
      heard,
      // The turn's one answer: the press's first, then the message's.
      shown: {
        decided: count(shown, decided),
        answered: count(shown, answered),
        inOrder: count(shown, inJson(`${decided}\n\n${answered}`)),
      },
      sent: await mail.did(),
      waiting: await heldFor(person, "chat_app"),
    }).toStrictEqual({
      during: { asked: 1, waiting: 1 },
      heard: [
        { message: false, decided: false },
        { message: false, decided: true },
        { message: true, decided: true },
      ],
      shown: { decided: 1, answered: 1, inOrder: 1 },
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("answers a message its person sends after an admin disconnected the connection its change waited on, which dropped it: the run that waits asks connect as the message comes, hears why and answers it, then the message, in the turn's one answer", async () => {
    const decided = `Not sent: the connection went. ${unique()}`;
    const answered = `No, it didn't go. ${unique()}`;
    const { person, mail } = await mailing((send) => [
      saying(
        "It waits for you.",
        send({ to: "ben@acme.test", subject: "Invoice INV-7" })
      ),
      says(decided),
      says(answered),
    ]);
    const admin = await signedInApi(idp, "admin");
    const { conversation } = person.teams;
    await post(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    await lastCard(conversation);
    await admin.api.connections.disconnect(mail.id);
    // Its person writes rather than pressing the card.
    await handOver(messageFrom(person.teams, { text: "Did it go?" }));
    const object = await conversationObject(person);
    await vi.waitFor(
      async () => {
        await expect(
          runInDurableObject(
            object,
            async (instance) => await conversationIn(instance).settled()
          )
        ).resolves.toBe("settled");
        expect(count(await shownLast(conversation), answered)).toBe(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    const heard = person.provider.requests.map(({ body }) => {
      const text = JSON.stringify(body);
      return {
        message: text.includes("Did it go?"),
        why: text.includes("connection.disconnected"),
      };
    });
    const shown = await shownLast(conversation);

    expect({
      heard,
      // The turn's one answer: the press's first, then the message's.
      shown: {
        decided: count(shown, decided),
        answered: count(shown, answered),
        inOrder: count(shown, inJson(`${decided}\n\n${answered}`)),
      },
      sent: await mail.did(),
      waiting: await heldFor(person, "chat_app"),
    }).toStrictEqual({
      heard: [
        { message: false, why: false },
        { message: false, why: true },
        { message: true, why: true },
      ],
      shown: { decided: 1, answered: 1, inOrder: 1 },
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("is deleted from Settings at once while its step waits on its person, which declines what waits", async () => {
    const { person, mail } = await mailing((send) => [
      saying(
        "It waits for you.",
        send({ to: "ben@acme.test", subject: "Invoice INV-7" })
      ),
    ]);
    await post(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    await lastCard(person.teams.conversation);

    const deleted = await person.api.channelAccounts.forgetConversations();

    expect({
      deleted,
      waiting: await heldFor(person, "chat_app"),
      sent: await mail.did(),
    }).toStrictEqual({ deleted: 1, waiting: [], sent: { calls: 0, sent: [] } });
  });

  it("posts a later step's card again when Teams refused it, without its words twice", async () => {
    const { person, mail } = await mailing((send) => [
      saying("Ben's mail waits for you.", send(ben)),
      saying("Now Cleo's.", send(cleo)),
      says("Both are sent."),
    ]);
    const { conversation } = person.teams;
    await post(
      messageFrom(person.teams, {
        text: "Mail ben@acme.test the invoice, then remind cleo@acme.test.",
      })
    );
    const first = await lastCard(conversation);
    // Teams refuses the next step's card once.
    await failsOnce(conversation, "cleo@acme.test");
    const { settled } = await handOver(
      pressOn(person.teams, await pressFor(person, first))
    );
    await refusedIn(conversation, "cleo@acme.test");
    await retriedWhenDue(await conversationObject(person), async () => {
      await expect(cardAfter(conversation, first)).resolves.toBeTruthy();
    });
    await settled();
    const second = await lastCard(conversation, first);
    await post(pressOn(person.teams, await pressFor(person, second)));
    const carried = await carriedOn(conversation, second, "Both are sent.");
    const shown = await shownLast(conversation);

    expect({
      carried: carried !== "",
      said: count(shown, "Now Cleo's."),
      sent: await mail.did(),
      waiting: await heldFor(person, "chat_app"),
    }).toStrictEqual({
      carried: true,
      said: 1,
      sent: { calls: 2, sent: [ben, cleo] },
      waiting: [],
    });
  });

  it("posts its answer once when its write is decided in the Inbox while its card is on its way, and takes the next message as a turn of its own", async () => {
    const next = `A turn of its own, ${unique()}.`;
    const { person, mail } = await mailing((send) => [
      saying("It waits for you.", send(ben)),
      says("Not sent, as you decided."),
      says(next),
    ]);
    const { conversation } = person.teams;
    const { ref } = await teamsConversationOf(
      person.userId,
      { kind: "direct" },
      conversation
    );
    // Teams takes the card only once the test lets it through.
    const teams = await teamsHeldTillRestart(ref, (body) =>
      body.includes(confirmAction)
    );
    await handOver(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    await vi.waitFor(
      () => {
        expect(teams.at.reached).toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
    // Decided in the Inbox meanwhile: the turn goes on to its answer.
    for (const { id } of await heldFor(person, "chat_app")) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await person.api.pendingActions.decline(id);
    }
    await vi.waitFor(
      () => {
        expect(person.provider.requests.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 20_000, interval: 50 }
    );
    teams.release();
    await vi.waitFor(
      async () => {
        const shown = await shownLast(conversation);
        expect(count(shown, "Not sent, as you decided.")).toBe(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    await post(messageFrom(person.teams, { text: "Anything else?" }));
    const shown = await shownLast(conversation);

    expect({
      answered: count(shown, "Not sent, as you decided."),
      next: count(shown, next),
      sent: await mail.did(),
      waiting: await heldFor(person, "chat_app"),
    }).toStrictEqual({
      answered: 1,
      next: 1,
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("keeps a message queued into the run before its change was held while the change waits: nothing more is posted, nothing is asked for it, no model sorts its request, and the one answer after the decision covers it", async () => {
    const answered = `Not sent, as you decided, and Cleo isn't copied. ${unique()}`;
    const { person, mail, object } = await queuedBesideHeld(says(answered));
    const sortsBefore = stephenRequestCalls.length;
    await mail.release();
    // The run parks on the send at the round that held it: its card comes.
    await lastCard(person.teams.conversation);
    await vi.waitFor(
      async () => {
        await expect(
          runInDurableObject(
            object,
            async (instance) => await conversationIn(instance).settled()
          )
        ).resolves.toBe("parked");
      },
      { timeout: 20_000, interval: 20 }
    );
    const { lines } = await reached(person.teams.conversation);
    // The posts made as the run parked are done, with whatever follows
    // them: nothing is due to the conversation's thread any more.
    await vi.waitFor(
      async () => {
        await expect(
          runInDurableObject(object, (instance) =>
            conversationIn(instance).marks.of("posts")
          )
        ).resolves.toBeUndefined();
      },
      { timeout: 20_000, interval: 20 }
    );
    const during = {
      // Cards alone, the turn's and its change's: no line of words for
      // the queued message.
      lines: lines.filter((line) => line !== ""),
      asked: person.provider.requests.length,
      // Nothing is sent to any model while the change waits: the message
      // waits in pi's queue, so no request of the person's is answered,
      // and none is sorted, until the change is decided.
      sorts: stephenRequestCalls.length - sortsBefore,
      waiting: await heldFor(person, "chat_app"),
    };
    // Declined in the Inbox: the run that waited answers both.
    for (const { id } of during.waiting) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await person.api.pendingActions.decline(id);
    }
    await vi.waitFor(
      async () => {
        const shown = await shownLast(person.teams.conversation);
        expect(count(shown, answered)).toBe(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    const last = JSON.stringify(person.provider.requests.at(-1)?.body ?? "");
    // Sorted once decided.
    await vi.waitFor(
      () => {
        expect(stephenRequestCalls.length - sortsBefore).toBeGreaterThan(0);
      },
      { timeout: 20_000, interval: 50 }
    );

    expect({
      during: { ...during, waiting: during.waiting.length },
      asked: person.provider.requests.length,
      heard: {
        message: last.includes("Copy Cleo in too."),
        decided: last.includes("<decided"),
      },
      shown: count(await shownLast(person.teams.conversation), answered),
    }).toStrictEqual({
      during: { lines: [], asked: 1, sorts: 0, waiting: 1 },
      asked: 2,
      heard: { message: true, decided: true },
      shown: 1,
    });
  });

  it("answers a message queued into the turn once, in that turn, when its change is decided before the round that held it ends: nothing shows the agent at work after the answer", async () => {
    const answered = `Not sent, as you decided, and Cleo isn't copied. ${unique()}`;
    const { person, mail, object } = await queuedBesideHeld(
      says(answered),
      says("A second answer.")
    );
    // Declined in the Inbox while the round still runs, the chat told: the
    // task the round ends on finds it decided.
    for (const { id } of await heldFor(person, "chat_app")) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await person.api.pendingActions.decline(id);
    }
    // The round ends with the search: the run answers what was queued.
    await mail.release();
    await vi.waitFor(
      async () => {
        const shown = await shownLast(person.teams.conversation);
        expect(count(shown, answered)).toBe(1);
        await expect(
          runInDurableObject(object, (instance) => {
            const { live, shown: now } = conversationIn(instance);
            return live === undefined && !now.running;
          })
        ).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 50 }
    );
    const { activities } = await reached(person.teams.conversation);
    const types = activities.map(({ type }) => type);

    expect({
      asked: person.provider.requests.length,
      shown: count(await shownLast(person.teams.conversation), answered),
      // Typing shows only before the answer, never after it.
      after: types.slice(types.lastIndexOf("message") + 1),
    }).toStrictEqual({
      asked: 2,
      shown: 1,
      after: [],
    });
  });

  it("says it stopped for access, once, when a permission the step that held a change ran on is revoked before it ends: no card, nothing waiting", async () => {
    const admin = await signedInApi(idp, "admin");
    // A send, and a search the mail server holds until the test lets it go.
    const mail = await mailConnection(
      [],
      ["MAIL_SEND", { name: "mail.search", read: true }],
      { audience: "everyone" }
    );
    const binding = `MAIL${unique()}`.toUpperCase();
    const permission = await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND", "mail.search"],
      binding,
    });
    const call = (action: string, input: unknown) =>
      `tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} })`;
    const person = await memberAnsweredBy(
      idp,
      await fakeProvider(
        // The send held beside a search, and no words with the step.
        codeStep(
          `await Promise.all([${call("MAIL_SEND", ben)}, ${call("mail.search", { query: "hold-1" })}.catch(() => null)]); return "held";`
        ),
        says("Never asked.")
      )
    );
    await handOver(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    await vi.waitFor(
      async () => {
        await expect(heldFor(person, "chat_app")).resolves.toHaveLength(1);
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 50 }
    );
    await admin.api.permissions.revoke(permission);
    await mail.release();
    const line = say("accessStopped", "en");
    await vi.waitFor(
      async () => {
        const { lines } = await reached(person.teams.conversation);
        expect(lines).toContain(line);
      },
      { timeout: 20_000, interval: 50 }
    );
    const { lines } = await reached(person.teams.conversation);
    const waiting = await heldFor(person, "chat_app");

    expect({
      // Its only post: no card of the change, no answer.
      posted: lines,
      asked: person.provider.requests.length,
      waiting: waiting.length,
    }).toStrictEqual({ posted: [line], asked: 1, waiting: 0 });
  });

  it("posts the notice of a memory the turn saved after it waited, under what it ends in", async () => {
    const asked = "Mail ben@acme.test the invoice. I prefer sushi, by the way.";
    const { person } = await mailing((send) => [
      saying(
        "It waits for you.",
        send({ to: "ben@acme.test", subject: "Invoice INV-7" })
      ),
      toolStep("remember", {
        about: "me",
        attribute: "preference",
        value: "sushi",
        type: "preference",
        statement: "Prefers sushi",
        quote: "I prefer sushi",
      }),
      // The second check of what it saves (agent-remember.ts): theirs.
      says(JSON.stringify({ theirs: true })),
      says("Not sent. Noted that you prefer sushi."),
    ]);
    await post(messageFrom(person.teams, { text: asked }));
    const card = await lastCard(person.teams.conversation);
    await post(
      pressOn(person.teams, await pressFor(person, card), cancelAction)
    );
    const carried = await carriedOn(
      person.teams.conversation,
      card,
      "Not sent. Noted that you prefer sushi."
    );
    const notice = await carriedOn(person.teams.conversation, card, undoAction);
    const { sent } = await reached(person.teams.conversation);
    const posted = sent.map(({ activity }) => JSON.stringify(activity));
    expect({
      carried: carried !== "",
      notice: notice.includes("Prefers sushi"),
      // The answer first, its notice under it.
      inOrder: posted.indexOf(carried) < posted.indexOf(notice),
    }).toStrictEqual({ carried: true, notice: true, inOrder: true });
  });
});

/** A script's call of `action` on connection `binding`, with `input`. */
const call = (binding: string, action: string, input: unknown): string =>
  `tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} })`;

/** How many lines posted in `conversation` say `line`. */
const timesSaid = async (
  conversation: string,
  line: string
): Promise<number> => {
  const { lines } = await reached(conversation);
  return lines.filter((each) => each === line).length;
};

/** How many writes wait for `person` on a chat app's card. */
const waitingFor = async (
  person: Parameters<typeof heldFor>[0]
): Promise<number> => {
  const waiting = await heldFor(person, "chat_app");
  return waiting.length;
};

/** How many calls reached `mail`'s server. */
const sentCalls = async (mail: {
  did: () => Promise<{ calls: number }>;
}): Promise<number> => {
  const { calls } = await mail.did();
  return calls;
};

/**
 * The delivery mark of the conversation `object` once its delivery is
 * done or failing: none once nothing is left to try.
 */
const deliverySettled = async (object: DurableObjectStub) =>
  await vi.waitFor(
    async () => {
      const mark = await runInDurableObject(
        object,
        (instance) => conversationIn(instance).marks.of("posts") ?? null
      );
      expect(mark === null || mark.failing !== undefined).toBeTruthy();
      return mark;
    },
    { timeout: 20_000, interval: 50 }
  );

describe(
  "a Teams message while a change waits that no run is parked on",
  setUpTime,
  () => {
    it("is refused with one line that points at the card, nothing asked, once its run stopped while connect couldn't decline it; a press on the card then declines it, as what its turn read was revoked, and the same message is answered after", async () => {
      const answered = `It went out. ${unique()}`;
      const admin = await signedInApi(idp, "admin");
      // A read on one connection, and the send on another.
      const found = await mailConnection(
        [],
        [{ name: "mail.search", read: true }],
        {
          audience: "everyone",
        }
      );
      const mail = await mailConnection([], ["MAIL_SEND"], {
        audience: "everyone",
      });
      const reads = `READ${unique()}`.toUpperCase();
      const sends = `MAIL${unique()}`.toUpperCase();
      const readGrant = await requestGranted(idp, admin, {
        subject: { type: "agent", agentId: chatAgentId },
        object: { type: "connection", connectionId: found.id },
        actions: ["mail.search"],
        binding: reads,
      });
      await requestGranted(idp, admin, {
        subject: { type: "agent", agentId: chatAgentId },
        object: { type: "connection", connectionId: mail.id },
        actions: ["MAIL_SEND"],
        binding: sends,
      });
      const person = await memberAnsweredBy(
        idp,
        await fakeProvider(
          // The read in one step, the send held in the next, which read
          // nothing.
          codeStep(
            `return await ${call(reads, "mail.search", { query: "invoices" })};`
          ),
          saying(
            "It waits for you.",
            `await ${call(sends, "MAIL_SEND", ben)}; return "held";`
          ),
          says(answered)
        )
      );
      const { conversation } = person.teams;
      await post(
        messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
      );
      const card = await lastCard(conversation);
      // The read's permission goes, and the conversation's object restarts
      // while connect can't be reached to decline the change: its guard
      // stops the run that waited as it is set up again, and the change,
      // undeclined, still waits, with no run parked on it.
      await admin.api.permissions.revoke(readGrant);
      const { CONNECT: connect } = env;
      Reflect.set(env, "CONNECT", declineUnreachable(connect));
      const line = say("changeWaiting", "en");
      let refused: unknown;
      let press: Awaited<ReturnType<typeof pressFor>> | undefined;
      try {
        await restart(await conversationObject(person));
        const stub = await conversationObject(person);
        await vi.waitFor(
          async () => {
            await expect(
              runInDurableObject(
                stub,
                async (instance) => await conversationIn(instance).activeTurn()
              )
            ).resolves.toBeUndefined();
          },
          { timeout: 20_000, interval: 50 }
        );
        const asked = person.provider.requests.length;
        await handOver(messageFrom(person.teams, { text: "Did it go?" }));
        await vi.waitFor(
          async () => {
            await expect(timesSaid(conversation, line)).resolves.toBe(1);
          },
          { timeout: 20_000, interval: 50 }
        );
        refused = {
          lines: await timesSaid(conversation, line),
          asked: person.provider.requests.length - asked,
          waiting: await waitingFor(person),
          parked: await runInDurableObject(
            stub,
            async (instance) => await conversationIn(instance).settled()
          ),
          // Its card is out: nothing of it is checked again, so nothing
          // holds back what is posted next.
          delivery: await deliverySettled(stub),
        };
        press = await pressFor(person, card);
      } finally {
        Reflect.set(env, "CONNECT", connect);
      }
      expect(refused).toStrictEqual({
        lines: 1,
        asked: 0,
        waiting: 1,
        parked: "parked",
        delivery: null,
      });
      const object = await conversationObject(person);
      await post(pressOn(person.teams, press));
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(
              object,
              (instance) => conversationIn(instance).write.get() ?? null
            )
          ).resolves.toBeNull();
        },
        { timeout: 20_000, interval: 50 }
      );
      const pressed = {
        sent: await sentCalls(mail),
        waiting: await waitingFor(person),
      };
      await post(messageFrom(person.teams, { text: "Did it go?" }));
      await retriedUntil(object, async () => {
        expect(count(await shownLast(conversation), answered)).toBe(1);
      });

      expect({
        pressed,
        lines: await timesSaid(conversation, line),
      }).toStrictEqual({ pressed: { sent: 0, waiting: 0 }, lines: 1 });
    });
  }
);

/**
 * A member in Teams whose turn reads mail through one shared connection
 * and holds a send to Ben, whose subject is `subject`, through another;
 * Teams throttles the card of that send until `letGo`. Returned once it
 * refused that card, the send waiting.
 */
const readThenHeld = async (subject: string) => {
  const admin = await signedInApi(idp, "admin");
  const found = await mailConnection(
    [],
    [{ name: "mail.search", read: true }],
    {
      audience: "everyone",
    }
  );
  const mail = await mailConnection([], ["MAIL_SEND"], {
    audience: "everyone",
  });
  const reads = `READ${unique()}`.toUpperCase();
  const sends = `MAIL${unique()}`.toUpperCase();
  const readGrant = await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: found.id },
    actions: ["mail.search"],
    binding: reads,
  });
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_SEND"],
    binding: sends,
  });
  const person = await memberAnsweredBy(
    idp,
    await fakeProvider(
      saying(
        "It waits for you.",
        `await ${call(reads, "mail.search", { query: "invoices" })}; await ${call(sends, "MAIL_SEND", { to: "ben@acme.test", subject })}; return "held";`
      ),
      says("The mail was not sent.")
    )
  );
  const { conversation } = person.teams;
  const { letGo } = await throttles(conversation, subject);
  // Settled at the test's end: its delivery goes on until Teams takes the card.
  const { settled } = await handOver(
    messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
  );
  await refusedIn(conversation, subject);
  return { admin, person, mail, readGrant, letGo, settled };
};

/** Whether anything posted in `conversation` shows `text`. */
const postedWith = async (
  conversation: string,
  text: string
): Promise<boolean> => {
  const { sent } = await reached(conversation);
  return sent.some(({ activity }) => JSON.stringify(activity).includes(text));
};

/**
 * `readThenHeld`, its card let through by Teams once connect can't say
 * whose the connection its turn read is, so the change can't be checked:
 * tried again until delivery gave up. `restore` gives connect back, as
 * the test's end does.
 */
const uncheckedTillGivenUp = async () => {
  const subject = `Invoice ${unique()}`;
  const { person, mail, letGo } = await readThenHeld(subject);
  const object = await conversationObject(person);
  const { CONNECT: connect } = env;
  Reflect.set(
    env,
    "CONNECT",
    new Proxy(connect, {
      get: (target, name): unknown => {
        if (name === "connectionOwners") {
          return async (): Promise<never> => {
            await Promise.resolve();
            throw new Error("Connect is out of reach");
          };
        }
        const value: unknown = Reflect.get(target, name);
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    })
  );
  const restore = () => {
    Reflect.set(env, "CONNECT", connect);
  };
  onTestFinished(restore);
  await letGo();
  await retriedUntil(object, async () => {
    const mark = await runInDurableObject(
      object,
      (instance) => conversationIn(instance).marks.of("posts") ?? null
    );
    expect(mark).toBeNull();
  });
  return { person, mail, object, subject, restore };
};

describe(
  "a Teams card of a change whose turn read what may change before it is posted",
  setUpTime,
  () => {
    it("is never posted with what it would send once a permission its turn read with was revoked while Teams refused it: the change is declined, nothing is sent, and the next message is answered", async () => {
      const subject = `Invoice ${unique()}`;
      const { admin, person, mail, readGrant, letGo } =
        await readThenHeld(subject);
      const { conversation } = person.teams;
      await admin.api.permissions.revoke(readGrant);
      await letGo();

      // Tried again until the card is out, or the change is gone.
      await retriedUntil(await conversationObject(person), async () => {
        const shown = await postedWith(conversation, subject);
        const waiting = await waitingFor(person);
        expect(shown || waiting === 0).toBeTruthy();
      });
      expect({
        shown: await postedWith(conversation, subject),
        waiting: await waitingFor(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({ shown: false, waiting: 0, sent: 0 });
      // The next message is a turn of its own, answered.
      await post(messageFrom(person.teams, { text: "Did Ben get it?" }));

      expect({
        answered: await postedWith(conversation, "The mail was not sent."),
        sent: await sentCalls(mail),
      }).toStrictEqual({ answered: true, sent: 0 });
    });

    it("is not posted while what its turn read can't be checked, and posted with what it would send on a later try once it can: Cancel declines it, nothing is sent", async () => {
      const subject = `Invoice ${unique()}`;
      const { person, mail, letGo, settled } = await readThenHeld(subject);
      const { conversation } = person.teams;
      const object = await conversationObject(person);
      // Connect can't say whose the connection the turn read is.
      const { CONNECT: connect } = env;
      const out = { asked: 0 };
      Reflect.set(
        env,
        "CONNECT",
        new Proxy(connect, {
          get: (target, name): unknown => {
            if (name === "connectionOwners") {
              return async (): Promise<never> => {
                await Promise.resolve();
                out.asked += 1;
                throw new Error("Connect is out of reach");
              };
            }
            const value: unknown = Reflect.get(target, name);
            return typeof value === "function"
              ? (...args: unknown[]): unknown =>
                  Reflect.apply(value, target, args)
              : value;
          },
        })
      );
      let away: { shown: boolean; waiting: number };
      try {
        await letGo();
        // Tried again until the check was asked, or the card is out.
        await retriedUntil(object, async () => {
          const shown = await postedWith(conversation, subject);
          expect(shown || out.asked > 0).toBeTruthy();
        });
        away = {
          shown: await postedWith(conversation, subject),
          waiting: await waitingFor(person),
        };
      } finally {
        Reflect.set(env, "CONNECT", connect);
      }
      await retriedUntil(object, async () => {
        await expect(postedWith(conversation, subject)).resolves.toBeTruthy();
      });
      const card = await lastCard(conversation);
      const shown = await shownLast(conversation);
      const cardShown = shown.find((each) => each.includes(subject));
      await post(
        pressOn(person.teams, await pressFor(person, card), cancelAction)
      );
      await carriedOn(conversation, card, "The mail was not sent.");
      await settled();

      expect({
        away,
        card: cardShown?.includes(confirmAction),
        waiting: await waitingFor(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        away: { shown: false, waiting: 1 },
        card: true,
        waiting: 0,
        sent: 0,
      });
    });

    it("is declined once it can't be checked for as long as delivery tries: its turn ends, and the thread says once that something went wrong", async () => {
      const { person, mail, object, subject } = await uncheckedTillGivenUp();
      const { conversation } = person.teams;
      const line = say("failed", "en");
      await vi.waitFor(
        async () => {
          await expect(timesSaid(conversation, line)).resolves.toBe(1);
        },
        { timeout: 20_000, interval: 50 }
      );
      const delivery = await deliverySettled(object);

      expect({
        delivery,
        said: await timesSaid(conversation, line),
        shown: await postedWith(conversation, subject),
        turn: await runInDurableObject(
          object,
          async (instance) => await conversationIn(instance).settled()
        ),
        waiting: await waitingFor(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        delivery: null,
        said: 1,
        shown: false,
        turn: "settled",
        waiting: 0,
        sent: 0,
      });
    });

    it("answers the next message once its change was given up on, and its delivery tries nothing again", async () => {
      const { person, object, restore } = await uncheckedTillGivenUp();
      const { conversation } = person.teams;
      restore();
      await post(messageFrom(person.teams, { text: "Did Ben get it?" }));

      expect({
        answered: await postedWith(conversation, "The mail was not sent."),
        delivery: await deliverySettled(object),
      }).toStrictEqual({ answered: true, delivery: null });
    });
  }
);

/**
 * A member in Teams whose agent may send mail, and search it, through one
 * shared connection, whose first turn holds a send to Ben with `subject`,
 * then says `after`; whose second searches the mail with a search the
 * server holds until the test lets it go, then says `found`.
 */
const sendThenSearch = async (
  subject: string,
  after: string,
  found: string
) => {
  const admin = await signedInApi(idp, "admin");
  const mail = await mailConnection(
    [],
    ["MAIL_SEND", { name: "mail.search", read: true }],
    { audience: "everyone" }
  );
  const binding = `MAIL${unique()}`.toUpperCase();
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_SEND", "mail.search"],
    binding,
  });
  const person = await memberAnsweredBy(
    idp,
    await fakeProvider(
      saying(
        "It waits for you.",
        `await ${call(binding, "MAIL_SEND", { to: "ben@acme.test", subject })}; return "held";`
      ),
      says(after),
      codeStep(
        `return await ${call(binding, "mail.search", { query: "hold-1" })};`
      ),
      says(found)
    )
  );
  return { person, mail };
};

/**
 * Connect as everything core reaches it by: each call of its `method`
 * kept until `release` (`asked` counts them as they reach it), as one
 * slow to answer is; every other call as it is. Connect again as it was
 * at the test's end.
 */
const connectHolding = (method: string) => {
  const read = { asked: 0, open: false };
  const { CONNECT: connect } = env;
  Reflect.set(
    env,
    "CONNECT",
    new Proxy(connect, {
      get: (target, name): unknown => {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== "function") {
          return value;
        }
        return async (...args: unknown[]): Promise<unknown> => {
          if (name === method) {
            read.asked += 1;
            while (!read.open) {
              // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
              await scheduler.wait(10);
            }
          }
          return await Reflect.apply(value, target, args);
        };
      },
    })
  );
  const release = () => {
    read.open = true;
    Reflect.set(env, "CONNECT", connect);
  };
  onTestFinished(release);
  return { read, release };
};

describe(
  "a Teams card of a change its step waits on that Teams never takes",
  setUpTime,
  () => {
    it("stops the turn when Teams refuses the card of the change its step waits on for what it says: the change is declined, nothing is sent, and the thread says once that something went wrong", async () => {
      const subject = `Invoice ${unique()}`;
      const { person, mail } = await mailing((send) => [
        saying("It waits for you.", send({ to: "ben@acme.test", subject })),
      ]);
      const { conversation } = person.teams;
      // Refused for what it says (400): the same card would be refused again.
      await failsOnce(conversation, subject, 400);
      await handOver(
        messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
      );
      await refusedIn(conversation, subject);
      const object = await conversationObject(person);
      const line = say("failed", "en");
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(
              object,
              async (instance) => await conversationIn(instance).settled()
            )
          ).resolves.toBe("settled");
          await expect(timesSaid(conversation, line)).resolves.toBeGreaterThan(
            0
          );
        },
        { timeout: 20_000, interval: 50 }
      );
      const delivery = await deliverySettled(object);

      expect({
        delivery,
        said: await timesSaid(conversation, line),
        shown: await postedWith(conversation, subject),
        waiting: await waitingFor(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({
        delivery: null,
        said: 1,
        shown: false,
        waiting: 0,
        sent: 0,
      });
    });

    it("never stops a later turn when Teams refuses the card of a change decided while it was on its way", async () => {
      const subject = `Invoice ${unique()}`;
      const found = `Found it, ${unique()}.`;
      const { person, mail } = await sendThenSearch(
        subject,
        "The mail was not sent.",
        found
      );
      const { conversation } = person.teams;
      // Teams holds the card back, then refuses it for what it says.
      await failsOnce(conversation, subject, 400);
      const teams = await holdsBack(conversation, subject);
      await handOver(
        messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
      );
      await vi.waitFor(
        async () => {
          const { held: back } = await reached(conversation);
          expect(back).toStrictEqual([subject]);
        },
        { timeout: 20_000, interval: 50 }
      );
      // Declined in the Inbox while its card is on its way: its turn ends.
      const [write] = await heldFor(person, "chat_app");
      await person.api.pendingActions.decline(write?.id ?? "");
      const object = await conversationObject(person);
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(
              object,
              async (instance) => await conversationIn(instance).settled()
            )
          ).resolves.toBe("settled");
        },
        { timeout: 20_000, interval: 50 }
      );
      // A turn of its own, held at the mail server as Teams refuses the card.
      await handOver(messageFrom(person.teams, { text: "Find the invoice." }));
      await vi.waitFor(
        async () => {
          await expect(mail.holding()).resolves.toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      await teams.letGo();
      await refusedIn(conversation, subject);
      await mail.release();
      await vi.waitFor(
        async () => {
          await expect(postedWith(conversation, found)).resolves.toBeTruthy();
        },
        { timeout: 20_000, interval: 50 }
      );

      expect({
        decided: await postedWith(conversation, "The mail was not sent."),
        shown: await postedWith(conversation, subject),
        waiting: await waitingFor(person),
        sent: await sentCalls(mail),
        failed: await timesSaid(conversation, say("failed", "en")),
      }).toStrictEqual({
        decided: true,
        shown: false,
        waiting: 0,
        sent: 0,
        failed: 0,
      });
    });

    it("stops the turn whose change's card Teams refuses, though the change was held while delivery read what waited", async () => {
      const subject = `Invoice ${unique()}`;
      const { person, mail } = await mailing((send) => [
        saying("Nothing to send yet.", "return 1;"),
        says("Ask me to send it."),
        saying("It waits for you.", send({ to: "ben@acme.test", subject })),
      ]);
      const { conversation } = person.teams;
      // Delivery reads what waits for the person only once the test lets it.
      const { read, release } = connectHolding("listPendingActions");
      await handOver(messageFrom(person.teams, { text: "Anything to send?" }));
      await vi.waitFor(
        () => {
          expect(read.asked).toBeGreaterThan(0);
        },
        { timeout: 20_000, interval: 20 }
      );
      // Meanwhile the next turn holds a change and waits on its person.
      await failsOnce(conversation, subject, 400);
      await handOver(
        messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
      );
      const object = await conversationObject(person);
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(
              object,
              async (instance) => await conversationIn(instance).settled()
            )
          ).resolves.toBe("parked");
        },
        { timeout: 20_000, interval: 50 }
      );
      release();
      await refusedIn(conversation, subject);
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(
              object,
              async (instance) => await conversationIn(instance).settled()
            )
          ).resolves.toBe("settled");
        },
        { timeout: 20_000, interval: 50 }
      );
      await deliverySettled(object);

      expect({
        said: await timesSaid(conversation, say("failed", "en")),
        shown: await postedWith(conversation, subject),
        waiting: await waitingFor(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({ said: 1, shown: false, waiting: 0, sent: 0 });
    });
  }
);

describe(
  "a Teams card of a change whose conversation restarted before it was posted",
  setUpTime,
  () => {
    it("is posted by delivery's next try though the conversation, set up again, was still asking connect after the change as it tried: Cancel declines it, nothing is sent", async () => {
      const subject = `Invoice ${unique()}`;
      const { person, mail } = await mailing((send) => [
        saying("It waits for you.", send({ to: "ben@acme.test", subject })),
        says("The mail was not sent."),
      ]);
      const { conversation } = person.teams;
      const { letGo } = await throttles(conversation, subject);
      const { settled } = await handOver(
        messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
      );
      await refusedIn(conversation, subject);
      // Set up again after a restart, its step asks connect after the
      // change, which answers only once the test lets it.
      const { read, release } = connectHolding("heldCall");
      await restart(await conversationObject(person));
      // A stub of its own: one to an object that restarted stays broken.
      const object = await conversationObject(person);
      await letGo();
      // Set up again as it is next asked anything: its step asks connect.
      await runInDurableObject(
        object,
        async (instance) => await conversationIn(instance).settled()
      );
      await vi.waitFor(
        () => {
          expect(read.asked).toBeGreaterThan(0);
        },
        { timeout: 20_000, interval: 20 }
      );
      // Delivery's next try, as its alarm comes, while connect still holds
      // the read.
      vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
      try {
        vi.setSystemTime(Date.now() + 61_000);
        await runDurableObjectAlarm(object);
      } finally {
        vi.useRealTimers();
      }
      const { asked } = read;
      release();
      await retriedUntil(object, async () => {
        await expect(postedWith(conversation, subject)).resolves.toBeTruthy();
      });
      const card = await lastCard(conversation);
      await post(
        pressOn(person.teams, await pressFor(person, card), cancelAction)
      );
      await carriedOn(conversation, card, "The mail was not sent.");
      await settled();

      expect({
        asked: asked > 0,
        waiting: await waitingFor(person),
        sent: await sentCalls(mail),
      }).toStrictEqual({ asked: true, waiting: 0, sent: 0 });
    });
  }
);

/**
 * A member in Teams whose turn holds a mail to Ben on a card, then answers
 * `answered`: the card's ID, and the write it shows.
 */
const onCard = async (answered: string) => {
  const { person, mail } = await mailing((send) => [
    saying("It waits for you.", send(ben)),
    says(answered),
  ]);
  await post(
    messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
  );
  const card = await lastCard(person.teams.conversation);
  const [write] = await heldFor(person, "chat_app");
  if (write === undefined) {
    throw new Error("Expected a held write");
  }
  return { person, mail, card, write };
};

/** Until `answered` is posted once in `conversation`. */
const answeredIn = async (conversation: string, answered: string) => {
  await vi.waitFor(
    async () => {
      expect(count(await shownLast(conversation), answered)).toBe(1);
    },
    { timeout: 20_000, interval: 50 }
  );
};

/** What edit `edited` of a card shows of how it ended. */
const endShown = (edited: string | undefined, line: string) => ({
  line: edited?.includes(inJson(line)),
  write: edited?.includes("ben@acme.test"),
  buttons: [confirmAction, cancelAction].filter(
    (action) => edited?.includes(action) === true
  ),
});

/**
 * A member in Teams whose first turn never ends its step, and two messages
 * queued into it, which its watchdog's stop drops; `replies` answer what
 * comes after. Its conversation's object, and how to stop the turn as
 * overdue.
 */
const stoppedWithTwoQueued = async (...replies: ProviderReply[]) => {
  const never = Promise.withResolvers<boolean>();
  onTestFinished(() => {
    never.resolve(true);
  });
  const asking = Promise.withResolvers<null>();
  const provider = await fakeProvider(
    {
      ...says("Never."),
      pause: {
        at: 0,
        until: never.promise,
        reached: () => {
          asking.resolve(null);
        },
      },
    },
    ...replies
  );
  const person = await memberAnsweredBy(idp, provider);
  await handOver(messageFrom(person.teams, { text: "Draft the board pack." }));
  await asking.promise;
  const object = await conversationObject(person);
  const restore = await setObjectEnv(object, { CHAT_TURN_IDLE_MS: "1" });
  let restored = false;
  const putBack = async () => {
    if (!restored) {
      restored = true;
      await restore();
    }
  };
  onTestFinished(putBack);
  await handOver(
    messageFrom(person.teams, { text: "Add the auditors' notes too." })
  );
  await handOver(
    messageFrom(person.teams, { text: "And last year's minutes." })
  );
  await vi.waitFor(
    async () => {
      await expect(
        runInDurableObject(
          object,
          (instance) => conversationIn(instance).shown.queued.length
        )
      ).resolves.toBe(2);
    },
    { timeout: 20_000, interval: 50 }
  );
  return {
    person,
    provider,
    object,
    /** Its env as it was: once, before the object restarts if it does. */
    putBack,
    /** The heartbeat's alarm, a millisecond past its 1 ms limit: overdue. */
    stop: async () => {
      await scheduler.wait(1);
      await runDurableObjectAlarm(object);
    },
  };
};

/** Until something posted in `conversation` shows `text`. */
const saidIn = async (conversation: string, text: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      await expect(postedWith(conversation, text)).resolves.toBeTruthy();
    },
    { timeout: 20_000, interval: 50 }
  );
};

/** Which of `texts` each message posted in `conversation` shows, in order. */
const postedInOrder = async (
  conversation: string,
  texts: readonly string[]
): Promise<string[]> => {
  const shown = await shownLast(conversation);
  return shown.flatMap((each) => {
    const found = texts.find((text) => each.includes(inJson(text)));
    return found === undefined ? [] : [found];
  });
};

describe("the line for what a stop dropped in Teams", setUpTime, () => {
  // What the turn that stopped says of itself: it couldn't answer.
  const stoppedSays = say("failed", "en");
  const line = say("droppedUnanswered", "en");

  it("comes after what the turn that stopped said", async () => {
    const { person, object, stop } = await stoppedWithTwoQueued();
    await stop();
    await saidIn(person.teams.conversation, line);
    await deliverySettled(object);

    await expect(
      postedInOrder(person.teams.conversation, [stoppedSays, line])
    ).resolves.toStrictEqual([stoppedSays, line]);
  });

  it("comes before a newer turn's answer posted in the same pass", async () => {
    const newer = `The minutes are attached. ${unique()}`;
    const { person, provider, object, stop } = await stoppedWithTwoQueued(
      says(newer)
    );
    const { conversation } = person.teams;
    // Teams holds the stopped turn's words back, so nothing of the pass
    // goes until the newer turn answered too.
    const teams = await throttles(conversation, stoppedSays);
    await stop();
    await refusedIn(conversation, stoppedSays);
    await handOver(
      messageFrom(person.teams, { text: "Send last year's minutes." })
    );
    // The newer turn answered, and settled.
    await vi.waitFor(
      async () => {
        expect(provider.requests).toHaveLength(2);
        await expect(
          runInDurableObject(
            object,
            async (instance) => await conversationIn(instance).settled()
          )
        ).resolves.toBe("settled");
      },
      { timeout: 20_000, interval: 50 }
    );
    await teams.letGo();
    await saidIn(conversation, newer);
    await deliverySettled(object);

    await expect(
      postedInOrder(conversation, [stoppedSays, line, newer])
    ).resolves.toStrictEqual([stoppedSays, line, newer]);
  });

  it("comes after the line of a turn stopped while its step waited, after the words it said before", async () => {
    const subject = `Invoice ${unique()}`;
    const waits = `It waits for you. ${unique()}`;
    const go = Promise.withResolvers<boolean>();
    onTestFinished(() => {
      go.resolve(true);
    });
    const asking = Promise.withResolvers<null>();
    const { person } = await mailing((send) => [
      {
        ...saying(waits, send({ to: "ben@acme.test", subject })),
        pause: {
          at: 0,
          until: go.promise,
          reached: () => {
            asking.resolve(null);
          },
        },
      },
    ]);
    const { conversation } = person.teams;
    // Teams refuses the card of the change for what it says: the turn
    // waiting on it stops.
    await failsOnce(conversation, subject, 400);
    await handOver(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    await asking.promise;
    const object = await conversationObject(person);
    await handOver(messageFrom(person.teams, { text: "Copy Cleo in too." }));
    await vi.waitFor(
      async () => {
        await expect(
          runInDurableObject(
            object,
            (instance) => conversationIn(instance).shown.queued.length
          )
        ).resolves.toBe(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    go.resolve(true);
    await refusedIn(conversation, subject);
    await saidIn(conversation, line);
    await deliverySettled(object);

    await expect(
      postedInOrder(conversation, [waits, stoppedSays, line])
    ).resolves.toStrictEqual([waits, stoppedSays, line]);
  });

  it("comes after what the turn that stopped said once its conversation restarted before either was posted", async () => {
    const { person, object, putBack, stop } = await stoppedWithTwoQueued();
    const { conversation } = person.teams;
    const { ref } = await teamsConversationOf(
      person.userId,
      { kind: "direct" },
      conversation
    );
    // Teams takes nothing the stop has its conversation post until the
    // object restarts.
    const teams = await teamsHeldTillRestart(ref);
    // The alarm that stops it waits on Teams with what it posts.
    const stopping = (async () => {
      try {
        await stop();
      } catch {
        // The restart fails the alarm it held.
      }
    })();
    await vi.waitFor(
      () => {
        expect(teams.at.reached).toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );
    // Through the stub that ends with the restart.
    await putBack();
    const restarted = await teams.restart();
    await stopping;
    await retriedUntil(restarted, async () => {
      await expect(postedWith(conversation, line)).resolves.toBeTruthy();
    });
    await deliverySettled(restarted);

    expect({
      order: await postedInOrder(conversation, [stoppedSays, line]),
      lines: await timesSaid(conversation, line),
      object: object !== restarted,
    }).toStrictEqual({ order: [stoppedSays, line], lines: 1, object: true });
  });

  it("is never posted for a turn whose stop dropped nothing", async () => {
    const never = Promise.withResolvers<boolean>();
    onTestFinished(() => {
      never.resolve(true);
    });
    const asking = Promise.withResolvers<null>();
    const provider = await fakeProvider({
      ...says("Never."),
      pause: {
        at: 0,
        until: never.promise,
        reached: () => {
          asking.resolve(null);
        },
      },
    });
    const person = await memberAnsweredBy(idp, provider);
    const { conversation } = person.teams;
    await handOver(
      messageFrom(person.teams, { text: "Draft the board pack." })
    );
    await asking.promise;
    const object = await conversationObject(person);
    const restore = await setObjectEnv(object, { CHAT_TURN_IDLE_MS: "1" });
    onTestFinished(restore);
    // A millisecond past its 1 ms limit, the heartbeat's alarm finds the
    // turn overdue.
    await scheduler.wait(1);
    await runDurableObjectAlarm(object);
    await saidIn(conversation, stoppedSays);
    await deliverySettled(object);

    await expect(
      postedInOrder(conversation, [stoppedSays, line])
    ).resolves.toStrictEqual([stoppedSays]);
  });

  it("comes once after every part of the long words of a turn stopped while its step waited, a part Teams refused for a while posted again first", async () => {
    const subject = `Invoice ${unique()}`;
    const parts = [
      paragraph("The first part of a long answer"),
      paragraph("The first part again"),
      paragraph("The second part, SECOND-PART"),
      paragraph("The third part, THIRD-PART"),
    ];
    const go = Promise.withResolvers<boolean>();
    onTestFinished(() => {
      go.resolve(true);
    });
    const asking = Promise.withResolvers<null>();
    const { person } = await mailing((send) => [
      {
        ...saying(parts.join("\n\n"), send({ to: "ben@acme.test", subject })),
        pause: {
          at: 0,
          until: go.promise,
          reached: () => {
            asking.resolve(null);
          },
        },
      },
    ]);
    const { conversation } = person.teams;
    // A part refused once, as Teams does for a while; the card refused for
    // what it says, which stops the turn waiting on it.
    await failsOnce(conversation, "SECOND-PART");
    await failsOnce(conversation, subject, 400);
    await handOver(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    await asking.promise;
    const object = await conversationObject(person);
    await handOver(messageFrom(person.teams, { text: "Copy Cleo in too." }));
    await vi.waitFor(
      async () => {
        await expect(
          runInDurableObject(
            object,
            (instance) => conversationIn(instance).shown.queued.length
          )
        ).resolves.toBe(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    go.resolve(true);
    await refusedIn(conversation, "SECOND-PART");
    await retriedWhenDue(object, async () => {
      await expect(postedWith(conversation, line)).resolves.toBeTruthy();
    });
    await deliverySettled(object);

    expect({
      order: await postedInOrder(conversation, [
        "SECOND-PART",
        "THIRD-PART",
        stoppedSays,
        line,
      ]),
      lines: await timesSaid(conversation, line),
    }).toStrictEqual({
      order: ["SECOND-PART", "THIRD-PART", stoppedSays, line],
      lines: 1,
    });
  });

  it("is never posted after a newer turn's answer once delivery gave up on the turn that stopped", async () => {
    const newer = `The minutes are attached. ${unique()}`;
    const { person, object, stop } = await stoppedWithTwoQueued(says(newer));
    const { conversation } = person.teams;
    // Teams refuses what the stopped turn says until delivery gives up.
    const teams = await throttles(conversation, stoppedSays);
    await stop();
    await refusedIn(conversation, stoppedSays);
    // Refused for ten minutes now, and on the next try too: it gives up.
    await runInDurableObject(object, (_instance, state) => {
      const now = Date.now();
      state.storage.kv.put("delivery:posts", {
        at: now - 1,
        failing: { since: now - 11 * 60_000, tries: 8 },
      });
    });
    await runDurableObjectAlarm(object);
    await deliverySettled(object);
    await teams.letGo();
    await handOver(
      messageFrom(person.teams, { text: "Send last year's minutes." })
    );
    await saidIn(conversation, newer);
    await deliverySettled(object);

    await expect(
      postedInOrder(conversation, [line, newer])
    ).resolves.toStrictEqual([newer]);
  });

  it("comes after the line of a turn its guard stopped as a read it rests on was revoked, for a message queued while its change waited", async () => {
    const admin = await signedInApi(idp, "admin");
    // A send, and a search the mail server holds until the test lets it go.
    const mail = await mailConnection(
      [],
      ["MAIL_SEND", { name: "mail.search", read: true }],
      { audience: "everyone" }
    );
    const binding = `MAIL${unique()}`.toUpperCase();
    const permission = await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND", "mail.search"],
      binding,
    });
    const person = await memberAnsweredBy(
      idp,
      await fakeProvider(
        // The send held beside a search, and no words with the step.
        codeStep(
          `await Promise.all([${call(binding, "MAIL_SEND", ben)}, ${call(binding, "mail.search", { query: "hold-1" })}.catch(() => null)]); return "held";`
        ),
        says("Never asked.")
      )
    );
    const { conversation } = person.teams;
    await handOver(
      messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
    );
    await vi.waitFor(
      async () => {
        await expect(heldFor(person, "chat_app")).resolves.toHaveLength(1);
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 50 }
    );
    // Sent while the change waits: queued for after the run.
    const object = await conversationObject(person);
    await handOver(messageFrom(person.teams, { text: "Copy Cleo in too." }));
    await vi.waitFor(
      async () => {
        await expect(
          runInDurableObject(
            object,
            (instance) => conversationIn(instance).shown.queued.length
          )
        ).resolves.toBe(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    await admin.api.permissions.revoke(permission);
    await mail.release();
    await saidIn(conversation, line);
    await deliverySettled(object);
    const { lines } = await reached(conversation);

    expect({
      posted: lines,
      asked: person.provider.requests.length,
    }).toStrictEqual({ posted: [say("accessStopped", "en"), line], asked: 1 });
  });
});

describe("a message sent in Teams while the agent works", setUpTime, () => {
  it("is said to have gone unanswered, and that sending it again is answered, in one line for all the turn's own stop dropped", async () => {
    const never = Promise.withResolvers<boolean>();
    const provider = await fakeProvider({
      ...says("Never."),
      pause: { at: 0, until: never.promise },
    });
    const person = await memberAnsweredBy(idp, provider);
    const { conversation } = person.teams;
    await handOver(
      messageFrom(person.teams, { text: "Draft the board pack." })
    );
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 20_000, interval: 50 }
    );
    const object = await conversationObject(person);
    const restore = await setObjectEnv(object, { CHAT_TURN_IDLE_MS: "1" });
    try {
      // Queued into the turn, which never ends its step to take them.
      await handOver(
        messageFrom(person.teams, { text: "Add the auditors' notes too." })
      );
      await handOver(
        messageFrom(person.teams, { text: "And last year's minutes." })
      );
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(
              object,
              (instance) => conversationIn(instance).shown.queued.length
            )
          ).resolves.toBe(2);
        },
        { timeout: 20_000, interval: 50 }
      );
      // A millisecond on from its last progress, past its 1 ms limit: the
      // clock a test's objects read moves only across a wait.
      await scheduler.wait(1);
      // The heartbeat's alarm finds the turn overdue: its stop drops them.
      await runDurableObjectAlarm(object);
      await vi.waitFor(
        async () => {
          await expect(
            postedWith(conversation, say("droppedUnanswered", "en"))
          ).resolves.toBeTruthy();
        },
        { timeout: 20_000, interval: 50 }
      );
      // Its next wake delivers whatever is still due: nothing more, once
      // its delivery is done.
      await runDurableObjectAlarm(object);
      await deliverySettled(object);
      await expect(
        timesSaid(conversation, say("droppedUnanswered", "en"))
      ).resolves.toBe(1);
    } finally {
      never.resolve(true);
      await restore();
    }
  });
});

describe(
  "a Teams card of a change that ended other than by a press on it",
  setUpTime,
  () => {
    it.each([
      ["is confirmed in Grasp", "confirm", "allDone", 1],
      ["is declined in Grasp", "decline", "cancelled", 0],
      ["has its day end", "expire", "expired", 0],
    ] as const)(
      "shows in place how it ended once its change %s, with no button left, edited once",
      async (_how, end, line, sends) => {
        const answered = `It ended. ${unique()}`;
        const { person, mail, card, write } = await onCard(answered);
        const { conversation } = person.teams;
        if (end === "expire") {
          // Its day over by connect's clock: the wake at that time asks
          // connect after it.
          await connectDb()
            .prepare("UPDATE pending_actions SET ends_at = ? WHERE id = ?")
            .bind(Date.now() - 1, write.id)
            .run();
          const object = await conversationObject(person);
          await object.askAfterHeld(person.userId);
        } else if (end === "confirm") {
          await person.api.pendingActions.confirm(write.id, write.inputHash);
        } else {
          await person.api.pendingActions.decline(write.id);
        }
        await answeredIn(conversation, answered);
        await vi.waitFor(
          async () => {
            await expect(editsOf(conversation, card)).resolves.toHaveLength(1);
          },
          { timeout: 20_000, interval: 50 }
        );
        const edits = await editsOf(conversation, card);
        const { calls } = await mail.did();

        expect({
          shown: endShown(edits[0], say(line, "en")),
          edits: edits.length,
          sent: calls,
        }).toStrictEqual({
          shown: { line: true, write: true, buttons: [] },
          edits: 1,
          sent: sends,
        });
      }
    );

    it("shows how it ended when its change is declined in Grasp while its card is still on its way to Teams", async () => {
      const answered = `Not sent. ${unique()}`;
      const { person } = await mailing((send) => [
        saying("It waits for you.", send(ben)),
        says(answered),
      ]);
      const { conversation } = person.teams;
      const teams = await holdsBack(conversation, ben.to);
      await handOver(
        messageFrom(person.teams, { text: "Mail ben@acme.test the invoice." })
      );
      await vi.waitFor(
        async () => {
          const { held: back } = await reached(conversation);
          expect(back).toStrictEqual([ben.to]);
        },
        { timeout: 20_000, interval: 50 }
      );
      // Declined in the Inbox as Teams holds its card: the change ends
      // before the card is there.
      const [write] = await heldFor(person, "chat_app");
      await person.api.pendingActions.decline(write?.id ?? "");
      const object = await conversationObject(person);
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(
              object,
              async (instance) => await conversationIn(instance).settled()
            )
          ).resolves.toBe("settled");
        },
        { timeout: 20_000, interval: 50 }
      );
      await teams.letGo();
      const card = await lastCard(conversation);
      await answeredIn(conversation, answered);
      await vi.waitFor(
        async () => {
          await expect(editsOf(conversation, card)).resolves.toHaveLength(1);
        },
        { timeout: 20_000, interval: 50 }
      );
      const edits = await editsOf(conversation, card);

      expect({
        shown: endShown(edits[0], say("cancelled", "en")),
        edits: edits.length,
      }).toStrictEqual({
        shown: { line: true, write: true, buttons: [] },
        edits: 1,
      });
    });

    it("shows how it ended once Teams takes the edit it refused for a while", async () => {
      const answered = `Not sent. ${unique()}`;
      const { person, card, write } = await onCard(answered);
      const { conversation } = person.teams;
      // Teams refuses the next edit in the chat as too many requests.
      await providers().fetch(botConnectorEditsUrl, {
        method: "POST",
        body: JSON.stringify({ conversation, count: 1 }),
      });
      await person.api.pendingActions.decline(write.id);
      await answeredIn(conversation, answered);
      await retriedUntil(await conversationObject(person), async () => {
        await expect(editsOf(conversation, card)).resolves.toHaveLength(1);
      });
      const edits = await editsOf(conversation, card);

      expect({
        shown: endShown(edits[0], say("cancelled", "en")),
        edits: edits.length,
      }).toStrictEqual({
        shown: { line: true, write: true, buttons: [] },
        edits: 1,
      });
    });
  }
);
