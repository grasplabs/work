import type { ChatMention, ChatQuestion } from "@grasp-os/shared/chat";
import { chatMentionsMax } from "@grasp-os/shared/chat";
import type { SkillAudienceAsked } from "@grasp-os/shared/skills";
import { describe, expect, it, vi } from "vite-plus/test";

import { newTeam } from "./admin-teams.ts";
import { model, personalChatsOf, says } from "./agent-chat.ts";
import { connectedDirectory } from "./directory.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import type { SentRequest } from "./model-provider.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";
import { storeHomeSkills } from "./stored-skills.ts";

// What a question mentions (`ChatQuestion.mentions`), through `/rpc` as
// the composer sends it: what the person picked with `@`, told to the
// agent by name and ID beside their words. What could go wrong: the agent
// isn't told, or told a name the page made up; a mention of an App or
// workflow the person has no role in, or of someone who isn't a member,
// lets them learn its name from the answer; a member's role and teams
// reach someone the member list doesn't show them to; the note is lost
// once the chat moves on; a chat that works on a draft is offered a team's
// skill its turn can't read, or not the company's one that a team's of the
// same name hides elsewhere, or that one is offered and then not told.

const idp = mockIdp();

const notePrefix = "The person mentions these";

/** Every text a model request carries, wherever it sits in its body. */
const textsOf = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap(textsOf);
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, inner]) =>
    key === "text" && typeof inner === "string" ? [inner] : textsOf(inner)
  );
};

/** The mention notes a request carries, each as its lines after the first. */
const mentionNotes = (request: SentRequest | undefined): string[][] =>
  textsOf(request?.body)
    .filter((text) => text.startsWith(notePrefix))
    .map((text) => text.split("\n").slice(1));

type Api = Awaited<ReturnType<typeof signedInApi>>["api"];

/** Sends `question` in `chatId` and waits for its turn to end. */
const asked = async (api: Api, chatId: string, question: ChatQuestion) => {
  await api.chats.send(chatId, question);
  await vi.waitFor(
    async () => {
      const chats = await api.chats.list();
      expect(chats.find(({ id }) => id === chatId)?.running).toBeFalsy();
    },
    { timeout: 20_000 }
  );
};

/** A model that answers every request, keeping what each sent. */
const listeningModel = async () => {
  const sent: SentRequest[] = [];
  await answeringProvider((requests) => {
    const last = requests.at(-1);
    if (last !== undefined) {
      sent.push(last);
    }
    return says("Noted.");
  });
  return sent;
};

describe("a question's mentions", () => {
  it("tell the agent each App, workflow and member by name and ID, a member's role and teams to an admin, and stay with the question", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "builder"),
    ]);
    const appName = `Invoices ${unique()}`;
    const app = await admin.api.apps.create({ name: appName });
    const workflowName = `month-end-${unique()}`;
    const workflow = await admin.api.workflowResources.create(workflowName);
    const teamId = await newTeam(admin, [member]);
    const teams = await admin.api.members.teams();
    const team = teams.find(({ id }) => id === teamId);
    const { newChat } = await personalChatsOf(admin.userId);
    const sent = await listeningModel();
    const { chat } = await newChat();

    await asked(admin.api, chat.id, {
      text: "Ask the member to run the workflow for the App.",
      model,
      mentions: [
        { kind: "app", id: app.id },
        { kind: "workflow", id: workflow.id },
        { kind: "person", id: member.userId },
      ],
    });
    await asked(admin.api, chat.id, { text: "And again tomorrow.", model });

    const told = [
      `- the App ${JSON.stringify(appName)} (${app.id})`,
      `- the workflow ${JSON.stringify(workflowName)} (${workflow.id})`,
      `- the member ${JSON.stringify(member.person.name)} (${member.userId}), builder, in ${JSON.stringify(team?.name)}`,
    ];
    expect({
      first: mentionNotes(sent.at(0)),
      // The next question mentions nothing: the note it reads is the
      // first's, kept with it.
      next: mentionNotes(sent.at(-1)),
    }).toStrictEqual({ first: [told], next: [told] });
  });

  it("offers Microsoft 365 in chat and keeps the connected admin directory in setup", async () => {
    const { admin } = await connectedDirectory(idp);
    const connections = await admin.api.connections.list();
    const connectors = await admin.api.chats.connectors();
    expect(connections.map(({ provider }) => provider)).toContain(
      "microsoft-directory"
    );
    expect(
      connectors
        .map(({ provider }) => provider)
        .filter(
          (provider) =>
            provider === "microsoft" || provider === "microsoft-directory"
        )
    ).toStrictEqual(["microsoft"]);
  });

  it("reports a missing chat for an invalid ID in the skill picker", async () => {
    const { api } = await signedInApi(idp, "user");
    await expect(outcome(api.skills.forChat(""))).resolves.toBe(
      "agent.chat_not_found"
    );
  });

  it("pins an invoked skill, references a connector and an agent record, and keeps only visible picks in history", async () => {
    const [owner, other] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const { newChat } = await personalChatsOf(owner.userId);
    const others = await personalChatsOf(other.userId);
    const theirs = await others.newChat();
    const { chat } = await newChat();
    const sent = await listeningModel();
    const suffix = unique();
    const name = `notes-${suffix}`;
    const agent = await owner.api.connections.makeOwnAgent({
      name: "Scribe",
      face: "orb-ember",
      job: "Draft notes.",
      modelRole: null,
    });
    await owner.api.skills.save(
      `---\nname: ${name}\ndescription: Draft notes.\n---\n\nKeep decisions.\n`
    );
    await storeHomeSkills();
    const skills = await owner.api.skills.forChat(chat.id);
    const connectors = await owner.api.chats.connectors();
    expect(
      connectors.find((connector) => connector.name === "Gmail")
    ).toMatchObject({ id: "native:google:gmail", provider: "gmail" });
    expect(
      skills
        .filter((skill) => skill.name === name || skill.name === "home-triage")
        .map((skill) => skill.id)
    ).toStrictEqual([`person:${name}`]);
    const mentions: ChatMention[] = [
      { kind: "skill", id: `person:${name}` },
      { kind: "connector", id: "connector:notion" },
      { kind: "agent", id: agent.id },
      { kind: "skill", id: "company:home-triage" },
      { kind: "agent", id: "unknown" },
      { kind: "connector", id: "connector:unknown" },
    ];
    await asked(owner.api, chat.id, {
      text: `/Notes ${suffix} with @Notion and inspect @Scribe`,
      model,
      mentions,
    });
    const note = mentionNotes(sent.at(0)).flat();
    expect(note).toStrictEqual([
      expect.stringContaining(
        `skillsRead({ skill: {"scope":"person","name":"${name}","version":1} })`
      ),
      '- the connector "Notion" (connector:notion)',
      expect.stringContaining(`agent record "Scribe" (${agent.id})`),
    ]);
    const page = await owner.api.chats.history(
      chat.id,
      Number.MAX_SAFE_INTEGER
    );
    expect(
      page.messages.find((message) => message.role === "user")?.mentions
    ).toMatchObject([
      { kind: "skill", label: `Notes ${suffix}` },
      { kind: "connector", label: "Notion" },
      { kind: "agent", label: "Scribe", face: "orb-ember" },
    ]);
    // An admin still cannot mention someone else's personal records.
    await asked(other.api, theirs.chat.id, {
      text: "Inspect these",
      model,
      mentions,
    });
    await other.api.connections.setOffered("connector", "notion", false);
    try {
      const fresh = await newChat();
      await asked(owner.api, fresh.chat.id, {
        text: "Check the connector",
        model,
        mentions: [{ kind: "connector", id: "connector:notion" }],
      });
      expect(sent.slice(1).map(mentionNotes)).toStrictEqual([
        [['- the connector "Notion" (connector:notion)']],
        [],
      ]);
    } finally {
      await other.api.connections.setOffered("connector", "notion", true);
    }
  });

  it("offers a chat that works on a draft no team's skill, but the company's one of the same name, and pins the one picked", async () => {
    const [builder, admin] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "admin"),
    ]);
    const team = await newTeam(admin, [builder]);
    const both = `both-${unique()}`;
    const teams = `team-${unique()}`;
    /** Shares a skill called `name` with `audience`, which an admin approves. */
    const shared = async (
      name: string,
      audience: SkillAudienceAsked
    ): Promise<void> => {
      const whose = audience === "company" ? "company" : "team";
      const { version } = await builder.api.skills.save(
        `---\nname: ${name}\ndescription: The ${whose}'s way.\n---\n\nThe steps.\n`
      );
      const share = await builder.api.skills.share(name, version, audience);
      await admin.api.skills.approve(share.id);
    };
    await shared(both, "company");
    await shared(both, { team });
    await shared(teams, { team });
    await builder.api.skills.remove(both);
    await builder.api.skills.remove(teams);
    const app = await builder.api.apps.create({ name: `Depots ${unique()}` });
    const [aboutApp, makesWorkflow, ordinary] = await Promise.all([
      startedChat(builder, "Depots"),
      startedChat(builder, "Depots", { make: { kind: "workflow" } }),
      startedChat(builder, "Depots"),
    ]);
    const offered = async (chatId?: string, building?: boolean) => {
      const skills = await builder.api.skills.forChat(chatId, building);
      return skills
        .filter(({ name }) => name === both || name === teams)
        .map(({ id }) => id);
    };
    const before = {
      fresh: await offered(undefined, true),
      asked: await offered(aboutApp.id, true),
      makes: await offered(makesWorkflow.id),
      // The page's word only leaves skills out.
      makesUnsaid: await offered(makesWorkflow.id, false),
      ordinary: await offered(ordinary.id),
    };
    await personalChatsOf(builder.userId);
    const sent = await listeningModel();
    await asked(builder.api, aboutApp.id, {
      text: "Follow our way of working.",
      model,
      about: { kind: "app", id: app.id },
      mentions: [
        { kind: "skill", id: `company:${both}` },
        { kind: "skill", id: `team:${team}:${teams}` },
      ],
    });

    const company = [`company:${both}`];
    expect({
      ...before,
      // Its own record says it now, whatever the page does.
      bound: await offered(aboutApp.id),
      told: sent.flatMap(mentionNotes).at(0),
    }).toStrictEqual({
      fresh: company,
      asked: company,
      makes: company,
      makesUnsaid: company,
      ordinary: [`team:${team}:${both}`, `team:${team}:${teams}`],
      bound: company,
      told: [
        expect.stringContaining(
          `skillsRead({ skill: {"scope":"company","name":"${both}"`
        ),
      ],
    });
  });

  it("tell someone who isn't an admin a member by name and ID alone", async () => {
    const [asker, member] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "builder"),
    ]);
    const { newChat } = await personalChatsOf(asker.userId);
    const sent = await listeningModel();
    const { chat } = await newChat();

    await asked(asker.api, chat.id, {
      text: "What does this person work on?",
      model,
      mentions: [{ kind: "person", id: member.userId }],
    });

    expect(mentionNotes(sent.at(0))).toStrictEqual([
      [`- the member ${JSON.stringify(member.person.name)} (${member.userId})`],
    ]);
  });

  it("refuse a question mentioning an App or workflow the person has no role in, or someone who isn't a member, or too many or twice, taking no turn", async () => {
    const [owner, asker] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "builder"),
    ]);
    const app = await owner.api.apps.create({ name: `Payroll ${unique()}` });
    const workflow = await owner.api.workflowResources.create(
      `salaries-${unique()}`
    );
    const { newChat } = await personalChatsOf(asker.userId);
    const sent = await listeningModel();
    const { chat } = await newChat();
    const ask = async (mentions: ChatMention[]) =>
      await outcome(
        asker.api.chats.send(chat.id, { text: "Who is this?", model, mentions })
      );
    const self = { kind: "person" as const, id: asker.userId };

    expect({
      app: await ask([self, { kind: "app", id: app.id }]),
      workflow: await ask([self, { kind: "workflow", id: workflow.id }]),
      person: await ask([{ kind: "person", id: `user-${unique()}` }]),
      twice: await ask([self, self]),
      tooMany: await ask(
        Array.from({ length: chatMentionsMax + 1 }, () => ({
          kind: "app" as const,
          id: `app-${unique()}`,
        }))
      ),
      turns: sent.length,
      untouched: await asker.api.chats
        .summary(chat.id)
        .then(({ lastAt, createdAt }) => lastAt === createdAt),
    }).toStrictEqual({
      app: "app.not_found",
      workflow: "workflow.resource_unavailable",
      person: "member.not_found",
      twice: "agent.invalid_question",
      tooMany: "agent.invalid_question",
      turns: 0,
      untouched: true,
    });
  });

  it("are picked from every member by name, with each one's role for an admin alone", async () => {
    const [admin, asker, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
      signedInApi(idp, "builder"),
    ]);
    const [seenByAdmin, seenByAsker] = await Promise.all([
      admin.api.chats.people(),
      asker.api.chats.people(),
    ]);

    expect({
      admin: seenByAdmin.find(({ id }) => id === member.userId),
      asker: seenByAsker.find(({ id }) => id === member.userId),
    }).toStrictEqual({
      admin: { id: member.userId, name: member.person.name, role: "builder" },
      asker: { id: member.userId, name: member.person.name },
    });
  });
});
