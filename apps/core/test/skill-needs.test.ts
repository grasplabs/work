import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { readListedSkillsAs } from "../src/brain/index.ts";
import {
  homeSkillsFor,
  readHomeSkillFor,
  readSkillFor,
  selectSkillsFor,
  skillsFor,
} from "../src/brain/skill-selection.ts";
import releaseSkills from "../src/builtins/release-skills.ts";
import { nativeToolClasses } from "../src/connections/native-connectors.gen.ts";
import {
  chatOf,
  codeResults,
  codeStep,
  personalChatsOf,
  says,
  returnedText,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { breakOwnStore } from "./brain-own-store.ts";
import { actingFor } from "./contexts.ts";
import { mockIdp } from "./idp.ts";
import {
  appConnection,
  companyReads,
  companyReadsUnset,
  connectorConnection,
  googleConnection,
  mailWithSearch,
  toolsChosen,
} from "./mail-connection.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { holding, holdsNothing, storeSkill } from "./stored-skills.ts";
import { conversationTurn } from "./teams-webhook.ts";
import { leaveTeam, newTeam } from "./teams.ts";
import { connectDb } from "./test-env.ts";

// What a skill needs (GRA-1844), from the threat model on the issue: a
// skill selected where its caller can't do what it says, so the model is
// steered toward access it lacks; something of such a skill reaching the
// model; a skill taken as a grant. A skill declares the connections and
// tools it needs by the platform's own names; one whose needs the caller
// doesn't hold now is as if it weren't there.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** A `SKILL.md` named `name`, for `description`, needing what `requires` says. */
const skillText = (name: string, description: string, requires = "") =>
  `---\nname: ${name}\ndescription: ${description}\n${requires}---\n\nThe steps.\n`;

/** A chat's agent acting for `userId`. */
const agentOf = (userId: string) =>
  actingFor({ type: "agent", agentId: `agent-${unique()}` }, userId);

/** What the chat's code returned of a skill: whether it was selected, and read. */
const said = (selected: boolean, read: string): string =>
  returnedText({ selected, read });

/** Notion's search and fetch, as its server lists them. */
const searchAndFetch = [
  {
    name: "notion-search",
    description: "Search Notion.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
    },
  },
  {
    name: "notion-fetch",
    description: "Fetch a Notion page.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
    },
  },
];

/** A connection of `owner`'s of the built-in Notion's provider (packages/connectors/notion), whose server lists its search and fetch. */
const notionConnection = async (owner: string) =>
  await connectorConnection(searchAndFetch, owner, "notion");

/** Has connection `id` need someone to sign in again: it takes no call. */
const signedOut = async (id: string): Promise<void> => {
  await connectDb()
    .prepare("UPDATE connections SET status = 'needs_reauth' WHERE id = ?")
    .bind(id)
    .run();
};

/** The release's own skills `names`, each saved as `author`'s own: core's tests don't install them as Grasp's (they ship fixtures), and a person's own go by the same gate. */
const savedAsOwn = async (
  author: Awaited<ReturnType<typeof signedInApi>>,
  names: readonly string[]
): Promise<void> => {
  for (const name of names) {
    const skill = releaseSkills.find((each) => each.name === name);
    if (skill === undefined) {
      throw new Error(`Missing shipped skill: ${name}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- one save after another
    await author.api.skills.save(skill.text);
  }
};

/** A chat's code: whether each of its person's own skills `names` is read, and which skills are selected for `task`. */
const readingEach = (names: readonly string[], task: string) =>
  codeStep(
    `const reads = {};
        for (const name of ${JSON.stringify(names)}) {
          try { await tools.skillsRead({ skill: { scope: "person", name, version: 1 } }); reads[name] = "read"; } catch { reads[name] = "refused"; }
        }
        const { skills } = await tools.skillsSelect({ task: ${JSON.stringify(task)} });
        return { reads, selected: skills.map(({ name }) => name).sort() };`
  );

/** What `readingEach` returned: how reading each of `names` ended, and which skills were selected. */
const eachRead = (
  names: readonly string[],
  read: string,
  selected: readonly string[]
): string =>
  returnedText({
    reads: Object.fromEntries(names.map((name) => [name, read])),
    selected: selected.toSorted(),
  });

describe("what a skill needs", setUpTime, () => {
  it("keeps chat skills out of Home and Home-only skills out of chat", async () => {
    const author = await signedInApi(idp, "user");
    const chatNames = ["chat-research", "chat-meeting", "chat-messages"];
    await author.api.skills.save(
      skillText("home-private", "Home only", "home:\n  only: true\n")
    );
    const chatSkills = chatNames.map((name) => {
      const skill = releaseSkills.find((candidate) => candidate.name === name);
      if (skill === undefined) {
        throw new Error(`Missing shipped skill: ${name}`);
      }
      return skill;
    });
    await Promise.all(
      chatSkills.map(async ({ text }) => {
        await author.api.skills.save(text);
      })
    );
    const agent = agentOf(author.userId);
    const listed = await skillsFor(env, agent, "person", holdsNothing);
    const names = new Set(listed.map(({ name }) => name));
    const reads = await Promise.all(
      chatNames.map(async (name) => {
        const skill = listed.find((candidate) => candidate.name === name);
        if (skill === undefined) {
          return false;
        }
        const result = await readSkillFor(env, agent, "person", holdsNothing, {
          skill,
        });
        return result.name === name;
      })
    );
    const home = await homeSkillsFor(env, agent, holdsNothing);
    const homeNames = new Set(home.map(({ card }) => card.name));
    const excludedHomeRead = await outcome(
      readHomeSkillFor(env, agent, holdsNothing, {
        skill: { scope: "person", name: "chat-research", version: 1 },
      })
    );
    const homeOnlyRead = await outcome(
      readSkillFor(env, agent, "person", holdsNothing, {
        skill: { scope: "person", name: "home-private", version: 1 },
      })
    );
    expect({
      listed: chatNames.every((name) => names.has(name)),
      homeOnly: names.has("home-private"),
      reads,
      homeExcluded: chatNames.every((name) => !homeNames.has(name)),
      homePrivateListed: homeNames.has("home-private"),
      excludedHomeRead,
      homeOnlyRead,
    }).toStrictEqual({
      listed: true,
      homeOnly: false,
      reads: [true, true, true],
      homeExcluded: true,
      homePrivateListed: true,
      excludedHomeRead: "skills.not_found",
      homeOnlyRead: "skills.not_found",
    });
  });

  it.each([
    ["chat-research", "Every morning research competitors and new ideas"],
    ["chat-research", "Background on a company before I call them"],
    [
      "chat-research",
      "Elke ochtend onderzoek naar concurrenten en nieuwe ideeën",
    ],
    ["chat-research", "Zoek uit wat onze concurrent doet"],
    ["chat-research", "Jeden Morgen Wettbewerber und neue Ideen recherchieren"],
    ["chat-research", "Fais une étude de marché sur nos concurrents"],
    ["chat-research", "Investigar a nuestros competidores cada mañana"],
    ["chat-messages", "Which messages need an answer from me?"],
    ["chat-messages", "Kun je deze mail beantwoorden?"],
    ["chat-messages", "Kannst du diese E-Mail beantworten?"],
    ["chat-messages", "Peux-tu répondre à ce mail ?"],
    ["chat-messages", "Ayúdame a responder este correo"],
    ["chat-messages", "Unsubscribe me from all these newsletters"],
    ["chat-messages", "Is deze mail phishing?"],
    ["chat-messages", "Kannst du ein Label umbenennen?"],
    ["chat-messages", "Désabonne-moi de ces newsletters"],
    ["chat-messages", "¿Me ha llegado el código de un solo uso?"],
    ["chat-meeting", "Prep my meeting with a customer tomorrow"],
    ["chat-meeting", "Bereid mijn gesprek van morgen voor"],
    ["chat-meeting", "Bereite meinen Termin morgen vor"],
    ["chat-meeting", "Prépare ma réunion de demain"],
    ["chat-meeting", "Prepara mi reunión de mañana"],
  ])("picks %s for: %s", async (name, task) => {
    const author = await signedInApi(idp, "user");
    await savedAsOwn(author, [
      "chat-research",
      "chat-meeting",
      "chat-messages",
    ]);
    const [best] = await selectSkillsFor(
      env,
      agentOf(author.userId),
      "person",
      holdsNothing,
      { task }
    );
    expect(best?.name).toBe(name);
  });

  it("previews connector instructions by audience, even before connecting, leaving Home to Home", async () => {
    const [author, reader, admin] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const team = await newTeam(author.userId, reader.userId);
    const name = `capture-knowledge-${unique()}`;
    const needs = "requires:\n  connections: [attio]\n";
    const publish = async (
      description: string,
      audience: "company" | { team: string }
    ) => {
      const saved = await author.api.skills.save(
        skillText(name, description, needs)
      );
      const share = await author.api.skills.share(
        name,
        saved.version,
        audience
      );
      await admin.api.skills.approve(share.id);
    };
    await publish("Company instructions", "company");
    await publish("Team instructions", { team });
    await author.api.skills.save(
      skillText(name, "Private instructions", needs)
    );
    await reader.api.skills.save(
      skillText("home-only", "Internal", `${needs}home:\n  only: true\n`)
    );
    await reader.api.skills.save(
      skillText(
        "attio-unrelated",
        "Elsewhere",
        "requires:\n  connections: [microsoft]\n"
      )
    );
    const preview = async (person: typeof reader) =>
      await person.api.skills.forConnector("attio");
    await expect(preview(author)).resolves.toMatchObject([
      { name, source: "own", description: "Private instructions" },
    ]);
    await expect(preview(reader)).resolves.toMatchObject([
      { name, source: "team", description: "Team instructions" },
    ]);
    await leaveTeam(team, reader.userId);
    await expect(preview(reader)).resolves.toMatchObject([
      {
        name,
        source: "company",
        description: "Company instructions",
        text: skillText(name, "Company instructions", needs),
      },
    ]);
  });

  it("keeps the shared preview when the personal store goes away after listing", async () => {
    const { api, userId } = await signedInApi(idp, "user");
    const needs = "requires:\n  connections: [linear]\n";
    const own = skillText("draft-issue", "Draft an issue", needs);
    const shared = skillText("triage-issue", "Triage an issue", needs);
    const saved = await api.skills.save(own);
    const version = await storeSkill("company", "triage-issue", shared);
    const read = async () =>
      await readListedSkillsAs(env, userId, [
        { scope: "person", name: saved.name, version: saved.version },
        { scope: "company", name: "triage-issue", version },
      ]);

    const broken = await breakOwnStore(userId);
    try {
      await expect(read()).resolves.toStrictEqual([null, shared]);
    } finally {
      await broken.heal();
    }
    await expect(read()).resolves.toStrictEqual([own, shared]);
  });

  it("refuses a skill whose declaration of what it needs isn't the format's, when it is saved", async () => {
    const author = await signedInApi(idp, "user");
    const name = `send-it-${unique()}`;
    const save = async (requires: string) =>
      await outcome(author.api.skills.save(skillText(name, "Send", requires)));

    expect({
      notAList: await save("requires:\n  tools: mail.send\n"),
      notAProvider: await save("requires:\n  connections: [Not a provider]\n"),
      notATool: await save("requires:\n  tools: ['mail send']\n"),
      otherProvider: await save("requires:\n  connections: [erp:sap]\n"),
      otherTool: await save("requires:\n  tools: [inventory:reserve]\n"),
      otherHomeTool: await save("home:\n  readTools: [inventory:reserve]\n"),
      unknownKind: await save("requires:\n  roles: [admin]\n"),
      empty: await save("requires:\n  tools: []\n"),
      notAMap: await save("requires: mail\n"),
      both: await save(
        "requires:\n  connections: [microsoft]\n  tools: [mail.send]\n"
      ),
    }).toStrictEqual({
      notAList: "skills.invalid",
      notAProvider: "skills.invalid",
      notATool: "skills.invalid",
      otherProvider: "skills.invalid",
      otherTool: "skills.invalid",
      otherHomeTool: "skills.invalid",
      unknownKind: "skills.invalid",
      empty: "skills.invalid",
      notAMap: "skills.invalid",
      both: "ok",
    });
  });

  it("selects and reads a skill in a chat only once its agent holds the connection and tool it needs", async () => {
    const author = await signedInApi(idp, "user");
    const suffix = unique();
    const needing = `send-the-tender-${suffix}`;
    const plain = `plan-the-tender-${suffix}`;
    const elsewhere = `book-the-tender-${suffix}`;
    // A shared mailbox nobody may use yet, which the skill names by its
    // connector.
    const mail = await appConnection([], mailWithSearch);
    await author.api.skills.save(
      skillText(
        needing,
        "Send the tender",
        `requires:\n  connections: [${mail.connector}]\n  tools: [mail.send]\n`
      )
    );
    await author.api.skills.save(skillText(plain, "Plan the tender"));
    // A tool no connection the agent holds has.
    await author.api.skills.save(
      skillText(
        elsewhere,
        "Book the tender",
        "requires:\n  tools: [calendar.write]\n"
      )
    );
    // The chat's code: which of these skills are selected, and whether the
    // one that needs mail is read.
    const step = codeStep(
      `const { skills } = await tools.skillsSelect({ task: "the tender" });
        const selected = skills.map(({ name }) => name).filter((name) => name.endsWith(${JSON.stringify(suffix)})).sort();
        let read = "read";
        try { await tools.skillsRead({ skill: { scope: "person", name: ${JSON.stringify(needing)}, version: 1 } }); } catch { read = "refused"; }
        return JSON.stringify({ selected, read });`
    );
    const chat = await chatOf(
      author.userId,
      step,
      says("Done."),
      step,
      says("Done.")
    );
    // The same tool on another connector cannot satisfy a skill that names
    // `mail.connector`.
    await appConnection([], mailWithSearch, { audience: "everyone" });
    await chat.ask("Send the tender.");
    // Now everyone may use it: the agent holds it with no grant
    // (GRA-2322), as `tools.connectionsList()` lists it.
    await env.DB.prepare(
      "INSERT INTO connection_brain_audiences (connection_id, team_id, changed_by, changed_at) VALUES (?, NULL, 'test-admin', ?)"
    )
      .bind(mail.id, Date.now())
      .run();
    await chat.ask("Send the tender.");
    const results = await codeResults(chat.stub, chat.chat.id);
    expect(results.map(({ text }) => text)).toStrictEqual([
      returnedText({ selected: [plain], read: "refused" }),
      returnedText({ selected: [plain, needing].toSorted(), read: "read" }),
    ]);
  });

  it(
    "gives a chat's agent the Notion skills Grasp ships, selected and read, only once it may call search and fetch on a Notion connection of its person's",
    { timeout: 120_000 },
    async () => {
      const [author, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const names = [
        "notion-knowledge-capture",
        "notion-meeting-intelligence",
        "notion-research-documentation",
        "notion-spec-to-implementation",
      ];
      await savedAsOwn(author, names);
      const previews = await author.api.skills.forConnector("notion");
      expect(previews.map(({ name }) => name)).toStrictEqual(names);
      // One that needs a Notion connection and nothing of it: listed once
      // the agent holds a connection of Notion's provider, whatever it lists.
      const anyNotion = `notion-anywhere-${unique()}`;
      await author.api.skills.save(
        skillText(anyNotion, "Notion", "requires:\n  connections: [notion]\n")
      );
      // One that needs the two tools and no connection: listed once the
      // agent may call them, whatever serves them.
      const anySearch = `search-anywhere-${unique()}`;
      await author.api.skills.save(
        skillText(
          anySearch,
          "Notion",
          "requires:\n  tools: [notion-search, notion-fetch]\n"
        )
      );
      const step = readingEach(names, "anywhere");
      const phases = [
        "none",
        "someone else's",
        "needs signing in",
        "another connector's tools of the same names",
        "search and fetch not allowed",
        "usable",
      ];
      const chat = await chatOf(
        author.userId,
        ...phases.flatMap(() => [step, says("Done.")])
      );
      const ask = async () =>
        await chat.ask("Write up the decision in Notion.");
      await ask();
      await notionConnection(other.userId);
      await ask();
      const waiting = await notionConnection(author.userId);
      await signedOut(waiting.id);
      await ask();
      // Their own connection of a connector an admin added by its URL,
      // whose server lists and lets them call tools of the same names: its
      // provider is its own ID, never Notion's. Signed out after, as what an
      // agent holds is told by name, not by connection.
      const byUrl = await appConnection(
        [],
        searchAndFetch.map(({ name, inputSchema }) => ({
          name,
          read: true,
          inputSchema,
        })),
        { name: "Notion", owner: author.userId }
      );
      await ask();
      await signedOut(byUrl.id);
      // Their own, whose search and fetch they turned off on its page.
      const off = await notionConnection(author.userId);
      await toolsChosen(off.id, {
        "notion-search": "never",
        "notion-fetch": "never",
      });
      await ask();
      await notionConnection(author.userId);
      await ask();
      const results = await codeResults(chat.stub, chat.chat.id);
      const reads = (read: string, ...selected: string[]) =>
        eachRead(names, read, selected);

      expect(results.map(({ text }) => text)).toStrictEqual([
        reads("refused"),
        reads("refused"),
        reads("refused"),
        reads("refused", anySearch),
        reads("refused", anyNotion),
        reads("read", anyNotion, anySearch),
      ]);
    }
  );

  it(
    "gives a chat's agent the Google Workspace skills Grasp ships, selected and read, only once it may call their reads on a Google connection of its person's, and Home none",
    { timeout: 120_000 },
    async () => {
      const [author, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const names = ["google-drive", "google-sheets"];
      await savedAsOwn(author, names);
      const previews = await author.api.skills.forConnector("google");
      expect(previews.map(({ name }) => name)).toStrictEqual(names);
      const step = readingEach(names, "Google");
      const phases = [
        "none",
        "someone else's",
        "needs signing in",
        "reading shared drives off for the company",
        "file reads not allowed",
        "usable",
      ];
      const chat = await chatOf(
        author.userId,
        ...phases.flatMap(() => [step, says("Done.")])
      );
      const ask = async () => await chat.ask("Find the budget in Drive.");
      // On from the start, so that each phase is refused for its own reason.
      await companyReads("everyone");
      try {
        await ask();
        await googleConnection(other.userId);
        await ask();
        const waiting = await googleConnection(author.userId);
        await signedOut(waiting.id);
        await ask();
        // Their own, whose every tool is allowed on its page.
        const { id } = await googleConnection(author.userId);
        await companyReads("nobody");
        await ask();
        await companyReads("everyone");
        await toolsChosen(id, {
          "drive.files.get": "never",
          "spreadsheets.get": "never",
        });
        await ask();
        await toolsChosen(id, {
          "drive.files.get": "read",
          "spreadsheets.get": "read",
        });
        await ask();
      } finally {
        await companyReadsUnset();
      }
      const results = await codeResults(chat.stub, chat.chat.id);
      // What Home lists of them for someone who holds all they need, which
      // only their own word keeps out of it (`home.exclude`).
      const onHome = await homeSkillsFor(
        env,
        agentOf(author.userId),
        holding({
          connections: ["google"],
          tools: Object.keys(nativeToolClasses.google ?? {}),
        })
      );

      expect({
        results: results.map(({ text }) => text),
        home: onHome
          .map(({ card }) => card.name)
          .filter((name) => names.includes(name)),
      }).toStrictEqual({
        results: [
          ...phases.slice(0, -1).map(() => eachRead(names, "refused", [])),
          eachRead(names, "read", names),
        ],
        home: [],
      });
    }
  );

  it("lets a skill whose needs aren't met take no other's place: the one it would replace is given, as if it weren't there", async () => {
    const [author, admin] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const team = await newTeam(author.userId);
    const name = `file-expenses-${unique()}`;
    const companyWay = await author.api.skills.save(
      skillText(name, "File them")
    );
    const forCompany = await author.api.skills.share(
      name,
      companyWay.version,
      "company"
    );
    await admin.api.skills.approve(forCompany.id);
    const teamWay = await author.api.skills.save(
      skillText(
        name,
        "File them in the ledger",
        "requires:\n  tools: [ledger.write]\n"
      )
    );
    const forTeam = await author.api.skills.share(name, teamWay.version, {
      team,
    });
    await admin.api.skills.approve(forTeam.id);
    const given = async (held: Parameters<typeof skillsFor>[3]) => {
      const listed = await skillsFor(
        env,
        agentOf(author.userId),
        "teams",
        held
      );
      return listed
        .filter((skill) => skill.name === name)
        .map(({ scope }) => scope);
    };
    const readTeams = async (held: Parameters<typeof skillsFor>[3]) =>
      await outcome(
        readSkillFor(env, agentOf(author.userId), "teams", held, {
          skill: { scope: "team", team, name, version: 1 },
        })
      );

    expect({
      lacking: await given(holdsNothing),
      holding: await given(holding({ tools: ["ledger.write"] })),
      readLacking: await readTeams(holdsNothing),
      readHolding: await readTeams(holding({ tools: ["ledger.write"] })),
    }).toStrictEqual({
      lacking: ["company"],
      holding: ["team"],
      readLacking: "skills.not_found",
      readHolding: "ok",
    });
  });

  it("holds nothing where connect can't be reached, or in a thread others share: a skill that needs anything is then not listed, selected or read", async () => {
    const [author, admin, other] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const name = `mail-the-board-${unique()}`;
    const saved = await author.api.skills.save(
      skillText(name, "Mail the board", "requires:\n  tools: [mail.send]\n")
    );
    const share = await author.api.skills.share(name, saved.version, "company");
    await admin.api.skills.approve(share.id);
    // The chat's code: whether the skill is selected, and read.
    const step = codeStep(
      `const { skills } = await tools.skillsSelect({ task: "mail the board" });
        const selected = skills.some(({ name }) => name === ${JSON.stringify(name)});
        let read = "read";
        try { await tools.skillsRead({ skill: { scope: "company", name: ${JSON.stringify(name)}, version: 1 } }); } catch { read = "refused"; }
        return JSON.stringify({ selected, read });`
    );
    // One agent of the person's own workspace, granted mail everywhere,
    // in their own web chat, a thread others share, then their own chat
    // again with connect out of reach.
    const chats = await personalChatsOf(
      author.userId,
      step,
      says("Done."),
      step,
      says("Done."),
      step,
      says("Done.")
    );
    const mail = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    await requestGranted(idp, admin, {
      subject: chats.agent,
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send", "mail.search"],
      binding: "MAIL",
    });
    const own = await chats.newChat();
    await own.ask("Mail the board.");
    const { chatId: thread } = await conversationTurn(
      author.userId,
      "Mail the board.",
      {
        kind: "group",
        audience: {
          members: [author.userId, other.userId],
          outsiders: false,
        },
      }
    );
    const again = await chats.newChat();
    // Connect can't answer whose connections are active: its table is
    // away while the turn runs.
    const db = connectDb();
    await db
      .prepare("ALTER TABLE connections RENAME TO connections_away")
      .run();
    try {
      await again.ask("Mail the board.");
    } finally {
      await db
        .prepare("ALTER TABLE connections_away RENAME TO connections")
        .run();
    }
    const returned = async (chatId: string) => {
      const results = await codeResults(chats.stub, chatId);
      return results.map(({ text }) => text);
    };

    expect({
      own: await returned(own.chat.id),
      sharedThread: await returned(thread),
      outOfReach: await returned(again.chat.id),
    }).toStrictEqual({
      own: [said(true, "read")],
      sharedThread: [said(false, "refused")],
      outOfReach: [said(false, "refused")],
    });
  });
});
