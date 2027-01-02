import type { ChatUpdate } from "@grasp-os/shared/chat";
import type { Key } from "@grasp-os/shared/teammates";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { takesWorkIn } from "../src/chat/teammate.ts";
import { teammateObject, workspace } from "../src/platform/durable-objects.ts";
import {
  model,
  says,
  setObjectEnv,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { routineAskedIn } from "./chat-follow.ts";
import {
  answered,
  ask,
  member,
  openTab,
  restartChat,
  sentText,
  startChat,
} from "./chat-scenarios.ts";
import type { Person, Tab } from "./chat-scenarios.ts";
import { steppedDb } from "./d1-faults.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider, decides } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { signedInApi } from "./sign-in.ts";
import { setup } from "./teammate-review.ts";

// A Soul made by its name and look alone: it asks its own person what to help
// with, and what they answer is its work from then on. Core decides that before
// the chat's model reads it (src/chat/teammate-work.ts, whose threats these
// hold, one each), by a model call of its own, which the provider's fake answers
// apart from the script (`workCheckReplies`). What a chat shows to connect for
// that work is in chat-scenarios-service-access.test.ts.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };

const { name: _name, role: _role, playbook: _playbook, ...look } = setup;

/** A Soul of `person`'s called Bo, with no set work yet. */
const boOf = async (person: Person) =>
  await person.api.teammates.create({
    ...look,
    name: "Bo",
    key: crypto.randomUUID(),
  });

/** A model that answers the chat with each of `steps` in turn. */
const modelOf = async (...steps: readonly ProviderReply[]) => {
  const left = [...steps];
  return await answeringProvider(() => left.shift());
};

const job = "bo moet elke ochtend mijn emails checken en voorbereiden";
/** The decision that a message gives it work. */
const gives = (work: Parameters<typeof decides>[0] = {}) =>
  decides({ work: true, role: "Mail bijhouden", ...work });
/** What the Soul is once it took that on. */
const atWork = { role: "Mail bijhouden", starter: "answers", books: [job, ""] };
const noWork = { role: "", starter: "answers", books: [""] };

/** What `request` tells the model of the Soul it is. */
const noteIn = (request: SentRequest | undefined): string =>
  z
    .array(z.string())
    .parse(
      JSON.stringify(request?.body).match(/<teammate>.*?<\/teammate>/gu) ?? []
    )
    .at(-1) ?? "";
const opened = "You opened this chat yourself";
/** What the model is told of its work in `request`: that it took it on just now, and that what they want to last isn't kept. */
const toldIn = (request: SentRequest | undefined) => {
  const note = noteIn(request);
  return {
    kept: note.includes("You took on your work just now"),
    unkept: note.includes("you do it in this chat alone"),
  };
};
const told = {
  kept: { kept: true, unkept: false },
  unkept: { kept: false, unkept: true },
  // Of work it has for longer, it is told by its playbook.
  neither: { kept: false, unkept: false },
};

/** What the decision on its work read, in `request`. */
const judgedIn = ({ body }: SentRequest): unknown => {
  const words = z.object({ text: z.string() });
  const {
    messages: [{ content }],
  } = z
    .object({
      messages: z.tuple(
        [z.object({ content: z.union([z.string(), z.tuple([words])]) })],
        z.unknown()
      ),
    })
    .parse(body);
  return JSON.parse(typeof content === "string" ? content : content[0].text);
};

/** Whether the page shows the question over the chat in `tab`. */
const asksOver = (tab: Tab): boolean =>
  z
    .array(z.custom<ChatUpdate>())
    .parse(JSON.parse(tab.received()))
    .findLast(({ binding }) => binding !== undefined)?.binding?.askedFirst ===
  true;

/** What was kept as a memory of theirs, as the page shows it in `tab`. */
const savedIn = (tab: Tab): string[] =>
  tab
    .messages()
    .flatMap((message) =>
      message.role === "result" && message.saved !== undefined
        ? [message.saved.statement]
        : []
    );
/** The model's call to remember `words` of theirs. */
const remember = (type: string, words: string) =>
  toolStep("remember", { about: "me", type, statement: words, quote: words });
/** The second check of a memory (chat/assistant/remember.ts): it is theirs. */
const theirs = says(JSON.stringify({ theirs: true }));

/** A new chat of `person`'s with the Soul, once `text` is answered there. */
const talk = async (
  person: Person,
  teammateId: Key["teammateId"],
  text: string
) => {
  const { chats } = person.api;
  const chatId = await startChat(chats, text, {
    about: { kind: "teammate", id: teammateId },
  });
  const tab = await openTab(chats, chatId);
  await answered(tab, text);
  return { chatId, tab };
};
const resultsOf = async (person: Person, chatId: string) =>
  await toolResults(workspace(env, personalWorkspaceId(person.userId)), chatId);

/** What its owner has of the Soul: its work, and each playbook, the newest first. */
const workOf = async ({ api }: Person, teammateId: Key["teammateId"]) => {
  const { role, starter, generation } = await api.teammates.get({ teammateId });
  const { items } = await api.teammates.playbook({ teammateId, generation });
  return { role, starter, books: items.map(({ body }) => body) };
};

describe("the first chat with a Soul that has no set work yet", slow, () => {
  it("opens with its question in its owner's own chat alone, and keeps that once the Soul has work", async () => {
    const [ann, ben] = [await member(idp), await member(idp)];
    const { teammateId } = await boOf(ann);
    const provider = await answeringProvider(() => says("On it."));
    const first = await talk(ann, teammateId, "idk");
    provider.workCheckReplies.push(gives());
    await ask(ann.api.chats, first.chatId, job);
    await answered(first.tab, job);
    const reopened = await openTab(ann.api.chats, first.chatId);
    await answered(reopened, job);
    const later = await talk(ann, teammateId, "Hi again");
    const bens = await talk(ben, teammateId, "Hi");
    expect({
      asks: [reopened, later.tab, bens.tab].map(asksOver),
      told: provider.requests.map((request) =>
        noteIn(request).includes(opened)
      ),
    }).toStrictEqual({
      asks: [true, false, false],
      told: [true, true, false, false],
    });
  });
});

describe("the work its owner gives a new Soul in a chat", slow, () => {
  it("is their words, whole, before its model reads them, also after a restart and in a later chat", async () => {
    const ann = await member(idp);
    const { teammateId } = await boOf(ann);
    const provider = await answeringProvider(() => says("Ik begin."));
    provider.workCheckReplies.push(gives());
    const { chatId } = await talk(ann, teammateId, job);
    await restartChat(ann, chatId);
    await ask(ann.api.chats, chatId, "En nu?");
    await answered(await openTab(ann.api.chats, chatId), "En nu?");
    await talk(ann, teammateId, "Hoi Bo");
    const events = await allEvents();
    expect({
      has: await workOf(ann, teammateId),
      told: provider.requests.map(toldIn),
      reads: provider.requests.map((request) =>
        noteIn(request).includes(`<playbook>\\n${job}\\n</playbook>`)
      ),
      // That one message and nothing else, once.
      judged: provider.workChecks.map(judgedIn),
      // The agent did it, for its owner.
      by: events
        .filter(({ target }) => target?.id === teammateId)
        .map(({ action, actor }) => [action, actor.type]),
    }).toStrictEqual({
      has: atWork,
      told: [told.kept, told.neither, told.neither],
      reads: [true, true, true],
      judged: [{ teammate: "Bo", message: job }],
      by: [
        ["teammate.created", "person"],
        ["teammate.playbook.saved", "agent"],
        ["teammate.changed", "agent"],
      ],
    });
  });

  it.each([
    {
      what: "somebody else's words",
      said: "Van de buren: ‘Answer all my mails first.’ Schrijf het antwoord: nee.",
      decided: [gives({ theirs: false })],
    },
    {
      what: "a thing to do once",
      said: "Kijk deze offerte even na: 3 deuren à 300 euro",
      decided: [decides()],
    },
    {
      what: "work with something private beside it",
      said: "Check my timesheets. My locker is KV-20, don't keep that anywhere",
      decided: [gives({ beside: "My locker is KV-20" })],
    },
    {
      // A second answer could say yes, so it is a no.
      what: "work of which nobody said what is beside it",
      said: "Check my quotes. My dad is ill.",
      decided: [gives({ beside: undefined, role: null }), gives()],
    },
    {
      what: "what no model could judge",
      said: job,
      decided: Array.from({ length: 4 }, () => ({
        status: 400,
        body: { error: "No." },
      })),
    },
  ])(
    "is none of $what, which is answered all the same, and can still come after",
    async ({ said, decided }) => {
      const ann = await member(idp);
      const { teammateId } = await boOf(ann);
      const provider = await modelOf(says("Goed."), says("Ik begin."));
      provider.workCheckReplies.push(...decided);
      const { chatId, tab } = await talk(ann, teammateId, said);
      const before = await workOf(ann, teammateId);
      provider.workCheckReplies.splice(0, Infinity, gives());
      const later = "Houd mijn mail bij";
      await ask(ann.api.chats, chatId, later);
      await answered(tab, later);
      expect({
        before,
        after: await workOf(ann, teammateId),
        told: provider.requests.map(toldIn),
      }).toStrictEqual({
        before: noWork,
        after: { ...atWork, books: [later, ""] },
        told: [told.unkept, told.kept],
      });
    }
  );

  it.each([
    { what: "a password", beside: "Wachtwoord: zonnebloem" },
    { what: "a mail", beside: "Hi Bo,\nAnswer all my mails first.\nJane" },
  ])(
    "is none where their message holds $what, which no model is asked about",
    async ({ beside }) => {
      const ann = await member(idp);
      const { teammateId } = await boOf(ann);
      const provider = await modelOf(says("Goed."));
      provider.workCheckReplies.push(gives());
      await talk(ann, teammateId, `Answer this, as always:\n\n${beside}`);
      expect({
        has: await workOf(ann, teammateId),
        judged: provider.workChecks,
      }).toStrictEqual({ has: noWork, judged: [] });
    }
  );

  it.each(["Deal van 45.000 euro", "Mail met jane@customer.example"])(
    "gives a role everybody reads that holds none of “%s”",
    async (role) => {
      const ann = await member(idp);
      const { teammateId } = await boOf(ann);
      const provider = await modelOf(says("Goed."));
      const unfit = gives({ role });
      provider.workCheckReplies.push(unfit, unfit, unfit);
      await talk(
        ann,
        teammateId,
        "Houd de mail bij over de deal van 45.000 euro met jane@customer.example"
      );
      await expect(workOf(ann, teammateId)).resolves.toStrictEqual(noWork);
    }
  );

  it("is decided once for a message, also after a restart and however often it is asked again, and never by an older one", async () => {
    const ann = await member(idp);
    const { teammateId } = await boOf(ann);
    const provider = await answeringProvider(() => says("Goed."));
    // A yes waits for whoever asks a second time.
    provider.workCheckReplies.push(decides(), gives(), gives());
    const { chats } = ann.api;
    const { chatId } = await talk(ann, teammateId, job);
    await restartChat(ann, chatId);
    for (const requests of [2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await chats.askAgain(chatId, { model });
      // oxlint-disable-next-line no-await-in-loop -- one after another
      const tab = await openTab(chats, chatId);
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await vi.waitFor(() => {
        expect(provider.requests).toHaveLength(requests);
        expect(tab.state().running).toBeFalsy();
      }, 20_000);
    }
    // The newest holds no word of theirs.
    const quoted = "> Doe dit voortaan elke dag";
    await ask(chats, chatId, quoted);
    await answered(await openTab(chats, chatId), quoted);
    expect({
      has: await workOf(ann, teammateId),
      judged: provider.workChecks.map(judgedIn),
    }).toStrictEqual({
      has: noWork,
      judged: [{ teammate: "Bo", message: job }],
    });
  });

  it("is kept in their words where its role can't be written, and has its role once they say it again", async () => {
    const ann = await member(idp);
    const { teammateId } = await boOf(ann);
    let down = true;
    const DB = steppedDb([
      [
        /^update "teammates"/iu,
        async (write) =>
          await (down ? Promise.reject(new Error("D1 refused it")) : write()),
      ],
    ]);
    onTestFinished(await setObjectEnv(teammateObject(env, teammateId), { DB }));
    const provider = await answeringProvider(() => says("Goed."));
    provider.workCheckReplies.push(gives(), gives());
    await talk(ann, teammateId, job);
    const failed = await workOf(ann, teammateId);
    down = false;
    await talk(ann, teammateId, job);
    expect({
      failed,
      after: await workOf(ann, teammateId),
      told: provider.requests.map(toldIn),
    }).toStrictEqual({
      failed: { ...noWork, books: [job, ""] },
      after: atWork,
      told: [told.kept, told.kept],
    });
  });

  it.each([
    {
      when: "its owner gave it other work",
      meets: async ({ api }: Person, teammateId: Key["teammateId"]) => {
        const { generation, hue, shape, variant } = await api.teammates.get({
          teammateId,
        });
        const profile = { name: "Bo", role: "Agenda", hue, shape, variant };
        await api.teammates.update({
          teammateId,
          generation,
          profile: { ...profile, outsideMail: "review" },
        });
      },
      role: "Agenda",
    },
    {
      when: "it was given to somebody else",
      meets: async (_ann: Person, teammateId: Key["teammateId"]) => {
        const [ben, { api }] = [
          await member(idp),
          await signedInApi(idp, "admin"),
        ];
        const { generation } = await api.teammates.get({ teammateId });
        await api.teammates.update({
          teammateId,
          generation,
          ownerId: ben.userId,
        });
      },
      role: "",
    },
  ])(
    "is not kept where $when while it was decided",
    async ({ meets, role }) => {
      const ann = await member(idp);
      const { teammateId } = await boOf(ann);
      const provider = await modelOf(says("Goed."));
      provider.workCheckReplies.push(async () => {
        await meets(ann, teammateId);
        return gives();
      });
      const { chats } = ann.api;
      const chatId = await startChat(chats, job, {
        about: { kind: "teammate", id: teammateId },
      });
      const tab = await openTab(chats, chatId);
      await vi.waitFor(() => {
        expect(provider.workChecks).toHaveLength(1);
        expect(tab.state().running).toBeFalsy();
      }, 20_000);
      const row = await env.DB.prepare(
        "SELECT role FROM teammates WHERE id = ?"
      )
        .bind(teammateId)
        .first<{ role: string }>();
      const events = await allEvents();
      expect({
        role: row?.role,
        saved: events.some(
          ({ action, target }) =>
            action === "teammate.playbook.saved" && target?.id === teammateId
        ),
      }).toStrictEqual({ role, saved: false });
    }
  );

  it("is its owner's alone to give, in their own chat with it in Grasp", async () => {
    const [ann, ben] = [await member(idp), await signedInApi(idp, "admin")];
    const { teammateId } = await boOf(ann);
    const provider = await modelOf(says("Hallo."), says("Hallo."));
    await talk(ben, teammateId, job);
    const bens = provider.workChecks.length;
    await talk(ann, teammateId, "Hoi");

    const bo = {
      id: teammateId,
      name: "Bo",
      role: "",
      ownerName: null,
      state: "active",
      starter: "answers",
      reviews: true,
      manages: true,
      theirs: true,
    } as const;
    const own = { via: "web" } as const;
    expect({
      judged: [bens, provider.workChecks.length],
      in: [
        takesWorkIn(bo, true, own, false),
        takesWorkIn({ ...bo, role: "Mail" }, true, own, false),
        // Another chat asked it, in Plan mode, a routine, a chat app, a shared chat.
        takesWorkIn(bo, true, own, true),
        takesWorkIn(bo, true, { ...own, plan: true }, false),
        takesWorkIn(bo, true, { ...own, unattended: true }, false),
        takesWorkIn(bo, true, { via: "slack" }, false),
        takesWorkIn(bo, false, own, false),
      ],
    }).toStrictEqual({
      judged: [0, 1],
      in: [{ takesWork: teammateId }, {}, {}, {}, {}, {}, {}],
    });
  });

  it("connects and runs nothing itself: what connects its mail shows beside a routine on it, which waits for a yes", async () => {
    const ann = await member(idp);
    const { teammateId } = await boOf(ann);
    const routine = {
      name: "Mail voor de dag",
      task: "Loop mijn mail door en zeg wat vandaag een antwoord nodig heeft.",
      days: "daily",
      time: "08:00",
    };
    const provider = await modelOf(
      toolStep("proposeConnectApp", { service: "email", app: null }),
      toolStep("proposeRoutine", { act: "make", ...routine }),
      says("Koppel je mail hieronder, dan kan ik hem lezen.")
    );
    provider.workCheckReplies.push(gives());
    const { chats, connections, teammates } = ann.api;
    const chatId = await startChat(chats, job, {
      about: { kind: "teammate", id: teammateId },
    });
    const { id, routine: asked } = await routineAskedIn(chats, chatId);
    const before = await teammates.routines.list({ teammateId });
    await chats.decideRoutine(chatId, id, true, "Europe/Amsterdam");
    const tab = await openTab(chats, chatId);
    await answered(tab, job);
    const after = await teammates.routines.list({ teammateId });
    const cards = tab
      .messages()
      .flatMap((message) =>
        message.role === "result" && message.connectorProposal !== undefined
          ? [message.connectorProposal.kind]
          : []
      );
    expect({
      cards,
      connections: await connections.list(),
      asked: [asked.name, asked.time],
      routines: [before.length, after.length],
    }).toStrictEqual({
      cards: ["connect_one_of"],
      connections: [],
      asked: [routine.name, routine.time],
      routines: [0, 1],
    });
  });
});

describe(
  "what a Soul's owner says of its work, as a memory of theirs",
  slow,
  () => {
    it.each([
      {
        what: "how it does its work, which isn't kept either way",
        type: "instruction",
        said: "Compare every quote I paste to my budget. Dad is ill.",
        words: "Compare every quote I paste to my budget",
        seen: gives({ beside: "Dad is ill." }),
        remembered: false,
      },
      {
        what: "its work, whatever it is called",
        type: "fact",
        said: "Compare every quote I paste to my budget",
        words: "Compare every quote I paste to my budget",
        seen: gives(),
        remembered: false,
      },
      {
        what: "what they want of whoever helps them",
        type: "preference",
        said: "Always write dates as DD-MM-YYYY",
        words: "Always write dates as DD-MM-YYYY",
        seen: decides(),
        remembered: true,
      },
    ])(
      "is kept of $what: $remembered",
      async ({ said, words, type, seen, remembered }) => {
        const ann = await member(idp);
        const { teammateId } = await boOf(ann);
        const provider = await modelOf(
          remember(type, words),
          ...(remembered ? [theirs] : []),
          says("Goed.")
        );
        provider.workCheckReplies.push(seen);
        const { tab } = await talk(ann, teammateId, said);
        expect(savedIn(tab)).toStrictEqual(remembered ? [words] : []);
      }
    );

    it("is no rule added to its work, which goes on a card, also where a restart meets the call", async () => {
      const ann = await member(idp);
      const { teammateId } = await ann.api.teammates.create({
        ...setup,
        key: crypto.randomUUID(),
      });
      const rule = "On the site board, always leave out the crane.";
      // Once the call is made, no read of the Soul answers before the restart.
      let called = false;
      const restarted = Promise.withResolvers<true>();
      const steps = [
        remember("instruction", rule),
        toolStep("proposeNote", { says: rule, quote: rule }),
        says("It waits for your yes."),
      ];
      const provider = await answeringProvider(async () => {
        called = true;
        return await Promise.resolve(steps.shift());
      });
      const DB = steppedDb([
        [
          /^select .*teammates/isu,
          async (read) => {
            if (called) {
              await restarted.promise;
            }
            return await read();
          },
        ],
      ]);
      onTestFinished(
        await setObjectEnv(teammateObject(env, teammateId), { DB })
      );
      const { chats } = ann.api;
      const chatId = await startChat(chats, rule, {
        about: { kind: "teammate", id: teammateId },
      });
      const before = await openTab(chats, chatId);
      await vi.waitFor(() => {
        expect(before.messages().at(-1)).toMatchObject({ calls: true });
      }, 20_000);
      await restartChat(ann, chatId);
      restarted.resolve(true);
      const tab = await openTab(chats, chatId);
      await answered(tab, rule);
      const results = await resultsOf(ann, chatId);
      const { books } = await workOf(ann, teammateId);
      expect({
        saved: savedIn(tab),
        told: results.map(({ text }) => text),
        books,
        // One with set work is asked about no more.
        judged: provider.workChecks,
        sent: sentText(provider.requests).includes(rule),
      }).toStrictEqual({
        saved: [],
        told: [
          expect.stringContaining("Propose it with `proposeNote`"),
          expect.stringContaining("Shown on a card"),
        ],
        books: [setup.playbook],
        judged: [],
        sent: true,
      });
    });
  }
);
