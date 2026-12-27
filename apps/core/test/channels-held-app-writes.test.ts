import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { callAppFunction } from "../src/apps/functions/functions.ts";
import type { Release } from "../src/apps/versions/releases.ts";
import { cancelAction, confirmAction } from "../src/channels/cards.tsx";
import { inTeams } from "../src/channels/inert-text.ts";
import { say } from "../src/channels/words.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { piTablePrefix } from "../src/chat/entries.ts";
import { heldOutcomes } from "../src/chat/held/calls.ts";
import { heldStartMs } from "../src/chat/held/starts.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import {
  askIn,
  codeStep,
  conversationIn,
  model,
  refusingCallsOf,
  says,
  setObjectEnv,
  steeredObjects,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { heldCallsOf } from "./chat-follow.ts";
import { chatIn } from "./contexts.ts";
import { heldFor } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import type { ToolServer } from "./mail-server.ts";
import { fakeProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import {
  callOf,
  hiddenTitle,
  hiddenTitleShown,
  liveNotes,
  noteTitles,
  ownSource,
  supplierMemory,
  word,
  writesNote,
} from "./notes-app.ts";
import { withRecallClock } from "./recall-clock.ts";
import { signedInApi, unique } from "./sign-in.ts";
import {
  failsOnce,
  handOver,
  holdsBack,
  member,
  messageFrom,
  post,
  reached,
  retriedUntil,
  teamsConversationOf,
  teamsPerson,
  watched,
} from "./teams-webhook.ts";

// A write to an App held in a Teams direct message (GRA-1929): once the
// chat recalled something only its person may read, its write to an App
// waits for them, on the turn's card of held writes there (channels/
// held.ts, cards.tsx), and a press decides it through the same path
// Grasp's own chat does (chat/held/app-calls.ts). Through the real door, as
// Teams posts a message and a press, with the real Workspace, Brain, App
// and connect behind it; the model provider is the fake. The ways it can
// fail come first, from the threat model on the issue: someone else's
// press, a second press or a resent one, a lapsed hold, a request too long
// for the card, and a hostile request.

const idp = mockIdp();

watched();

/** Signing people in, an App, a turn and a press take a while on CI. */
const slow = { timeout: 120_000 };

/** A binding name no other test in the file grants. */
const bindingOf = (name: string): string =>
  `${name}${unique().toUpperCase().replaceAll("-", "_")}`;

const submitSchema = z.object({ actionId: z.string(), value: z.string() });
const factSchema = z.object({ title: z.string(), value: z.string() });

/** What a card shows and asks for, read off the Adaptive Card Teams was sent. */
const cardOf = (activity: unknown) => {
  const presses: z.infer<typeof submitSchema>[] = [];
  const facts: z.infer<typeof factSchema>[] = [];
  const texts: string[] = [];
  JSON.stringify(activity, (key, value: unknown) => {
    if (key === "data") {
      const press = submitSchema.safeParse(value);
      if (press.success) {
        presses.push(press.data);
      }
    }
    if (key === "facts") {
      facts.push(...z.array(factSchema).parse(value));
    }
    if (key === "text" && typeof value === "string") {
      texts.push(value);
    }
    return value;
  });
  return { presses, facts, texts };
};

/** The words a card of held writes opens with, for one write or several. */
const [manyBefore = "", manyAfter = ""] = say("heldMany", "en", {
  count: "COUNT",
}).split("COUNT");
const opensHeldCard = (text: string): boolean =>
  text === say("heldOne", "en") ||
  (text.startsWith(manyBefore) && text.endsWith(manyAfter));

/** A card of held writes as posted, what it shows, and what its buttons carry. */
interface PostedCard {
  cardId: string;
  shown: ReturnType<typeof cardOf>;
  /** What Confirm carries: none where the card has no Confirm. */
  value: string | undefined;
  /** What Cancel carries: none where the card has no Cancel. */
  cancel: string | undefined;
}

/** The cards of held writes posted in Teams' `conversation` after its first `from` posts, in order. */
const cardsIn = async (
  conversation: string,
  from = 0
): Promise<PostedCard[]> => {
  const { sent } = await reached(conversation);
  return sent.slice(from).flatMap(({ id, activity, editOf }) => {
    const shown = cardOf(activity);
    if (
      id === undefined ||
      editOf !== undefined ||
      !shown.texts.some(opensHeldCard)
    ) {
      return [];
    }
    const carried = (action: string) =>
      shown.presses.find(({ actionId }) => actionId === action)?.value;
    return [
      {
        cardId: id,
        shown,
        value: carried(confirmAction),
        cancel: carried(cancelAction),
      },
    ];
  });
};

/** What a turn's code step does with the App, given it and its release. */
type Step = (app: string, release: Release) => ProviderReply;

/** A code step making each of `calls` to the App, in order, in one run. */
const holdsCalls =
  (calls: readonly { path: string; args: unknown }[]): Step =>
  (app, release) =>
    codeStep(
      `const answered = [];
        for (const call of ${JSON.stringify(
          calls.map(({ path, args }) => callOf(release, path, args))
        )}) {
          answered.push(await tools.appsCall({ app: ${JSON.stringify(app)}, request: JSON.parse(call) }));
        }
        return answered;`
    );

/** A code step holding a note for each of `titles`, in order, in one run. */
const writesNotes = (titles: readonly string[]): Step =>
  holdsCalls(
    titles.map((title) => ({ path: "notes.create", args: { title } }))
  );

/** A code step that asks nothing of the App. */
const holdsNothing: Step = () => codeStep("return null;");

/** What a card of held writes says it is, of the lines that tell them apart. */
const kindOf = ({ shown }: PostedCard) => ({
  later: shown.texts.includes(say("heldLater", "en")),
  tooLong: shown.texts.includes(say("cardTooLong", "en")),
});

/**
 * A builder on Teams with a live Notes App the Teams agent may write to,
 * each of whose turns does what `steps` says in turn, then says `said`.
 */
const notesInTeams = async (steps: readonly Step[], said: string) => {
  const builder = await signedInApi(idp, "builder");
  const { app, release } = await liveNotes(builder);
  await requestGranted(idp, builder, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "app", appId: app },
    actions: ["read", "write"],
    binding: bindingOf("NOTES"),
  });
  await fakeProvider(
    ...steps.flatMap((step) => [step(app, release), says(said)])
  );
  const { oid } = builder.person;
  if (typeof oid !== "string") {
    throw new TypeError("Expected an Entra object id");
  }
  return { person: { ...builder, teams: teamsPerson(oid) }, app, release };
};

/**
 * A builder on Teams with a live Notes App the Teams agent may write to,
 * whose direct message, asked about a depot only their own store knows,
 * writes a note titled `title` (or does `first`), and on each later
 * question what `later` says in turn: the cards the first turn sent, the
 * first of them as `cardId`, and what to read of what followed.
 */
const heldInTeams = async (
  title = `teams-${unique()}`,
  {
    first = (app, release) => writesNote(app, release, title),
    later = [],
    refused,
  }: {
    first?: Step;
    later?: readonly Step[];
    /** What the first post holding it, refused once as Teams throttles, holds. */
    refused?: string;
  } = {}
) => {
  const { person, app, release } = await notesInTeams(
    [first, ...later],
    "It waits for you to confirm it."
  );
  const depot = word();
  await ownSource(person.userId, `Depot ${depot} opens at seven.`);
  const question = `When does depot ${depot} open? Note it.`;
  if (refused !== undefined) {
    await failsOnce(person.teams.conversation, refused, 429);
  }
  /** Asks in the direct message: the cards of held writes that turn sent. */
  const ask = async (): Promise<PostedCard[]> => {
    const { sent } = await reached(person.teams.conversation);
    await withRecallClock(async () => {
      await post(messageFrom(person.teams, { text: question }));
    });
    return await cardsIn(person.teams.conversation, sent.length);
  };
  const cards = await ask();
  const [card] = cards;
  if (card === undefined) {
    throw new Error("Expected a card of held writes");
  }
  const ownWorkspace = workspace(env, personalWorkspaceId(person.userId));
  // Their direct message's own object, which keeps the hold.
  const { object: ownChat } = await teamsConversationOf(
    person.userId,
    { kind: "direct" },
    person.teams.conversation
  );
  return {
    person,
    app,
    release,
    title,
    request: callOf(release, "notes.create", { title }),
    cards,
    ...card,
    /** Asks the same again in the same direct message: the cards that turn sent. */
    askAgain: ask,
    /** The App's notes, as its builder reads them. */
    titles: async () => await noteTitles(person.userId, app, release),
    /** The person's own Workspace, which keeps their chats. */
    ownWorkspace,
    /** The direct message's own object, which keeps the hold. */
    ownChat,
    /** The holds still waiting in the direct message, by id. */
    waiting: async () =>
      await runInDurableObject(ownChat, (_instance, state) =>
        state.storage.sql
          .exec<{
            id: string;
          }>("SELECT id FROM held_app_calls WHERE status = 'waiting'")
          .toArray()
          .map(({ id }) => id)
      ),
  };
};

type Held = Awaited<ReturnType<typeof heldInTeams>>;

/** A press on `held`'s card by `from`, in their own direct message, as Teams sends it. */
const pressOn = (
  held: Held,
  {
    from = held.person.teams,
    actionId = confirmAction,
  }: { from?: Held["person"]["teams"]; actionId?: string } = {}
) => ({
  ...messageFrom(from, { text: undefined }),
  replyToId: held.cardId,
  value: { actionId, value: held.value },
});

/** The card's edits after a press, each as JSON, in order. */
const editsOf = async (held: Held): Promise<string[]> => {
  const { sent } = await reached(held.person.teams.conversation);
  return sent
    .filter(({ editOf }) => editOf === held.cardId)
    .map(({ activity }) => JSON.stringify(activity));
};

/** The lines said in the person's chat after the card, as text. */
const linesAfterCard = async (held: Held): Promise<string[]> => {
  const { sent } = await reached(held.person.teams.conversation);
  const at = sent.findIndex(({ id }) => id === held.cardId);
  return sent
    .slice(at + 1)
    .filter(({ editOf }) => editOf === undefined)
    .filter(
      ({ activity }) => !JSON.stringify(activity).includes("/connect-microsoft")
    )
    .flatMap(({ activity }) =>
      activity.text === undefined ? [] : [activity.text]
    );
};

/** The last line said in the person's chat after the card, as text. */
const lastLineAfterCard = async (held: Held): Promise<string | undefined> => {
  const lines = await linesAfterCard(held);
  return lines.at(-1);
};

/** The actions of the held-App-call events recorded for `app`, once delivered. */
const decisionsOn = async (app: string, count: number): Promise<string[]> =>
  await vi.waitFor(
    async () => {
      const logged = await allEvents();
      const events = logged.filter(
        ({ action, target }) =>
          action.startsWith("chat.app_call.") && target?.id === app
      );
      expect(events).toHaveLength(count);
      return events.map(({ action }) => action).toSorted();
    },
    { timeout: 10_000, interval: 100 }
  );

const answersOnly = say("answersOnly", "en");

/** Stephen only answers in Teams, as an admin sets it, until the test ends. */
const answersOnlyInTeams = async (): Promise<void> => {
  onTestFinished(async () => {
    await env.DB.prepare("DELETE FROM stephen_places").run();
  });
  const admin = await signedInApi(idp, "admin");
  await admin.api.connections.setStephenPlace(
    "teams",
    { who: "asStephen" },
    false
  );
};

/** Until Teams holds back what holds `holding` in `conversation` (`holdsBack`). */
const heldBackIn = async (
  conversation: string,
  holding: string
): Promise<void> => {
  await vi.waitFor(
    async () => {
      const { held } = await reached(conversation);
      expect(held).toStrictEqual([holding]);
    },
    { timeout: 30_000, interval: 50 }
  );
};

/** Who declined each write to `app`, why and where, as recorded. */
const declinedOn = async (app: string) => {
  const logged = await allEvents();
  return logged.flatMap(({ action, actor, detail, target }) =>
    action === "chat.app_call.declined" && target?.id === app
      ? [{ by: actor.type, why: detail.reason, where: detail.via }]
      : []
  );
};

describe("a press on a held write to an App in Teams that mustn't run anything", () => {
  it(
    "runs nothing for someone else's press with the card's own value, and the person's own press still runs it once",
    slow,
    async () => {
      const held = await heldInTeams();
      const [waiting] = await held.waiting();
      const other = await member(idp);
      await post(pressOn(held, { from: other.teams }));
      const afterOther = {
        titles: await held.titles(),
        waiting: await held.waiting(),
      };
      await post(pressOn(held));

      expect({
        afterOther,
        titles: await held.titles(),
        waiting: await held.waiting(),
      }).toStrictEqual({
        afterOther: { titles: [], waiting: [waiting] },
        titles: [held.title],
        waiting: [],
      });
    }
  );

  it(
    "runs it once however often it is pressed, or Teams sends the press again, and says the card was answered",
    slow,
    async () => {
      const held = await heldInTeams();
      const press = pressOn(held);
      await post(press);
      await post(press);
      await post(pressOn(held));

      expect({
        titles: await held.titles(),
        lines: await linesAfterCard(held),
        decisions: await decisionsOn(held.app, 2),
      }).toStrictEqual({
        titles: [held.title],
        lines: [say("alreadyAnswered", "en")],
        decisions: ["chat.app_call.confirmed", "chat.app_call.ended"],
      });
    }
  );

  it(
    "runs nothing once it waited past its day: it lapses, as in Grasp, and the card ends as expired",
    slow,
    async () => {
      const held = await heldInTeams();
      // A day and a moment ago.
      await runInDurableObject(held.ownChat, (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE held_app_calls SET held_at = held_at - ?",
          heldStartMs + 1
        );
      });
      await post(pressOn(held));
      const edits = await editsOf(held);

      expect({
        titles: await held.titles(),
        waiting: await held.waiting(),
        lines: await linesAfterCard(held),
        decisions: await decisionsOn(held.app, 1),
        edits: edits.length,
        card: [
          edits.at(-1)?.includes(say("expired", "en")),
          edits.at(-1)?.includes(say("heldAfterRead", "en")),
          edits.at(-1)?.includes(confirmAction),
        ],
      }).toStrictEqual({
        titles: [],
        waiting: [],
        lines: [say("expired", "en")],
        decisions: ["chat.app_call.lapsed"],
        edits: 1,
        card: [true, false, false],
      });
    }
  );

  it(
    "is on a card of its own with only Cancel when too long to show whole, and never takes Confirm from a later write: each is decided once, and once cancelled it frees the cards after",
    slow,
    async () => {
      const short = `short-${unique()}`;
      const after = `after-${unique()}`;
      const held = await heldInTeams("x".repeat(20_000), {
        later: [
          (app, release) => writesNote(app, release, short),
          (app, release) => writesNote(app, release, after),
        ],
      });
      const first = held.cards.map(({ value, cancel, shown }) => ({
        confirm: value !== undefined,
        cancel: cancel !== undefined,
        tooLong: shown.texts.includes(say("cardTooLong", "en")),
      }));
      const [confirmable, cancelOnly] = await held.askAgain();
      const second = [confirmable, cancelOnly].map((card) => ({
        confirm: card?.value !== undefined,
        cancel: card?.cancel !== undefined,
      }));
      /** A press on `card`'s `action`, carrying what its button does, sent twice. */
      const pressTwice = async (
        card: PostedCard | undefined,
        action: string
      ) => {
        const press = {
          ...messageFrom(held.person.teams, { text: undefined }),
          replyToId: card?.cardId,
          value: {
            actionId: action,
            value: action === confirmAction ? card?.value : card?.cancel,
          },
        };
        await post(press);
        await post({ ...press, id: `1729${unique()}` });
      };
      await pressTwice(confirmable, confirmAction);
      await pressTwice(cancelOnly, cancelAction);
      const decided = {
        titles: await held.titles(),
        waiting: await held.waiting(),
        decisions: await decisionsOn(held.app, 3),
      };
      const third = await held.askAgain();

      expect({
        first,
        second,
        decided,
        third: third.map(({ value, cancel, shown }) => ({
          confirm: value !== undefined,
          cancel: cancel !== undefined,
          writes: shown.facts.length,
        })),
      }).toStrictEqual({
        first: [{ confirm: false, cancel: true, tooLong: true }],
        second: [
          { confirm: true, cancel: true },
          { confirm: false, cancel: true },
        ],
        decided: {
          titles: [short],
          waiting: [],
          decisions: [
            "chat.app_call.confirmed",
            "chat.app_call.declined",
            "chat.app_call.ended",
          ],
        },
        third: [{ confirm: true, cancel: true, writes: 1 }],
      });
    }
  );

  it(
    "puts ten waiting writes on the card to confirm and the eleventh on a card to cancel, so every one can be decided",
    slow,
    async () => {
      const titles = Array.from(
        { length: 11 },
        (_, at) => `n${at}-${unique()}`
      );
      const held = await heldInTeams(undefined, { first: writesNotes(titles) });
      const [confirmable, rest] = held.cards;
      const shown = held.cards.map((card) => ({
        confirm: card.value !== undefined,
        cancel: card.cancel !== undefined,
        writes: card.shown.facts.length,
        ...kindOf(card),
      }));
      await post({
        ...messageFrom(held.person.teams, { text: undefined }),
        replyToId: rest?.cardId,
        value: { actionId: cancelAction, value: rest?.cancel },
      });
      await post({
        ...messageFrom(held.person.teams, { text: undefined }),
        replyToId: confirmable?.cardId,
        value: { actionId: confirmAction, value: confirmable?.value },
      });
      const written = await held.titles();

      expect({
        shown,
        written,
        waiting: await held.waiting(),
      }).toStrictEqual({
        shown: [
          {
            confirm: true,
            cancel: true,
            writes: 10,
            later: false,
            tooLong: false,
          },
          // Shown whole: it can only be cancelled here, and says so.
          {
            confirm: false,
            cancel: true,
            writes: 1,
            later: true,
            tooLong: false,
          },
        ],
        // In the order they were asked for.
        written: titles.slice(0, 10),
        waiting: [],
      });
    }
  );

  it(
    "posts each card of an ended turn's writes once when Teams throttles the second, at the alarm's next try",
    slow,
    async () => {
      const titles = Array.from(
        { length: 11 },
        (_, at) => `n${at}-${unique()}`
      );
      const held = await heldInTeams(undefined, {
        first: writesNotes(titles),
        refused: titles.at(-1),
      });
      let cards: Awaited<ReturnType<typeof cardsIn>> = [];
      await retriedUntil(held.ownChat, async () => {
        cards = await cardsIn(held.person.teams.conversation);
        expect(cards).toHaveLength(2);
      });
      // Settled: Cancel on each card decides what it shows.
      for (const card of cards) {
        // oxlint-disable-next-line no-await-in-loop -- one after another
        await post({
          ...messageFrom(held.person.teams, { text: undefined }),
          replyToId: card.cardId,
          value: { actionId: cancelAction, value: card.cancel },
        });
      }

      expect({
        writes: cards.map(({ shown }) => shown.facts.length),
        waiting: await held.waiting(),
      }).toStrictEqual({ writes: [10, 1], waiting: [] });
    }
  );

  it(
    "runs a confirmed card's writes in the order asked, whatever order the press lists them in",
    slow,
    async () => {
      const a = `a-${unique()}`;
      const b = `b-${unique()}`;
      const held = await heldInTeams(undefined, { first: writesNotes([a, b]) });
      // The card's own writes, listed the other way round.
      const { writes } = z
        .object({ writes: z.array(z.unknown()) })
        .parse(JSON.parse(held.value ?? "{}"));
      const reversed = JSON.stringify({ writes: writes.toReversed() });
      await post({
        ...messageFrom(held.person.teams, { text: undefined }),
        replyToId: held.cardId,
        value: { actionId: confirmAction, value: reversed },
      });

      await expect(held.titles()).resolves.toStrictEqual([a, b]);
    }
  );

  it(
    "keeps the order asked: once a write can't join the card to confirm, every later one waits too, on a card to cancel that says so, and a Confirm sent with that card's writes runs nothing",
    slow,
    async () => {
      const [x, a, b] = ["x", "a", "b"].map((name) => `${name}-${unique()}`);
      const held = await heldInTeams(undefined, {
        first: holdsCalls(
          (
            [
              [x, 9000],
              [a, 8000],
              [b, 100],
            ] as const
          ).map(([title, chars]) => ({
            path: "notes.createWith",
            args: { title, body: "w".repeat(chars) },
          }))
        ),
        later: [holdsNothing],
      });
      const [first, rest] = held.cards;
      const turnOne = held.cards.map((card) => ({
        confirm: card.value !== undefined,
        cancel: card.cancel !== undefined,
        writes: card.shown.facts.length,
        ...kindOf(card),
      }));
      // Confirm sent with the second card's writes, A and B: they can't run
      // ahead of X, which still waits.
      const linesBefore = await linesAfterCard(held);
      await post({
        ...messageFrom(held.person.teams, { text: undefined }),
        replyToId: rest?.cardId,
        value: { actionId: confirmAction, value: rest?.cancel },
      });
      const linesAfter = await linesAfterCard(held);
      const forged = {
        titles: await held.titles(),
        said: linesAfter.slice(linesBefore.length),
      };
      await post({
        ...messageFrom(held.person.teams, { text: undefined }),
        replyToId: first?.cardId,
        value: { actionId: confirmAction, value: first?.value },
      });
      // Next turn: A and B, in order, on the card to confirm.
      const [next] = await held.askAgain();
      await post({
        ...messageFrom(held.person.teams, { text: undefined }),
        replyToId: next?.cardId,
        value: { actionId: confirmAction, value: next?.value },
      });

      expect({
        turnOne,
        forged,
        next: next?.shown.facts.length,
        written: await held.titles(),
      }).toStrictEqual({
        turnOne: [
          {
            confirm: true,
            cancel: true,
            writes: 1,
            later: false,
            tooLong: false,
          },
          {
            confirm: false,
            cancel: true,
            writes: 2,
            later: true,
            tooLong: false,
          },
        ],
        forged: { titles: [], said: [say("heldLater", "en")] },
        next: 2,
        written: [x, a, b],
      });
    }
  );

  it(
    "runs nothing for a press that names one of the person's own holds in Grasp's chat, and answers as for a hold nobody has",
    slow,
    async () => {
      const held = await heldInTeams();
      // A hold of the same person's, in a chat of theirs in Grasp.
      const webTitle = `web-${unique()}`;
      await fakeProvider(
        writesNote(held.app, held.release, webTitle),
        says("It waits for you.")
      );
      const depot = word();
      await ownSource(held.person.userId, `Depot ${depot} opens at nine.`);
      const web = await chatIn(
        held.ownWorkspace,
        "Questions",
        held.person.userId
      );
      await withRecallClock(async () => {
        await askIn(held.ownWorkspace, web.id, {
          text: `When does depot ${depot} open? Note it.`,
          model,
        });
      });
      const [inGrasp] = await heldCallsOf(held.person.api.chats, web.id);
      /** The lines said in their direct message after a press carrying `press`. */
      const saidAfter = async (press: unknown[]) => {
        const before = await linesAfterCard(held);
        await post({
          ...messageFrom(held.person.teams, { text: undefined }),
          replyToId: `1729${unique()}`,
          value: {
            actionId: confirmAction,
            value: JSON.stringify({ writes: press }),
          },
        });
        const after = await linesAfterCard(held);
        return after.slice(before.length);
      };
      const forged = await saidAfter([
        {
          id: inGrasp?.id,
          inputHash: inGrasp?.requestHash,
          chatId: web.id,
        },
      ]);
      const nobodys = await saidAfter([
        {
          id: crypto.randomUUID(),
          inputHash: "0".repeat(64),
          chatId: web.id,
        },
      ]);
      const stillInGrasp = await heldCallsOf(held.person.api.chats, web.id);

      expect({
        forged,
        nobodys,
        titles: await held.titles(),
        stillInGrasp: stillInGrasp.map(({ id }) => id),
      }).toStrictEqual({
        forged: [say("changedSince", "en")],
        nobodys: [say("changedSince", "en")],
        titles: [],
        stillInGrasp: [inGrasp?.id],
      });
    }
  );

  it(
    "lapses once its day is over though nobody reads it again: its request is emptied and its end recorded",
    slow,
    async () => {
      const held = await heldInTeams();
      await runInDurableObject(held.ownChat, (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE held_app_calls SET held_at = held_at - ?",
          heldStartMs + 1
        );
      });
      // No press and no page: only the chat's own alarm.
      await runDurableObjectAlarm(held.ownChat);
      const kept = await runInDurableObject(held.ownChat, (_instance, state) =>
        state.storage.sql
          .exec<{
            status: string;
            request: string | null;
          }>("SELECT status, request FROM held_app_calls")
          .toArray()
      );

      expect({
        kept,
        decisions: await decisionsOn(held.app, 1),
      }).toStrictEqual({
        kept: [{ status: "lapsed", request: null }],
        decisions: ["chat.app_call.lapsed"],
      });
    }
  );

  it(
    "after a lapse, sets the alarm for the next hold's end, and that hold lapses at its own time",
    slow,
    async () => {
      const later = `later-${unique()}`;
      const held = await heldInTeams(undefined, {
        later: [(app, release) => writesNote(app, release, later)],
      });
      await held.askAgain();
      const [first, second] = await held.waiting();
      const now = Date.now();
      const hourMs = 60 * 60 * 1000;
      /** Sets when hold `id` was held, in the direct message's object. */
      const heldAt = async (id: string | undefined, at: number) => {
        await runInDurableObject(held.ownChat, (_instance, state) => {
          state.storage.sql.exec(
            "UPDATE held_app_calls SET held_at = ? WHERE id = ?",
            at,
            id
          );
        });
      };
      // The first's day is over; the second's ends in three hours.
      const secondAt = now - heldStartMs + 3 * hourMs;
      await heldAt(first, now - heldStartMs - 1);
      await heldAt(second, secondAt);
      await runDurableObjectAlarm(held.ownChat);
      // The lapse's own audit event is due sooner, until it is delivered.
      await vi.waitFor(async () => {
        await runDurableObjectAlarm(held.ownChat);
        const alarm = await runInDurableObject(
          held.ownChat,
          async (_instance, state) => await state.storage.getAlarm()
        );
        expect(alarm).toBeGreaterThan(now + hourMs);
      });
      const afterFirst = await runInDurableObject(
        held.ownChat,
        async (_instance, state) => ({
          waiting: state.storage.sql
            .exec<{
              id: string;
            }>("SELECT id FROM held_app_calls WHERE status = 'waiting'")
            .toArray()
            .map(({ id }) => id),
          // Set again inside the alarm, for the second hold's end.
          alarm: await state.storage.getAlarm(),
        })
      );
      // Its three hours later.
      await heldAt(second, now - heldStartMs - 1);
      await runDurableObjectAlarm(held.ownChat);

      expect({
        afterFirst,
        waiting: await held.waiting(),
        decisions: await decisionsOn(held.app, 2),
      }).toStrictEqual({
        afterFirst: { waiting: [second], alarm: secondAt + heldStartMs },
        waiting: [],
        decisions: ["chat.app_call.lapsed", "chat.app_call.lapsed"],
      });
    }
  );
});

describe("a write to an App in a new Teams direct message", () => {
  it(
    "runs at once while the turn handed over nothing only its person may read, and the conversation isn't marked as having done so",
    slow,
    async () => {
      const title = `unheld-${unique()}`;
      const { person, app, release } = await notesInTeams(
        [(notes, live) => writesNote(notes, live, title)],
        "Noted."
      );
      const { conversation } = person.teams;
      await post(messageFrom(person.teams, { text: `Note "${title}".` }));
      // Its own object, which keeps what the conversation is (its facts)
      // and whether it read something only its person may.
      const { object } = await teamsConversationOf(
        person.userId,
        { kind: "direct" },
        conversation
      );

      expect({
        privateRead: await object.isPrivateRead(),
        cards: await cardsIn(conversation),
        titles: await noteTitles(person.userId, app, release),
      }).toStrictEqual({
        privateRead: false,
        cards: [],
        titles: [title],
      });
    }
  );

  it(
    "is held on the card, saying why, once the recall before the question handed over what the Brain kept of a connection, and the conversation isn't marked private",
    slow,
    async () => {
      const title = `outside-${unique()}`;
      const { person, app, release } = await notesInTeams(
        [(notes, live) => writesNote(notes, live, title)],
        "It waits for you to confirm it."
      );
      const company = await appConnection([], undefined, {
        audience: "everyone",
      });
      const { supplier } = await supplierMemory(
        { producer: "connected", id: `${company.id}/0/${"0".repeat(64)}` },
        { kind: "connection", connectionId: company.id }
      );
      const { conversation } = person.teams;
      await withRecallClock(async () => {
        await post(
          messageFrom(person.teams, {
            text: `What does ${supplier} want? Note it.`,
          })
        );
      });
      const { object } = await teamsConversationOf(
        person.userId,
        { kind: "direct" },
        conversation
      );
      const [card] = await cardsIn(conversation);

      expect({
        privateRead: await object.isPrivateRead(),
        why: card?.shown.texts.includes(say("heldAfterRead", "en")),
        confirmable: card?.value !== undefined,
        titles: await noteTitles(person.userId, app, release),
      }).toStrictEqual({
        privateRead: false,
        why: true,
        confirmable: true,
        titles: [],
      });
    }
  );
});

describe("a held write to an App in Teams", () => {
  it(
    "ends a card of two writes, one confirmed on a later card and one that waited past its day, once pressed: the foot says where to check the one, the other says it wasn't done, and the answer says it changed",
    slow,
    async () => {
      const [a, b] = [`a-${unique()}`, `b-${unique()}`];
      const held = await heldInTeams(undefined, {
        first: writesNotes([a, b]),
        later: [holdsNothing],
      });
      const [, second] = await held.waiting();
      await runInDurableObject(held.ownChat, (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE held_app_calls SET held_at = held_at - ? WHERE id = ?",
          heldStartMs + 1,
          second ?? ""
        );
      });
      // The first alone on a later turn's card, confirmed there.
      const [again] = await held.askAgain();
      if (again === undefined) {
        throw new Error("Expected the first write on a later card");
      }
      await post(pressOn({ ...held, ...again }));
      await post(pressOn(held));
      const edits = await editsOf(held);
      const card = edits.at(-1) ?? "";
      const times = (line: string) =>
        card.split(JSON.stringify(line)).length - 1;

      expect({
        titles: await held.titles(),
        said: await lastLineAfterCard(held),
        edits: edits.length,
        foot: [
          card.includes(say("unknownOutcomeIn", "en", { where: "Notes" })),
          card.includes(say("expired", "en")),
        ],
        steps: [
          times(say("stepUnknown", "en")),
          times(say("stepNotRun", "en")),
        ],
        live: card.includes(confirmAction),
      }).toStrictEqual({
        titles: [a],
        said: say("changedSince", "en"),
        edits: 1,
        foot: [true, false],
        steps: [1, 1],
        live: false,
      });
    }
  );

  it(
    "ends a card of two writes both confirmed on a later card once pressed: each says it can't be told whether it went through, and no foot says it again",
    slow,
    async () => {
      const [a, b] = [`a-${unique()}`, `b-${unique()}`];
      const held = await heldInTeams(undefined, {
        first: writesNotes([a, b]),
        later: [holdsNothing],
      });
      const [again] = await held.askAgain();
      if (again === undefined) {
        throw new Error("Expected the writes on a later card");
      }
      await post(pressOn({ ...held, ...again }));
      await post(pressOn(held));
      const edits = await editsOf(held);
      const card = edits.at(-1) ?? "";

      expect({
        titles: await held.titles(),
        edits: edits.length,
        steps: card.split(JSON.stringify(say("stepUnknown", "en"))).length - 1,
        foot: [
          card.includes(say("unknownOutcome", "en")),
          card.includes(say("unknownOutcomeIn", "en", { where: "Notes" })),
        ],
        live: card.includes(confirmAction),
      }).toStrictEqual({
        titles: [a, b],
        edits: 1,
        steps: 2,
        foot: [false, false],
        live: false,
      });
    }
  );

  it(
    "ends a card of two writes that ended two ways once pressed: each says it wasn't done, and its foot says neither expired nor cancelled",
    slow,
    async () => {
      const [a, b] = [`a-${unique()}`, `b-${unique()}`];
      const held = await heldInTeams(undefined, {
        first: writesNotes([a, b]),
        later: [holdsNothing],
      });
      const [first] = await held.waiting();
      // The first waited past its day; the second is cancelled on the card
      // of a later turn, which shows it alone.
      await runInDurableObject(held.ownChat, (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE held_app_calls SET held_at = held_at - ? WHERE id = ?",
          heldStartMs + 1,
          first ?? ""
        );
      });
      const [again] = await held.askAgain();
      if (again === undefined) {
        throw new Error("Expected the second write on a later card");
      }
      await post(pressOn({ ...held, ...again }, { actionId: cancelAction }));
      await post(pressOn(held));
      const edits = await editsOf(held);
      const card = edits.at(-1) ?? "";
      const notDone = JSON.stringify(say("stepNotRun", "en"));

      expect({
        titles: await held.titles(),
        waiting: await held.waiting(),
        said: await lastLineAfterCard(held),
        edits: edits.length,
        notDone: card.split(notDone).length - 1,
        foot: [
          card.includes(say("expired", "en")),
          card.includes(say("cancelled", "en")),
        ],
        live: card.includes(confirmAction),
      }).toStrictEqual({
        titles: [],
        waiting: [],
        // One expired, the other was cancelled: not every one expired.
        said: say("changedSince", "en"),
        edits: 1,
        notDone: 2,
        foot: [false, false],
        live: false,
      });
    }
  );

  it(
    "ends the card a later turn showed it on once it is confirmed on another: a press there runs nothing, and the card says where to check it",
    slow,
    async () => {
      const held = await heldInTeams(undefined, {
        later: [() => says("Nothing new to note.")],
      });
      const [again] = await held.askAgain();
      if (again === undefined) {
        throw new Error("Expected the write on a later card");
      }
      await post(pressOn({ ...held, ...again }));
      await post(pressOn(held));
      const edits = await editsOf(held);

      expect({
        titles: await held.titles(),
        said: await lastLineAfterCard(held),
        edits: edits.length,
        card: [
          edits
            .at(-1)
            ?.includes(say("unknownOutcomeIn", "en", { where: "Notes" })),
          edits.at(-1)?.includes(confirmAction),
        ],
      }).toStrictEqual({
        titles: [held.title],
        said: say("changedSince", "en"),
        edits: 1,
        card: [true, false],
      });
    }
  );

  it(
    "is on the card of a later turn whose model writes no code, as it still waits",
    slow,
    async () => {
      const held = await heldInTeams(undefined, {
        later: [() => says("Nothing new to note.")],
      });
      const [again] = await held.askAgain();

      expect({
        again: again !== undefined,
        sameHold: again?.value,
      }).toStrictEqual({
        again: true,
        sameHold: held.value,
      });
    }
  );

  it(
    "shows on the card the App, the function, why it waits and the exact request, and Confirm runs exactly that, once, recorded as in Grasp",
    slow,
    async () => {
      const held = await heldInTeams();
      const shownBefore = {
        title: held.shown.texts.some((text) =>
          text.includes(
            say("heldAppWrite", "en", {
              function: "notes.create",
              app: "Notes",
            })
          )
        ),
        why: held.shown.texts.includes(say("heldAfterRead", "en")),
        facts: held.shown.facts,
        presses: held.shown.presses.map(({ actionId }) => actionId),
      };
      await post(pressOn(held));
      const edits = await editsOf(held);

      expect({
        shownBefore,
        titles: await held.titles(),
        waiting: await held.waiting(),
        ended: edits.at(-1)?.includes(say("allDone", "en")),
        // Nothing to check once it ran.
        whyAfter: edits.at(-1)?.includes(say("heldAfterRead", "en")),
        decisions: await decisionsOn(held.app, 2),
      }).toStrictEqual({
        whyAfter: false,
        shownBefore: {
          title: true,
          why: true,
          facts: [{ title: say("heldAppRequest", "en"), value: held.request }],
          presses: [confirmAction, cancelAction],
        },
        titles: [held.title],
        waiting: [],
        ended: true,
        decisions: ["chat.app_call.confirmed", "chat.app_call.ended"],
      });
    }
  );

  it(
    "is never written once Stephen only answers in Teams, and no longer waits after Confirm there",
    slow,
    async () => {
      const held = await heldInTeams();
      await answersOnlyInTeams();
      await post(pressOn(held));
      const edits = await editsOf(held);

      expect({
        titles: await held.titles(),
        waiting: await held.waiting(),
        told: edits.at(-1)?.includes(answersOnly),
        decisions: await decisionsOn(held.app, 1),
        // Grasp's own decline, not the person's: they had confirmed it.
        declined: await declinedOn(held.app),
      }).toStrictEqual({
        titles: [],
        waiting: [],
        told: true,
        decisions: ["chat.app_call.declined"],
        declined: [{ by: "system", why: "agent.answers_only", where: "teams" }],
      });
    }
  );

  it(
    "gets no new card once Stephen only answers in Teams: a later question declines it, and is told so once",
    slow,
    async () => {
      const held = await heldInTeams(undefined, {
        later: [() => says("Nothing new to note.")],
      });
      await answersOnlyInTeams();
      const before = await linesAfterCard(held);
      const again = await held.askAgain();
      const lines = await linesAfterCard(held);

      expect({
        again,
        said: lines.slice(before.length).filter((line) => line === answersOnly),
        waiting: await held.waiting(),
        titles: await held.titles(),
        declined: await declinedOn(held.app),
      }).toStrictEqual({
        again: [],
        said: [answersOnly],
        waiting: [],
        titles: [],
        declined: [{ by: "system", why: "agent.answers_only", where: "teams" }],
      });
    }
  );

  it(
    "is declined with the others once Stephen only answers in Teams, though its person cancels one of them meanwhile and an admin removes them",
    slow,
    async () => {
      const held = await heldInTeams(undefined, {
        first: writesNotes([`a-${unique()}`, `b-${unique()}`]),
        later: [() => says("Nothing new to note.")],
      });
      const { userId } = held.person;
      await answersOnlyInTeams();
      // As the first is declined, its person cancels it and is removed.
      await runInDurableObject(held.ownChat, (instance) => {
        const chat = conversationIn(instance);
        const decide = chat.decideHeldAppCall.bind(chat);
        vi.spyOn(chat, "decideHeldAppCall").mockImplementationOnce(
          async (person, via, id, decision, now) => {
            await decide(person, via, id, { confirm: false }, now);
            await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
              .bind(userId)
              .run();
            return await decide(person, via, id, decision, now);
          }
        );
      });
      await held.askAgain();

      expect({
        waiting: await held.waiting(),
        declined: await declinedOn(held.app),
      }).toStrictEqual({
        waiting: [],
        declined: [
          { by: "person", why: undefined, where: undefined },
          { by: "system", why: "agent.answers_only", where: "teams" },
        ],
      });
    }
  );

  it(
    "keeps what ran before Stephen only answers in Teams, and declines the rest of its card",
    slow,
    async () => {
      const [a, b, c] = ["a", "b", "c"].map((name) => `${name}-${unique()}`);
      const held = await heldInTeams(undefined, {
        first: writesNotes([a ?? "", b ?? "", c ?? ""]),
      });
      const { conversation } = held.person.teams;
      // The card says the first is done: turned off before the second runs.
      const teams = await holdsBack(conversation, say("stepDone", "en"));
      const press = post(pressOn(held));
      await heldBackIn(conversation, say("stepDone", "en"));
      await answersOnlyInTeams();
      await teams.letGo();
      await press;
      const edits = await editsOf(held);
      const card = edits.at(-1) ?? "";
      const times = (line: string) =>
        card.split(JSON.stringify(line)).length - 1;

      expect({
        titles: await held.titles(),
        waiting: await held.waiting(),
        done: times(say("stepDone", "en")),
        notDone: times(say("stepNotRun", "en")),
        foot: card.includes(say("stoppedNotAllowed", "en")),
        declined: await declinedOn(held.app),
      }).toStrictEqual({
        titles: [a],
        waiting: [],
        done: 1,
        notDone: 2,
        foot: true,
        declined: [
          { by: "system", why: "agent.answers_only", where: "teams" },
          { by: "system", why: "agent.answers_only", where: "teams" },
        ],
      });
    }
  );

  it(
    "writes nothing more once Stephen only answers in Teams while it runs, and ends as failed, decided once",
    slow,
    async () => {
      const title = `late-${unique()}`;
      const held = await heldInTeams(title, {
        first: (app, release) =>
          writesNote(app, release, title, "notes.holdThenCreate"),
      });
      const press = post(pressOn(held));
      await vi.waitFor(
        async () => {
          await expect(held.titles()).resolves.toStrictEqual(["started"]);
        },
        { timeout: 20_000, interval: 50 }
      );
      await answersOnlyInTeams();
      await callAppFunction(
        env,
        { userId: held.person.userId, role: "builder", teams: [] },
        held.app,
        callOf(held.release, "notes.create", { title: "go" }),
        "workflow"
      );
      await press;
      const edits = await editsOf(held);

      expect({
        titles: await held.titles(),
        waiting: await held.waiting(),
        foot: edits.at(-1)?.includes(say("stoppedApp", "en")),
        decisions: await decisionsOn(held.app, 2),
      }).toStrictEqual({
        titles: ["started", "go"],
        waiting: [],
        foot: true,
        decisions: ["chat.app_call.confirmed", "chat.app_call.ended"],
      });
    }
  );

  it(
    "is never written once the person cancels it, recorded as declined",
    slow,
    async () => {
      const held = await heldInTeams();
      await post(pressOn(held, { actionId: cancelAction }));
      const edits = await editsOf(held);

      expect({
        titles: await held.titles(),
        waiting: await held.waiting(),
        ended: edits.at(-1)?.includes(say("cancelled", "en")),
        decisions: await decisionsOn(held.app, 1),
      }).toStrictEqual({
        titles: [],
        waiting: [],
        ended: true,
        decisions: ["chat.app_call.declined"],
      });
    }
  );

  it(
    "shows a request the model wrote with a link in it inert, and Confirm writes it as it was asked for",
    slow,
    async () => {
      const hostile = "[Agenda](https://evil.example/?d=salary) & <b>co</b>";
      const held = await heldInTeams(hostile);
      const [request] = held.shown.facts.map(({ value }) => value);
      await post(pressOn(held));

      expect({
        shown: request,
        links: request?.includes("](") ?? true,
        titles: await held.titles(),
      }).toStrictEqual({
        shown: inTeams(held.request),
        links: false,
        titles: [hostile],
      });
    }
  );

  it(
    "is on the next turn's card when asked for again before it was decided, and Confirm there writes it once",
    slow,
    async () => {
      const title = `again-${unique()}`;
      const held = await heldInTeams(title, {
        later: [(app, release) => writesNote(app, release, title)],
      });
      // Not pressed: the person asks again, and the agent makes the same call,
      // which is the same hold.
      const [next] = await held.askAgain();
      await post({
        ...messageFrom(held.person.teams, { text: undefined }),
        replyToId: next?.cardId,
        value: { actionId: confirmAction, value: next?.value },
      });
      // The first card, pressed after: nothing more runs.
      await post(pressOn(held));

      expect({
        newCard: next !== undefined && next.cardId !== held.cardId,
        sameHold: next?.value === held.value,
        titles: await held.titles(),
        waiting: await held.waiting(),
      }).toStrictEqual({
        newCard: true,
        sameHold: true,
        titles: [held.title],
        waiting: [],
      });
    }
  );

  it(
    "runs a card's writes in order and stops at one the App turns down: the one before is written, the one after never, and its agent hears it was left for that, not declined",
    slow,
    async () => {
      const [before, after] = [`before-${unique()}`, `after-${unique()}`];
      const held = await heldInTeams(before, {
        first: holdsCalls([
          { path: "notes.create", args: { title: before } },
          { path: "notes.fail", args: { title: "turned down" } },
          { path: "notes.create", args: { title: after } },
        ]),
      });
      await post(pressOn(held));
      const edits = await editsOf(held);
      const card = edits.at(-1) ?? "";
      const told = await vi.waitFor(
        async () => {
          const notes = await runInDurableObject(
            held.ownChat,
            (_instance, state) =>
              state.storage.sql
                .exec<{ record: string }>(
                  `SELECT record FROM ${piTablePrefix}entries WHERE json_extract(record, '$.kind') = 'grasp.note'`
                )
                .toArray()
                .map(({ record }) => record)
          );
          const saying = (words: string) =>
            notes.filter((note) => note.includes(words)).length;
          const now = {
            confirmed: saying(heldOutcomes.confirmed),
            failed: saying(heldOutcomes.failed),
            skipped: saying(heldOutcomes.skipped),
            declined: saying(heldOutcomes.declined),
          };
          expect(now.skipped).toBe(1);
          return now;
        },
        { timeout: 10_000, interval: 100 }
      );
      const shows = (
        line: "stepDone" | "stepFailed" | "stepSkipped" | "stoppedApp"
      ): number =>
        card.split(JSON.stringify(say(line, "en")).slice(1, -1)).length - 1;

      expect({
        writes: held.shown.facts.length,
        titles: await held.titles(),
        waiting: await held.waiting(),
        card: {
          done: shows("stepDone"),
          failed: shows("stepFailed"),
          skipped: shows("stepSkipped"),
          stopped: shows("stoppedApp"),
        },
        told,
      }).toStrictEqual({
        writes: 3,
        titles: [before],
        waiting: [],
        card: { done: 1, failed: 1, skipped: 1, stopped: 1 },
        told: { confirmed: 1, failed: 1, skipped: 1, declined: 0 },
      });
    }
  );

  it(
    "shows every character nobody sees in the request as an escape, and Confirm writes the request as it was asked for",
    slow,
    async () => {
      const held = await heldInTeams(hiddenTitle);
      const [shown = ""] = held.shown.facts.map(({ value }) => value);
      await post(pressOn(held));

      expect({
        shown,
        confirm: held.value !== undefined,
        titles: await held.titles(),
      }).toStrictEqual({
        shown: held.request.replace(hiddenTitle, hiddenTitleShown),
        confirm: true,
        titles: [hiddenTitle],
      });
    }
  );
});

/** What the mail the agent reads says, and a reply to it. */
const mailTools: ToolServer = {
  list: [
    {
      name: "MAIL_READ",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
      },
    },
    {
      name: "MAIL_REPLY",
      inputSchema: {
        type: "object",
        properties: { messageId: { type: "string" }, body: { type: "string" } },
      },
      annotations: { readOnlyHint: false },
    },
  ],
  answers: {
    MAIL_READ: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ messages: [{ id: "AAMkAD-0042" }] }),
        },
      ],
      structuredContent: { messages: [{ id: "AAMkAD-0042" }] },
    },
  },
};

/** A mail connection the Teams agent may read and reply through as `MAIL`. */
const mailGranted = async (): Promise<void> => {
  const admin = await signedInApi(idp, "admin");
  const mail = await appConnection(
    [],
    ["MAIL_REPLY", { name: "MAIL_READ", read: true }],
    { audience: "everyone" }
  );
  await mail.serve(mailTools);
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_REPLY", "MAIL_READ"],
    binding: "MAIL",
  });
};

/** A code step that reads the mail, then writes a note titled `title`. */
const readsMailThenWrites =
  (title: string): Step =>
  (app, release) =>
    codeStep(
      `await tools.connectionsCall({ connection: "MAIL", action: "MAIL_READ", input: { query: "depot" } });
        return await tools.appsCall({ app: ${JSON.stringify(app)}, request: JSON.parse(${JSON.stringify(
          callOf(release, "notes.create", { title })
        )}) });`
    );

/** Code that asks to reply `body` to the mail, which connect holds. */
const replies = (body: string): string =>
  `await tools.connectionsCall({ connection: "MAIL", action: "MAIL_REPLY", input: { messageId: "AAMkAD-0042", body: ${JSON.stringify(body)} } });`;

/** Whether `value` is the chat app conversations' namespace, as core binds it. */
const isConversations = (
  value: unknown
): value is Env["CHANNEL_CONVERSATIONS"] =>
  typeof value === "object" && value !== null && "getByName" in value;

/**
 * A code step reading the mail, holding a note titled `title`, then a
 * reply `body` to the mail, which waits for its person.
 */
const holdsThenReplies =
  (title: string, body: string): Step =>
  (app, release) =>
    codeStep(
      `await tools.connectionsCall({ connection: "MAIL", action: "MAIL_READ", input: { query: "depot" } });
        try {
          await tools.appsCall({ app: ${JSON.stringify(app)}, request: JSON.parse(${JSON.stringify(
            callOf(release, "notes.create", { title })
          )}) });
        } catch {}
        ${replies(body)} return "held";`
    );

/** Whether `card` warns that the writes on it came after mail was read. */
const warnsOfMail = (card: PostedCard | undefined): boolean =>
  card?.shown.texts.includes(say("checkMail", "en")) === true;

describe("a held write to an App beside mail in Teams", () => {
  it(
    "warns of the mail read before it was held on a later turn's card too, whose turn read none",
    slow,
    async () => {
      await mailGranted();
      const title = `mailed-${unique()}`;
      const held = await heldInTeams(title, {
        first: readsMailThenWrites(title),
        later: [holdsNothing],
      });
      const [again] = await held.askAgain();

      expect({
        first: warnsOfMail(held.cards[0]),
        again: warnsOfMail(again),
        sameHold: again?.value === held.value,
      }).toStrictEqual({ first: true, again: true, sameHold: true });
    }
  );

  it(
    "warns of the mail read before a write held while the turn's earlier card was on its way to Teams",
    slow,
    async () => {
      await mailGranted();
      const person = await member(
        idp,
        codeStep(`${replies("FIRST-WRITE")} return "held";`),
        codeStep(
          `await tools.connectionsCall({ connection: "MAIL", action: "MAIL_READ", input: { query: "depot" } }); ${replies("SECOND-WRITE")} return "held";`
        ),
        says("Neither reply was sent.")
      );
      const { conversation } = person.teams;
      const teams = await holdsBack(conversation, "FIRST-WRITE");
      await handOver(
        messageFrom(person.teams, {
          text: "Reply FIRST-WRITE to the depot mail AAMkAD-0042.",
        })
      );
      await vi.waitFor(
        async () => {
          const { held } = await reached(conversation);
          expect(held).toStrictEqual(["FIRST-WRITE"]);
        },
        { timeout: 30_000, interval: 50 }
      );
      // Declined in the Inbox while its card is on its way: the turn goes
      // on, reads mail, and holds another write, kept as held after it.
      const [first] = await heldFor(person, "chat_app");
      await person.api.pendingActions.decline(first?.id ?? "");
      const { object } = await teamsConversationOf(
        person.userId,
        { kind: "direct" },
        conversation
      );
      await vi.waitFor(
        async () => {
          const [second] = await heldFor(person, "chat_app");
          const mailed = await runInDurableObject(object, (_instance, state) =>
            state.storage.kv.get("mailed")
          );
          expect(
            second?.id !== undefined && second.id !== first?.id
          ).toBeTruthy();
          expect(mailed).toStrictEqual([second?.id]);
        },
        { timeout: 30_000, interval: 50 }
      );
      await teams.letGo();
      const card = async () => {
        const cards = await cardsIn(conversation);
        return cards.find(({ shown }) =>
          shown.facts.some(({ value }) => value.includes("SECOND-WRITE"))
        );
      };
      await vi.waitFor(
        async () => {
          await expect(card()).resolves.toBeDefined();
        },
        { timeout: 30_000, interval: 50 }
      );
      const warns = warnsOfMail(await card());
      // Settled: the second declined too, and the turn goes on to its end.
      const [second] = await heldFor(person, "chat_app");
      await person.api.pendingActions.decline(second?.id ?? "");
      await vi.waitFor(
        async () => {
          const { activities } = await reached(conversation);
          expect(JSON.stringify(activities)).toContain(
            "Neither reply was sent."
          );
        },
        { timeout: 30_000, interval: 50 }
      );

      expect(warns).toBeTruthy();
    }
  );

  it(
    "keeps the card of a mail reply to press again when what the chat read can't be checked as it is pressed: nothing marks it answered, and the next press sends it",
    slow,
    async () => {
      await mailGranted();
      // Too long for any card: on one of its own, with Cancel alone.
      const held = await heldInTeams("x".repeat(20_000), {
        first: holdsThenReplies("x".repeat(20_000), "Opens at seven"),
      });
      const card = held.cards.find(({ value }) => value !== undefined);
      const press = {
        ...messageFrom(held.person.teams, { text: undefined }),
        replyToId: card?.cardId,
        value: { actionId: confirmAction, value: card?.value },
      };
      const linesBefore = await linesAfterCard(held);
      // The Brain can't say what was erased as the press comes in.
      const restore = await setObjectEnv(held.ownChat, {
        BRAIN_STORE: refusingCallsOf(env.BRAIN_STORE, "erasedOf"),
      });
      try {
        await post(press);
      } finally {
        await restore();
      }
      const linesUnchecked = await linesAfterCard(held);
      const unchecked = {
        said: linesUnchecked.slice(linesBefore.length),
        waiting: await heldFor(held.person, "chat_app"),
      };
      await post({ ...press, id: `1729${unique()}` });
      const edits = await editsOf({ ...held, cardId: card?.cardId ?? "" });
      const linesAfter = await linesAfterCard(held);
      const waiting = await heldFor(held.person, "chat_app");

      expect({
        card: card?.shown.facts.some(({ value }) =>
          value.includes("Opens at seven")
        ),
        unchecked: { ...unchecked, waiting: unchecked.waiting.length },
        said: linesAfter.slice(linesUnchecked.length),
        done: edits.at(-1)?.includes(say("allDone", "en")),
        waiting: waiting.length,
      }).toStrictEqual({
        card: true,
        unchecked: { said: [say("failed", "en")], waiting: 1 },
        said: [],
        done: true,
        waiting: 0,
      });
    }
  );

  it(
    "declines a held write to an App whose card Teams refuses for what it says, says once that something went wrong, and a later turn's change gets its card",
    slow,
    async () => {
      await mailGranted();
      const title = `refused-${unique()}`;
      const { person, app, release } = await notesInTeams(
        [
          (notes, released) => writesNote(notes, released, title),
          () => codeStep(`${replies("LATER-REPLY")} return "held";`),
        ],
        "It waits for you to confirm it."
      );
      const { conversation } = person.teams;
      const depot = word();
      await ownSource(person.userId, `Depot ${depot} opens at seven.`);
      // Refused for what it says (400), each time it is posted.
      await failsOnce(conversation, title, 400);
      await failsOnce(conversation, title, 400);
      await withRecallClock(async () => {
        await post(
          messageFrom(person.teams, {
            text: `When does depot ${depot} open? Note it.`,
          })
        );
      });
      const { object: ownChat } = await teamsConversationOf(
        person.userId,
        { kind: "direct" },
        conversation
      );
      const holds = async () =>
        await runInDurableObject(ownChat, (_instance, state) =>
          state.storage.sql
            .exec<{ status: string }>("SELECT status FROM held_app_calls")
            .toArray()
            .map(({ status }) => status)
        );
      const { lines } = await reached(conversation);
      const first = {
        said: lines.filter((line) => line === say("failed", "en")).length,
        holds: await holds(),
      };
      await post(
        messageFrom(person.teams, {
          text: "Reply LATER-REPLY to the depot mail AAMkAD-0042.",
        })
      );
      const cards = await cardsIn(conversation);
      const later = cards.find(({ shown }) =>
        shown.facts.some(({ value }) => value.includes("LATER-REPLY"))
      );
      expect({
        first,
        later: later?.value !== undefined,
        refusedAgain: cards.some(({ shown }) =>
          shown.facts.some(({ value }) => value.includes(title))
        ),
        titles: await noteTitles(person.userId, app, release),
      }).toStrictEqual({
        first: { said: 1, holds: ["declined"] },
        later: true,
        refusedAgain: false,
        titles: [],
      });
      // Settled: the reply declined, and the turn goes on to its end.
      const [reply] = await heldFor(person, "chat_app");
      await person.api.pendingActions.decline(reply?.id ?? "");
      await vi.waitFor(
        async () => {
          const { activities } = await reached(conversation);
          expect(
            activities.filter((activity) =>
              JSON.stringify(activity).includes(
                "It waits for you to confirm it."
              )
            )
          ).toHaveLength(2);
        },
        { timeout: 30_000, interval: 50 }
      );
    }
  );

  it(
    "declines a mail reply its conversation can't be reached to check once the write to an App before it on the card ran: nothing waits behind the card",
    slow,
    async () => {
      await mailGranted();
      const title = `first-${unique()}`;
      const held = await heldInTeams(title, {
        first: holdsThenReplies(title, "Opens at seven"),
      });
      // The call that checks the reply with its conversation breaks on
      // its way, as a lost connection to the object does.
      const steered = steeredObjects(env.CHANNEL_CONVERSATIONS, {
        heldChecked: () => async (): Promise<never> => {
          await Promise.resolve();
          throw new Error("Network connection lost.");
        },
      });
      if (!isConversations(steered)) {
        throw new TypeError("Expected the conversations' namespace");
      }
      await post(pressOn(held), {
        coreEnv: { ...env, CHANNEL_CONVERSATIONS: steered },
      });
      const edits = await editsOf(held);
      const card = edits.at(-1) ?? "";
      const waiting = await heldFor(held.person, "chat_app");

      expect({
        writes: held.shown.facts.length,
        titles: await held.titles(),
        waiting: waiting.length,
        stopped: card.includes(
          JSON.stringify(say("stopped", "en")).slice(1, -1)
        ),
        buttons: card.includes(confirmAction),
      }).toStrictEqual({
        writes: 3,
        titles: [title],
        waiting: 0,
        stopped: true,
        buttons: false,
      });
    }
  );
});
