import {
  connectErrors,
  defaultToolClassAudiences,
} from "@grasp-os/shared/connect";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { nativeToolClasses } from "../src/native-tool-classes.gen.ts";
import { checkedClassOf } from "../src/tool-classes.ts";
import {
  askSettled,
  chatOf,
  codeResults,
  codeStep,
  returnedText,
  says,
  settledResult,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { consentCode, graphSentUrl } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  routed,
  signedIn,
  signedInApi,
  staffPerson,
} from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// The classes a company turned on, as core keeps them and checks the chat's
// agent's calls against before it signs anything for connect. These start
// from the ways it can fail: a call of a class that is off reaches connect
// (and so Microsoft) anyway; a class on for one team lets everyone in; a
// change leaves no trace, or is made by someone who isn't the company's own
// admin, Grasp staff included; a change to nothing is recorded as one.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

type Admin = Awaited<ReturnType<typeof signedInApi>>;

/**
 * A shared Microsoft 365 mailbox, as an admin connects it: granted
 * `granted`, if given, or what the consent asked for.
 */
const connectShared = async (admin: Admin, granted?: string) => {
  const subject = `team-${crypto.randomUUID()}`;
  const { url } = await admin.api.connections.start({
    provider: "microsoft",
    scope: "shared",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(authorization, acmeTenant, subject, granted),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: admin.session },
  });
  const mailbox = `${subject}@acme.test`;
  const listed = await admin.api.connections.list();
  const connection = listed.find(({ accountName }) => accountName === mailbox);
  if (connection === undefined) {
    throw new Error("Expected the shared connection");
  }
  // Opened to everyone in the company, as the chat uses no shared one
  // before an admin chooses who may (connection-audiences.ts).
  await chooseAudience(admin.api, connection.id, { kind: "everyone" });
  return { id: connection.id, mailbox };
};

/**
 * A grant that holds Read company's rights, and a shared mailbox's, to read
 * and send from it, as pointing Stephen at one asks for.
 */
const readCompanyGrant =
  "openid profile email offline_access User.Read Mail.ReadWrite Mail.ReadWrite.Shared Mail.Send.Shared Files.Read.All Sites.Read.All Calendars.Read.Shared Tasks.Read";

/**
 * A grant that holds the rights of every class but Change company's, as
 * an admin's consent with Reach others on gives.
 */
const sendingGrant =
  "openid profile email offline_access User.Read MailboxSettings.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite Calendars.Read.Shared Files.ReadWrite.All Files.Read.All Sites.Read.All Tasks.ReadWrite Tasks.Read Notes.ReadWrite";

/** A grant that holds every class's rights, and a shared mailbox's. */
const everyRightGrant =
  "openid profile email offline_access User.Read MailboxSettings.Read Mail.ReadWrite Mail.ReadWrite.Shared Mail.Send Mail.Send.Shared Calendars.ReadWrite Calendars.Read.Shared Files.ReadWrite.All Sites.ReadWrite.All Tasks.ReadWrite Notes.ReadWrite";

const sentSchema = z.array(z.object({ subject: z.string() }).loose());

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The mail Graph sent with `subject`: none, unless connect sent it. */
const sentWith = async (subject: string) => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  const response = await providers.fetch(graphSentUrl);
  return sentSchema
    .parse(await response.json())
    .filter((sent) => sent.subject === subject);
};

/** A team of the company's, with `userIds` in it. */
const teamOf = async (...userIds: string[]): Promise<string> => {
  const team = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Sales', 'organization', ?)"
    ).bind(team, Date.now()),
    ...userIds.map((userId) =>
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), team, userId, Date.now())
    ),
  ]);
  return team;
};

/**
 * A chat of `personId`'s whose code lists the shared mailbox and sends
 * from it, through `MAIL`, which the admin granted its agent both for,
 * then says what each call answered, or why it was refused.
 */
const chatCalling = async (
  admin: Admin,
  personId: string,
  mailbox: string,
  connectionId: string
) => {
  const subject = `Invoice ${crypto.randomUUID()}`;
  const chat = await chatOf(
    personId,
    codeStep(
      `export default async (self, env) => {
        const tried = async (action, input) => { try { const { pending } = await env.connections.call("MAIL", action, input); return pending === null ? "done" : "held"; } catch (error) { return error.message; } };
        return {
          list: await tried("mail.list", { mailbox: ${JSON.stringify(mailbox)} }),
          send: await tried("mail.send", { mailbox: ${JSON.stringify(mailbox)}, to: ["ben@acme.test"], subject: ${JSON.stringify(subject)}, body: "Attached." }),
        };
      };`
    ),
    says("Done.")
  );
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId },
    actions: ["mail.list", "mail.send"],
    binding: "MAIL",
  });
  return {
    subject,
    /** The chat's agent, which no other chat here has. */
    agentId: chat.agent.agentId,
    answered: async () => {
      await askSettled(chat, "List the mailbox and send Ben the invoice.");
      const [result] = await codeResults(chat.stub, chat.chat.id);
      return result === undefined ? undefined : settledResult(result.text);
    },
  };
};

/** Narrows `toolClass` for the agent `agentId`, as an admin would. */
const agentClass = async (
  agentId: string,
  toolClass: string,
  who: "asClass" | "nobody" | "everyone" | "teams",
  teams: string[] = []
): Promise<void> => {
  await env.DB.prepare(
    `INSERT INTO agent_tool_classes
       (agent_id, tool_class, who, teams, changed_by, changed_at)
     VALUES (?, ?, ?, ?, 'admin', ?)`
  )
    .bind(agentId, toolClass, who, JSON.stringify(teams), Date.now())
    .run();
};

/**
 * Points the chat's agent at the shared `mailbox` for everyone: a shared
 * mailbox is reached only once pointed at (shared-mailboxes.test.ts).
 */
const pointedAt = async (admin: Admin, mailbox: string): Promise<void> => {
  await admin.api.connections.pointSharedMailbox(mailbox, { who: "everyone" });
};

const answer = (answers: { list: string; send: string }) =>
  returnedText(answers);

const off = connectErrors.create("connect.class_off").message;

/** The calls connect saw of `connectionId`: none, when core refused them. */
const connectCalls = async (connectionId: string) => {
  const events = await allEvents();
  return events.filter(
    ({ action, target }) =>
      action === "connection.call" && target?.id === connectionId
  );
};

/**
 * `person`'s own Google account, connected through the OAuth callback with
 * every right it asked for: its ID and its mailbox's address.
 */
const ownGmail = async (person: Admin) => {
  const { url } = await person.api.connections.start({
    provider: "google",
    scope: "personal",
  });
  const authorization = new URL(url);
  // The person's own account: Google names them by their email address.
  const mailbox = String(person.person.email);
  const [subject = "", domain = ""] = mailbox.split("@");
  await routed(
    `/api/connections/callback?${new URLSearchParams({
      code: consentCode(
        authorization,
        domain,
        subject,
        authorization.searchParams.get("scope") ?? ""
      ),
      state: authorization.searchParams.get("state") ?? "",
    }).toString()}`,
    { headers: { cookie: person.session } }
  );
  const listed = await person.api.connections.list();
  const connection = listed.find(({ accountName }) => accountName === mailbox);
  if (connection === undefined) {
    throw new Error("Expected the person's own Google connection");
  }
  return { id: connection.id, mailbox };
};

/**
 * A chat of `personId`'s whose code sends one mail from `mailbox`, through
 * `MAIL`, which the admin granted its agent, then says what the call
 * answered, or why it was refused.
 */
const chatSending = async (
  admin: Admin,
  personId: string,
  mailbox: string,
  connectionId: string
) => {
  const mail = {
    mailbox,
    to: ["ben@acme.test"],
    subject: `Invoice ${crypto.randomUUID()}`,
    body: "Attached.",
  };
  const chat = await chatOf(
    personId,
    codeStep(
      `export default async (self, env) => { try { const { pending } = await env.connections.call("MAIL", "mail.send", ${JSON.stringify(mail)}); return pending === null ? "sent" : "held"; } catch (error) { return error.message; } };`
    ),
    says("Done.")
  );
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId },
    actions: ["mail.send"],
    binding: "MAIL",
  });
  await askSettled(chat, "Send Ben the invoice.");
  const [result] = await codeResults(chat.stub, chat.chat.id);
  return result === undefined ? undefined : settledResult(result.text);
};

/** The classes on for everyone until an admin changes them. */
const onByDefault = new Set(
  Object.entries(defaultToolClassAudiences).flatMap(([toolClass, audience]) =>
    audience.who === "nobody" ? [] : [toolClass]
  )
);

// Whatever a native tool's class lets through by default, the chat's agent
// may call before any admin chooses: reading and changing what is the
// person's own, and nothing that reaches anyone else. A tool moving into
// one of these classes, by what its manifest says it reaches, needs a
// review here: for some, such as Google's mail.send (a token that may
// change mail may send it too), the class is the only guard.
describe("the native tools on by default", () => {
  it("are exactly the reviewed ones, each checked as a class on for everyone until an admin changes it", () => {
    const tools = Object.entries(nativeToolClasses).flatMap(
      ([provider, classes]) =>
        Object.keys(classes).flatMap((tool) =>
          onByDefault.has(checkedClassOf(provider, tool) ?? "never")
            ? [`${provider} ${tool}`]
            : []
        )
    );

    expect({
      classes: [...onByDefault].toSorted(),
      tools: tools.toSorted(),
    }).toStrictEqual({
      classes: ["change-own", "read-own"],
      tools: [
        "google calendar.create",
        "google files.createDraft",
        "google mail.createDraft",
        "google mail.get",
        "google mail.label",
        "google mail.labels",
        "google mail.list",
        "google mail.readAttachment",
        "microsoft calendar.create",
        "microsoft calendar.freeTime",
        "microsoft calendar.update",
        "microsoft files.createDraft",
        "microsoft mail.categorise",
        "microsoft mail.createDraft",
        "microsoft mail.createReplyDraft",
        "microsoft mail.flag",
        "microsoft mail.get",
        "microsoft mail.list",
        "microsoft mail.move",
        "microsoft mail.readAttachment",
        "microsoft mail.thread",
        "microsoft onenote.create",
        "microsoft onenote.pages",
        "microsoft onenote.read",
        "microsoft onenote.sections",
        "microsoft todo.complete",
        "microsoft todo.create",
        "microsoft todo.lists",
        "microsoft todo.tasks",
      ],
    });
  });
});

describe("the classes a company turned on", setUpTime, () => {
  beforeEach(async () => {
    // Every test starts from the defaults.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM tool_class_settings"),
      env.DB.prepare("DELETE FROM shared_mailbox_pointers"),
      env.DB.prepare("DELETE FROM app_tool_classes"),
      env.DB.prepare("DELETE FROM agent_tool_classes"),
    ]);
  });

  it("refuse, by default, the chat's agent's send in core, so connect never sees it", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await connectShared(admin, readCompanyGrant);
    await pointedAt(admin, mailbox);
    const chat = await chatCalling(admin, person.userId, mailbox, id);

    await expect(chat.answered()).resolves.toBe(
      // Reading the mailbox it is pointed at is on; Reach others is off
      // until an admin turns it on.
      answer({ list: "done", send: off })
    );
    const calls = await connectCalls(id);
    expect({
      sends: calls.filter(({ detail }) => detail.action === "mail.send"),
      sent: await sentWith(chat.subject),
    }).toStrictEqual({ sends: [], sent: [] });
  });

  it("refuse, by default, the chat's agent's send from a person's own Gmail in core, so connect never sees it", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await ownGmail(person);

    await expect(chatSending(admin, person.userId, mailbox, id)).resolves.toBe(
      returnedText(off)
    );
    const calls = await connectCalls(id);
    expect(
      calls.filter(({ detail }) => detail.action === "mail.send")
    ).toStrictEqual([]);
  });

  it("let a class through once an admin turns it on for everyone", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    // Granted every right already, so turning it on asks no one to connect
    // again.
    const { id, mailbox } = await connectShared(admin, everyRightGrant);
    await pointedAt(admin, mailbox);
    const chat = await chatCalling(admin, person.userId, mailbox, id);

    await admin.api.connections.setToolClass("reach-others", {
      who: "everyone",
    });

    await expect(chat.answered()).resolves.toBe(
      answer({ list: "done", send: "held" })
    );
  });

  it("keep Read others' words off by default, refusing the agent's read of Teams chats in core until an admin turns it on", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await connectShared(admin, everyRightGrant);
    const chat = await chatOf(
      person.userId,
      codeStep(
        `export default async (self, env) => {
          try { await env.connections.call("TEAMS", "chats.list", { mailbox: ${JSON.stringify(mailbox)} }); return "read"; } catch (error) { return error.message; }
        };`
      ),
      says("Done.")
    );
    await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "connection", connectionId: id },
      actions: ["chats.list"],
      binding: "TEAMS",
    });

    expect(defaultToolClassAudiences["read-others"]).toStrictEqual({
      who: "nobody",
    });
    await chat.ask("What did Lisa ask me in Teams?");
    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect(result?.text).toBe(returnedText(off));
    const calls = await connectCalls(id);
    expect(
      calls.filter(({ detail }) => detail.action === "chats.list")
    ).toStrictEqual([]);
  });

  it("let a class on for one team through for its people only, and the send still waits for the person", async () => {
    const admin = await signedInApi(idp, "admin");
    const inTeam = await signedInApi(idp, "user");
    const outside = await signedInApi(idp, "user");
    const { id, mailbox } = await connectShared(admin, everyRightGrant);
    await pointedAt(admin, mailbox);
    const team = await teamOf(inTeam.userId);
    await admin.api.connections.setToolClass("reach-others", {
      who: "teams",
      teams: [team],
    });
    const theirs = await chatCalling(admin, inTeam.userId, mailbox, id);
    await expect(theirs.answered()).resolves.toBe(
      answer({ list: "done", send: "held" })
    );

    // One chat at a time: each answers before the next is set up.
    const others = await chatCalling(admin, outside.userId, mailbox, id);
    await expect(others.answered()).resolves.toBe(
      answer({ list: "done", send: off })
    );
    // Held for the person to confirm: nothing has gone out yet.
    await expect(sentWith(theirs.subject)).resolves.toStrictEqual([]);
  });

  it("let an app narrow a class to some teams, from the next call on, but never widen it", async () => {
    const admin = await signedInApi(idp, "admin");
    const inTeam = await signedInApi(idp, "user");
    const outside = await signedInApi(idp, "user");
    // Granted Read company's rights already: the class is turned on below.
    const { id, mailbox } = await connectShared(admin, readCompanyGrant);
    await pointedAt(admin, mailbox);
    const team = await teamOf(inTeam.userId);
    await admin.api.connections.setToolClass("read-company", {
      who: "everyone",
    });
    // Microsoft 365 reads the company's for one team only; Reach others,
    // off for the company, stays off however the app has it.
    await admin.api.connections.setAppToolClass("microsoft", "read-company", {
      who: "teams",
      teams: [team],
    });
    await admin.api.connections.setAppToolClass("microsoft", "reach-others", {
      who: "everyone",
    });

    const theirs = await chatCalling(admin, inTeam.userId, mailbox, id);
    await expect(theirs.answered()).resolves.toBe(
      answer({ list: "done", send: off })
    );
    const others = await chatCalling(admin, outside.userId, mailbox, id);
    await expect(others.answered()).resolves.toBe(
      answer({ list: off, send: off })
    );

    // As the class again: the person outside the team reads from the next
    // call on.
    await admin.api.connections.setAppToolClass("microsoft", "read-company", {
      who: "asClass",
    });
    const again = await chatCalling(admin, outside.userId, mailbox, id);
    await expect(again.answered()).resolves.toBe(
      answer({ list: "done", send: off })
    );
  });

  it("let an agent narrow a class to some teams, for that agent alone, but never widen it", async () => {
    const admin = await signedInApi(idp, "admin");
    const inTeam = await signedInApi(idp, "user");
    const outside = await signedInApi(idp, "user");
    const { id, mailbox } = await connectShared(admin, readCompanyGrant);
    await pointedAt(admin, mailbox);
    const team = await teamOf(inTeam.userId);
    await admin.api.connections.setToolClass("read-company", {
      who: "everyone",
    });

    // The agent reads the company's for one team only; Reach others, off
    // for the company, stays off however the agent has it.
    const theirs = await chatCalling(admin, inTeam.userId, mailbox, id);
    await agentClass(theirs.agentId, "read-company", "teams", [team]);
    await agentClass(theirs.agentId, "reach-others", "everyone");
    await expect(theirs.answered()).resolves.toBe(
      answer({ list: "done", send: off })
    );

    const others = await chatCalling(admin, outside.userId, mailbox, id);
    await agentClass(others.agentId, "read-company", "teams", [team]);
    await expect(others.answered()).resolves.toBe(
      answer({ list: off, send: off })
    );

    // Another agent, which no admin narrowed: those rows aren't its.
    const another = await chatCalling(admin, outside.userId, mailbox, id);
    await expect(another.answered()).resolves.toBe(
      answer({ list: "done", send: off })
    );

    // As the class: the agent has it as the company does.
    const asClass = await chatCalling(admin, outside.userId, mailbox, id);
    await agentClass(asClass.agentId, "read-company", "asClass");
    await expect(asClass.answered()).resolves.toBe(
      answer({ list: "done", send: off })
    );
  });

  it("refuse an agent a mail tool it lacks either class for: the one the call is checked as, or the tool's own", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await connectShared(admin, readCompanyGrant);
    await pointedAt(admin, mailbox);
    await admin.api.connections.setToolClass("read-company", {
      who: "everyone",
    });

    // Listing a mailbox is checked as reading the person's own: an agent
    // without Read own doesn't list it, whatever it has Read company for.
    const noOwn = await chatCalling(admin, person.userId, mailbox, id);
    await agentClass(noOwn.agentId, "read-own", "nobody");
    await agentClass(noOwn.agentId, "read-company", "everyone");
    await expect(noOwn.answered()).resolves.toBe(
      answer({ list: off, send: off })
    );

    // And one without the tool's own class doesn't either.
    const noCompany = await chatCalling(admin, person.userId, mailbox, id);
    await agentClass(noCompany.agentId, "read-own", "everyone");
    await agentClass(noCompany.agentId, "read-company", "nobody");
    await expect(noCompany.answered()).resolves.toBe(
      answer({ list: off, send: off })
    );
  });

  it("give an agent whose class can't be read the class for nobody", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await connectShared(admin, readCompanyGrant);
    await pointedAt(admin, mailbox);
    await admin.api.connections.setToolClass("read-company", {
      who: "everyone",
    });
    const chat = await chatCalling(admin, person.userId, mailbox, id);
    await env.DB.prepare(
      `INSERT INTO agent_tool_classes
         (agent_id, tool_class, who, teams, changed_by, changed_at)
       VALUES (?, 'read-company', 'teams', 'not json', 'admin', ?)`
    )
      .bind(chat.agentId, Date.now())
      .run();
    await expect(chat.answered()).resolves.toBe(
      answer({ list: off, send: off })
    );
  });

  it("are changed by the company's admins only, never by Grasp staff, and only to teams it has", async () => {
    const member = await signedInApi(idp, "user");
    const staffSession = await signedIn(idp, "grasp-staff", staffPerson());
    const staffRpc = await openRpc(staffSession);
    const staff = staffRpc.core.authenticate();
    const admin = await signedInApi(idp, "admin");

    expect({
      member: await outcome(
        member.api.connections.setToolClass("reach-others", { who: "everyone" })
      ),
      memberReads: await outcome(member.api.connections.toolClasses()),
      staff: await outcome(
        staff.connections.setToolClass("reach-others", { who: "everyone" })
      ),
      unknownTeam: await outcome(
        admin.api.connections.setToolClass("reach-others", {
          who: "teams",
          teams: [crypto.randomUUID()],
        })
      ),
      never: await outcome(
        admin.api.connections.setToolClass(
          // @ts-expect-error -- `never` is no class a company turns on
          "never",
          { who: "everyone" }
        )
      ),
      noTeams: await outcome(
        admin.api.connections.setToolClass("reach-others", {
          who: "teams",
          teams: [],
        })
      ),
    }).toStrictEqual({
      member: "role.forbidden",
      memberReads: "role.forbidden",
      staff: "role.forbidden",
      unknownTeam: "connection.invalid",
      never: "connection.invalid",
      noTeams: "connection.invalid",
    });
    const settings = await admin.api.connections.toolClasses();
    expect(
      settings.map(({ toolClass, audience, changedBy }) => ({
        toolClass,
        audience,
        changedBy,
      }))
    ).toStrictEqual(
      Object.entries(defaultToolClassAudiences).map(
        ([toolClass, audience]) => ({ toolClass, audience, changedBy: null })
      )
    );
  });

  it("record each change in the audit log, with its teams, and nothing for a change to nothing", async () => {
    const admin = await signedInApi(idp, "admin");
    const first = await teamOf();
    const second = await teamOf();

    const events = await auditedDuring(async () => {
      await admin.api.connections.setToolClass("change-company", {
        who: "teams",
        // Twice, and out of order: kept once each, sorted.
        teams: [second, first, second],
      });
      // The same again, and a default as it is: neither changes anything.
      await admin.api.connections.setToolClass("change-company", {
        who: "teams",
        teams: [first, second],
      });
      await admin.api.connections.setToolClass("read-own", { who: "everyone" });
      await admin.api.connections.setToolClass("change-company", {
        who: "nobody",
      });
    });

    const [low, high] = [first, second].toSorted();
    expect(
      events
        .filter(({ action }) => action === "connection.class.changed")
        .map(({ actor, target, detail }) => ({ actor, target, detail }))
    ).toStrictEqual([
      {
        actor: { type: "person", userId: admin.userId },
        target: { type: "tool_class", id: "change-company" },
        detail: {
          toolClass: "change-company",
          who: "teams",
          team1: low,
          team2: high,
        },
      },
      {
        actor: { type: "person", userId: admin.userId },
        target: { type: "tool_class", id: "change-company" },
        detail: { toolClass: "change-company", who: "nobody" },
      },
    ]);
    const settings = await admin.api.connections.toolClasses();
    expect(
      settings.find(({ toolClass }) => toolClass === "change-company")
    ).toMatchObject({
      audience: { who: "nobody" },
      changedBy: admin.userId,
    });
  });

  it("ask Microsoft, when someone connects, only for the rights of the classes on, and the grants that lack a class turned on to be given again", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id } = await connectShared(admin, sendingGrant);
    const asked = async () => {
      const { url } = await person.api.connections.start({
        provider: "microsoft",
        scope: "personal",
      });
      return new URL(url).searchParams.get("scope")?.split(" ") ?? [];
    };
    const statusOf = async () => {
      const listed = await admin.api.connections.list();
      return listed.find((connection) => connection.id === id)?.status;
    };

    const before = await asked();
    await admin.api.connections.setToolClass("reach-others", {
      who: "teams",
      teams: [await teamOf(person.userId)],
    });
    const sending = await asked();
    // Its grant holds sending, but not changing the company's sites.
    const afterSending = await statusOf();
    await admin.api.connections.setToolClass("change-company", {
      who: "everyone",
    });

    expect({
      before: before.includes("Mail.Send") || before.includes("Chat.Read"),
      sending: sending.includes("Mail.Send"),
      afterSending,
      afterChanging: await statusOf(),
    }).toStrictEqual({
      before: false,
      sending: true,
      afterSending: "active",
      afterChanging: "needs_reauth",
    });

    // Turned on, Read others' words asks for the person's chats and the
    // transcripts of their meetings too.
    await admin.api.connections.setToolClass("read-others", {
      who: "everyone",
    });
    const reading = await asked();
    expect(
      ["Chat.Read", "OnlineMeetingTranscript.Read.All"].filter((right) =>
        reading.includes(right)
      )
    ).toStrictEqual(["Chat.Read", "OnlineMeetingTranscript.Read.All"]);
  });
});
