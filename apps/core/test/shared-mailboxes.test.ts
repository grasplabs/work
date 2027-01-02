import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionAudience } from "@grasp-os/shared/connection-audience";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { newTeam as newTeamBy } from "./admin-teams.ts";
import {
  askSettled,
  chatOf,
  codeResults,
  codeStep,
  readResult,
  returnedOf,
  returnedText,
  says,
  settledResult,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { consentCode } from "./connect-providers.ts";
import { gmailConnection, gmailMessage } from "./gmail-mailbox.ts";
import { refusedOnApproval } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, suiteToolsChosen } from "./mail-connection.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { auditedDuring, outcome, routed, signedInApi } from "./sign-in.ts";
import { newTeam } from "./teams.ts";
import { connectDb } from "./test-env.ts";

// Pointing Stephen, the chat's agent, at a shared mailbox, for named
// people (GRA-724), and a company connection's own mailbox, open to whom
// the connection is (GRA-2405). These start from the ways it can fail: a
// shared mailbox read without a pointer, or by someone it doesn't name; a
// company connection's mailbox read by someone outside its audience, or by
// a write held while they were in it and confirmed once they left; a sort
// run without its person's press; a pointer changed by someone who isn't
// the company's admin, or without a trace; an address in another case
// counting as another mailbox; the right to shared mailboxes asked while
// nothing is pointed at.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

type Admin = Awaited<ReturnType<typeof signedInApi>>;

const notPointed = connectErrors.create("connect.mailbox_not_pointed").message;

/**
 * A grant that holds the classes on by default, and a shared mailbox's
 * rights to read it, as an admin's consent once one is pointed at gives.
 */
const sharedGrant =
  "openid profile email offline_access User.Read MailboxSettings.Read Mail.ReadWrite Mail.ReadWrite.Shared Calendars.ReadWrite Calendars.Read.Shared Files.ReadWrite.All Files.Read.All Sites.Read.All Tasks.ReadWrite Tasks.Read Notes.ReadWrite";

/**
 * The Microsoft 365 account `subject`, signed in to by `person` with `rights`,
 * all that was asked without any: its connection's ID, on the choices it starts with.
 */
const signedInToMicrosoft = async (
  person: Admin,
  scope: "shared" | "personal",
  subject: string,
  rights?: string
): Promise<string> => {
  const before = await person.api.connections.list();
  const { url } = await person.api.connections.start({
    provider: "microsoft",
    scope,
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(authorization, acmeTenant, subject, rights),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: person.session },
  });
  const listed = await person.api.connections.list();
  const connection = listed.find(
    ({ id, accountName }) =>
      accountName?.startsWith(`${subject}@`) === true &&
      !before.some((each) => each.id === id)
  );
  if (connection === undefined) {
    throw new Error(`Expected ${subject}'s connection`);
  }
  return connection.id;
};

/** The same with `sharedGrant`, each tool allowed in chats as what it is (GRA-2383). */
const connectMicrosoft = async (
  person: Admin,
  scope: "shared" | "personal",
  subject: string
): Promise<string> => {
  const id = await signedInToMicrosoft(person, scope, subject, sharedGrant);
  await suiteToolsChosen(id, "microsoft");
  return id;
};

/**
 * A Microsoft 365 account an admin connects for the company, open to
 * `audience`, and its own mailbox. An `alias` account signs in by a name
 * that isn't the address it sends from (connect-providers.ts).
 */
const connectShared = async (
  admin: Admin,
  audience: ConnectionAudience,
  kind: "team" | "alias" = "team"
) => {
  const subject = `${kind}-${crypto.randomUUID()}`;
  const id = await connectMicrosoft(admin, "shared", subject);
  // Opened, as the chat uses no shared one before an admin chooses who
  // may (connections/audiences.ts).
  await chooseAudience(admin.api, id, audience);
  return { id, mailbox: `${subject}@acme.test` };
};

/**
 * A chat of `personId`'s whose code lists the shared mailbox and moves a
 * message in it to the archive, through `MAIL`, which the admin granted
 * its agent both for, then says what each call answered, or why it was
 * refused.
 */
const chatSorting = async (
  admin: Admin,
  personId: string,
  mailbox: string,
  connectionId: string
) => {
  const chat = await chatOf(
    personId,
    codeStep(
      `const tried = async (action, input) => { try { const { pending } = await tools.connectionsCall({ connection: "MAIL", action, input }); return pending === null ? "done" : "held"; } catch (error) { return error.message; } };
        return {
          list: await tried("users.messages.list", { mailbox: ${JSON.stringify(mailbox.toUpperCase())} }),
          move: await tried("users.messages.move", { mailbox: ${JSON.stringify(mailbox)}, message: "m-1", destinationId: "archive" }),
        };`
    ),
    says("Done.")
  );
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId },
    actions: ["users.messages.list", "users.messages.move"],
    binding: "MAIL",
  });
  return async () => {
    await askSettled(chat, "Sort the shared inbox.");
    const [result] = await codeResults(chat.stub, chat.chat.id);
    return result === undefined ? undefined : settledResult(result.text);
  };
};

const answer = (answers: { list: string; move: string }) =>
  returnedText(answers);

/** The rights a person's own consent asks Microsoft for. */
const askedRights = async (person: Admin) => {
  const { url } = await person.api.connections.start({
    provider: "microsoft",
    scope: "personal",
  });
  return new URL(url).searchParams.get("scope")?.split(" ") ?? [];
};

describe("a shared mailbox", setUpTime, () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM shared_mailbox_pointers").run();
  });

  it("is refused to the chat's agent until an admin points it there, and only for the people named, who sort it from a press", async () => {
    const admin = await signedInApi(idp, "admin");
    const named = await signedInApi(idp, "user");
    const outside = await signedInApi(idp, "user");
    const { id } = await connectShared(admin, { kind: "everyone" });
    // A further mailbox the account opens, not its own.
    const mailbox = `invoices-${crypto.randomUUID()}@acme.test`;

    const before = await chatSorting(admin, named.userId, mailbox, id);
    await expect(before()).resolves.toBe(
      answer({ list: notPointed, move: notPointed })
    );

    // Named in another case: the same mailbox.
    await admin.api.connections.pointSharedMailbox(mailbox.toUpperCase(), {
      who: "teams",
      teams: [await newTeam(named.userId)],
    });
    const theirs = await chatSorting(admin, named.userId, mailbox, id);
    // The sort waits for its person's press: nothing moved yet.
    await expect(theirs()).resolves.toBe(
      answer({ list: "done", move: "held" })
    );
    const others = await chatSorting(admin, outside.userId, mailbox, id);
    await expect(others()).resolves.toBe(
      answer({ list: notPointed, move: notPointed })
    );

    // Pointed at for nobody again: refused again.
    await admin.api.connections.pointSharedMailbox(mailbox, { who: "nobody" });
    const after = await chatSorting(admin, named.userId, mailbox, id);
    await expect(after()).resolves.toBe(
      answer({ list: notPointed, move: notPointed })
    );
  });

  it("asks Microsoft for shared mailboxes' rights only once one is pointed at", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");

    const before = await askedRights(person);
    await admin.api.connections.pointSharedMailbox("invoices@acme.test", {
      who: "everyone",
    });
    const after = await askedRights(person);

    expect({
      before: before.includes("Mail.ReadWrite.Shared"),
      after: after.includes("Mail.ReadWrite.Shared"),
      // Sending from it comes with Reach others, which is off.
      sendsShared: after.includes("Mail.Send.Shared"),
    }).toStrictEqual({ before: false, after: true, sendsShared: false });
  });

  it("is pointed at by the company's admins only, and each change is audited once", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const refused = await Promise.all([
      outcome(
        member.api.connections.pointSharedMailbox("invoices@acme.test", {
          who: "everyone",
        })
      ),
      outcome(
        admin.api.connections.pointSharedMailbox("not an address", {
          who: "everyone",
        })
      ),
      outcome(
        admin.api.connections.pointSharedMailbox("invoices@acme.test", {
          who: "teams",
          teams: [crypto.randomUUID()],
        })
      ),
      outcome(member.api.connections.sharedMailboxes()),
    ]);
    expect(refused).toStrictEqual([
      "role.forbidden",
      "connection.invalid",
      "connection.invalid",
      "role.forbidden",
    ]);

    const events = await auditedDuring(async () => {
      await admin.api.connections.pointSharedMailbox("Invoices@acme.test", {
        who: "everyone",
      });
      // The same again: nothing changes, nothing is recorded.
      await admin.api.connections.pointSharedMailbox("invoices@acme.test", {
        who: "everyone",
      });
    });
    expect(
      events
        .filter(({ action }) => action === "connection.mailbox.pointed")
        .map(({ actor, target, detail }) => ({ actor, target, detail }))
    ).toStrictEqual([
      {
        actor: { type: "person", userId: admin.userId },
        target: { type: "shared_mailbox", id: "invoices@acme.test" },
        detail: { mailbox: "invoices@acme.test", who: "everyone" },
      },
    ]);
    await expect(
      admin.api.connections.sharedMailboxes()
    ).resolves.toMatchObject([
      {
        mailbox: "invoices@acme.test",
        audience: { who: "everyone" },
        changedBy: admin.userId,
      },
    ]);
  });
});

/**
 * A code step that calls `action` of the connection `name` with `input`:
 * its output, or the words it was refused with.
 */
const calling = (name: string, action: string, input: unknown) =>
  codeStep(
    `try { return (await tools.connectionsCall({ connection: ${JSON.stringify(name)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} })).output; } catch (error) { return error.message; }`
  );

/** What `personId`'s chat got of the newest mail in `mailbox`. */
const newestMail = async (
  personId: string,
  connectionId: string,
  mailbox: string
) => {
  const chat = await chatOf(
    personId,
    calling(connectionId, "users.messages.list", { mailbox }),
    says("Done.")
  );
  await askSettled(chat, "What's the newest mail in the company inbox?");
  const [result] = await codeResults(chat.stub, chat.chat.id);
  return returnedOf(result?.text);
};

describe("a company connection's own mailbox", setUpTime, () => {
  it("is read in chat by whoever the connection is open to, at its own address, and by nobody else", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const outside = await signedInApi(idp, "user");
    const teamId = await newTeamBy(admin, [member]);
    const { id, mailbox } = await connectShared(admin, {
      kind: "team",
      teamId,
    });
    const closed = await connectShared(admin, { kind: "nobody" });

    expect({
      member: await newestMail(member.userId, id, mailbox.toUpperCase()),
      outside: await newestMail(outside.userId, id, mailbox),
      nobodys: await newestMail(member.userId, closed.id, closed.mailbox),
    }).toStrictEqual({
      member: { items: [], next: null },
      outside: connectErrors.create("connect.connection_not_found").message,
      nobodys: connectErrors.create("connect.connection_not_found").message,
    });
  });

  it("is where a search, a declaration and a refused alias send the chat's agent, which none of them names", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const { id } = await connectShared(admin, { kind: "everyone" });
    const named = JSON.stringify(id);
    const chat = await chatOf(
      member.userId,
      toolStep("connectionsSearch", {
        queries: ["list messages of a mailbox"],
        connection: id,
      }),
      toolStep("connectionsDescribe", {
        connection: id,
        actions: ["users.messages.list"],
      }),
      calling(id, "users.messages.list", { mailbox: "me" }),
      codeStep(
        `const { mailbox } = (await tools.connectionsList()).find(({ name }) => name === ${named});
          return (await tools.connectionsCall({ connection: ${named}, action: "users.messages.list", input: { mailbox } })).output;`
      ),
      says("Nothing new.")
    );

    await chat.ask("Read the mail.");

    const [searched, described, alias, read] = await toolResults(
      chat.stub,
      chat.chat.id
    );
    const [found] = z
      .array(
        z.object({
          matches: z.array(
            z.object({ action: z.string(), mailbox: z.string().optional() })
          ),
        })
      )
      .parse(returnedOf(searched?.text));
    const told = [
      found?.matches.find(({ action }) => action === "users.messages.list")
        ?.mailbox,
      described?.text,
      z.string().parse(returnedOf(alias?.text)),
    ];
    expect({
      sentThere: told.map(
        (words) => words?.includes("its `mailbox` in connectionsList") === true
      ),
      // No address to take for it, nor its own: that is its provider's
      // word, which would mark the chat before it read anything.
      addresses: told.filter((words) => words?.includes("@") === true),
      marked: [searched, described].filter(
        (result) => result?.text.includes('"readFrom"') === true
      ),
      read: returnedOf(read?.text),
    }).toStrictEqual({
      sentThere: [true, true, true],
      addresses: [],
      marked: [],
      read: { items: [], next: null },
    });
  });

  it("sends nothing held from it once the person left the team it is open to", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const teamId = await newTeamBy(admin, [member]);
    const { id, mailbox } = await connectShared(admin, {
      kind: "team",
      teamId,
    });
    const chat = await chatOf(
      member.userId,
      calling(id, "users.messages.move", {
        mailbox,
        message: "m-1",
        destinationId: "archive",
      }),
      says("It wasn't moved.")
    );
    const { held, refused } = await refusedOnApproval(
      member,
      chat,
      chat.ask("Archive the invoice."),
      async () =>
        await env.DB.prepare(
          "DELETE FROM team_members WHERE team_id = ? AND user_id = ?"
        )
          .bind(teamId, member.userId)
          .run()
    );
    expect({ held: held.connectionId, refused }).toStrictEqual({
      held: id,
      refused: "connect.connection_not_found",
    });
  });
});

/** A connection as `connectionsList` has it, as far as these tests read it. */
const rowSchema = z.object({
  name: z.string(),
  account: z.string().nullish(),
  mailbox: z.string().nullish(),
  resource: z.string().nullish(),
});

describe(
  "the mailbox a chat's connection list names as its account's own",
  setUpTime,
  () => {
    it("is each connection's own, by the address it sends from, read there alone, with none of a closed or another person's connection", async () => {
      const admin = await signedInApi(idp, "admin");
      const member = await signedInApi(idp, "user");
      const other = await signedInApi(idp, "user");
      // Two of the person's own, neither at the address they sign in to
      // Grasp with, and the company's, whose sign-in name isn't its address.
      const gmail = await gmailConnection(member.userId);
      await gmail.holds([gmailMessage("m-1", "Order BK-2417", "How long?")]);
      const subject = String(member.person.oid);
      const outlook = {
        id: await connectMicrosoft(member, "personal", subject),
        mailbox: `${subject}@acme.test`,
      };
      const company = await connectShared(admin, { kind: "everyone" }, "alias");
      const closed = await connectShared(admin, { kind: "nobody" });
      const theirs = await gmailConnection(other.userId);
      const reached = [gmail, outlook, company];
      const chat = await chatOf(
        member.userId,
        toolStep("connectionsList", {}),
        codeStep(
          `const listed = await tools.connectionsList();
          const of = (id) => listed.find(({ name }) => name === id).mailbox;
          const [gmail, outlook, company] = ${JSON.stringify(reached.map(({ id }) => id))};
          const read = async (connection, action, input) => { try { return (await tools.connectionsCall({ connection, action, input })).output; } catch (error) { return error.message; } };
          return {
            gmail: (await read(gmail, "gmail.users.messages.get", { userId: of(gmail), id: "m-1" })).body,
            outlook: await read(outlook, "users.messages.list", { mailbox: of(outlook) }),
            company: await read(company, "users.messages.list", { mailbox: of(company) }),
            crossed: [
              await read(gmail, "gmail.users.messages.get", { userId: of(outlook), id: "m-1" }),
              await read(outlook, "users.messages.list", { mailbox: of(gmail) }),
              await read(company, "users.messages.list", { mailbox: of(outlook) }),
            ],
          };`
        ),
        says("One order.")
      );

      await chat.ask("Read my mail.");

      const [list, read] = await toolResults(chat.stub, chat.chat.id);
      const rows = z.array(rowSchema).parse(returnedOf(list?.text));
      const none = { items: [], next: null };
      expect({
        listed: reached.map(({ id }) => {
          const row = rows.find(({ name }) => name === id);
          return { account: row?.account, mailbox: row?.mailbox };
        }),
        others: [
          closed.id,
          closed.mailbox,
          theirs.id,
          theirs.mailbox,
          String(member.person.email),
        ].filter(
          (each) =>
            list?.text.toLowerCase().includes(each.toLowerCase()) === true
        ),
        read: returnedOf(read?.text),
      }).toStrictEqual({
        listed: [
          // Kept in lower case, as addresses compare.
          { account: gmail.mailbox, mailbox: gmail.mailbox.toLowerCase() },
          { account: outlook.mailbox, mailbox: outlook.mailbox },
          {
            account: company.mailbox.replace("@acme.", "@acme.onmicrosoft."),
            mailbox: company.mailbox,
          },
        ],
        others: [],
        read: {
          gmail: { contentType: "text", content: "How long?" },
          outlook: none,
          company: none,
          crossed: [notPointed, notPointed, notPointed],
        },
      });
    });

    it("is an address or nothing, never the account's name, as its provider's words, and none beside the one mailbox a binding covers", async () => {
      const admin = await signedInApi(idp, "admin");
      const member = await signedInApi(idp, "user");
      const { id, mailbox } = await connectShared(admin, { kind: "everyone" });
      const covered = `invoices-${crypto.randomUUID()}@acme.test`;
      /** What a chat's list has of the connection once its account is so. */
      const listedAs = async (name: string | null, email: string | null) => {
        await connectDb()
          .prepare(
            "UPDATE connections SET account_name = ?, account_email = ?, account_addresses = NULL WHERE id = ?"
          )
          .bind(name, email, id)
          .run();
        const chat = await chatOf(
          member.userId,
          codeStep(
            `return (await tools.connectionsList()).filter(({ name }) => ["INVOICES", ${JSON.stringify(id)}].includes(name));`
          ),
          says("Done.")
        );
        await requestGranted(idp, admin, {
          subject: chat.agent,
          object: { type: "connection", connectionId: id, resource: covered },
          actions: ["users.messages.list"],
          binding: "INVOICES",
        });
        await chat.ask("Which mailboxes can you read?");
        const [result] = await codeResults(chat.stub, chat.chat.id);
        const rows = z.array(rowSchema).parse(returnedOf(result?.text));
        const own = rows.find((row) => row.name === id);
        const scoped = rows.find((row) => row.name === "INVOICES");
        return {
          mailbox: own?.mailbox,
          scoped: { mailbox: scoped?.mailbox, resource: scoped?.resource },
          marked:
            readResult(result?.text).readFrom?.some((from) =>
              from.startsWith(`connection ${id} `)
            ) === true,
        };
      };

      // One after another: each renames the one connection.
      const unnamed = await listedAs(null, mailbox);
      const labelled = await listedAs("Sales team", mailbox);
      const nameAlone = await listedAs("Sales team", null);
      const nothing = await listedAs(null, null);

      const scoped = { mailbox: null, resource: covered };
      expect({ unnamed, labelled, nameAlone, nothing }).toStrictEqual({
        unnamed: { mailbox, scoped, marked: true },
        labelled: { mailbox, scoped, marked: true },
        nameAlone: { mailbox: null, scoped, marked: true },
        nothing: { mailbox: null, scoped, marked: false },
      });
    });
  }
);

/** A code step that calls `action`, which reads, with the mailbox its search of `id` handed it. */
const reading = (id: string, query: string, action: string, input: object) =>
  codeStep(
    `const [{ matches }] = await tools.connectionsSearch({ connection: ${JSON.stringify(id)}, queries: [${JSON.stringify(query)}], kind: "read" });
      const { mailbox } = matches.find(({ action }) => action === ${JSON.stringify(action)});
      return (await tools.connectionsCall({ connection: ${JSON.stringify(id)}, action: ${JSON.stringify(action)}, input: { ...mailbox, ...${JSON.stringify(input)} } })).output;`
  );

/** What a search says where it hands over no mailbox: the input, and the list's field that has it. */
const where = (input: string, field: string) =>
  `\`${input}\` is a mailbox's address: this connection's is its \`${field}\` in connectionsList.`;

/** A search of `connection`, or of all, for the tools that read mail. */
const searchFor = (connection?: string, kind: "read" | null = "read") =>
  toolStep("connectionsSearch", {
    queries: ["list messages of a mailbox", "get one message", "folder"],
    ...(connection === undefined ? {} : { connection }),
    ...(kind === null ? {} : { kind }),
  });

/** What a search said of each tool's mailbox, by the tool, and what marked it. */
const mailboxesIn = (text: string | undefined) => {
  const { readFrom, returned } = readResult(text);
  const found = z
    .array(
      z.object({
        matches: z.array(
          z.object({ action: z.string(), mailbox: z.unknown().optional() })
        ),
      })
    )
    .parse(returned);
  return {
    readFrom,
    mailboxes: new Map(
      found.flatMap(({ matches }) =>
        matches.map(({ action, mailbox }) => [action, mailbox] as const)
      )
    ),
  };
};

describe("the mailbox a search hands a chat's agent", setUpTime, () => {
  it("is the person's own, in the input each tool takes it in and no other, for a call that reads there with nothing more looked up", async () => {
    const member = await signedInApi(idp, "user");
    const gmail = await gmailConnection(member.userId);
    // Its mail names nobody it went to, so the address is only the search's.
    await gmail.holds([gmailMessage("m-1", "Order BK-2417", "How long?")]);
    const subject = String(member.person.oid);
    const outlook = await connectMicrosoft(member, "personal", subject);
    // Signed in to by a name that isn't the address.
    await connectDb()
      .prepare("UPDATE connections SET account_name = ? WHERE id = ?")
      .bind(`${subject}@acme.onmicrosoft.test`, outlook)
      .run();
    const chat = await chatOf(
      member.userId,
      searchFor(gmail.id),
      searchFor(outlook),
      toolStep("connectionsDescribe", {
        connection: outlook,
        actions: ["me.mailFolders.messages.list"],
      }),
      reading(gmail.id, "get one message", "gmail.users.messages.get", {
        id: "m-1",
      }),
      reading(outlook, "list messages", "users.messages.list", {}),
      says("One order.")
    );

    await chat.ask("Read my mail.");

    const [google, microsoft, folder, message, list] = await toolResults(
      chat.stub,
      chat.chat.id
    );
    const inGoogle = mailboxesIn(google?.text);
    const inMicrosoft = mailboxesIn(microsoft?.text);
    expect({
      google: {
        readFrom: inGoogle.readFrom,
        get: inGoogle.mailboxes.get("gmail.users.messages.get"),
        // Takes none: it reads the connection's own.
        own: inGoogle.mailboxes.get("gmail.users.me.messages.list"),
      },
      microsoft: {
        readFrom: inMicrosoft.readFrom,
        list: inMicrosoft.mailboxes.get("users.messages.list"),
        // By folder alone, as its sync reads it: no call of a chat's.
        folder: inMicrosoft.mailboxes.has("me.mailFolders.messages.list"),
      },
      folderDescribed: folder?.text.includes("has no action"),
      message: z
        .object({ body: z.object({ content: z.string() }) })
        .parse(returnedOf(message?.text)).body.content,
      list: returnedOf(list?.text),
    }).toStrictEqual({
      google: {
        readFrom: [`connection ${gmail.id} (its account's name)`],
        get: { userId: gmail.mailbox.toLowerCase() },
        own: undefined,
      },
      microsoft: {
        readFrom: [`connection ${outlook} (its account's name)`],
        list: { mailbox: `${subject}@acme.test` },
        folder: false,
      },
      folderDescribed: true,
      message: "How long?",
      list: { items: [], next: null },
    });
  });

  it("is that of an Outlook as signing in leaves it, which the chat is told how to read, and reads", async () => {
    await env.DB.prepare("DELETE FROM shared_mailbox_pointers").run();
    const member = await signedInApi(idp, "user");
    const subject = String(member.person.oid);
    const outlook = await signedInToMicrosoft(member, "personal", subject);
    const folder = { folder: "inbox" };
    const chat = await chatOf(
      member.userId,
      toolStep("proposeConnectApp", { service: "email", app: "Outlook" }),
      reading(outlook, "list messages", "users.messages.list", {}),
      calling(outlook, "me.mailFolders.messages.list", folder),
      says("Nothing new.")
    );

    await chat.ask("Check my Outlook inbox.");

    const [told, read, byFolder] = await toolResults(chat.stub, chat.chat.id);
    const rights = await connectDb()
      .prepare(
        "SELECT granted_scopes FROM connection_tokens WHERE connection_id = ?"
      )
      .bind(outlook)
      .first<string>("granted_scopes");
    expect({
      told: [
        told?.text.includes("already connected"),
        told?.text.includes("users.messages.list"),
        told?.text.includes("me.mailFolders.messages.list"),
      ],
      // Its own mailbox takes no right to those shared with it.
      rights: ["Mail.ReadWrite", "Mail.ReadWrite.Shared"].map((right) =>
        rights?.split(" ").includes(right)
      ),
      read: returnedOf(read?.text),
      // Named all the same, connect refuses it.
      byFolder: returnedOf(byFolder?.text),
    }).toStrictEqual({
      told: [true, true, false],
      rights: [true, false],
      read: { items: [], next: null },
      byFolder: connectErrors.create("connect.mailbox_not_address").message,
    });
  });

  it("is none for a company's connection, one resource, a wider search, a disconnected one or a connector whose tools only share their names", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const mine = await gmailConnection(member.userId);
    const company = await connectShared(admin, { kind: "everyone" });
    const closed = await connectShared(admin, { kind: "nobody" });
    const theirs = await gmailConnection(other.userId);
    const covered = `invoices-${crypto.randomUUID()}@acme.test`;
    // A connector of their own by its URL, on the same account: one tool is
    // named as Gmail's is, the other reads and takes an input named alike.
    const alikeTools = ["gmail.users.messages.get", "list_messages"];
    const named = await appConnection([], alikeTools, {
      owner: member.userId,
    });
    await named.serves(
      alikeTools.map((name) => ({
        name,
        inputSchema: {
          type: "object",
          properties: { userId: { type: "string" } },
        },
        annotations: { readOnlyHint: true },
      }))
    );
    await connectDb()
      .prepare("UPDATE connections SET account_email = ? WHERE id = ?")
      .bind(mine.mailbox.toLowerCase(), named.id)
      .run();
    const chat = await chatOf(
      member.userId,
      searchFor(company.id),
      searchFor("INVOICES"),
      searchFor(mine.id, null),
      searchFor(),
      searchFor(closed.id),
      searchFor(theirs.id),
      searchFor(named.id),
      searchFor(named.id, null),
      says("Done.")
    );
    await requestGranted(idp, admin, {
      subject: chat.agent,
      object: {
        type: "connection",
        connectionId: company.id,
        resource: covered,
      },
      actions: ["users.messages.list"],
      binding: "INVOICES",
    });

    await chat.ask("Which mail can you read?");

    const results = await toolResults(chat.stub, chat.chat.id);
    const searches = results.map(({ text }) => mailboxesIn(text));
    const [shared, scoped, unnarrowed, , shut, others, alike, anyAlike] =
      searches;
    expect({
      shared: shared?.mailboxes.get("users.messages.list"),
      scoped: scoped?.mailboxes.get("users.messages.list"),
      unnarrowed: unnarrowed?.mailboxes.get("gmail.users.messages.get"),
      none: [shut, others].map((each) => each?.mailboxes.size),
      alike: [alike?.mailboxes, anyAlike?.mailboxes],
      // Every address there is, and what marks a chat for having one.
      addresses: [
        covered,
        ...[mine, company, closed, theirs].map(({ mailbox }) =>
          mailbox.toLowerCase()
        ),
      ].filter((address) =>
        results.some(({ text }) => text.toLowerCase().includes(address))
      ),
      accounts: searches.filter(
        ({ readFrom }) => readFrom?.join(" ").includes("account") === true
      ),
    }).toStrictEqual({
      shared: where("mailbox", "mailbox"),
      scoped: where("mailbox", "resource"),
      unnarrowed: where("userId", "mailbox"),
      none: [0, 0],
      alike: [
        new Map([["list_messages", undefined]]),
        new Map([
          ["gmail.users.messages.get", undefined],
          ["list_messages", undefined],
        ]),
      ],
      addresses: [],
      accounts: [],
    });

    // Disconnected since: nothing of it is found, so nothing is handed over.
    await member.api.connections.disconnect(mine.id);
    const later = await chatOf(
      member.userId,
      searchFor(mine.id),
      says("It's gone.")
    );
    await later.ask("And now?");
    const [gone] = await toolResults(later.stub, later.chat.id);
    const after = mailboxesIn(gone?.text);
    expect([after.mailboxes.size, after.readFrom]).toStrictEqual([
      0,
      undefined,
    ]);
  });
});
