import { personalBrainOf, recallLimit } from "@grasp-os/brain/contract";
import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatWaits } from "@grasp-os/shared/chat";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { teamIdSchema } from "@grasp-os/shared/ids";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { chatAgentId } from "../src/agent-scope.ts";
import { callAppFunction } from "../src/app-functions.ts";
import type { Release } from "../src/app-releases.ts";
import type { RecalledItem } from "../src/brain/index.ts";
import {
  addSource,
  eraseSource,
  recallAs,
  recallOwnedAs,
  recalledTokens,
  rememberAs,
} from "../src/brain/index.ts";
import { heldAppCallsPage } from "../src/chat-held-calls.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { inJurisdiction, workspace } from "../src/durable-objects.ts";
import { heldStartMs } from "../src/held-starts.ts";
import { turnRecallBudget } from "../src/turn-recall.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { newTeam } from "./admin-teams.ts";
import {
  askHolding,
  askIn,
  chatObjectOf,
  codeResults,
  codeStep,
  model,
  personalChatsOf,
  refusingCallsOf,
  returnedOf,
  returnedText,
  says,
  setObjectEnv,
  toolStep,
} from "./agent-chat.ts";
import { withFiles } from "./app-definitions.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { followedChat, heldCallsOf, waitsOf } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { keptAgent, saveInstructions } from "./instruction-saves.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import {
  chooseOwnAi,
  fakeProvider,
  fakeProviderFor,
  recallDecision,
} from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import {
  callOf,
  functionIdOf,
  liveNotes,
  notesFiles,
  noteTitles,
  ownSource,
  supplierMemory,
  word,
  writesNote,
} from "./notes-app.ts";
import { withRecallClock } from "./recall-clock.ts";
import { keptOnceHandedOver } from "./run-hand-overs.ts";
import { leave } from "./runs.ts";
import { callAuth, outcome, signedInApi, unique } from "./sign-in.ts";
import { storedGrant } from "./stored-grants.ts";
import { conversationTurn } from "./teams-door.ts";
import { leaveTeam } from "./teams.ts";
import { connectDb, testBinding } from "./test-env.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// What a chat writes for others once it used something only its person
// may read (GRA-1843, private-reads.ts, held-app-calls.ts), through real
// turns: the Workspace, its ChatSession, the code's isolates, the
// gateway, connect, the Brain and the App's sealed release are real; the
// model provider is the fake behind connect. From the threat model on the
// issue: a write that takes the person's own content where an App's
// members read it without them; the content read in one turn and written
// in a later one; a confirmation of something other than what was shown,
// replayed, or given by someone else; a write to their own space stopped;
// a turn that read nothing of theirs, or that nobody started, held.

const idp = mockIdp();

/** Signing people in and whole turns take a while on CI. */
const slow = { timeout: 120_000 };

/**
 * A builder's Notes App, live, and a chat in its own Workspace whose
 * agent may write to it, answered by what
 * `replies` makes of the App: the builder's chat (`builder`'s, when
 * given), or with `asMember` the chat of a member the builder added to
 * the App as a user.
 */
const notesChat = async (
  replies: (app: string, release: Release) => ProviderReply[],
  {
    asMember = false,
    builder: given,
  }: {
    asMember?: boolean;
    builder?: Awaited<ReturnType<typeof signedInApi>>;
  } = {}
) => {
  const builder = given ?? (await signedInApi(idp, "builder"));
  const admin = await signedInApi(idp, "admin");
  const { app, release } = await liveNotes(builder);
  const person = asMember ? await signedInApi(idp, "user") : builder;
  if (asMember) {
    await builder.api.apps.members.add(app, {
      type: "person",
      id: person.userId,
      role: "user",
    });
  }
  const chats = await personalChatsOf(person.userId, ...replies(app, release));
  const grant = await requestGranted(idp, builder, {
    subject: chats.agent,
    object: { type: "app", appId: app },
    actions: ["read", "write"],
    // A name of its own: every chat's agent is the same subject, and a test
    // may hold notes of several Apps at once.
    binding: `NOTES_${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
  });
  const { chat, ask } = await chats.newChat();
  /** The App's notes, as its builder's page reads them. */
  const titles = async (): Promise<string[]> =>
    await noteTitles(builder.userId, app, release);
  return {
    builder,
    admin,
    person,
    grant,
    app,
    release,
    chats,
    chat,
    ask,
    titles,
  };
};

/**
 * Adds `text` to the shared store, readable by everyone: erased once the
 * test ends, so no later test reads it.
 */
const sharedSource = async (text: string): Promise<void> => {
  const source = { producer: "upload", id: crypto.randomUUID() } as const;
  const readers = { kind: "everyone" } as const;
  await addSource(env, {
    source,
    change: crypto.randomUUID(),
    text,
    readers,
  });
  onTestFinished(async () => {
    await eraseSource(env, { source, readers, reason: "deleted" });
  });
};

/** An item's citation and text. */
const keyOf = ({ source, version, position, text }: RecalledItem): string =>
  JSON.stringify([source, version, position, text]);

/** `items`' citations and texts in any order. */
const inAnyOrder = (items: readonly RecalledItem[]): string[] =>
  items.map((item) => keyOf(item)).toSorted();

const answeredSchema = z.union([
  z.object({ held: z.object({ id: z.uuid(), expiresAt: z.string() }) }),
  z.object({
    result: z.union([
      z.object({ ok: z.literal(true) }),
      z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
    ]),
  }),
  z.object({ refused: z.string() }),
]);

/** What each code step of the chat answered, in order. */
const answers = async (
  stub: Awaited<ReturnType<typeof notesChat>>["chats"]["stub"],
  chatId: string
) => {
  const results = await codeResults(stub, chatId);
  return results.map(({ text }) => {
    const answered = answeredSchema.parse(returnedOf(text));
    if ("held" in answered) {
      return "held";
    }
    if ("refused" in answered) {
      return answered.refused;
    }
    return answered.result.ok ? "written" : answered.result.error.code;
  });
};

/** The events of `action` about chat `chatId`, once delivered. */
const eventsOf = async (action: string, chatId: string, count: number) =>
  await vi.waitFor(
    async () => {
      const logged = await allEvents();
      const events = logged.filter(
        (event) =>
          event.action === action &&
          (event.target?.id === chatId || event.detail.chat === chatId)
      );
      expect(events).toHaveLength(count);
      return events;
    },
    { timeout: 10_000, interval: 100 }
  );

/**
 * A note titled `title` held for its person, in a chat that recalled their
 * own source (`notesChat`'s options apply), and the hold as their page
 * lists it.
 */
const heldNote = async ({
  asMember = false,
  own = "source",
  path = "notes.create",
}: {
  asMember?: boolean;
  /** What of the person's own store the recall finds: a source, or a memory. */
  own?: "source" | "memory";
  /** The function the held call names. */
  path?: string;
} = {}) => {
  const depot = word();
  const title = `held-${unique()}`;
  const notes = await notesChat(
    (app, release) => [
      writesNote(app, release, title, path),
      says("It waits for you."),
    ],
    { asMember }
  );
  if (own === "source") {
    await ownSource(notes.person.userId, `Depot ${depot} opens at seven.`);
  } else {
    const statement = `Depot ${depot} opens at seven`;
    await rememberAs(env, notes.person.userId, {
      change: crypto.randomUUID(),
      about: { kind: "customer", names: [`Depot ${depot}`] },
      type: "fact",
      statement,
      quote: statement,
    });
  }
  // This fixture needs a private read before it can test confirmation.
  await withRecallClock(
    async () => await notes.ask(`When does depot ${depot} open? Note it.`)
  );
  const [held] = await heldCallsOf(notes.person.api.chats, notes.chat.id);
  if (held === undefined) {
    throw new Error("Nothing was held");
  }
  return { ...notes, held, title };
};

/** The App writes `waits` lists, by ID, or the code that refused their read. */
const writes = (waits: ChatWaits): string[] | string => {
  const read = waitingOf(waits, "appWrite");
  return "found" in read
    ? read.found.map(({ id }) => id)
    : (read.refused?.code ?? "");
};

/** `notes`' person confirming `held`, exactly as it was shown to them: how it went. */
const confirmedAsShown = async ({
  person,
  chat,
  held,
}: Awaited<ReturnType<typeof heldNote>>) =>
  await outcome(
    person.api.chats.confirmHeldCall(chat.id, held.id, held.requestHash)
  );

/** A code step searching `binding`'s mail, then writing a note titled `title`. */
const searchesThenWrites = (
  app: string,
  release: Release,
  binding: string,
  title: string
) =>
  codeStep(
    `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "mail.search", input: { query: "invoice" } });
      return await tools.appsCall({ app: ${JSON.stringify(app)}, request: JSON.parse(${JSON.stringify(
        callOf(release, "notes.create", { title })
      )}) });`
  );

/** A code step reading `read`'s notes, then writing a note to the chat's own App. */
const copiesNotes =
  (read: Awaited<ReturnType<typeof liveNotes>>, title: string) =>
  (app: string, release: Release) => [
    codeStep(
      `await tools.appsCall({ app: ${JSON.stringify(read.app)}, request: JSON.parse(${JSON.stringify(
        callOf(read.release, "notes.titles", {})
      )}) });
        return await tools.appsCall({ app: ${JSON.stringify(app)}, request: JSON.parse(${JSON.stringify(
          callOf(release, "notes.create", { title })
        )}) }).catch(error => ({ refused: error.message }));`
    ),
    says("Done."),
  ];

describe("App writes held in one chat", () => {
  it(
    "holds an App write after a web search, even after compaction and search being disabled",
    slow,
    async () => {
      const notes = await notesChat(() => [
        toolStep("webSearch", { queries: ["Amsterdam weather"] }),
        says("Sunny."),
      ]);
      const object = chatObjectOf(notes.chats.stub, notes.chat.id);
      await chooseOwnAi();
      const restore = await setObjectEnv(object, {
        RUNTIME_PROFILE: "cloudflare",
        CONNECT: testBinding("SEARCH_CONNECT"),
      });
      try {
        await notes.ask("Amsterdam weather");
      } finally {
        await restore();
      }
      const smallModel = "mistral/voxtral-small-latest";
      const provider = await fakeProviderFor(
        [model, smallModel],
        ...Array.from({ length: 12 }, () => says("Noted."))
      );
      for (let index = 0; index < 6; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each question extends this chat's history
        await askIn(notes.chats.stub, notes.chat.id, {
          text: "long words ".repeat(2600),
          model: smallModel,
        });
      }
      expect(
        provider.requests.some(({ body }) =>
          JSON.stringify(body).includes("context summarization assistant")
        )
      ).toBeTruthy();
      await fakeProvider(
        writesNote(notes.app, notes.release, "Forecast"),
        says("It waits for you.")
      );
      await notes.ask("Write a note.");
      const held = await heldCallsOf(notes.person.api.chats, notes.chat.id);
      expect({
        calls: held.map((call) => call.function),
        written: await notes.titles(),
      }).toStrictEqual({ calls: ["notes.create"], written: [] });
    }
  );

  it(
    "holds an App write after a page the person named was opened, without a search",
    slow,
    async () => {
      const notes = await notesChat((app, release) => [
        toolStep("openPage", { page: "shop.example.com/prices" }),
        writesNote(app, release, "Prices"),
        says("It waits for you."),
      ]);
      const object = chatObjectOf(notes.chats.stub, notes.chat.id);
      await chooseOwnAi();
      const restore = await setObjectEnv(object, {
        RUNTIME_PROFILE: "cloudflare",
        CONNECT: testBinding("SEARCH_CONNECT"),
      });
      try {
        await notes.ask("Note the prices on shop.example.com/prices");
      } finally {
        await restore();
      }
      const held = await heldCallsOf(notes.person.api.chats, notes.chat.id);
      expect({
        calls: held.map((call) => call.function),
        written: await notes.titles(),
      }).toStrictEqual({ calls: ["notes.create"], written: [] });
    }
  );

  it("keep the order asked, held in the same millisecond too: each later than the one before", async () => {
    const { userId } = await signedInApi(idp, "user");
    const chats = await personalChatsOf(userId);
    const { chat } = await chats.newChat();
    const now = Date.now();
    const object = chatObjectOf(chats.stub, chat.id);
    const holdOf = async (title: string) =>
      await object.holdAppCall(
        userId,
        {
          agentId: chats.agent.agentId,
          appId: crypto.randomUUID(),
          function: "notes.create",
          kind: "mutation",
          request: title,
          requestHash: await sha256Hex(title),
        },
        now
      );
    const first = await holdOf("first");
    const second = await holdOf("second");
    const listed = await object.heldAppCalls(userId, "web", now);

    expect({
      later: second.heldAt > first.heldAt,
      listed: listed.map(({ request }) => request),
    }).toStrictEqual({ later: true, listed: ["first", "second"] });
  });
});

describe("what a chat writes for others once it used something only its person may read", () => {
  it(
    "holds a write to an App after recalling the person's own source, runs exactly that request once when they confirm it, and still writes to their own space",
    slow,
    async () => {
      const depot = word();
      const marker = `own-${unique()}`;
      // The turn: it remembers the person's own word (their own space),
      // then writes the note (where the App's members read).
      const notes = await notesChat((app, release) => [
        toolStep("remember", {
          about: "me",
          attribute: "preference",
          value: "Dutch",
          type: "preference",
          statement: "Wants answers in Dutch",
          quote: "always want answers in Dutch",
        }),
        says(JSON.stringify({ theirs: true })),
        writesNote(app, release, marker),
        says("It waits for you."),
      ]);
      const { builder, app, release, chats, chat, ask, titles } = notes;
      await ownSource(builder.userId, `Depot ${depot} opens at seven.`);
      const said = `When does depot ${depot} open? I always want answers in Dutch.`;
      await ask(said);
      const someone = await signedInApi(idp, "builder");
      const [held] = await heldCallsOf(builder.api.chats, chat.id);
      const request = callOf(release, "notes.create", { title: marker });
      const heldId = held?.id ?? "";
      const hash = held?.requestHash ?? "";
      /** `who` confirming the held call for the request of `requestHash`. */
      const confirms = async (
        who: Awaited<ReturnType<typeof signedInApi>>,
        requestHash: string
      ) =>
        await outcome(
          who.api.chats.confirmHeldCall(chat.id, heldId, requestHash)
        );
      const before = await titles();
      const tries = {
        someoneElse: await confirms(someone, hash),
        anotherRequest: await confirms(
          builder,
          await sha256Hex(
            callOf(release, "notes.create", { title: "Something else" })
          )
        ),
      };
      const afterTries = await titles();
      const confirmed = await confirms(builder, hash);
      const replayed = await confirms(builder, hash);
      const own = personalBrainOf(
        inJurisdiction(env, env.BRAIN_STORE),
        builder.userId
      );
      const reader = { person: builder.userId, groups: [] };
      const self = await own.ownEntity({ reader });
      const kept = await own.readMemories({ entity: self ?? "", reader });

      expect({
        answers: await answers(chats.stub, chat.id),
        held: {
          function: held?.function,
          kind: held?.kind,
          appId: held?.appId,
          request: held?.request,
          requestHash: held?.requestHash,
        },
        before,
        tries,
        afterTries,
        confirmed,
        replayed,
        after: await titles(),
        waiting: await heldCallsOf(builder.api.chats, chat.id),
        // Their own memory was kept without a question.
        remembered: kept.memories.length > 0,
      }).toStrictEqual({
        answers: ["held"],
        held: {
          function: "notes.create",
          kind: "mutation",
          appId: app,
          request,
          requestHash: await sha256Hex(request),
        },
        before: [],
        tries: {
          // Not their chat: as if there were none.
          someoneElse: "agent.chat_not_found",
          anotherRequest: "agent.held_call_not_found",
        },
        afterTries: [],
        confirmed: "ok",
        replayed: "agent.held_call_not_found",
        after: [marker],
        waiting: [],
        remembered: true,
      });
      // Marked once, held once, confirmed once, each recorded.
      await eventsOf("chat.private_read", chat.id, 1);
      // Held once, by the agent's call that holds it, naming the hold.
      const logged = await allEvents();
      expect(
        logged.filter(
          ({ action, detail }) =>
            action === "agent.call" &&
            detail.method === "apps.call" &&
            detail.held === heldId
        )
      ).toHaveLength(1);
      await eventsOf("chat.app_call.confirmed", chat.id, 1);
      const [ended] = await eventsOf("chat.app_call.ended", chat.id, 1);
      expect(ended?.detail.outcome).toBe("ok");
    }
  );

  it.each(["passage", "skill"])(
    "holds a write for confirmation after reading a previous turn’s team %s, and writes once confirmed",
    slow,
    async (source) => {
      const depot = word();
      const marker = word();
      const notes = await notesChat((app, release) => [
        ...(source === "skill"
          ? [toolStep("skillsSelect", { task: depot })]
          : []),
        says("Found it."),
        writesNote(app, release, marker),
        says("Waiting."),
      ]);
      const { admin, person, chats, chat, ask, titles } = notes;
      const team = await newTeam(admin, [person]);
      if (source === "skill") {
        const saved = await person.api.skills.save(
          `---\nname: ${depot}\ndescription: Check depot ${marker}\n---\nSteps for ${depot}`
        );
        const share = await person.api.skills.share(depot, saved.version, {
          team,
        });
        await admin.api.skills.approve(share.id);
        await person.api.skills.remove(depot);
      } else {
        await addSource(env, {
          source: { producer: "upload", id: crypto.randomUUID() },
          change: crypto.randomUUID(),
          text: `Depot ${depot} opens at ${marker}.`,
          readers: { kind: "team", teamId: team },
        });
      }
      await ask(`When does depot ${depot} open?`);
      expect(JSON.stringify(chats.provider.requests.at(-1)?.body)).toContain(
        marker
      );
      await ask("Thanks!");
      await expect(answers(chats.stub, chat.id)).resolves.toStrictEqual([
        "held",
      ]);
      const [held] = await heldCallsOf(person.api.chats, chat.id);
      await expect(titles()).resolves.toStrictEqual([]);
      await person.api.chats.confirmHeldCall(
        chat.id,
        held?.id ?? "",
        held?.requestHash ?? ""
      );
      await expect(titles()).resolves.toStrictEqual([marker]);
      await eventsOf("chat.private_read", chat.id, 1);
    }
  );

  it(
    "checks a held App input after restart against its own reads even after another team recall",
    slow,
    async () => {
      const depot = word();
      const later = word();
      const marker = word();
      const notes = await notesChat((app, release) => [
        writesNote(app, release, depot),
        says("Please confirm."),
        says("Found it."),
      ]);
      const { admin, person, chats, chat, ask, titles } = notes;
      await ownSource(person.userId, `Depot ${depot} opens at seven.`);
      await ask(`Note the opening time of depot ${depot}.`);
      const [held] = await heldCallsOf(person.api.chats, chat.id);
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: crypto.randomUUID(),
        text: `${later} belongs to ${marker}.`,
        readers: { kind: "team", teamId: await newTeam(admin, [person]) },
      });
      await ask(`Who owns "${later}"?`);
      expect(JSON.stringify(chats.provider.requests.at(-1)?.body)).toContain(
        marker
      );
      await evictDurableObject(chatObjectOf(chats.stub, chat.id));
      await person.api.chats.confirmHeldCall(
        chat.id,
        held?.id ?? "",
        held?.requestHash ?? ""
      );
      await expect(titles()).resolves.toStrictEqual([depot]);
    }
  );

  it(
    "confirms a code recall into a team-gated App only while the person remains on the team",
    slow,
    async () => {
      const depot = word();
      const fact = `Depot ${depot} opens at seven.`;
      const notes = await notesChat((app, release) => [
        codeStep(`const pack = await tools.brainRecall({ question: "${depot}", budget: {tokens: 500} });
        return await tools.appsCall({app: "${app}", request: {...JSON.parse(${JSON.stringify(callOf(release, "notes.create", { title: "" }))}), args: {title: pack.items[0].text}}});`),
        writesNote(app, release, "Another copy"),
        says("Waiting."),
      ]);
      const { admin, person, app, chats, chat, ask, titles } = notes;
      const teamId = teamIdSchema.parse(await newTeam(admin, [person]));
      await requestGranted(idp, person, {
        subject: { type: "app", appId: app },
        object: { type: "platform", teams: [teamId] },
        actions: ["brain"],
        binding: "TEAM_BRAIN",
      });
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: crypto.randomUUID(),
        text: fact,
        readers: { kind: "team", teamId },
      });
      await ask("Hi!");
      await expect(answers(chats.stub, chat.id)).resolves.toStrictEqual([
        "held",
        "held",
      ]);
      const [first, second] = await heldCallsOf(person.api.chats, chat.id);
      await person.api.chats.confirmHeldCall(
        chat.id,
        first?.id ?? "",
        first?.requestHash ?? ""
      );
      await expect(titles()).resolves.toStrictEqual([fact]);
      const removed = await callAuth(
        "/organization/remove-team-member",
        admin.session,
        { teamId, userId: person.userId }
      );
      expect(removed.ok).toBeTruthy();
      await expect(
        outcome(
          person.api.chats.confirmHeldCall(
            chat.id,
            second?.id ?? "",
            second?.requestHash ?? ""
          )
        )
      ).resolves.toBe("permission.denied");
    }
  );

  it(
    "writes immediately when the only personal context is the self-profile",
    slow,
    async () => {
      const marker = `profile-${unique()}`;
      const notes = await notesChat((app, release) => [
        writesNote(app, release, marker),
        says("Written."),
      ]);
      const { builder, chats, chat, ask, titles } = notes;
      // What they said about themselves: their profile, from their own store.
      const statement = `Leads the ${word()} depot`;
      await rememberAs(env, builder.userId, {
        change: crypto.randomUUID(),
        about: { kind: "person", own: true },
        type: "fact",
        statement,
        quote: statement,
      });

      // A question whose words nothing of theirs holds.
      await ask(`Add a note about the ${word()} keys.`);

      expect({
        answers: await answers(chats.stub, chat.id),
        handed: JSON.stringify(
          chats.provider.requests.map(({ body }) => body)
        ).includes(statement),
        marked: await chatObjectOf(chats.stub, chat.id).isPrivateRead(),
        after: await titles(),
      }).toStrictEqual({
        answers: ["written"],
        handed: true,
        marked: false,
        after: [marker],
      });
    }
  );

  it(
    "holds App writes when search returns a fact also in the self-profile",
    slow,
    async () => {
      const builder = await signedInApi(idp, "builder");
      const { app, release } = await liveNotes(builder);
      const made = { id: await keptAgent() };
      const markers = [`own-${unique()}`, `made-${unique()}`];
      const provider = await fakeProvider(
        writesNote(app, release, markers[0] ?? ""),
        says("It waits for you."),
        writesNote(app, release, markers[1] ?? ""),
        says("It waits for you.")
      );
      const depot = word();
      const statement = `Leads the ${depot} depot`;
      await rememberAs(env, builder.userId, {
        change: crypto.randomUUID(),
        about: { kind: "person", own: true },
        type: "fact",
        statement,
        quote: statement,
      });
      const stub = workspace(env, personalWorkspaceId(builder.userId));
      const outcomes = [];
      for (const agentId of [chatAgentId, made.id]) {
        // Granted the App alone: the Brain needs no grant.
        // oxlint-disable-next-line no-await-in-loop -- one agent after another
        await requestGranted(idp, builder, {
          subject: { type: "agent", agentId },
          object: { type: "app", appId: app },
          actions: ["read", "write"],
          binding: "NOTES",
        });
        // oxlint-disable-next-line no-await-in-loop -- one agent after another
        const chat = await stub.createChat("Questions", builder.userId);
        const before = provider.requests.length;
        // oxlint-disable-next-line no-await-in-loop -- one agent after another
        await askIn(stub, chat.id, {
          text: `Add a note about who leads the ${depot} depot.`,
          model,
        });
        // oxlint-disable-next-line no-await-in-loop -- one agent after another
        await eventsOf("chat.private_read", chat.id, 1);
        outcomes.push({
          // oxlint-disable-next-line no-await-in-loop -- one agent after another
          answers: await answers(stub, chat.id),
          handed: JSON.stringify(
            provider.requests.slice(before).map(({ body }) => body)
          ).includes(statement),
        });
      }

      expect({
        outcomes,
        after: await noteTitles(builder.userId, app, release),
      }).toStrictEqual({
        outcomes: [
          { answers: ["held"], handed: true },
          { answers: ["held"], handed: true },
        ],
        after: [],
      });
    }
  );

  it(
    "holds an App write when searchBrain finds an older fact outside the profile budget",
    slow,
    async () => {
      const depot = word();
      const marker = `searched-${unique()}`;
      const { builder, chats, chat, ask, titles } = await notesChat(
        (app, release) => [
          toolStep("searchBrain", { question: depot }),
          writesNote(app, release, marker),
          says("It waits for you."),
        ]
      );
      const older = `Leads the ${depot} depot`;
      // The newer statements alone exceed the profile budget.
      const newer = [
        "Works in finance.",
        "Runs the office.",
        "Manages payroll.",
      ];
      for (const statement of [
        older,
        ...newer.map((fact) => `${fact} `.repeat(24).trim()),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- newest last
        await rememberAs(env, builder.userId, {
          change: crypto.randomUUID(),
          about: { kind: "person", own: true },
          type: "fact",
          statement,
          quote: statement,
        });
      }
      await ask("Hello.");
      const sent = chats.provider.requests.map(({ body }) =>
        JSON.stringify(body)
      );
      expect({
        newest: sent[0]?.includes("Manages payroll."),
        before: sent[0]?.includes(older),
        searched: sent.at(-1)?.includes(older),
        answers: await answers(chats.stub, chat.id),
        after: await titles(),
      }).toStrictEqual({
        newest: true,
        before: false,
        searched: true,
        answers: ["held"],
        after: [],
      });
      await eventsOf("chat.private_read", chat.id, 1);
    }
  );

  it(
    "keeps the self-profile, the chat not marked, even when company passages fill the recall budget",
    slow,
    async () => {
      const notes = await notesChat(() => [says("Noted.")]);
      const { builder, chats, chat, ask } = notes;
      // Company passages that fill the turn's budget on their own.
      const filler = word();
      const sentence = (index: number) =>
        `The ${filler} procedure step ${index} says that every ${filler} case is checked by two people before it is closed and archived in the register.`;
      for (let source = 0; source < 6; source += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await sharedSource(
          Array.from({ length: 120 }, (_, index) =>
            sentence(source * 1000 + index)
          ).join(" ")
        );
      }
      const statement = `Works in the ${word()} office`;
      await rememberAs(env, builder.userId, {
        change: crypto.randomUUID(),
        about: { kind: "person", own: true },
        type: "fact",
        statement,
        quote: statement,
      });

      await ask(`Add a note about what the ${filler} procedure says.`);

      expect({
        handed: JSON.stringify(
          chats.provider.requests.map(({ body }) => body)
        ).includes(statement),
        marked: await chatObjectOf(chats.stub, chat.id).isPrivateRead(),
      }).toStrictEqual({
        handed: true,
        marked: false,
      });
    }
  );

  it(
    "writes at once while the chat read nothing of the person's own, and holds every write after a turn that did, also from a turn that recalls nothing",
    slow,
    async () => {
      const depot = word();
      const first = `first-${unique()}`;
      const later = `later-${unique()}`;
      const notes = await notesChat((app, release) => [
        writesNote(app, release, first),
        says("Written."),
        says("Seven."),
        writesNote(app, release, later),
        says("It waits for you."),
      ]);
      const { builder, chats, chat, ask, titles } = notes;
      await ownSource(builder.userId, `Depot ${depot} opens at seven.`);
      // Finds nothing of theirs: written at once.
      await ask(`Add a note about the ${word()} keys.`);
      const unmarked = await titles();
      // Recalls their own source, writes nothing.
      await ask(`When does depot ${depot} open?`);
      // Recalls nothing, and writes what the model may still hold.
      await ask(`Add a note about the ${word()} locks.`);
      const [held] = await heldCallsOf(builder.api.chats, chat.id);
      const declined = await outcome(
        builder.api.chats.declineHeldCall(chat.id, held?.id ?? "")
      );
      const confirmedAfter = await outcome(
        builder.api.chats.confirmHeldCall(
          chat.id,
          held?.id ?? "",
          held?.requestHash ?? ""
        )
      );

      expect({
        answers: await answers(chats.stub, chat.id),
        unmarked,
        declined,
        confirmedAfter,
        after: await titles(),
      }).toStrictEqual({
        answers: ["written", "held"],
        unmarked: [first],
        declined: "ok",
        confirmedAfter: "agent.held_call_not_found",
        // Declined: never written.
        after: [first],
      });
    }
  );

  it(
    "writes after personal instructions but holds a write in the same script as a personal skill read",
    slow,
    async () => {
      const title = `mine-${unique()}`;
      const skill = word();
      const notes = await notesChat((app, release) => [
        writesNote(app, release, title),
        says("Written."),
        codeStep(
          `await tools.skillsRead({ skill: { scope: "person", name: ${JSON.stringify(skill)}, version: 1 } });
           const request = JSON.parse(${JSON.stringify(callOf(release, "notes.create", { title: skill }))});
           return await tools.appsCall({ app: ${JSON.stringify(app)}, request });`
        ),
        says("It waits for you."),
      ]);
      const { person, chats, chat, titles } = notes;
      await saveInstructions(
        person.api,
        { scope: "person", personId: person.userId },
        `Call me ${unique()}.`
      );
      await person.api.skills.save(
        `---\nname: ${skill}\ndescription: How to note ${skill}\n---\nSteps for ${skill}`
      );
      await notes.ask("Add a note.");
      await notes.ask("Use my skill to add another note.");
      const [held] = await heldCallsOf(person.api.chats, chat.id);
      expect({
        answers: await answers(chats.stub, chat.id),
        after: await titles(),
      }).toStrictEqual({
        answers: ["written", "held"],
        after: [title],
      });
      await person.api.chats.declineHeldCall(chat.id, held?.id ?? "");
    }
  );

  it(
    "holds a write after reading a file attached to the chat, in the same script and in a later turn",
    slow,
    async () => {
      const notes = await notesChat((app, release) => [
        codeStep(
          `const [file] = await tools.chatFiles();
            await tools.chatReadFile({ id: file.id });
            return await tools.appsCall({ app: ${JSON.stringify(app)}, request: JSON.parse(${JSON.stringify(
              callOf(release, "notes.create", { title: `file-${unique()}` })
            )}) });`
        ),
        says("It waits for you."),
        writesNote(app, release, `later-${unique()}`),
        says("It waits for you."),
      ]);
      const { person, chats, chat, titles } = notes;
      const file = await person.api.chats.attachFile(chat.id, {
        name: "notes.md",
        bytes: new TextEncoder().encode(`# Mine ${unique()}`),
      });
      await askIn(chats.stub, chat.id, {
        text: `Note what my ${word()} file says.`,
        model,
        files: [file.id],
      });
      const [held] = await heldCallsOf(person.api.chats, chat.id);
      await person.api.chats.declineHeldCall(chat.id, held?.id ?? "");
      await notes.ask("Add another note.");

      expect({
        answers: await answers(chats.stub, chat.id),
        after: await titles(),
        // The file is their own: nothing here only they may read.
        marked: await chatObjectOf(chats.stub, chat.id).isPrivateRead(),
      }).toStrictEqual({
        answers: ["held", "held"],
        after: [],
        marked: false,
      });
    }
  );

  it(
    "holds a write after a recall that handed over an upload everyone may read",
    slow,
    async () => {
      const depot = word();
      const notes = await notesChat((app, release) => [
        writesNote(app, release, `upload-${unique()}`),
        says("It waits for you."),
      ]);
      await sharedSource(`${depot} opens at nine.`);
      await notes.ask(`When does ${depot} open?`);

      expect({
        answers: await answers(notes.chats.stub, notes.chat.id),
        after: await notes.titles(),
      }).toStrictEqual({ answers: ["held"], after: [] });
    }
  );

  it(
    "holds a write after an answer read through the person's own mailbox, in the same code step, and after one read through a shared mailbox everyone may use, which marks no chat private",
    slow,
    async () => {
      const ownTitle = `own-mail-${unique()}`;
      const sharedTitle = `shared-mail-${unique()}`;
      // One chat at a time: the fake provider answers the last one made.
      const own = await notesChat((app, release) => [
        searchesThenWrites(app, release, "MYMAIL", ownTitle),
        says("It waits for you."),
      ]);
      const mine = await appConnection([], mailWithSearch, {
        name: "mail_own",
        owner: own.person.userId,
      });
      await requestGranted(idp, own.admin, {
        subject: own.chats.agent,
        object: { type: "connection", connectionId: mine.id },
        actions: ["mail.search"],
        binding: "MYMAIL",
      });
      await own.ask(`Find the ${word()} invoice and note it.`);
      const shared = await notesChat((app, release) => [
        searchesThenWrites(app, release, "MAIL", sharedTitle),
        says("Written."),
      ]);
      const company = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      await requestGranted(idp, shared.admin, {
        subject: shared.chats.agent,
        object: { type: "connection", connectionId: company.id },
        actions: ["mail.search"],
        binding: "MAIL",
      });
      await shared.ask(`Find the ${word()} invoice and note it.`);

      expect({
        own: await answers(own.chats.stub, own.chat.id),
        ownTitles: await own.titles(),
        shared: await answers(shared.chats.stub, shared.chat.id),
        sharedTitles: await shared.titles(),
        sharedPrivate: await chatObjectOf(
          shared.chats.stub,
          shared.chat.id
        ).isPrivateRead(),
      }).toStrictEqual({
        own: ["held"],
        ownTitles: [],
        shared: ["held"],
        sharedTitles: [],
        sharedPrivate: false,
      });
      await eventsOf("chat.private_read", own.chat.id, 1);
    }
  );

  it(
    "lets a hold lapse after a day: it is no longer listed or confirmable, its request is emptied and its end recorded",
    slow,
    async () => {
      const notes = await heldNote();
      const { person, chats, chat, held, titles } = notes;
      // Read a day and a moment later: the hold lapses on that read.
      const object = chatObjectOf(chats.stub, chat.id);
      const later = await object.heldAppCalls(
        person.userId,
        "web",
        Date.now() + heldStartMs + 1
      );
      const kept = await runInDurableObject(object, (_instance, state) =>
        state.storage.sql
          .exec<{
            status: string;
            request: string | null;
          }>("SELECT status, request FROM held_app_calls WHERE id = ?", held.id)
          .toArray()
      );

      expect({
        later,
        now: await heldCallsOf(person.api.chats, chat.id),
        confirmed: await confirmedAsShown(notes),
        kept,
        after: await titles(),
      }).toStrictEqual({
        later: [],
        now: [],
        confirmed: "agent.held_call_not_found",
        kept: [{ status: "lapsed", request: null }],
        after: [],
      });
      await eventsOf("chat.app_call.lapsed", chat.id, 1);
    }
  );

  it(
    "checks again at confirming whether the agent may still write, the person may still use the App, and is still a member: none of them runs",
    slow,
    async () => {
      const revoked = await heldNote();
      await revoked.admin.api.permissions.revoke(revoked.grant);
      const roleLost = await heldNote({ asMember: true });
      await roleLost.builder.api.apps.members.remove(roleLost.app, {
        type: "person",
        id: roleLost.person.userId,
      });
      const left = await heldNote();
      const comeBack = await leave(left.person.userId);
      try {
        expect({
          revoked: await confirmedAsShown(revoked),
          revokedTitles: await revoked.titles(),
          roleLost: await confirmedAsShown(roleLost),
          roleLostTitles: await roleLost.titles(),
          left: await confirmedAsShown(left),
          leftTitles: await left.titles(),
        }).toStrictEqual({
          revoked: "permission.denied",
          revokedTitles: [],
          // Answered as an App they can't see at all.
          roleLost: "app.not_found",
          roleLostTitles: [],
          left: "permission.person_inactive",
          leftTitles: [],
        });
      } finally {
        await comeBack();
      }
    }
  );

  it(
    "takes exactly one of a confirm and a decline sent at once, and runs the write at most once",
    slow,
    async () => {
      const notes = await heldNote();
      const { person, chat, held, title, titles } = notes;
      const [confirm, decline] = await Promise.all([
        confirmedAsShown(notes),
        outcome(person.api.chats.declineHeldCall(chat.id, held.id)),
      ]);
      const after = await titles();

      expect([confirm, decline].filter((each) => each === "ok")).toStrictEqual([
        "ok",
      ]);
      expect([confirm, decline]).toContain("agent.held_call_not_found");
      expect(after).toStrictEqual(confirm === "ok" ? [title] : []);
    }
  );

  it(
    "holds a write to a second App after querying an App that had Brain team grants",
    slow,
    async () => {
      const builder = await signedInApi(idp, "builder");
      const admin = await signedInApi(idp, "admin");
      const source = await liveNotes(builder);
      const team = teamIdSchema.parse(await newTeam(admin, [builder]));
      const grant = await requestGranted(idp, builder, {
        subject: { type: "app", appId: source.app },
        object: { type: "platform", teams: [team] },
        actions: ["brain"],
        binding: "TEAM_BRAIN",
      });
      // Revoking future reads leaves whatever the App could already
      // have stored under the original team restriction.
      await admin.api.permissions.revoke(grant);
      const notes = await notesChat(copiesNotes(source, word()), { builder });
      await requestGranted(idp, builder, {
        subject: notes.chats.agent,
        object: { type: "app", appId: source.app },
        actions: ["read"],
        binding: "READ_NOTES",
      });
      await notes.ask("Hi!");
      await expect(
        heldCallsOf(builder.api.chats, notes.chat.id)
      ).resolves.toHaveLength(1);
      await expect(notes.titles()).resolves.toStrictEqual([]);
    }
  );

  it(
    "holds a write after an App's answer when the App may read through a mailbox, the person's own, a team's or everyone's, and not when it holds only its own data",
    slow,
    async () => {
      const ownTitle = `inbox-${unique()}`;
      const plainTitle = `plain-${unique()}`;
      const teamTitle = `team-${unique()}`;
      const companyTitle = `company-${unique()}`;
      const [builder, admin] = await Promise.all([
        signedInApi(idp, "builder"),
        signedInApi(idp, "admin"),
      ]);
      const inbox = await liveNotes(builder);
      const plain = await liveNotes(builder);
      const teamed = await liveNotes(builder);
      const company = await liveNotes(builder);
      const mine = await appConnection([], mailWithSearch, {
        name: "mail_own",
        owner: builder.userId,
      });
      const everyones = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      await requestGranted(idp, builder, {
        subject: { type: "app", appId: inbox.app },
        object: { type: "connection", connectionId: mine.id },
        actions: ["mail.search"],
        binding: "MAIL",
      });
      await requestGranted(idp, builder, {
        subject: { type: "app", appId: company.app },
        object: { type: "connection", connectionId: everyones.id },
        actions: ["mail.search"],
        binding: "MAIL",
      });
      const team = await appConnection([], mailWithSearch);
      await chooseAudience(admin.api, team.id, {
        kind: "team",
        teamId: await newTeam(admin, [builder]),
      });
      await requestGranted(idp, builder, {
        subject: { type: "app", appId: teamed.app },
        object: { type: "connection", connectionId: team.id },
        actions: ["mail.search"],
        binding: "MAIL",
      });
      /** A chat of the builder's that may read `read`, asked to copy from it. */
      const copiesFrom = async (
        read: Awaited<ReturnType<typeof liveNotes>>,
        title: string
      ) => {
        // One chat at a time: the fake provider answers the last one made.
        const notes = await notesChat(copiesNotes(read, title), {
          builder,
        });
        await requestGranted(idp, builder, {
          subject: notes.chats.agent,
          object: { type: "app", appId: read.app },
          actions: ["read"],
          binding: "INBOX",
        });
        await notes.ask(`Copy the ${word()} note.`);
        return notes;
      };
      const own = await copiesFrom(inbox, ownTitle);
      const ofPlain = await copiesFrom(plain, plainTitle);
      const ofTeam = await copiesFrom(teamed, teamTitle);
      const ofCompany = await copiesFrom(company, companyTitle);

      expect({
        own: await answers(own.chats.stub, own.chat.id),
        ownTitles: await own.titles(),
        plain: await answers(ofPlain.chats.stub, ofPlain.chat.id),
        plainTitles: await ofPlain.titles(),
        team: await answers(ofTeam.chats.stub, ofTeam.chat.id),
        teamTitles: await ofTeam.titles(),
        company: await answers(ofCompany.chats.stub, ofCompany.chat.id),
        companyTitles: await ofCompany.titles(),
        companyPrivate: await chatObjectOf(
          ofCompany.chats.stub,
          ofCompany.chat.id
        ).isPrivateRead(),
      }).toStrictEqual({
        own: ["held"],
        ownTitles: [],
        plain: ["written"],
        plainTitles: [plainTitle],
        team: ["held"],
        teamTitles: [],
        company: ["held"],
        companyTitles: [],
        companyPrivate: false,
      });
    }
  );

  it(
    "holds a marked chat's write to an App in a chat app's direct message, for its card there alone: Grasp neither lists nor decides it, and nothing is written",
    slow,
    async () => {
      const depot = word();
      const title = `teams-${unique()}`;
      const notes = await notesChat((app, release) => [
        writesNote(app, release, title),
        says("It waits for you on the card."),
      ]);
      const { person, chats, titles } = notes;
      await ownSource(person.userId, `Depot ${depot} opens at seven.`);
      const { chatId, object: direct } = await conversationTurn(
        person.userId,
        `When does depot ${depot} open? Note it.`,
        { kind: "direct" }
      );
      const [held] = await direct.heldAppCalls(
        person.userId,
        "teams",
        Date.now()
      );

      const tries = {
        listed: await outcome(heldCallsOf(person.api.chats, chatId)),
        confirmed: await outcome(
          person.api.chats.confirmHeldCall(
            chatId,
            held?.id ?? "",
            held?.requestHash ?? ""
          )
        ),
        declined: await outcome(
          person.api.chats.declineHeldCall(chatId, held?.id ?? "")
        ),
      };
      const stillHeld = await direct.heldAppCalls(
        person.userId,
        "teams",
        Date.now()
      );

      expect({
        answers: await answers(chats.stub, chatId),
        // A chat app's conversation is no chat in Grasp (GRA-1919): its
        // holds are listed and decided on its card alone.
        ...tries,
        stillHeld: stillHeld.map(({ id }) => id),
        after: await titles(),
      }).toStrictEqual({
        answers: ["held"],
        listed: "agent.chat_not_found",
        confirmed: "agent.chat_not_found",
        declined: "agent.chat_not_found",
        stillHeld: [held?.id],
        after: [],
      });
    }
  );

  it(
    "is marked by the answer of a write through the person's own mailbox they approved, as it comes back into the step",
    slow,
    async () => {
      const title = `after-send-${unique()}`;
      const notes = await notesChat((app, release) => [
        codeStep(
          `return await tools.connectionsCall({ connection: "MYMAIL", action: "mail.send", input: ${JSON.stringify(
            { to: "ben@acme.test", subject: "Invoice" }
          )} });`
        ),
        says("Sent."),
        writesNote(app, release, title),
        says("It waits for you."),
      ]);
      const { admin, person, chats, chat, ask, titles } = notes;
      const mine = await appConnection([], mailWithSearch, {
        name: "mail_own",
        owner: person.userId,
      });
      await requestGranted(idp, admin, {
        subject: chats.agent,
        object: { type: "connection", connectionId: mine.id },
        actions: ["mail.send"],
        binding: "MYMAIL",
      });
      let markedWhileHeld: boolean | undefined;
      const answer = await askHolding(
        person,
        { id: chats.id, stub: chats.stub, chat, provider: chats.provider },
        ask("Send ben@acme.test the invoice."),
        async ({ held: [sent] }) => {
          markedWhileHeld = await chatObjectOf(
            chats.stub,
            chat.id
          ).isPrivateRead();
          await person.api.chats.decide(chat.id, [
            {
              id: sent?.id ?? "",
              decision: "approve",
              inputHash: sent?.inputHash ?? "",
            },
          ]);
        }
      );
      const marked = await chatObjectOf(chats.stub, chat.id).isPrivateRead();
      await ask(`Note what became of the ${word()} invoice.`);
      const results = await codeResults(chats.stub, chat.id);

      expect({
        markedWhileHeld,
        answer,
        sent: await mine.did(),
        marked,
        // The next write to an App waits for the person.
        last: answeredSchema.safeParse(
          returnedOf(results.at(-1)?.text ?? returnedText({}))
        ).data,
        after: await titles(),
      }).toMatchObject({
        markedWhileHeld: false,
        answer: "Sent.",
        sent: {
          calls: 1,
          sent: [{ to: "ben@acme.test", subject: "Invoice" }],
        },
        marked: true,
        last: { held: {} },
        after: [],
      });
    }
  );

  it(
    "is marked by a memory of the person's own store the recall hands over, not only a passage",
    slow,
    async () => {
      const notes = await heldNote({ own: "memory" });

      expect({
        held: notes.held.function,
        after: await notes.titles(),
      }).toStrictEqual({ held: "notes.create", after: [] });
    }
  );

  it(
    "refuses a chat grant when the App's source cannot be verified",
    slow,
    async () => {
      const builder = await signedInApi(idp, "builder");
      const { app } = await liveNotes(builder);
      await storedGrant(
        { type: "app", id: app },
        { type: "connection", id: crypto.randomUUID() },
        ["mail.search"],
        "MAIL"
      );
      const { agent } = await personalChatsOf(builder.userId);
      await expect(
        builder.api.permissions.request({
          subject: agent,
          object: { type: "app", appId: app },
          actions: ["read"],
          binding: "NOTES",
        })
      ).rejects.toMatchObject({ code: "app.unreadable" });
    }
  );

  it(
    "still holds a write after a private recall followed by a readable App query",
    slow,
    async () => {
      const builder = await signedInApi(idp, "builder");
      const source = await liveNotes(builder);
      const marked = await notesChat(
        copiesNotes(source, `marked-${unique()}`),
        { builder }
      );
      await requestGranted(idp, builder, {
        subject: marked.chats.agent,
        object: { type: "app", appId: source.app },
        actions: ["read"],
        binding: "SOURCE",
      });
      const depot = word();
      await ownSource(builder.userId, `Depot ${depot} opens at seven.`);
      await marked.ask(`When does depot ${depot} open? Copy the note.`);
      await expect(
        answers(marked.chats.stub, marked.chat.id)
      ).resolves.toStrictEqual(["held"]);
      await expect(marked.titles()).resolves.toStrictEqual([]);
    }
  );

  it("runs a hold confirmed twice at once exactly once", slow, async () => {
    const notes = await heldNote();
    const { title, titles } = notes;
    const tries = await Promise.all([
      confirmedAsShown(notes),
      confirmedAsShown(notes),
    ]);
    const after = await titles();

    expect({
      tries: tries.toSorted(),
      written: after.filter((each) => each === title),
    }).toStrictEqual({
      tries: ["agent.held_call_not_found", "ok"],
      written: [title],
    });
  });

  it(
    "sends a chat's held writes again as soon as their erasure check clears, without waiting for the read to be tried again",
    slow,
    async () => {
      const { person, chats, chat, held } = await heldNote();
      const object = chatObjectOf(chats.stub, chat.id);
      // The Brain away: what the chat read can't be checked against an
      // erasure, so its held writes aren't listed.
      const restore = await setObjectEnv(object, {
        BRAIN_STORE: refusingCallsOf(env.BRAIN_STORE, "erasedOf"),
      });
      const page = await followedChat(object, person.userId);
      const refusedAt = await vi.waitFor(
        () => {
          const last = page.frames.findLast(({ waits }) => waits)?.waits;
          expect(last && writes(last)).toBe("agent.erasure_unchecked");
          return last?.at ?? 0;
        },
        { timeout: 20_000, interval: 50 }
      );
      await restore();
      // Back, as the page's next read of its history finds.
      await object.history(person.userId, Number.MAX_SAFE_INTEGER);
      // A change of what waits after the one refused: read again for it,
      // not by the retry, which reads at the same change.
      const listed = await vi.waitFor(
        () => {
          const later = page.frames.findLast(
            ({ waits }) => waits !== undefined && waits.at > refusedAt
          )?.waits;
          expect(later).toBeDefined();
          return later && writes(later);
        },
        { timeout: 20_000, interval: 50 }
      );

      expect(listed).toStrictEqual([held.id]);
    }
  );

  it(
    "sends the first page of a chat's waiting holds, oldest first, and how many more wait",
    slow,
    async () => {
      const notes = await heldNote();
      const { person, chats, chat, app, held } = notes;
      const now = Date.now();
      // More holds than a page, held after the first one, in order.
      const requests = Array.from(
        { length: heldAppCallsPage },
        (_, at) => `{"at":${at + 1}}`
      );
      const hashes = await Promise.all(
        requests.map(async (request) => await sha256Hex(request))
      );
      for (const [at, request] of requests.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- held one after another
        await chatObjectOf(chats.stub, chat.id).holdAppCall(
          person.userId,
          {
            agentId: chats.agent.agentId,
            appId: app,
            function: "notes.create",
            kind: "mutation",
            request,
            requestHash: hashes[at] ?? "",
          },
          now + at + 1
        );
      }
      const waits = await waitsOf(person.api.chats, chat.id);
      const read = waitingOf(waits, "appWrite");
      const listed = "found" in read ? read.found : [];
      const ids = listed.map(({ id }) => id);

      expect({
        listed: listed.length,
        once: new Set(ids).size,
        oldestFirst: ids[0] === held.id,
        lastSent: listed.at(-1)?.request,
        more: waits.more.appWrite,
      }).toStrictEqual({
        listed: heldAppCallsPage,
        once: heldAppCallsPage,
        oldestFirst: true,
        lastSent: `{"at":${heldAppCallsPage - 1}}`,
        more: 1,
      });
    }
  );

  it(
    "is marked when only the recall's second pass, for the analysis's words, finds the person's own source",
    slow,
    async () => {
      const depot = word();
      const title = `second-pass-${unique()}`;
      const notes = await notesChat((app, release) => [
        says("Hello."),
        writesNote(app, release, title),
        says("It waits for you."),
      ]);
      const { person, chats, chat, ask, titles } = notes;
      await ownSource(person.userId, `Depot ${depot} opens at seven.`);
      // A first message: nothing before it to resolve, no analysis.
      await ask(`Hello ${word()}.`);
      // The follow-up finds nothing (thin), so its analysis is waited for,
      // and its words alone find the person's own source.
      chats.provider.analysisReplies.push(
        recallDecision("search", `When does depot ${depot} open?`)
      );
      // No word of it is in the person's own source.
      await ask(`Who keeps the ${word()} keys? Note it.`);

      expect({
        answers: await answers(chats.stub, chat.id),
        after: await titles(),
      }).toStrictEqual({ answers: ["held"], after: [] });
      await eventsOf("chat.private_read", chat.id, 1);
    }
  );

  it(
    "counts the person's own store as used whenever its finding shaped the recall: an own match the budget cut entirely still marks",
    slow,
    async () => {
      const person = await signedInApi(idp, "user");
      const depot = word();
      await ownSource(
        person.userId,
        `Depot ${depot} opens at seven. ${"The depot keeps its keys in the back office behind the counter. ".repeat(40)}`
      );
      const { pack, fromOwn } = await recallOwnedAs(env, person.userId, {
        question: `When does depot ${depot} open?`,
        budget: { tokens: 1 },
        personal: true,
      });

      expect({
        items: pack.items.length,
        memories: pack.memories.length,
        // Found, though nothing of it fits: not reported as not found.
        depotNotFound: pack.notFound.includes(depot),
        fromOwn,
      }).toStrictEqual({
        items: 0,
        memories: 0,
        depotNotFound: false,
        fromOwn: true,
      });
    }
  );

  it(
    "marks when the person's own store changes only which words are said not found: the same items, the same cut",
    slow,
    async () => {
      const person = await signedInApi(idp, "user");
      const [depot, dock, own] = [word(), word(), word()];
      // More shared passages holding two of the question's words than a
      // way lists: the own passage, holding the third alone, ranks after
      // all of them and is never packed.
      for (let copy = 0; copy < recallLimit; copy += 1) {
        // oxlint-disable-next-line no-await-in-loop -- added one after another
        await sharedSource(`${depot} ${dock} ${word()}`);
      }
      await ownSource(person.userId, `${own} ${word()} ${word()}`);
      const question = `${depot} ${dock} ${own}`;
      const budget = { tokens: turnRecallBudget.tokens };
      const { pack, fromOwn } = await recallOwnedAs(env, person.userId, {
        question,
        budget,
        personal: true,
      });
      const shared = await recallAs(env, person.userId, {
        question,
        budget,
        personal: false,
      });

      expect({
        sameItems: pack.items,
        sameCut: pack.truncated,
        ownNotFound: pack.notFound.includes(own),
        sharedOwnNotFound: shared.notFound.includes(own),
        fromOwn,
      }).toStrictEqual({
        sameItems: shared.items,
        sameCut: shared.truncated,
        ownNotFound: false,
        sharedOwnNotFound: true,
        fromOwn: true,
      });
    }
  );

  it(
    "marks when the person's own store changes only whether the pack was cut short: the same items, the same words not found",
    slow,
    async () => {
      const person = await signedInApi(idp, "user");
      const [depot, dock] = [word(), word()];
      await sharedSource(`${depot} ${dock} ${word()}`);
      // Holds one of the two words: ranks after the shared passage.
      await ownSource(person.userId, `${depot} ${word()} ${word()}`);
      const question = `${depot} ${dock}`;
      const alone = await recallAs(env, person.userId, {
        question,
        budget: { tokens: turnRecallBudget.tokens },
        personal: false,
      });
      // Room for the shared passage alone.
      const budget = { tokens: recalledTokens(alone) };
      const { pack, fromOwn } = await recallOwnedAs(env, person.userId, {
        question,
        budget,
        personal: true,
      });
      const shared = await recallAs(env, person.userId, {
        question,
        budget,
        personal: false,
      });

      expect({
        sameItems: pack.items,
        sameNotFound: pack.notFound,
        truncated: pack.truncated,
        sharedTruncated: shared.truncated,
        fromOwn,
      }).toStrictEqual({
        sameItems: shared.items,
        sameNotFound: shared.notFound,
        truncated: true,
        sharedTruncated: false,
        fromOwn: true,
      });
    }
  );

  it(
    "marks when the person's own store changes only the order of the same items: an own passage the budget leaves out still takes a rank",
    slow,
    async () => {
      const person = await signedInApi(idp, "user");
      const [one, two, three, first, second] = [
        word(),
        word(),
        word(),
        word(),
        word(),
      ];
      const telling = `${one} ${two} ${three}`;
      // By words: the shortest passage holding the three words first, then
      // more of them, as many as a way lists, so the quoted phrase's
      // passages, holding fewer words, are listed only by the phrase:
      // the shorter first, the longer second.
      await sharedSource(telling);
      for (let copy = 1; copy < recallLimit; copy += 1) {
        // oxlint-disable-next-line no-await-in-loop -- added one after another
        await sharedSource(`${telling} ${word()} ${word()}`);
      }
      await sharedSource(`${first} ${second}`);
      await sharedSource(`${first} ${second} ${word()}`);
      // Holds the three words and the question's stop word: first by
      // words, and too long for what the budget leaves when its turn comes.
      await ownSource(
        person.userId,
        `The ${telling} ${Array.from({ length: 40 }, () => word()).join(" ")}`
      );
      const question = `The ${telling} "${first} ${second}"`;
      const alone = await recallAs(env, person.userId, {
        question,
        budget: { tokens: turnRecallBudget.tokens },
        personal: false,
      });
      // Room for the phrase's shorter passage, the shortest by words and
      // the phrase's longer passage, the first three alone would hand over.
      const budget = {
        tokens: recalledTokens({ ...alone, items: alone.items.slice(0, 3) }),
      };
      const { pack, fromOwn } = await recallOwnedAs(env, person.userId, {
        question,
        budget,
        personal: true,
      });
      const shared = await recallAs(env, person.userId, {
        question,
        budget,
        personal: false,
      });
      expect({
        sameItems: inAnyOrder(pack.items),
        sameNotFound: pack.notFound,
        sameCut: pack.truncated,
        otherOrder:
          JSON.stringify(pack.items.map((item) => keyOf(item))) !==
          JSON.stringify(shared.items.map((item) => keyOf(item))),
        fromOwn,
      }).toStrictEqual({
        sameItems: inAnyOrder(shared.items),
        sameNotFound: shared.notFound,
        sameCut: shared.truncated,
        otherOrder: true,
        fromOwn: true,
      });
    }
  );

  it(
    "is not marked by an own match that changes nothing the model is handed",
    slow,
    async () => {
      const depot = word();
      const notes = await notesChat(() => [says("Noted.")]);
      const { person, chats, chat, ask } = notes;
      // As many shared passages holding the question's telling word as a
      // way lists: no passage found by stop words alone is listed after.
      for (let copy = 0; copy < recallLimit; copy += 1) {
        // oxlint-disable-next-line no-await-in-loop -- added one after another
        await sharedSource(`${depot} ${word()} ${word()}`);
      }
      // Holds the question's stop words, none of its telling words.
      await ownSource(person.userId, `What about the ${word()} ${word()}?`);
      const question = `What about the ${depot}?`;
      // The person's own store does find it, by its stop words.
      const found = await personalBrainOf(
        inJurisdiction(env, env.BRAIN_STORE),
        person.userId
      ).find({
        question,
        reader: { person: person.userId, groups: [] },
        budget: turnRecallBudget,
      });
      await ask(question);

      expect({
        ownFound: found.stopWords.length,
        marked: await chatObjectOf(chats.stub, chat.id).isPrivateRead(),
      }).toStrictEqual({
        ownFound: 1,
        marked: false,
      });
    }
  );
});

/**
 * Notes whose action keeps, as notes, what the Brain knows of the
 * entities named `name`: read by default, with no permission declared.
 */
const keepsKnownFiles = withFiles(notesFiles, {
  "server/notes.ts": `${notesFiles.files["server/notes.ts"] ?? ""}
/** Keeps as notes what the Brain knows of the entities named \`name\`. */
export const keepKnown = action({
  args: { name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { entities } = await ctx.brain.entities.find({ name: args.name });
    for (const entity of entities) {
      const card = await ctx.brain.entities.get({ entity: entity.id });
      for (const memory of card?.notes ?? []) {
        await ctx.runMutation(create, { title: memory.statement });
      }
      for (const { memories } of card?.attributes ?? []) {
        for (const memory of memories) {
          await ctx.runMutation(create, { title: memory.statement });
        }
      }
    }
    return null;
  },
});
`,
});

describe("what a chat writes after reading an App that kept what the Brain drew from outside", () => {
  it(
    "holds the write after a query of an App whose action once kept a memory drawn from a connection, and not after one that kept only an upload's",
    slow,
    async () => {
      const builder = await signedInApi(idp, "builder");
      const company = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const connected = await supplierMemory(
        { producer: "connected", id: `${company.id}/0/${"0".repeat(64)}` },
        { kind: "connection", connectionId: company.id }
      );
      const uploaded = await supplierMemory(
        { producer: "upload", id: crypto.randomUUID() },
        { kind: "everyone" }
      );
      /**
       * An App of the builder's, granted nothing, whose action kept what
       * the Brain knows of `supplier` (as its page would run it), and a
       * chat that reads its notes, then writes one of its own.
       */
      const copiesKept = async (supplier: string, title: string) => {
        const kept = await liveNotes(builder, keepsKnownFiles);
        const { result } = await callAppFunction(
          env,
          { userId: builder.userId, role: "builder", teams: [] },
          kept.app,
          callOf(kept.release, "notes.keepKnown", { name: supplier }),
          "workflow"
        );
        expect(result).toStrictEqual({ ok: true, value: null });
        // One chat at a time: the fake provider answers the last one made.
        const notes = await notesChat(copiesNotes(kept, title), { builder });
        await requestGranted(idp, builder, {
          subject: notes.chats.agent,
          object: { type: "app", appId: kept.app },
          actions: ["read"],
          binding: "KEPT",
        });
        // A question of no word runs no recall, so only the App's answer
        // can mark the chat.
        await brainWorkedNow();
        await notes.ask("?");
        return {
          kept: await noteTitles(builder.userId, kept.app, kept.release),
          answers: await answers(notes.chats.stub, notes.chat.id),
          titles: await notes.titles(),
        };
      };
      const fromConnection = await copiesKept(
        connected.supplier,
        `from-connection-${unique()}`
      );
      const uploadTitle = `from-upload-${unique()}`;
      const fromUpload = await copiesKept(uploaded.supplier, uploadTitle);

      expect({ fromConnection, fromUpload }).toStrictEqual({
        fromConnection: {
          kept: [connected.statement],
          answers: ["held"],
          titles: [],
        },
        fromUpload: {
          kept: [uploaded.statement],
          answers: ["written"],
          titles: [uploadTitle],
        },
      });
    }
  );
});

describe("what a chat writes after reading an App a workflow wrote what the Brain drew from outside into", () => {
  it(
    "holds the write after a query of an App a workflow, granted no Brain, wrote a recalled connection's passage into, its run marked as having taken in outside data and kept only as how it ended; and not after one it wrote an upload's passage into",
    slow,
    async () => {
      const builder = await signedInApi(idp, "builder");
      const acting = {
        userId: builder.userId,
        role: "builder" as const,
        teams: [],
        staff: false,
      };
      const company = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      /**
       * A fresh Notes App, a workflow of the builder's that recalls
       * `supplier` from the Brain by default and writes the first passage
       * it is handed as a note through a grant on `notes.create`, run to
       * its end; then a chat that reads the App's notes and writes one of
       * its own.
       */
      const copiesWritten = async (supplier: string, title: string) => {
        const notes = await liveNotes(builder);
        const create = await functionIdOf(notes.app, "notes.create");
        const workflow = await createWorkflowResource(
          env,
          acting,
          `recall-${unique()}`
        );
        await publishDefinition(
          env,
          acting,
          workflow.id,
          JSON.stringify({
            $schema: workflowSchemaUrl,
            args: { kind: "object", fields: { question: { kind: "string" } } },
            returns: { kind: "object", fields: { note: { kind: "string" } } },
            result: { note: { $expr: "made" } },
            // No binding to read the Brain: it reads by default.
            bindings: {
              apps: {
                notes: {
                  app: notes.app,
                  functions: { [create]: "notes.create" },
                },
              },
            },
            steps: [
              {
                id: "recalled",
                type: "call",
                brain: "brain",
                action: "recall",
                args: {
                  question: { $expr: "args.question" },
                  budget: { tokens: 800 },
                },
              },
              {
                id: "made",
                type: "call",
                app: "notes",
                function: create,
                args: { title: { $expr: "recalled.items[0].text" } },
              },
            ],
          })
        );
        await requestGranted(idp, builder, {
          subject: { type: "workflow", workflowId: workflow.id },
          object: { type: "app", appId: notes.app, function: create },
          actions: ["call"],
          binding: `NOTES_${unique().replaceAll(/\W/gu, "_").toUpperCase()}`,
        });
        // Every passage embedded before the run, so what its recall finds
        // never depends on when the clock embeds: its first item is the
        // passage the supplier's own word finds, which words find, ranked
        // above any that meaning alone finds.
        await brainWorkedNow();
        const { runId } = await builder.api.workflowResources.start(
          workflow.id,
          // By its own word alone: "Supplier" would find any other
          // supplier's too.
          {
            expected: 1,
            args: { question: supplier.replace("Supplier ", "") },
            key: unique(),
          }
        );
        const run = await vi.waitFor(
          async () => {
            const read = await builder.api.workflowResources.run(
              workflow.id,
              runId
            );
            expect(read.endedAt).not.toBeNull();
            return read;
          },
          { timeout: 30_000, interval: 100 }
        );
        const marked = await env.DB.prepare(
          "SELECT outside_data_at IS NOT NULL AS marked FROM workflow_resource_runs WHERE id = ?"
        )
          .bind(runId)
          .first<{ marked: number }>();
        // One chat at a time: the fake provider answers the last one made.
        const chat = await notesChat(copiesNotes(notes, title), { builder });
        await requestGranted(idp, builder, {
          subject: chat.chats.agent,
          object: { type: "app", appId: notes.app },
          actions: ["read"],
          binding: "WRITTEN",
        });
        // A question of no word runs no recall, so only the App's answer
        // can mark the chat.
        await chat.ask("?");
        return {
          status: run.status,
          runId,
          outsideData: marked?.marked === 1,
          written: await noteTitles(builder.userId, notes.app, notes.release),
          answers: await answers(chat.chats.stub, chat.chat.id),
          titles: await chat.titles(),
        };
      };
      // The upload's first, before the connection's passage is kept: its
      // run can recall nothing from outside, by words or by meaning.
      const uploaded = await supplierMemory(
        { producer: "upload", id: crypto.randomUUID() },
        { kind: "everyone" }
      );
      const uploadTitle = `from-upload-${unique()}`;
      const fromUpload = await copiesWritten(uploaded.supplier, uploadTitle);
      const connected = await supplierMemory(
        { producer: "connected", id: `${company.id}/0/${"0".repeat(64)}` },
        { kind: "connection", connectionId: company.id }
      );
      const fromConnection = await copiesWritten(
        connected.supplier,
        `from-connection-${unique()}`
      );
      const { runId: connectionRun, ...connection } = fromConnection;
      const { runId: _uploadRun, ...upload } = fromUpload;

      expect({
        connection,
        kept: await keptOnceHandedOver(builder.userId, connectionRun),
        upload,
      }).toStrictEqual({
        connection: {
          status: "completed",
          outsideData: true,
          written: [connected.statement],
          answers: ["held"],
          titles: [],
        },
        kept: "Workflow run completed.",
        upload: {
          status: "completed",
          outsideData: false,
          written: [uploaded.statement],
          answers: ["written"],
          titles: [uploadTitle],
        },
      });
    }
  );
});

describe("what a chat writes once its recall handed over what the Brain kept of a connection", () => {
  it(
    "holds its first write to an App, marking it as having read from outside but not in private, and holds the next too once the first was confirmed",
    slow,
    async () => {
      const first = `first-${unique()}`;
      const second = `second-${unique()}`;
      const notes = await notesChat((app, release) => [
        writesNote(app, release, first),
        says("It waits for you."),
        writesNote(app, release, second),
        says("This one waits for you too."),
      ]);
      const { person, chats, chat, ask, titles } = notes;
      const company = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const { supplier } = await supplierMemory(
        { producer: "connected", id: `${company.id}/0/${"0".repeat(64)}` },
        { kind: "connection", connectionId: company.id }
      );
      // The recall before the question finds the memory by the supplier's
      // name, and hands it over.
      await ask(`What does ${supplier} want? Note it.`);
      const object = chatObjectOf(chats.stub, chat.id);
      const marked = {
        private: await object.isPrivateRead(),
        held: await object.mustConfirmForOthers(),
      };
      const [held] = await heldCallsOf(person.api.chats, chat.id);
      const confirmed = await outcome(
        person.api.chats.confirmHeldCall(
          chat.id,
          held?.id ?? "",
          held?.requestHash ?? ""
        )
      );
      const afterFirst = await titles();
      await ask(`Note what ${supplier} wants again.`);
      const waiting = await heldCallsOf(person.api.chats, chat.id);

      expect({
        marked,
        confirmed,
        afterFirst,
        answers: await answers(chats.stub, chat.id),
        waiting: waiting.map(({ request }) => request),
        after: await titles(),
      }).toStrictEqual({
        marked: { private: false, held: true },
        confirmed: "ok",
        afterFirst: [first],
        answers: ["held", "held"],
        waiting: [callOf(notes.release, "notes.create", { title: second })],
        after: [first],
      });
    }
  );

  it(
    "confirms a write held after a prior connection was disconnected, while refusing one held before a team Brain source is revoked",
    slow,
    async () => {
      const afterDisconnect = `after-${unique()}`;
      const beforeRevoke = `revoked-${unique()}`;
      const topic = word();
      const notes = await notesChat(() => [
        // Turn 1: placeholder replaced after mail is created below.
        says("Read."),
      ]);
      const { person, admin, app, release, chat, ask, titles } = notes;
      const mail = await appConnection([], mailWithSearch, {
        owner: person.userId,
      });
      const teamId = await newTeam(admin, [person]);
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: crypto.randomUUID(),
        text: `Topic ${topic} belongs to Operations.`,
        readers: { kind: "team", teamId },
      });

      // Turn 1: read personal mail connection.
      await fakeProvider(
        codeStep(
          `return await tools.connectionsCall({connection:"${mail.id}",action:"mail.search",input:{query:"invoice"}});`
        ),
        says("Read mail.")
      );
      await ask("Check my invoice mail.");

      // Disconnect the mail connection before Turn 2.
      await connectDb()
        .prepare("UPDATE connections SET status = 'disconnected' WHERE id = ?")
        .bind(mail.id)
        .run();

      // Turn 2: turnGuard withholds the disconnected mail run; a new App write
      // held in this turn must remain confirmable.
      await fakeProvider(
        writesNote(app, release, afterDisconnect),
        says("Waiting for confirmation.")
      );
      await ask("Save an unrelated note.");
      const [firstHeld] = await heldCallsOf(person.api.chats, chat.id);
      const confirmedAfterDisconnect = await outcome(
        person.api.chats.confirmHeldCall(
          chat.id,
          firstHeld?.id ?? "",
          firstHeld?.requestHash ?? ""
        )
      );

      // Turn 3: read a team Brain source and hold a write, then revoke team
      // access before confirming -> confirm must refuse with permission.denied.
      await fakeProvider(
        writesNote(app, release, beforeRevoke),
        says("Waiting for confirmation.")
      );
      await ask(`What does ${topic} belong to? Save it.`);
      const [secondHeld] = await heldCallsOf(person.api.chats, chat.id);
      await leaveTeam(teamId, person.userId);
      const refusedAfterRevoke = await outcome(
        person.api.chats.confirmHeldCall(
          chat.id,
          secondHeld?.id ?? "",
          secondHeld?.requestHash ?? ""
        )
      );

      expect({
        confirmedAfterDisconnect,
        refusedAfterRevoke,
        written: await titles(),
      }).toStrictEqual({
        confirmedAfterDisconnect: "ok",
        refusedAfterRevoke: "permission.denied",
        written: [afterDisconnect],
      });
    }
  );

  it(
    "withholds later-turn assistant copies of a revoked Brain source before allowing new holds",
    slow,
    async () => {
      const topic = word();
      const secret = word();
      const fresh = `fresh-${unique()}`;
      const notes = await notesChat(() => [says("Ready.")]);
      const { person, admin, app, release, chat, ask, titles } = notes;
      const teamId = await newTeam(admin, [person]);
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: crypto.randomUUID(),
        text: `Topic ${topic} has code ${secret}.`,
        readers: { kind: "team", teamId },
      });

      // Turn 1: reads the team Brain source and replies with the secret.
      const provider = await fakeProvider(
        says(`The code is ${secret}.`),
        says(`Repeating from earlier: ${secret}.`),
        writesNote(app, release, fresh),
        says("Saved fresh note.")
      );
      await ask(`What is the code for ${topic}?`);
      // Turn 2 (before revocation): assistant copies the secret without reading again.
      provider.analysisReplies.push(recallDecision("skip"));
      await ask("Repeat that for me.");

      // Revoke access before Turn 3.
      await leaveTeam(teamId, person.userId);

      // Turn 3: model must not see the secret from Turn 1 or Turn 2's copy,
      // and a new clean write held in Turn 3 can be confirmed.
      const beforeTurn3 = provider.requests.length;
      provider.analysisReplies.push(recallDecision("skip"));
      await ask("Save a fresh unrelated note.");
      const turn3Requests = JSON.stringify(
        provider.requests.slice(beforeTurn3).map(({ body }) => body)
      );
      const [held] = await heldCallsOf(person.api.chats, chat.id);
      const confirmed = await outcome(
        person.api.chats.confirmHeldCall(
          chat.id,
          held?.id ?? "",
          held?.requestHash ?? ""
        )
      );

      expect({
        leakedToTurn3: turn3Requests.includes(secret),
        confirmed,
        written: await titles(),
      }).toStrictEqual({
        leakedToTurn3: false,
        confirmed: "ok",
        written: [fresh],
      });
    }
  );
});
