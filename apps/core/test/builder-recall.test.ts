import type { ChatMake, ChatPlan } from "@grasp-os/shared/chat";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { addSource, rememberAs } from "../src/brain/index.ts";
import type { SourceReaders } from "../src/brain/index.ts";
import { newTeam } from "./admin-teams.ts";
import {
  chatObjectOf,
  codeResults,
  codeStep,
  model,
  pausedReply,
  personalChatsOf,
  restartObject,
  returnedOf,
  says,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { followedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import type { ProviderReply } from "./model-provider.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// A chat that works on an App's or a workflow's draft reads the Brain as
// the company alone (`AgentScope.companyBrain`). What could go wrong:
// - The recall before a question, the model's own search or its code reads
//   what only the person or their team may, and the chat may then change no
//   draft (`agent.brain_destination_denied`), whatever it writes.
// - It does so in one way a chat comes to such work and not in another:
//   about an App or a workflow, in Plan mode, started to make one or an
//   agent, once its agent proposed a plan of one or wrote a connector's
//   draft, or once Build it made one; or in a later turn, or one that goes
//   on after a restart.
// - Its agent isn't told that it reads no further, and says what only a
//   team may read isn't there.
// - A team's skill reaches it the same way; or the person's own skills,
//   which keep nothing from being written, no longer steer it.
// - An ordinary chat loses what its person may read, one whose agent
//   proposed a plan the tool refused included.
// - A chat its reads already keep from such a write leaves its person
//   stuck: its page never hears of it, or the new chat it offers reads the
//   same again.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** A word no other test's sources hold: letters only. */
const word = () => `zq${crypto.randomUUID().replaceAll(/[^a-f]/gu, "")}`;

/** Waits for the agent's turn in `chatId` to end. */
const idle = async (person: Person, chatId: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      const { running } = await person.api.chats.summary(chatId);
      expect(running).toBeFalsy();
    },
    { timeout: 20_000 }
  );
};

/** Adds `text` to the Brain as a new source `readers` may read. */
const added = async (text: string, readers: SourceReaders): Promise<void> => {
  await addSource(env, {
    source: { producer: "upload", id: crypto.randomUUID() },
    change: crypto.randomUUID(),
    text,
    readers,
  });
};

/**
 * What the Brain holds of a new depot, each fact with its own marker: the
 * builder's own, their team's (a source, a colleague's upload and an
 * entity) and the company's.
 */
const depotOf = async (builder: Person) => {
  const [admin, colleague] = await Promise.all([
    signedInApi(idp, "admin"),
    signedInApi(idp, "user"),
  ]);
  const teamId = await newTeam(admin, [builder, colleague]);
  const depot = word();
  const markers = { own: word(), team: word(), company: word() };
  await added(`Depot ${depot} opens at ${markers.team}.`, {
    kind: "team",
    teamId,
  });
  await added(`Depot ${depot} closes at ${markers.company}.`, {
    kind: "everyone",
  });
  await rememberAs(env, builder.userId, {
    change: crypto.randomUUID(),
    about: { kind: "customer", names: [depot] },
    type: "fact",
    statement: `Depot ${depot} has the key ${markers.own}`,
    quote: `Depot ${depot} has the key ${markers.own}`,
  });
  await colleague.api.brainSources.upload(
    {
      name: `Notes ${word()}.vtt`,
      bytes: new TextEncoder().encode(
        `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nDepot ${depot} is loaded by hand.\n`
      ),
    },
    { kind: "team", teamId },
    crypto.randomUUID()
  );
  /** Which of the facts `value` holds, and whether it names the colleague. */
  const heldBy = (value: unknown) => {
    const text = JSON.stringify(value);
    return {
      own: text.includes(markers.own),
      team: text.includes(markers.team),
      company: text.includes(markers.company),
      colleague: text.includes(colleague.userId),
    };
  };
  return { depot, heldBy };
};

/** A `SKILL.md` named `name`, for `task`. */
const skillOf = (name: string, task: string) =>
  `---\nname: ${name}\ndescription: How we handle ${task}.\n---\n\nThe steps.\n`;

/** A skill for `task` of a new team of `builder`'s, and none of their own. */
const teamSkillOf = async (builder: Person, task: string) => {
  const admin = await signedInApi(idp, "admin");
  const team = await newTeam(admin, [builder]);
  const name = `team-${unique()}`;
  const saved = await builder.api.skills.save(skillOf(name, task));
  const share = await builder.api.skills.share(name, saved.version, { team });
  await admin.api.skills.approve(share.id);
  await builder.api.skills.remove(name);
  return { team, name };
};

/** The model's own search and its code's reads of `depot`, then an answer. */
const readsOf = (depot: string): ProviderReply[] => [
  toolStep("searchBrain", { question: `Depot ${depot}?` }),
  codeStep(
    `const asked = { question: ${JSON.stringify(`Depot ${depot}?`)}, budget: { tokens: 4000 } };
    return { recall: await tools.brainRecall(asked), who: await tools.brainWhoKnows(asked) };`
  ),
  says("Noted."),
];

/** Whether the chat may still change a draft, whoever reads it. */
const writeAccess = async (
  { stub }: Pick<Awaited<ReturnType<typeof personalChatsOf>>, "stub">,
  chatId: string,
  { userId }: Person
) => await outcome(chatObjectOf(stub, chatId).requireBrainDestination(userId));

/** Everything `chatId` read of the depot, by how it read it. */
const readIn = async (
  { stub }: Pick<Awaited<ReturnType<typeof personalChatsOf>>, "stub">,
  chatId: string,
  { heldBy }: Pick<Awaited<ReturnType<typeof depotOf>>, "heldBy">
) => {
  const [recalls, results, codes] = await Promise.all([
    toolResults(stub, chatId, { recalls: true }),
    toolResults(stub, chatId),
    codeResults(stub, chatId),
  ]);
  return {
    recalls: recalls.map(({ text }) => heldBy(text)),
    searches: results
      .filter(({ tool }) => tool === "searchBrain")
      .map(({ text }) => heldBy(text)),
    codes: codes.map(({ text }) => heldBy(returnedOf(text))),
  };
};

const nothing = { own: false, team: false, company: false, colleague: false };
const companyAlone = { ...nothing, company: true };

/** Reopen a chat saved before draft work was marked, with its real Pi log intact. */
const restartBeforeDraftMarker = async (object: DurableObjectStub) => {
  await runInDurableObject(object, (_instance, state) => {
    state.storage.kv.delete("onDraft");
  });
  await restartObject(object);
};

/** Code that writes the connector's draft, over what it is now. */
const writesConnector = (id: string) => {
  const connector = JSON.stringify(id);
  return codeStep(
    `const { revision } = await tools.connectorBuildFiles({ connector: ${connector} });
    return await tools.connectorBuildWrite({ connector: ${connector}, revision, changes: { "connector.ts": "export {};\\n" } });`
  );
};

/** A plan of an App nothing has made yet. */
const plan = {
  parts: [{ kind: "app", name: "Depots", does: "Lists every depot." }],
  who: "Just me",
} as const satisfies ChatPlan;

/** A file a harmless write adds to an App's draft. */
const note = { "docs/note.md": "# Note\n" };

describe("a chat that works on a draft", { timeout: 120_000 }, () => {
  it.each<{
    name: string;
    about?: ChatSubject["kind"];
    make?: ChatMake;
    planMode?: true;
  }>([
    { name: "about an App", about: "app" },
    { name: "about a workflow", about: "workflow" },
    { name: "about an App, in Plan mode", about: "app", planMode: true },
    { name: "started to make an App", make: { kind: "app" } },
    { name: "started to make a workflow", make: { kind: "workflow" } },
    {
      name: "started to make an agent",
      make: { kind: "agent", toolClasses: ["read-own"] },
    },
  ])(
    "reads the Brain as the company alone from its first question: $name",
    async ({ about, make, planMode }) => {
      const builder = await signedInApi(idp, "builder");
      const depot = await depotOf(builder);
      let subject: ChatSubject | undefined;
      if (about === "app") {
        const { id } = await builder.api.apps.create({
          name: `Depots ${unique()}`,
        });
        subject = { kind: "app", id };
      } else if (about === "workflow") {
        const { id } = await builder.api.workflowResources.create(
          `depots-${unique()}`
        );
        subject = { kind: "workflow", id };
      }
      const chats = await personalChatsOf(
        builder.userId,
        ...readsOf(depot.depot)
      );
      const chat = await startedChat(
        builder,
        "Depots",
        make === undefined ? {} : { make }
      );

      await builder.api.chats.send(chat.id, {
        text: `Show when depot ${depot.depot} opens.`,
        model,
        ...(subject === undefined ? {} : { about: subject }),
        ...(planMode === undefined ? {} : { planMode }),
      });
      await idle(builder, chat.id);

      expect({
        told: JSON.stringify(chats.provider.requests[0]?.body).includes(
          "cover company-wide knowledge only"
        ),
        ...(await readIn(chats, chat.id, depot)),
        destination: await writeAccess(chats, chat.id, builder),
      }).toStrictEqual({
        told: true,
        recalls: [companyAlone],
        searches: [companyAlone],
        codes: [companyAlone],
        destination: "ok",
      });
    }
  );

  it("keeps a queued follow-up writable when an ordinary turn starts editing an App", async () => {
    const builder = await signedInApi(idp, "builder");
    const depot = await depotOf(builder);
    const app = await builder.api.apps.create({ name: `Depots ${unique()}` });
    const chat = await startedChat(builder, "Notes");
    const pause = pausedReply(says("Done."), 2);
    const later = { "docs/hours.md": "# Hours\n" };
    const chats = await personalChatsOf(
      builder.userId,
      toolStep("writeFile", { app: app.id, files: note }),
      pause.reply,
      toolStep("searchBrain", { question: `Depot ${depot.depot}?` }),
      toolStep("writeFile", { app: app.id, files: later }),
      says("Added.")
    );
    try {
      await builder.api.chats.send(chat.id, { text: "Write a note.", model });
      await pause.reached;
      await builder.api.chats.send(chat.id, {
        text: `Add hours for depot ${depot.depot}.`,
        model,
      });
    } finally {
      pause.release();
    }
    await idle(builder, chat.id);
    const files = await builder.api.drafts.files({ kind: "app", id: app.id });
    expect(files).toMatchObject({ ...note, ...later });
    const { searches } = await readIn(chats, chat.id, depot);
    expect(searches).toStrictEqual([companyAlone]);
  });

  it("reads as the company alone for a follow-up queued before an ordinary turn proposed a plan", async () => {
    const builder = await signedInApi(idp, "builder");
    const depot = await depotOf(builder);
    const chat = await startedChat(builder, "Something new");
    const pause = pausedReply(
      { ...toolStep("proposePlan", plan), text: "Here it is." },
      2
    );
    const chats = await personalChatsOf(
      builder.userId,
      pause.reply,
      ...readsOf(depot.depot)
    );
    try {
      await builder.api.chats.send(chat.id, {
        text: `Make me a list ${word()}.`,
        model,
      });
      await pause.reached;
      await builder.api.chats.send(chat.id, {
        text: `Also show when depot ${depot.depot} opens.`,
        model,
      });
    } finally {
      pause.release();
    }
    await idle(builder, chat.id);

    const { searches, codes } = await readIn(chats, chat.id, depot);
    expect({
      searches,
      codes,
      destination: await writeAccess(chats, chat.id, builder),
    }).toStrictEqual({
      searches: [companyAlone],
      codes: [companyAlone],
      destination: "ok",
    });
  });

  it("leaves an ordinary chat all its person may read, which then may change no draft", async () => {
    const builder = await signedInApi(idp, "builder");
    const depot = await depotOf(builder);
    const chats = await personalChatsOf(
      builder.userId,
      // Refused by the tool: no plan its person could have built.
      toolStep("proposePlan", { parts: [], who: "Just me" }),
      says("Tell me more."),
      ...readsOf(depot.depot)
    );
    const chat = await startedChat(builder, "Depots");
    await builder.api.chats.send(chat.id, { text: `Hello ${word()}.`, model });
    await idle(builder, chat.id);
    await restartBeforeDraftMarker(chatObjectOf(chats.stub, chat.id));

    await builder.api.chats.send(chat.id, {
      text: `When does depot ${depot.depot} open?`,
      model,
    });
    await idle(builder, chat.id);

    const everything = { ...nothing, own: true, team: true, company: true };
    expect({
      ...(await readIn(chats, chat.id, depot)),
      destination: await writeAccess(chats, chat.id, builder),
    }).toStrictEqual({
      recalls: [nothing, everything],
      searches: [everything],
      // Code reads as the person's teams, never their own store.
      codes: [{ ...everything, own: false, colleague: true }],
      destination: "agent.brain_destination_denied",
    });
  });

  it("tells the page of a chat its reads keep from a draft until its next question, and one started to keep to the company's Brain may write", async () => {
    const builder = await signedInApi(idp, "builder");
    const depot = await depotOf(builder);
    const text = `When does depot ${depot.depot} open?`;
    const refusedChats = await personalChatsOf(
      builder.userId,
      ...readsOf(depot.depot)
    );
    const refused = await startedChat(builder, "Depots");
    await builder.api.chats.send(refused.id, { text, model });
    await idle(builder, refused.id);
    const object = () => chatObjectOf(refusedChats.stub, refused.id);
    /** Whether a page that opens the chat now is told, as its object keeps it. */
    const told = async () => {
      await restartObject(object());
      const { frames } = await followedChat(object(), builder.userId);
      await expect.poll(() => frames.length).toBeGreaterThan(0);
      return frames[0]?.binding?.brainRefused;
    };
    const before = await told();
    await writeAccess(refusedChats, refused.id, builder);
    const after = await told();
    await personalChatsOf(builder.userId, says("Noted."));
    await builder.api.chats.send(refused.id, { text: "Thanks.", model });
    await idle(builder, refused.id);
    const later = {
      told: await told(),
      destination: await writeAccess(refusedChats, refused.id, builder),
    };

    const chats = await personalChatsOf(
      builder.userId,
      ...readsOf(depot.depot)
    );
    const fresh = crypto.randomUUID();
    const key = crypto.randomUUID();
    await builder.api.chats.send(fresh, {
      key,
      text,
      model,
      start: { key, title: "Depots", companyBrain: true },
    });
    await idle(builder, fresh);

    expect({
      before,
      after,
      later,
      ...(await readIn(chats, fresh, depot)),
      destination: await writeAccess(chats, fresh, builder),
    }).toStrictEqual({
      before: undefined,
      after: true,
      // The offer goes; what the chat read still keeps it from a draft.
      later: {
        told: undefined,
        destination: "agent.brain_destination_denied",
      },
      recalls: [companyAlone],
      searches: [companyAlone],
      codes: [companyAlone],
      destination: "ok",
    });
  });

  it("writes its App's draft after every question, also in a later turn and one that goes on after a restart", async () => {
    const builder = await signedInApi(idp, "builder");
    const depot = await depotOf(builder);
    const app = await builder.api.apps.create({ name: `Depots ${unique()}` });
    const chat = await startedChat(builder, "Depots");
    const text = `Show when depot ${depot.depot} opens.`;
    const search = toolStep("searchBrain", { question: text });
    await personalChatsOf(
      builder.userId,
      toolStep("writeFile", { app: app.id, files: note }),
      says("Done.")
    );
    await builder.api.chats.send(chat.id, {
      text,
      model,
      about: { kind: "app", id: app.id },
    });
    await idle(builder, chat.id);
    // The next question's turn is cut off, and its object restarts.
    const chats = await personalChatsOf(builder.userId, search, {
      status: 400,
      errorType: "invalid_request_error",
    });
    await builder.api.chats.send(chat.id, { text, model });
    await idle(builder, chat.id);
    await restartObject(chatObjectOf(chats.stub, chat.id));
    const later = { "docs/later.md": "# Later\n" };
    await personalChatsOf(
      builder.userId,
      search,
      toolStep("writeFile", { app: app.id, files: later }),
      says("Done.")
    );
    await builder.api.chats.continueTurn(chat.id, { model });
    await idle(builder, chat.id);

    const results = await toolResults(chats.stub, chat.id);
    const read = await readIn(chats, chat.id, depot);
    const files = await builder.api.drafts.files({ kind: "app", id: app.id });
    expect({
      writes: results
        .filter(({ tool }) => tool === "writeFile")
        .map(({ isError }) => isError),
      recalls: read.recalls,
      searches: read.searches,
      files: [files["docs/note.md"], files["docs/later.md"]],
    }).toStrictEqual({
      writes: [false, false],
      recalls: [companyAlone, companyAlone],
      searches: [companyAlone, companyAlone],
      files: [note["docs/note.md"], later["docs/later.md"]],
    });
  });

  it("reads as the company alone once its agent proposed a plan, so a revised one still builds, in a chat that began as any other", async () => {
    const builder = await signedInApi(idp, "builder");
    const depot = await depotOf(builder);
    const skill = await teamSkillOf(builder, depot.depot);
    const chats = await personalChatsOf(
      builder.userId,
      toolStep("proposePlan", plan)
    );
    const chat = await startedChat(builder, "Something new");
    /** Whether the chat's `/` list offers the team's skill. */
    const offered = async () => {
      const skills = await builder.api.skills.forChat(chat.id);
      return skills.some(({ name }) => name === skill.name);
    };
    const offeredBefore = await offered();
    await builder.api.chats.send(chat.id, {
      text: `Make me a list ${word()}.`,
      model,
    });
    await idle(builder, chat.id);
    // The plan predates the draft marker. Even the first skill list must
    // respect it, before the next question revises it and Build it runs.
    await restartBeforeDraftMarker(chatObjectOf(chats.stub, chat.id));
    const offeredAfter = await offered();
    await personalChatsOf(
      builder.userId,
      ...readsOf(depot.depot).slice(0, -1),
      toolStep("proposePlan", { ...plan, who: "The depot's team" })
    );
    await builder.api.chats.send(chat.id, {
      text: `Also show when depot ${depot.depot} opens.`,
      model,
    });
    await idle(builder, chat.id);
    const { frames } = await followedChat(
      chatObjectOf(chats.stub, chat.id),
      builder.userId
    );
    await expect.poll(() => frames.length).toBeGreaterThan(0);
    const callId = frames
      .flatMap(({ messages }) => messages)
      .flatMap((message) =>
        message.role === "assistant" && message.planned !== undefined
          ? [message.planned.callId]
          : []
      )
      .at(-1);

    await personalChatsOf(builder.userId, ...readsOf(depot.depot));
    const made = await builder.api.chats.build(chat.id, {
      plan: callId ?? "",
      text: `Build it for depot ${depot.depot}.`,
      model,
    });
    await idle(builder, chat.id);
    await personalChatsOf(
      builder.userId,
      toolStep("searchBrain", { question: `Depot ${depot.depot}?` }),
      toolStep("writeFile", { app: made.app?.id ?? "", files: note }),
      says("Done.")
    );
    await builder.api.chats.send(chat.id, {
      text: `Add when depot ${depot.depot} opens.`,
      model,
    });
    await idle(builder, chat.id);

    const results = await toolResults(chats.stub, chat.id);
    const { recalls, searches, codes } = await readIn(chats, chat.id, depot);
    expect({
      offered: [offeredBefore, offeredAfter],
      // The revision's, the build's and the later question's.
      recalls: recalls.slice(-3),
      searches,
      codes,
      writes: results
        .filter(({ tool }) => tool === "writeFile")
        .map(({ isError }) => isError),
    }).toStrictEqual({
      offered: [true, false],
      recalls: [companyAlone, companyAlone, companyAlone],
      searches: [companyAlone, companyAlone, companyAlone],
      codes: [companyAlone, companyAlone],
      writes: [false],
    });
  });

  it.each(["creates", "writes"])(
    "reads as the company alone once its agent %s a connector, so a later turn may still write it",
    async (first) => {
      const builder = await signedInApi(idp, "builder");
      const depot = await depotOf(builder);
      const title = `Depots ${unique()}`;
      const before =
        first === "writes"
          ? await builder.api.clientConnectors.create(title)
          : undefined;
      const chats = await personalChatsOf(
        builder.userId,
        before === undefined
          ? codeStep(
              `return await tools.connectorBuildCreate({ title: ${JSON.stringify(title)} });`
            )
          : writesConnector(before.id),
        says("Done.")
      );
      const chat = await startedChat(builder, "Connector");
      await builder.api.chats.send(chat.id, {
        text: `Work on it ${word()}.`,
        model,
      });
      await idle(builder, chat.id);
      const listed = await builder.api.clientConnectors.list();
      const connector = listed.find((each) => each.title === title)?.id ?? "";

      await restartObject(chatObjectOf(chats.stub, chat.id));
      await personalChatsOf(
        builder.userId,
        ...readsOf(depot.depot).slice(0, -1),
        writesConnector(connector),
        says("Done.")
      );
      await builder.api.chats.send(chat.id, {
        text: `Add when depot ${depot.depot} opens.`,
        model,
      });
      await idle(builder, chat.id);

      const { recalls, searches, codes } = await readIn(chats, chat.id, depot);
      const steps = await codeResults(chats.stub, chat.id);
      expect({
        recalls: recalls.slice(-1),
        searches,
        code: codes[1],
        // The first turn's change, the reads and the later write.
        failed: steps.map(({ isError }) => isError),
        destination: await writeAccess(chats, chat.id, builder),
      }).toStrictEqual({
        recalls: [companyAlone],
        searches: [companyAlone],
        code: companyAlone,
        failed: [false, false, false],
        destination: "ok",
      });
    }
  );

  it("is steered by its person's own skills and by no team's, which an ordinary chat still finds and reads", async () => {
    const builder = await signedInApi(idp, "builder");
    const task = word();
    const { team, name: teams } = await teamSkillOf(builder, task);
    const own = `own-${unique()}`;
    await builder.api.skills.save(skillOf(own, task));
    const app = await builder.api.apps.create({ name: `Depots ${unique()}` });
    const steps = [
      codeStep(
        `const { skills } = await tools.skillsSelect({ task: ${JSON.stringify(task)} });
        const read = async (skill) => { try { return (await tools.skillsRead({ skill })).name; } catch { return "refused"; } };
        return {
          found: skills.map(({ name }) => name).filter((name) => ${JSON.stringify([own, teams])}.includes(name)).toSorted(),
          own: await read({ scope: "person", name: ${JSON.stringify(own)}, version: 1 }),
          team: await read({ scope: "team", team: ${JSON.stringify(team)}, name: ${JSON.stringify(teams)}, version: 1 }),
        };`
      ),
      says("Noted."),
    ];
    const asked = async (about?: ChatSubject) => {
      const chats = await personalChatsOf(builder.userId, ...steps);
      const chat = await startedChat(builder, "Skills");
      await builder.api.chats.send(chat.id, {
        text: "Follow our way of working.",
        model,
        ...(about === undefined ? {} : { about }),
      });
      await idle(builder, chat.id);
      const [step] = await codeResults(chats.stub, chat.id);
      return {
        skills: returnedOf(step?.text),
        destination: await writeAccess(chats, chat.id, builder),
      };
    };

    expect({
      building: await asked({ kind: "app", id: app.id }),
      ordinary: await asked(),
    }).toStrictEqual({
      building: {
        skills: { found: [own], own, team: "refused" },
        destination: "ok",
      },
      ordinary: {
        skills: { found: [own, teams].toSorted(), own, team: teams },
        destination: "agent.brain_destination_denied",
      },
    });
  });
});
