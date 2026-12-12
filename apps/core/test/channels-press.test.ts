import { brainOf } from "@grasp-os/brain-next/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import type { Consent } from "../../connect/test/linear-mcp-fake.ts";
import { chatAgentId } from "../src/agent-scope.ts";
import { addSource, eraseSource } from "../src/brain-next.ts";
import {
  cancelAction,
  confirmAction,
  pressOf,
} from "../src/channels/cards.tsx";
import type { LineName } from "../src/channels/words.ts";
import { say } from "../src/channels/words.ts";
import { channelConversation, inJurisdiction } from "../src/durable-objects.ts";
import { newTeam } from "./admin-teams.ts";
import {
  codeStep,
  conversationIn,
  decidedHeld,
  says,
  setObjectEnv,
  steeredObjects,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { askedAnd, consentCode, entraBlockUrl } from "./connect-providers.ts";
import { pause } from "./connection-pause.ts";
import { heldFor } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import {
  linearConsentUrl,
  linearPressOrigin,
  linearVersionsUrl,
} from "./linear-service.ts";
import { objectIn } from "./loaded-object.ts";
import {
  appConnection,
  mailConnection,
  suiteToolsChosen,
} from "./mail-connection.ts";
import { fakeProvider } from "./model-provider.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { outcome, routed, signedInApi, unique } from "./sign-in.ts";
import {
  failsOnce,
  member,
  messageFrom,
  post,
  reached,
  watched,
} from "./teams-door.ts";
import {
  carriedOn,
  carriedOnWith,
  editsOf,
  heldTurn,
  linesAfterCard,
  mailOf,
  pressOn,
  waitingOf,
} from "./teams-press.ts";
import type { Turn } from "./teams-press.ts";
import { connectDb, testBinding } from "./test-env.ts";

// A press on a Teams card of a held write (src/channels/press.ts), D2: "a
// verified Teams press confirms exactly the held write on its card,
// once". A turn holds one change at most, so its card carries one. The
// ways it can fail come first, each named by what it defends against
// (GRA-700's ids to follow): another person's press, a second press, Teams
// sending the press again, a card whose write changed or went since it was
// shown, and a write whose day ended. Then the press that runs the card's
// write, once, recorded as the person's own via Teams, after which the
// turn that hears how it went answers. Presses come in through the Worker,
// as Teams sends them, with the real connect and the fake Bot Connector
// behind it.

const idp = mockIdp();

watched();

const setUpTime = { timeout: 90_000 };

/**
 * A member whose Teams turn read their mail, or, given `reads`, only with
 * that tool of a connection of that provider, then held a mail to Ben
 * through `mail` on its card.
 */
const heldMail = async (reads?: { provider: string; tool: string }) => {
  const admin = await signedInApi(idp, "admin");
  const tools = ["MAIL_SEND", { name: "mail.search", read: true }];
  // Opened to everyone, as an admin chooses on their cards (GRA-2322).
  const opened = { audience: "everyone" } as const;
  const mail = await appConnection([], tools, opened);
  const read = reads?.tool ?? "mail.search";
  const reader =
    reads === undefined
      ? mail
      : await appConnection([], [{ name: read, read: true }], {
          ...opened,
          name: reads.provider,
        });
  if (reads !== undefined) {
    await reader.serves([{ name: read, inputSchema: { type: "object" } }]);
    await reader.answer(read, { content: [{ type: "text", text: "[]" }] });
  }
  const actions = new Map([[mail.id, ["MAIL_SEND"]]]);
  actions.set(reader.id, [...(actions.get(reader.id) ?? []), read]);
  const bindings = new Map<string, string>();
  for (const [id, granted] of actions) {
    const binding = `MAIL${unique()}`.toUpperCase();
    // oxlint-disable-next-line no-await-in-loop -- one grant each
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: id },
      actions: granted,
      binding,
    });
    bindings.set(id, binding);
  }
  const call = (on: { id: string }, action: string, input: unknown) =>
    `await tools.connectionsCall({ connection: ${JSON.stringify(bindings.get(on.id))}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} });`;
  const code = [
    call(reader, read, { query: "invoice" }),
    call(mail, "MAIL_SEND", { to: "ben@acme.test", subject: "Invoice INV-7" }),
  ].join(" ");
  const person = await member(
    idp,
    codeStep(`${code} return "held";`),
    says(carriedOnWith)
  );
  await post(
    messageFrom(person.teams, {
      text: "Find the invoice, and mail it to ben@acme.test.",
    })
  );
  const { sent } = await reached(person.teams.conversation);
  const card = sent.findLast(
    ({ id, activity }) =>
      id !== undefined && JSON.stringify(activity).includes(confirmAction)
  );
  if (card?.id === undefined) {
    throw new Error("Expected a card of held writes");
  }
  const writes = await heldFor(person, "chat_app");
  const press = writes
    .toSorted((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt))
    .map(({ id, inputHash }) => ({ id, inputHash }));
  return {
    person,
    mail,
    cardId: card.id,
    card: { id: card.id, json: JSON.stringify(card.activity) },
    press,
  };
};

/** The cards of held writes posted after `turn`'s card, each as JSON. */
const cardsAfter = async (
  turn: Turn
): Promise<{ id: string; json: string }[]> => {
  const { sent } = await reached(turn.person.teams.conversation);
  const at = sent.findIndex(({ id }) => id === turn.cardId);
  return sent.slice(at + 1).flatMap(({ id, editOf, activity }) => {
    const json = JSON.stringify(activity);
    return id !== undefined &&
      editOf === undefined &&
      json.includes(confirmAction)
      ? [{ id, json }]
      : [];
  });
};

/** What button `actionId` on `card` (as JSON) carries, as Teams sends it back. */
const valueIn = (card: { json: string }, actionId: string): string => {
  let value: unknown;
  JSON.parse(card.json, (_key, each: unknown) => {
    if (
      typeof each === "object" &&
      each !== null &&
      Reflect.get(each, "actionId") === actionId
    ) {
      value = Reflect.get(each, "value");
    }
    return each;
  });
  if (typeof value !== "string") {
    throw new TypeError(`Expected ${actionId} on the card`);
  }
  return value;
};

/** A press by `from` on button `actionId` of `card`, with what it carries. */
const pressOnCard = (
  from: Turn["person"]["teams"],
  card: { id: string; json: string },
  actionId: string = confirmAction
) => ({
  ...messageFrom(from, { text: undefined }),
  replyToId: card.id,
  value: { actionId, value: valueIn(card, actionId) },
});

/** `turn`'s card as it was posted, as JSON. */
const cardOf = async (turn: Turn): Promise<{ id: string; json: string }> => {
  const { sent } = await reached(turn.person.teams.conversation);
  const card = sent.find(({ id }) => id === turn.cardId);
  return { id: turn.cardId, json: JSON.stringify(card?.activity) };
};

/**
 * Confirm pressed on `turn`'s card, with all the card carries, with core's
 * clock past `endsAt`, a write's end, as the press comes in, and right
 * again as the press asks connect after the card's write, whose clock
 * isn't: a capability core signs ahead of it is refused there.
 */
const pressedPastItsEnd = async (turn: Turn, endsAt: string): Promise<void> => {
  const coreEnv = {
    ...env,
    CONNECT: new Proxy(env.CONNECT, {
      get: (target, key): unknown => {
        const value: unknown = Reflect.get(target, key);
        return key === "pendingAction" && typeof value === "function"
          ? async (...args: unknown[]): Promise<unknown> => {
              vi.useRealTimers();
              return await Reflect.apply(value, target, args);
            }
          : value;
      },
    }),
  };
  const card = await cardOf(turn);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(endsAt) + 1 });
  try {
    await post(pressOnCard(turn.person.teams, card), { coreEnv });
  } finally {
    vi.useRealTimers();
  }
};

/** The last edit of `turn`'s card, as JSON; empty for none. */
const lastEditOf = async (turn: Turn): Promise<string> => {
  const edits = await editsOf(turn);
  return edits.at(-1) ?? "";
};

/**
 * Held write `id`'s day ends now, as the company's midnight passing does,
 * before connect's clock declines it.
 */
const dayEnded = async (id: string | undefined): Promise<void> => {
  await connectDb()
    .prepare("UPDATE pending_actions SET ends_at = ? WHERE id = ?")
    .bind(Date.now() - 1, id ?? "")
    .run();
};

/** A conversation's object's env, as the test reaches into it. */
const envIn = (instance: object): object => {
  const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
  if (typeof objectEnv !== "object" || objectEnv === null) {
    throw new TypeError("The conversation's object has no env");
  }
  return objectEnv;
};

/** Whether `value` is the chat app conversations' namespace, as core binds it. */
const isConversations = (
  value: unknown
): value is Env["CHANNEL_CONVERSATIONS"] =>
  typeof value === "object" && value !== null && "getByName" in value;

/** `line` as a card's JSON holds it. */
const inJson = (line: string): string => JSON.stringify(line).slice(1, -1);

/** Linear's server at an address only these tests add, by its URL. */
const trackerUrl = `${linearPressOrigin}/mcp`;

let trackerAdded: Promise<string> | undefined;

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The outside systems connect reaches, as tests drive them. */
const internet = (): Fetcher => {
  const fetcher = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(fetcher)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return fetcher;
};

/**
 * A member whose Teams turn held one new issue on a server an admin added
 * by its URL and connected for the company, open to everyone, its
 * `save_issue` held for its person in chats; and the card that turn sent.
 * The company's shared connection to a connector is one account, so one an
 * earlier test left is disconnected first.
 */
const heldIssue = async () => {
  const admin = await signedInApi(idp, "admin");
  trackerAdded ??= (async () => {
    const { id } = await admin.api.connections.addConnector({
      name: "Tracker",
      url: trackerUrl,
      auth: { kind: "oauth" },
    });
    return id;
  })();
  const connector = await trackerAdded;
  const { results: left } = await connectDb()
    .prepare(
      "SELECT id FROM connections WHERE provider = ? AND scope = 'shared' AND status <> 'disconnected'"
    )
    .bind(connector)
    .all<{ id: string }>();
  for (const { id } of left) {
    // oxlint-disable-next-line no-await-in-loop -- one at most
    await admin.api.connections.disconnect(id);
  }
  const { url } = await admin.api.connections.start({
    provider: connector,
    scope: "shared",
    returnTo: "/connectors",
  });
  const consented = await internet().fetch(linearConsentUrl, {
    method: "POST",
    body: JSON.stringify({ url }),
  });
  const { code, state, iss } = await consented.json<Consent>();
  const back = await routed(
    `/api/connections/callback?${new URLSearchParams({ code, state, ...(iss === undefined ? {} : { iss }) }).toString()}`,
    { headers: { cookie: admin.session } }
  );
  const connectionId =
    new URL(back.headers.get("location") ?? "").searchParams.get(
      "connection"
    ) ?? "";
  await admin.api.connections.setToolChoices({
    connectionId,
    choices: [{ tool: "save_issue", choice: "write" }],
  });
  await chooseAudience(admin.api, connectionId, { kind: "everyone" });
  const binding = `TRACKER${unique()}`.toUpperCase();
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId },
    actions: ["save_issue"],
    binding,
  });
  const issue = { title: "Fix the login page", team: "Engineering" };
  const person = await member(
    idp,
    codeStep(
      `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "save_issue", input: ${JSON.stringify(issue)} }); return "held";`
    ),
    says(carriedOnWith)
  );
  await post(
    messageFrom(person.teams, {
      text: "Make an issue Fix the login page for the Engineering team.",
    })
  );
  const { sent } = await reached(person.teams.conversation);
  const card = sent.findLast(
    ({ id, activity }) =>
      id !== undefined && JSON.stringify(activity).includes(confirmAction)
  );
  if (card?.id === undefined) {
    throw new Error("Expected a card of held writes");
  }
  const writes = await heldFor(person, "chat_app");
  const press = writes.map(({ id, inputHash }) => ({ id, inputHash }));
  return { person, connectionId, cardId: card.id, press };
};

const requestToolsSchema = z.array(z.object({ ok: z.boolean() }));

/** How many tools of `turn`'s person's requests are kept as not working. */
const failedToolsOf = async (turn: Turn): Promise<number> => {
  const { results } = await env.DB.prepare(
    "SELECT tools FROM stephen_requests WHERE person_id = ?"
  )
    .bind(turn.person.userId)
    .all<{ tools: string }>();
  return results
    .flatMap(({ tools }) => requestToolsSchema.parse(JSON.parse(tools)))
    .filter(({ ok }) => !ok).length;
};

/**
 * A member whose Teams turn's recall, before their question, read a marked
 * upload of a team of theirs alone, and whose script then held a mail to
 * Ben quoting it, on its card; `erase` erases the upload for good,
 * `narrow` narrows it to a team they aren't in.
 */
const recalledThenHeld = async () => {
  const admin = await signedInApi(idp, "admin");
  const mail = await appConnection([], ["MAIL_SEND"], {
    audience: "everyone",
  });
  const binding = `MAIL${unique()}`.toUpperCase();
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_SEND"],
    binding,
  });
  const depot = `depot${unique()}`;
  const marker = `code${unique()}`;
  const input = { to: "ben@acme.test", subject: `The code is ${marker}` };
  const person = await member(
    idp,
    codeStep(
      `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify(input)} }); return "held";`
    ),
    says(carriedOnWith)
  );
  const source = { producer: "upload", id: crypto.randomUUID() } as const;
  const readers = {
    kind: "team",
    teamId: await newTeam(admin, [person]),
  } as const;
  const text = `Depot ${depot} keeps code ${marker} at the gate`;
  await addSource(env, { source, change: crypto.randomUUID(), text, readers });
  await brainWorkedNow();
  await post(
    messageFrom(person.teams, {
      text: `Where does depot ${depot} keep its code? Mail it to ben@acme.test.`,
    })
  );
  const { sent } = await reached(person.teams.conversation);
  const card = sent.findLast(
    ({ id, activity }) =>
      id !== undefined && JSON.stringify(activity).includes(confirmAction)
  );
  if (card?.id === undefined) {
    throw new Error("Expected a card of held writes");
  }
  const writes = await heldFor(person, "chat_app");
  return {
    person,
    mail,
    cardId: card.id,
    press: writes.map(({ id, inputHash }) => ({ id, inputHash })),
    read: person.provider.requests.some(({ body }) =>
      JSON.stringify(body).includes(marker)
    ),
    erase: async () => {
      await eraseSource(env, { source, readers, reason: "deleted" });
    },
    narrow: async () => {
      await brainOf(inJurisdiction(env, env.BRAIN_STORE)).addSource({
        source: `upload:${source.id}`,
        change: crypto.randomUUID(),
        text,
        access: { kind: "audience", group: `team:${crypto.randomUUID()}` },
      });
    },
  };
};

describe("a press that mustn't run anything", setUpTime, () => {
  it.each(["erased", "narrowed"] as const)(
    "runs nothing once the upload the recall before its turn read is %s, the mail it held quoting it: declined in connect",
    async (lost) => {
      const turn = await recalledThenHeld();
      await turn[lost === "erased" ? "erase" : "narrow"]();
      await post(pressOn(turn.person.teams, turn));

      expect({
        read: turn.read,
        mail: await mailOf(turn.mail),
        waiting: await waitingOf(turn.person),
      }).toStrictEqual({
        read: true,
        mail: { calls: 0, to: [] },
        waiting: [],
      });
    }
  );

  it("[GRA-700 P?] another person's press on the card runs nothing", async () => {
    const turn = await heldTurn(idp);
    const other = await member(idp);
    // Someone else, in their own private chat, presses with the card's
    // ids and hashes.
    await post(pressOn(other.teams, turn));
    expect({
      mail: await mailOf(turn.mail),
      waiting: new Set(await waitingOf(turn.person)),
    }).toStrictEqual({
      mail: { calls: 0, to: [] },
      waiting: new Set(turn.press.map(({ id }) => id)),
    });
  });

  it("[GRA-700 P?] another member's press first, where the card stands, runs nothing and leaves the card the person's to press", async () => {
    // Signed up first: the person's turn keeps its own model's replies.
    const other = await member(idp);
    const turn = await heldTurn(idp);
    // In a thread both are in: the same card, pressed by them first.
    await post(
      pressOn(
        { ...other.teams, conversation: turn.person.teams.conversation },
        turn
      )
    );
    const before = await mailOf(turn.mail);
    await post(pressOn(turn.person.teams, turn));
    const carried = await carriedOn(
      turn.person.teams.conversation,
      turn.cardId,
      carriedOnWith
    );
    const card = await lastEditOf(turn);
    expect({
      before,
      mail: await mailOf(turn.mail),
      carried: carried !== "",
      done: card.includes(inJson(say("allDone", "en"))),
    }).toStrictEqual({
      before: { calls: 0, to: [] },
      mail: { calls: 1, to: ["ben@acme.test"] },
      carried: true,
      done: true,
    });
  });

  it("[GRA-700 P?] the person's own press in another of their conversations, with the card's ids and hashes, runs nothing", async () => {
    const turn = await heldTurn(idp);
    // Another conversation of the same person, which Stephen answered in.
    const elsewhere = { ...turn.person.teams, conversation: `a:${unique()}` };
    await post(messageFrom(elsewhere, { text: "Hello." }));
    const answered = await reached(elsewhere.conversation);
    await post(pressOn(elsewhere, turn));
    const { sent } = await reached(elsewhere.conversation);
    expect({
      answered: answered.sent.length > 0,
      mail: await mailOf(turn.mail),
      waiting: new Set(await waitingOf(turn.person)),
      said: sent
        .slice(answered.sent.length)
        .map(({ activity }) => activity.text),
    }).toStrictEqual({
      answered: true,
      mail: { calls: 0, to: [] },
      waiting: new Set(turn.press.map(({ id }) => id)),
      said: [say("changedSince", "en")],
    });
  });

  it("[GRA-700 P?] a second press, and Teams sending the press again, run nothing more", async () => {
    const turn = await heldTurn(idp);
    const press = pressOn(turn.person.teams, turn);
    await post(press);
    // Teams sends the same activity again, then the person presses again.
    await post(press);
    await post(pressOn(turn.person.teams, turn));
    // Decided, the turn went on once: its answer after the card.
    const carried = await carriedOn(
      turn.person.teams.conversation,
      turn.cardId,
      carriedOnWith
    );
    expect({
      mail: await mailOf(turn.mail),
      lines: await linesAfterCard(turn),
      carried: carried !== "",
    }).toStrictEqual({
      mail: { calls: 1, to: ["ben@acme.test"] },
      lines: [say("alreadyAnswered", "en")],
      carried: true,
    });
  });

  it("a second press checked only once the first ran the card leaves the card as the first ended it, and says the card was answered", async () => {
    const turn = await heldTurn(idp);
    const checking = Promise.withResolvers<null>();
    const go = Promise.withResolvers<null>();
    // The second press reads what waits only once the first has run.
    const coreEnv = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, key): unknown => {
          const value: unknown = Reflect.get(target, key);
          return key === "pendingAction" && typeof value === "function"
            ? async (...args: unknown[]): Promise<unknown> => {
                checking.resolve(null);
                await go.promise;
                return await Reflect.apply(value, target, args);
              }
            : value;
        },
      }),
    };
    const second = post(pressOn(turn.person.teams, turn), { coreEnv });
    await checking.promise;
    await post(pressOn(turn.person.teams, turn));
    go.resolve(null);
    await second;
    const edits = await editsOf(turn);
    const card = edits.at(-1) ?? "";

    expect({
      mail: await mailOf(turn.mail),
      lines: await linesAfterCard(turn),
      // Working on it, then done: as the first press edited it, alone.
      edits: edits.length,
      card: [
        card.includes(inJson(say("allDone", "en"))),
        card.includes("ben@acme.test"),
      ],
    }).toStrictEqual({
      mail: { calls: 1, to: ["ben@acme.test"] },
      lines: [say("alreadyAnswered", "en")],
      edits: 2,
      card: [true, true],
    });
  });

  it("a press once its turn went on past the decision, the agent having read it, runs nothing more and says the card was answered", async () => {
    const turn = await heldTurn(idp);
    const press = pressOn(turn.person.teams, turn);
    await post(press);
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    // Only then: Teams sends the press again, and the person presses again.
    await post(press);
    await post(pressOn(turn.person.teams, turn));
    expect({
      mail: await mailOf(turn.mail),
      lines: await linesAfterCard(turn),
      waiting: await waitingOf(turn.person),
    }).toStrictEqual({
      mail: { calls: 1, to: ["ben@acme.test"] },
      lines: [say("alreadyAnswered", "en")],
      waiting: [],
    });
  });

  it("[GRA-700 P?] a card whose write changed or went since it was shown runs nothing", async () => {
    const changed = await heldTurn(idp);
    const [write] = changed.press;
    if (write === undefined) {
      throw new Error("Expected a held write");
    }
    // The write's hash on the card isn't the one held.
    await post(
      pressOn(changed.person.teams, {
        cardId: changed.cardId,
        press: [{ id: write.id, inputHash: "0".repeat(64) }],
      })
    );
    // The write was declined in Grasp's own Inbox meanwhile: the turn went
    // on to hear it, and its card is pressed after.
    const gone = await heldTurn(idp);
    await gone.person.api.pendingActions.decline(gone.press[0]?.id ?? "");
    await carriedOn(gone.person.teams.conversation, gone.cardId, carriedOnWith);
    await post(pressOn(gone.person.teams, gone));
    const goneCard = await lastEditOf(gone);
    expect({
      changed: await mailOf(changed.mail),
      gone: await mailOf(gone.mail),
      // Nothing of the card ran: its write still waits.
      stillHeld: await waitingOf(changed.person),
      said: [
        ...(await linesAfterCard(changed)),
        ...(await linesAfterCard(gone)),
      ],
      // One that still waits stays as it was, to press; one declined ends
      // as cancelled, nothing left on it to press.
      changedEdits: await editsOf(changed),
      goneCard: [
        goneCard.includes(inJson(say("cancelled", "en"))),
        goneCard.includes(confirmAction),
      ],
    }).toStrictEqual({
      changed: { calls: 0, to: [] },
      gone: { calls: 0, to: [] },
      stillHeld: [write.id],
      said: [say("changedSince", "en"), say("changedSince", "en")],
      changedEdits: [],
      goneCard: [true, false],
    });
  });

  it("[GRA-700 P?] a card Confirmed after the day its write was asked on ended runs nothing and ends as expired, and a second press runs nothing either", async () => {
    const turn = await heldTurn(idp);
    await dayEnded(turn.press[0]?.id);
    await post(pressOn(turn.person.teams, turn));
    // Its card ended: a second press runs nothing either.
    await post(pressOn(turn.person.teams, turn));
    // Ended, so decided: its turn went on to hear it.
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    const card = await lastEditOf(turn);
    expect({
      mail: await mailOf(turn.mail),
      card: [
        card.includes(inJson(say("expired", "en"))),
        card.includes(confirmAction),
        // Nothing before it failed: it says no earlier change didn't work.
        card.includes(inJson(say("stepSkipped", "en"))),
      ],
      said: await linesAfterCard(turn),
    }).toStrictEqual({
      mail: { calls: 0, to: [] },
      card: [true, false, false],
      said: [say("alreadyAnswered", "en")],
    });
  });

  it("[GRA-700 P?] a card Cancelled after the day its write was asked on ended declines what waits, and runs nothing", async () => {
    const turn = await heldTurn(idp);
    await dayEnded(turn.press[0]?.id);
    await post(pressOn(turn.person.teams, turn, cancelAction));
    // Declined, so decided: its turn went on to hear it.
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    const card = await lastEditOf(turn);
    const { results: kept } = await connectDb()
      .prepare("SELECT id FROM pending_actions WHERE id = ?")
      .bind(turn.press[0]?.id ?? "")
      .all();
    expect({
      mail: await mailOf(turn.mail),
      kept,
      card: [
        card.includes(inJson(say("cancelled", "en"))),
        card.includes(inJson(say("stepSkipped", "en"))),
      ],
    }).toStrictEqual({
      mail: { calls: 0, to: [] },
      kept: [],
      card: [true, false],
    });
  });

  it("a card Confirmed after its write's day ended, before connect's clock drops it, runs nothing, ends as expired, and its turn, asked after it, hears it expired and goes on", async () => {
    const turn = await heldTurn(idp);
    const [write] = await heldFor(turn.person, "chat_app");
    await dayEnded(write?.id);
    // The card's own press, with all it carries.
    await post(pressOnCard(turn.person.teams, await cardOf(turn)));
    const carried = await carriedOn(
      turn.person.teams.conversation,
      turn.cardId,
      carriedOnWith
    );
    const card = await lastEditOf(turn);

    expect({
      carried: carried !== "",
      mail: await mailOf(turn.mail),
      card: card.includes(inJson(say("expired", "en"))),
      heard: decidedHeld(turn.person.provider),
    }).toStrictEqual({
      carried: true,
      mail: { calls: 0, to: [] },
      card: true,
      heard: [
        {
          id: write?.id,
          action: "MAIL_SEND",
          notRun:
            "it waited past the end of the company's day, so it ended: ask for it afresh, with today's values, if it is still wanted",
        },
      ],
    });
  });

  it("a write whose day ended by its conversation's clock while connect, its clock behind, still holds it: its turn hears nothing of it yet, asks again, and goes on with what the card's press sent", async () => {
    const turn = await heldTurn(idp);
    const [write] = await heldFor(turn.person, "chat_app");
    if (write?.context.type !== "chat" || write.endsAt === undefined) {
      throw new Error("Expected a write held in a conversation, with an end");
    }
    const { workspaceId, chatId } = write.context;
    const stub = channelConversation(env, { workspaceId, chatId });
    // How connect says the write stands as the conversation asks after it,
    // its clock past the write's end and connect's not: set in the object,
    // read here (plain memory, no I/O). The conversation's clock is right
    // again once connect answered, so whatever its run goes on to do runs
    // as it would.
    const asked: { heard?: string } = {};
    const connect: unknown = await runInDurableObject(stub, (instance) => {
      const objectEnv = envIn(instance);
      const was: unknown = Reflect.get(objectEnv, "CONNECT");
      if (typeof was !== "object" || was === null) {
        throw new TypeError("The object has no connect");
      }
      Reflect.set(
        objectEnv,
        "CONNECT",
        new Proxy(was, {
          get: (target, key): unknown =>
            key === "heldCall"
              ? async (request: unknown): Promise<unknown> => {
                  const heldCall: unknown = Reflect.get(target, key);
                  if (typeof heldCall !== "function") {
                    throw new TypeError("Connect has no heldCall");
                  }
                  const held: unknown = await Reflect.apply(heldCall, target, [
                    request,
                  ]);
                  vi.useRealTimers();
                  asked.heard = z
                    .object({ state: z.string() })
                    .parse(held).state;
                  return held;
                }
              : Reflect.get(target, key),
        })
      );
      return was;
    });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(write.endsAt) + 1 });
    try {
      await stub.askAfterHeld(turn.person.userId);
      // The run parked on it asks connect as it wakes.
      await vi.waitFor(
        () => {
          expect(asked.heard).toBeDefined();
        },
        { timeout: 20_000, interval: 10 }
      );
    } finally {
      vi.useRealTimers();
      await runInDurableObject(stub, (instance) => {
        Reflect.set(envIn(instance), "CONNECT", connect);
      });
    }
    await post(pressOn(turn.person.teams, turn));
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);

    expect({
      heard: asked.heard,
      mail: await mailOf(turn.mail),
      heardAfter: decidedHeld(turn.person.provider),
    }).toStrictEqual({
      heard: "waiting",
      mail: { calls: 1, to: ["ben@acme.test"] },
      heardAfter: [
        {
          id: write.id,
          action: "MAIL_SEND",
          output: { messageId: "message-1" },
        },
      ],
    });
  });

  it("never says a card's write expired when it was sent from the person's Inbox before its day ended, and the card is pressed after", async () => {
    const turn = await heldTurn(idp);
    const [write] = await heldFor(turn.person, "chat_app");
    if (write?.endsAt === undefined) {
      throw new Error("Expected a write with an end");
    }
    await turn.person.api.pendingActions.confirm(write.id, write.inputHash);
    // Decided, so its turn went on to hear it.
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    // Pressed after its write's day ended, as core's clock has it.
    await pressedPastItsEnd(turn, write.endsAt);
    const card = await lastEditOf(turn);

    expect({
      mail: await mailOf(turn.mail),
      said: await linesAfterCard(turn),
      card: [
        card.includes(inJson(say("allDone", "en"))),
        card.includes(confirmAction),
      ],
    }).toStrictEqual({
      mail: { calls: 1, to: ["ben@acme.test"] },
      said: [say("changedSince", "en")],
      card: [true, false],
    });
  });

  it("says a card expired when connect ended its write with its day before the press, by connect's clock, whatever core's says", async () => {
    const turn = await heldTurn(idp);
    const [write] = await heldFor(turn.person, "chat_app");
    if (write?.context.type !== "chat") {
      throw new Error("Expected a write held in a conversation");
    }
    // Connect's day for it ended; its conversation asks after it, and
    // connect ends it as it answers, before the card is pressed.
    await dayEnded(write.id);
    await channelConversation(env, write.context).askAfterHeld(
      turn.person.userId
    );
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    await post(pressOn(turn.person.teams, turn));
    const edits = await editsOf(turn);

    expect({
      mail: await mailOf(turn.mail),
      said: await linesAfterCard(turn),
      // The card itself ends as expired, nothing left on it to press.
      edits: edits.length,
      card: [
        edits.at(-1)?.includes(inJson(say("expired", "en"))),
        edits.at(-1)?.includes(confirmAction),
      ],
    }).toStrictEqual({
      mail: { calls: 0, to: [] },
      said: [say("expired", "en")],
      edits: 1,
      card: [true, false],
    });
  });

  it("runs a card's write when core's clock is past its day's end and connect's, which decides, isn't yet", async () => {
    const turn = await heldTurn(idp);
    const [write] = await heldFor(turn.person, "chat_app");
    if (write?.endsAt === undefined) {
      throw new Error("Expected a write with an end");
    }
    await pressedPastItsEnd(turn, write.endsAt);
    const card = await lastEditOf(turn);

    expect({
      mail: await mailOf(turn.mail),
      waiting: await waitingOf(turn.person),
      card: [
        card.includes(inJson(say("allDone", "en"))),
        card.includes(inJson(say("expired", "en"))),
      ],
    }).toStrictEqual({
      mail: { calls: 1, to: ["ben@acme.test"] },
      waiting: [],
      card: [true, false],
    });
    // Sent, so decided: its turn went on to hear it.
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
  });

  it("[GRA-700 P?] a write whose day ended as its card was pressed runs nothing, and the card says it expired", async () => {
    const turn = await heldTurn(idp);
    await dayEnded(turn.press[0]?.id);
    await post(pressOn(turn.person.teams, turn));
    // Ended, so decided: the turn went on to hear it.
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    const card = await lastEditOf(turn);
    expect({
      mail: await mailOf(turn.mail),
      waiting: await waitingOf(turn.person),
      card: [
        card.includes(inJson(say("expired", "en"))),
        card.includes(inJson(say("stopped", "en"))),
        card.includes(confirmAction),
        card.includes(inJson(say("stepSkipped", "en"))),
      ],
    }).toStrictEqual({
      mail: { calls: 0, to: [] },
      waiting: [],
      card: [true, false, false, false],
    });
  });

  it("[GRA-700 P?] a press that adds a write the card didn't show runs nothing", async () => {
    const turn = await heldTurn(idp);
    const another = await heldTurn(idp);
    await post(
      pressOn(turn.person.teams, {
        cardId: turn.cardId,
        press: [...turn.press, ...another.press],
      })
    );
    expect([await mailOf(turn.mail), await mailOf(another.mail)]).toStrictEqual(
      [
        { calls: 0, to: [] },
        { calls: 0, to: [] },
      ]
    );
  });

  it("says why a confirmed write failed when it can: its connection stopped working since the card showed it", async () => {
    // A Composio toolkit's. What it shows holds for any connection; a
    // connector's that needs signing in again says its action isn't
    // allowed, so this moves to a connector once a connector says so.
    const turn = await heldTurn(idp, [], undefined, mailConnection);
    await connectDb()
      .prepare("UPDATE connections SET status = 'needs_reauth' WHERE id = ?")
      .bind(turn.mail.id)
      .run();
    await post(pressOn(turn.person.teams, turn));
    const edits = await editsOf(turn);
    expect({
      mail: await mailOf(turn.mail),
      said: edits.at(-1)?.includes(inJson(say("stoppedConnection", "en"))),
    }).toStrictEqual({ mail: { calls: 0, to: [] }, said: true });
  });

  it("says a confirmed write isn't allowed when the company's own settings at Microsoft refuse Grasp its connection's renewal", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await member(idp);
    const subject = String(person.person.oid);
    const mailbox = `${subject}@acme.test`;
    const { url } = await person.api.connections.start({
      provider: "microsoft",
      scope: "personal",
    });
    const authorization = new URL(url);
    const consent = new URLSearchParams({
      code: consentCode(
        authorization,
        acmeTenant,
        subject,
        askedAnd(
          authorization,
          "openid profile email offline_access User.Read Calendars.ReadWrite"
        )
      ),
      state: authorization.searchParams.get("state") ?? "",
    });
    await routed(`/api/connections/callback?${consent.toString()}`, {
      headers: { cookie: person.session },
    });
    const listed = await person.api.connections.list();
    const connection = listed.find(
      ({ accountName }) => accountName === mailbox
    );
    if (connection === undefined) {
      throw new Error(`Expected ${subject}'s connection`);
    }
    await suiteToolsChosen(connection.id, "microsoft");
    const binding = `OUTLOOK${unique()}`.toUpperCase();
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: connection.id },
      actions: ["users.events.create"],
      binding,
    });
    const event = {
      mailbox,
      subject: "Focus time",
      start: { dateTime: "2026-12-04T14:00", timeZone: "Europe/Amsterdam" },
      end: { dateTime: "2026-12-04T15:00", timeZone: "Europe/Amsterdam" },
    };
    await fakeProvider(
      codeStep(
        `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "users.events.create", input: ${JSON.stringify(event)} }); return "held";`
      ),
      says(carriedOnWith)
    );
    await post(messageFrom(person.teams, { text: "Block focus time." }));
    const { sent } = await reached(person.teams.conversation);
    const card = sent.findLast(
      ({ id, activity }) =>
        id !== undefined && JSON.stringify(activity).includes(confirmAction)
    );
    if (card?.id === undefined) {
      throw new Error("Expected a card of held writes");
    }
    const cardId = card.id;
    const waiting = await heldFor(person, "chat_app");
    // Its access token ran out since, and Entra refuses to renew it for a
    // Conditional Access rule of the company's.
    await connectDb()
      .prepare(
        "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
      )
      .bind(connection.id)
      .run();
    await internet().fetch(entraBlockUrl, {
      method: "POST",
      body: JSON.stringify({ subject, blocked: true }),
    });
    try {
      await post(
        pressOn(person.teams, {
          cardId,
          press: waiting.map(({ id, inputHash }) => ({ id, inputHash })),
        })
      );
      const { sent: after } = await reached(person.teams.conversation);
      const lastEdit = after
        .filter(({ editOf }) => editOf === cardId)
        .map(({ activity }) => JSON.stringify(activity))
        .at(-1);
      expect({
        said: lastEdit?.includes(inJson(say("stoppedNotAllowed", "en"))),
      }).toStrictEqual({ said: true });
    } finally {
      await internet().fetch(entraBlockUrl, {
        method: "POST",
        body: JSON.stringify({ subject, blocked: false }),
      });
    }
  });

  it.each<[string, (connectionId: string) => Promise<void>, LineName]>([
    [
      "its server moved to a version it wasn't read in, which may be tried again",
      async (connectionId) => {
        // Its list was read in an older version, which the server no
        // longer speaks: connect refuses the call unsent.
        await connectDb()
          .prepare(
            "UPDATE connections SET tool_list_protocol_version = '2025-11-25' WHERE id = ?"
          )
          .bind(connectionId)
          .run();
      },
      "stoppedUnavailable",
    ],
    [
      "its server speaks no version Grasp does, which only Grasp's support can help with",
      async (connectionId) => {
        // Its list is read again as the press checks the write's class
        // again (core's decided-calls.ts), and refused.
        await connectDb()
          .prepare(
            "UPDATE connections SET tool_list_fresh_until = 0 WHERE id = ?"
          )
          .bind(connectionId)
          .run();
        await internet().fetch(linearVersionsUrl, {
          method: "POST",
          body: JSON.stringify({ url: trackerUrl, supported: ["2027-01-01"] }),
        });
      },
      "stoppedUnsupported",
    ],
  ])(
    "says why a confirmed write failed when it can: %s",
    async (_why, changeServer, line) => {
      const turn = await heldIssue();
      await changeServer(turn.connectionId);
      await post(pressOn(turn.person.teams, turn));
      const { sent } = await reached(turn.person.teams.conversation);
      const lastEdit = sent
        .filter(({ editOf }) => editOf === turn.cardId)
        .map(({ activity }) => JSON.stringify(activity))
        .at(-1);
      // Which line ends the card: a cause it names, or that one change
      // didn't work.
      const said = (
        ["stopped", "stoppedUnavailable", "stoppedUnsupported"] as const
      ).find((name) => lastEdit?.includes(inJson(say(name, "en"))) === true);
      expect(said).toBe(line);
    }
  );

  it("leaves a card as it was when pressed after its write, of unknown outcome, was said in the Inbox to have happened, and says it changed", async () => {
    const turn = await heldTurn(idp, ["invalid"]);
    const [write] = await heldFor(turn.person, "chat_app");
    if (write === undefined) {
      throw new Error("Expected a held write");
    }
    // Sent from the Inbox, its server answering nothing usable; then its
    // person says it happened.
    const sent = await outcome(
      turn.person.api.pendingActions.confirm(write.id, write.inputHash)
    );
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    const [lost] = await turn.person.api.unknownOutcomes.list();
    if (lost === undefined) {
      throw new Error("Expected a call of unknown outcome");
    }
    await turn.person.api.unknownOutcomes.resolve(
      lost.key,
      "happened",
      lost.claim
    );
    await post(pressOn(turn.person.teams, turn));

    expect({
      sent,
      mail: await mailOf(turn.mail),
      said: await linesAfterCard(turn),
      edits: await editsOf(turn),
    }).toStrictEqual({
      sent: "connect.outcome_unknown",
      mail: { calls: 1, to: [] },
      said: [say("changedSince", "en")],
      edits: [],
    });
  });

  it("says on the card when a confirmed write's server took it and answered nothing usable: it may have gone out, so its outcome is unknown, never failed, and to check the connection it went through", async () => {
    const turn = await heldTurn(idp, ["invalid"]);
    // The connection the writes go through, by the name connect knows it by.
    const [first] = await heldFor(turn.person, "chat_app");
    const where = first?.connectionName ?? "";
    await post(pressOn(turn.person.teams, turn));
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    const edits = await editsOf(turn);
    expect({
      mail: await mailOf(turn.mail),
      waiting: await waitingOf(turn.person),
      said: edits
        .at(-1)
        ?.includes(inJson(say("unknownOutcomeIn", "en", { where }))),
    }).toStrictEqual({
      mail: { calls: 1, to: [] },
      waiting: [],
      said: true,
    });
  });
});

describe("the person's own press", setUpTime, () => {
  it("runs the card's write once, ticks the card, records it via Teams, and the turn after hears how it went", async () => {
    const turn = await heldTurn(idp);
    const status = await post(pressOn(turn.person.teams, turn));
    // The turn went on once it was decided: its answer after the card.
    const carried = await carriedOn(
      turn.person.teams.conversation,
      turn.cardId,
      carriedOnWith
    );
    const edits = await editsOf(turn);
    const events = await allEvents();
    const confirmed = events.filter(
      ({ action, detail }) =>
        action === "connection.action.confirmed" &&
        turn.press.some(({ id }) => id === detail.pendingActionId)
    );
    expect({
      status,
      mail: await mailOf(turn.mail),
      waiting: await waitingOf(turn.person),
      // Running it, then done.
      edits: edits.length,
      done: edits.at(-1)?.includes(say("allDone", "en")),
      // Said once, at its foot, not again as its one change's line.
      doneTwice: edits.at(-1)?.includes(JSON.stringify(say("stepDone", "en"))),
      confirmed: confirmed.map(({ actor }) => actor),
      carried: carried !== "",
      heard: decidedHeld(turn.person.provider),
    }).toStrictEqual({
      status: 200,
      mail: { calls: 1, to: ["ben@acme.test"] },
      waiting: [],
      edits: 2,
      done: true,
      doneTwice: false,
      confirmed: [{ type: "person", userId: turn.person.userId, via: "teams" }],
      carried: true,
      heard: [
        {
          id: turn.press[0]?.id,
          action: "MAIL_SEND",
          output: { messageId: "message-1" },
        },
      ],
    });
  });

  it("heals a word to its conversation lost as its card was pressed: the press asks after it, and the turn after hears how it went", async () => {
    const turn = await heldTurn(idp);
    const [write] = await heldFor(turn.person, "chat_app");
    if (write?.context.type !== "chat") {
      throw new Error("Expected a write held in a conversation");
    }
    const { workspaceId, chatId } = write.context;
    // Connect's word to the conversation that it was decided is lost on
    // its way, every time it is sent.
    await runInDurableObject(
      channelConversation(env, { workspaceId, chatId }),
      (instance) => {
        Object.defineProperty(conversationIn(instance), "heldDecided", {
          value: async () => {
            await Promise.resolve();
            throw new Error("Lost on its way");
          },
        });
      }
    );
    const status = await post(pressOn(turn.person.teams, turn));
    const carried = await carriedOn(
      turn.person.teams.conversation,
      turn.cardId,
      carriedOnWith
    );

    expect({
      status,
      carried: carried !== "",
      mail: await mailOf(turn.mail),
      waiting: await waitingOf(turn.person),
      heard: decidedHeld(turn.person.provider),
    }).toStrictEqual({
      status: 200,
      carried: true,
      mail: { calls: 1, to: ["ben@acme.test"] },
      waiting: [],
      heard: [
        {
          id: write.id,
          action: "MAIL_SEND",
          output: { messageId: "message-1" },
        },
      ],
    });
  });

  it("runs nothing on a card whose write's tool an admin took away, which dropped it: the press says so and asks its conversation after it, whose turn hears it and goes on", async () => {
    const admin = await signedInApi(idp, "admin");
    // A Composio toolkit's, whose tools an admin changes on it. Goes with
    // Composio.
    const turn = await heldTurn(idp, [], undefined, mailConnection);
    const [write] = await heldFor(turn.person, "chat_app");
    // The account every Composio connection has, which the tests' own
    // connection leaves out, as a change of its tools needs one.
    await connectDb()
      .prepare("UPDATE connections SET account_id = ? WHERE id = ?")
      .bind(`ca_${turn.mail.id}`, turn.mail.id)
      .run();
    await admin.api.connections.changeTools({
      connectionId: turn.mail.id,
      tools: [{ name: "MAIL_SEARCH", read: true }],
      expected: ["MAIL_SEND"],
    });
    const status = await post(pressOn(turn.person.teams, turn));
    const carried = await carriedOn(
      turn.person.teams.conversation,
      turn.cardId,
      carriedOnWith
    );

    expect({
      status,
      carried: carried !== "",
      said: await linesAfterCard(turn),
      mail: await mailOf(turn.mail),
      waiting: await waitingOf(turn.person),
      heard: decidedHeld(turn.person.provider),
    }).toStrictEqual({
      status: 200,
      carried: true,
      said: [say("changedSince", "en")],
      mail: { calls: 0, to: [] },
      waiting: [],
      heard: [
        {
          id: write?.id,
          action: "MAIL_SEND",
          error: "connection.tools_changed",
          output: null,
        },
      ],
    });
  });

  it("waits out a paused connection: the card says when to confirm again, and a new card for its write, warning of what the turn read, runs it after the pause", async () => {
    const turn = await heldMail();
    await pause(turn.mail.id, Date.now() + 90_000);
    await post(pressOnCard(turn.person.teams, turn.card));
    const pausedEdits = await editsOf(turn);
    const paused = pausedEdits.at(-1) ?? "";
    const [card, ...more] = await cardsAfter(turn);
    if (card === undefined) {
      throw new Error("Expected a new card of held writes");
    }
    const whilePaused = {
      // The turn's code read mail: its card says so (GRA-2367).
      warned: turn.card.json.includes(inJson(say("checkMail", "en"))),
      mail: await mailOf(turn.mail),
      waiting: await waitingOf(turn.person),
      said: [
        paused.includes(inJson(say("pausedOneMinutes", "en", { minutes: 2 }))),
        paused.includes(inJson(say("checkMail", "en"))),
        paused.includes(confirmAction),
      ],
      more: more.length,
      offered: pressOf(valueIn(card, confirmAction)),
      warns: card.json.includes(inJson(say("checkMail", "en"))),
      failedTools: await failedToolsOf(turn),
    };
    await pause(turn.mail.id, Date.now() - 1000);
    // The pressed card stays answered; its new card runs.
    await post(pressOnCard(turn.person.teams, turn.card));
    await post(pressOnCard(turn.person.teams, card));
    const carried = await carriedOn(
      turn.person.teams.conversation,
      card.id,
      carriedOnWith
    );
    const edits = await editsOf({ ...turn, cardId: card.id });
    const lines = await linesAfterCard(turn);
    expect({
      whilePaused,
      after: {
        mail: await mailOf(turn.mail),
        waiting: await waitingOf(turn.person),
        done: edits.at(-1)?.includes(say("allDone", "en")),
        answered: lines.includes(say("alreadyAnswered", "en")),
        carried: carried !== "",
      },
    }).toStrictEqual({
      whilePaused: {
        warned: true,
        mail: { calls: 0, to: [] },
        waiting: turn.press.map(({ id }) => id),
        // The pressed card, with no buttons, warns no more.
        said: [true, false, false],
        more: 0,
        offered: {
          writes: turn.press,
          check: { read: "mail" },
        },
        warns: true,
        failedTools: 0,
      },
      after: {
        mail: { calls: 1, to: ["ben@acme.test"] },
        waiting: [],
        done: true,
        answered: true,
        carried: true,
      },
    });
  });

  it("declines a paused connection's write that can't get a new card, and says to ask again", async () => {
    const turn = await heldMail();
    await pause(turn.mail.id, Date.now() + 90_000);
    await failsOnce(turn.person.teams.conversation, confirmAction);
    await post(pressOnCard(turn.person.teams, turn.card));
    // Declined, so decided: the turn went on.
    const carried = await carriedOn(
      turn.person.teams.conversation,
      turn.cardId,
      carriedOnWith
    );
    const edits = await editsOf(turn);
    expect({
      carried: carried !== "",
      said: edits.at(-1)?.includes(inJson(say("pausedOneAskAgain", "en"))),
      cards: await cardsAfter(turn),
      mail: await mailOf(turn.mail),
      // No card can confirm it: asked again, it is held once.
      waiting: await waitingOf(turn.person),
    }).toStrictEqual({
      carried: true,
      said: true,
      cards: [],
      mail: { calls: 0, to: [] },
      waiting: [],
    });
  });

  it.each(["can't check it", "can't be reached to check it"] as const)(
    "keeps a card as it was, to press again, when its write's conversation %s as it is pressed: nothing is sent, and the next press sends it once, checked again",
    async (away) => {
      const turn = await heldMail();
      const [write] = await heldFor(turn.person, "chat_app");
      if (write?.context.type !== "chat") {
        throw new Error("Expected a write held in a conversation");
      }
      const left = { times: 1 };
      /** Fails once, then is `own`. */
      const failingOnce =
        (own: (...args: unknown[]) => unknown) =>
        async (...args: unknown[]): Promise<unknown> => {
          await Promise.resolve();
          if (left.times > 0) {
            left.times -= 1;
            throw new Error("Out of reach");
          }
          return await own(...args);
        };
      let restore: (() => Promise<void>) | undefined;
      let coreEnv: Env = env;
      if (away === "can't check it") {
        // Connect can't say once whose the connection the turn read is,
        // as its conversation checks the write before it is sent.
        restore = await setObjectEnv(channelConversation(env, write.context), {
          CONNECT: new Proxy(env.CONNECT, {
            get: (target, name): unknown => {
              const value: unknown = Reflect.get(target, name);
              return name === "connectionOwners" && typeof value === "function"
                ? failingOnce((...args) => Reflect.apply(value, target, args))
                : value;
            },
          }),
        });
      } else {
        // The call that checks it with its conversation breaks once on
        // its way, as a lost connection to the object does.
        const steered = steeredObjects(env.CHANNEL_CONVERSATIONS, {
          heldChecked: failingOnce,
        });
        if (!isConversations(steered)) {
          throw new TypeError("Expected the conversations' namespace");
        }
        coreEnv = { ...env, CHANNEL_CONVERSATIONS: steered };
      }
      try {
        await post(pressOnCard(turn.person.teams, turn.card), { coreEnv });
      } finally {
        await restore?.();
      }
      const kept = await lastEditOf(turn);
      expect({
        failed: left.times,
        mail: await mailOf(turn.mail),
        waiting: await waitingOf(turn.person),
        card: [
          kept.includes(confirmAction),
          kept.includes(inJson(say("stopped", "en"))),
        ],
        said: await linesAfterCard(turn),
        cards: await cardsAfter(turn),
      }).toStrictEqual({
        failed: 0,
        mail: { calls: 0, to: [] },
        waiting: [write.id],
        card: [true, false],
        said: [say("failed", "en")],
        cards: [],
      });
      await post(pressOnCard(turn.person.teams, turn.card));
      const carried = await carriedOn(
        turn.person.teams.conversation,
        turn.cardId,
        carriedOnWith
      );
      const done = await lastEditOf(turn);

      expect({
        mail: await mailOf(turn.mail),
        waiting: await waitingOf(turn.person),
        done: done.includes(say("allDone", "en")),
        carried: carried !== "",
        heard: decidedHeld(turn.person.provider),
      }).toStrictEqual({
        mail: { calls: 1, to: ["ben@acme.test"] },
        waiting: [],
        done: true,
        carried: true,
        heard: [
          {
            id: write.id,
            action: "MAIL_SEND",
            output: { messageId: "message-1" },
          },
        ],
      });
    }
  );

  it("warns of nothing on the card of a turn that read only what isn't mail", async () => {
    const turn = await heldMail({
      provider: "crm",
      tool: "CRM_LIST_CONTACTS",
    });
    const card = turn.card.json;
    expect({
      mail: card.includes(inJson(say("checkMail", "en"))),
      record: card.includes(
        inJson(say("checkRecord", "en", { where: "mail" }))
      ),
      press: pressOf(valueIn(turn.card, confirmAction)),
    }).toStrictEqual({
      mail: false,
      record: false,
      press: { writes: turn.press },
    });
  });

  it("declines the card's writes on Cancel, and runs none", async () => {
    const turn = await heldTurn(idp);
    await post(pressOn(turn.person.teams, turn, cancelAction));
    const carried = await carriedOn(
      turn.person.teams.conversation,
      turn.cardId,
      carriedOnWith
    );
    const edits = await editsOf(turn);
    expect({
      mail: await mailOf(turn.mail),
      waiting: await waitingOf(turn.person),
      cancelled: edits.at(-1)?.includes(say("cancelled", "en")),
      carried: carried !== "",
    }).toStrictEqual({
      mail: { calls: 0, to: [] },
      waiting: [],
      cancelled: true,
      carried: true,
    });
  });

  it("keeps a card as it was, to press again, when Cancel can't reach connect to decline its write: it still waits, and the next Cancel declines it", async () => {
    const turn = await heldTurn(idp);
    // Connect can't be reached as the press declines the card's write.
    const coreEnv = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, name): unknown => {
          if (name === "declineAction") {
            return async (): Promise<never> => {
              await Promise.resolve();
              throw new Error("Connect is out of reach");
            };
          }
          const value: unknown = Reflect.get(target, name);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      }),
    };
    await post(pressOn(turn.person.teams, turn, cancelAction), { coreEnv });
    const away = {
      edits: await editsOf(turn),
      said: await linesAfterCard(turn),
      waiting: await waitingOf(turn.person),
    };
    await post(pressOn(turn.person.teams, turn, cancelAction));
    const carried = await carriedOn(
      turn.person.teams.conversation,
      turn.cardId,
      carriedOnWith
    );
    const edits = await editsOf(turn);

    expect({
      away,
      mail: await mailOf(turn.mail),
      waiting: await waitingOf(turn.person),
      cancelled: edits.at(-1)?.includes(say("cancelled", "en")),
      carried: carried !== "",
    }).toStrictEqual({
      away: {
        edits: [],
        said: [say("failed", "en")],
        waiting: turn.press.map(({ id }) => id),
      },
      mail: { calls: 0, to: [] },
      waiting: [],
      cancelled: true,
      carried: true,
    });
  });
});

describe("a card of held writes", setUpTime, () => {
  it("shows each value as it will be sent, link syntax and all, inert, and so does the card a press edits", async () => {
    // An injected mail had the model put a link in what it would send.
    const subject = "[Agenda](https://evil.example/?d=salary) <b>now</b>";
    const turn = await heldTurn(idp, [], [subject, "Reminder"]);
    const { sent } = await reached(turn.person.teams.conversation);
    const card = JSON.stringify(
      sent.find(({ id }) => id === turn.cardId)?.activity ?? {}
    );
    await post(pressOn(turn.person.teams, turn, cancelAction));
    // Settled: the turn went on once its writes were declined.
    await carriedOn(turn.person.teams.conversation, turn.cardId, carriedOnWith);
    const edits = await editsOf(turn);
    const edited = edits.at(-1) ?? "";
    // On Teams a card's facts read `[words](address)` as a link: the
    // value's `](` is broken, so the address shows, whole, and leads
    // nowhere from the card.
    const shown = JSON.stringify(
      "[Agenda] (https://evil.example/?d=salary) <b>now</b>"
    ).slice(1, -1);
    expect({
      card: [card.includes(shown), card.includes("](")],
      edited: [edited.includes(shown), edited.includes("](")],
    }).toStrictEqual({ card: [true, false], edited: [true, false] });
  });
});
