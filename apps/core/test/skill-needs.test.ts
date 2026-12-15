import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { readSkillFor, skillsFor } from "../src/brain-skills.ts";
import {
  chatOf,
  codeResults,
  codeStep,
  personalChatsOf,
  says,
  returnedText,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { actingFor } from "./contexts.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { holding, holdsNothing } from "./stored-skills.ts";
import { conversationTurn } from "./teams-door.ts";
import { newTeam } from "./teams.ts";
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

/** Every string in `value`, however deep: what a request to the model carried. */
const stringsIn = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap((each: unknown) => stringsIn(each));
  }
  return [];
};

describe("what a skill needs", setUpTime, () => {
  it("refuses a skill whose declaration of what it needs isn't the format's, when it is saved", async () => {
    const author = await signedInApi(idp, "user");
    const name = `send-it-${unique()}`;
    const save = async (requires: string) =>
      await outcome(author.api.skills.save(skillText(name, "Send", requires)));

    expect({
      notAList: await save("requires:\n  tools: mail.send\n"),
      notAProvider: await save("requires:\n  connections: [Not a provider]\n"),
      notATool: await save("requires:\n  tools: ['mail send']\n"),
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
      unknownKind: "skills.invalid",
      empty: "skills.invalid",
      notAMap: "skills.invalid",
      both: "ok",
    });
  });

  it("lists, selects and reads a skill in a chat only once its agent holds the connection and tool it needs", async () => {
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
    const listedIn = (name: string) =>
      chat.provider.requests.map(({ body }) =>
        stringsIn(body).some((text) => text.includes(`- ${name} (person`))
      );

    expect({
      results: results.map(({ text }) => text),
      listed: {
        needing: listedIn(needing),
        plain: listedIn(plain),
        elsewhere: listedIn(elsewhere),
      },
    }).toStrictEqual({
      results: [
        returnedText({ selected: [plain], read: "refused" }),
        returnedText({
          selected: [plain, needing].toSorted(),
          read: "read",
        }),
      ],
      listed: {
        needing: [false, false, true, true],
        plain: [true, true, true, true],
        elsewhere: [false, false, false, false],
      },
    });
  });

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
