import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionAudience } from "@grasp-os/shared/connect";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { newTeam } from "./admin-teams.ts";
import {
  askSettled,
  chatOf,
  codeResults,
  codeStep,
  returnedOf,
  returnedText,
  says,
  settledResult,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { consentCode } from "./connect-providers.ts";
import { refusedOnApproval } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { suiteToolsChosen } from "./mail-connection.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { auditedDuring, outcome, routed, signedInApi } from "./sign-in.ts";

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
 * A Microsoft 365 account an admin connects for the company, open to
 * `audience`, and its own mailbox.
 */
const connectShared = async (admin: Admin, audience: ConnectionAudience) => {
  const subject = `team-${crypto.randomUUID()}`;
  const { url } = await admin.api.connections.start({
    provider: "microsoft",
    scope: "shared",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(authorization, acmeTenant, subject, sharedGrant),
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
  // Opened, as the chat uses no shared one before an admin chooses who
  // may (connection-audiences.ts).
  await chooseAudience(admin.api, connection.id, audience);
  // Each tool allowed in chats as what it is (GRA-2383).
  await suiteToolsChosen(connection.id, "microsoft");
  return { id: connection.id, mailbox };
};

/** A team of the company's, with `userIds` in it. */
const teamOf = async (...userIds: string[]): Promise<string> => {
  const team = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Service', 'organization', ?)"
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
      `export default async (self, env) => {
        const tried = async (action, input) => { try { const { pending } = await env.connectionsCall({ connection: "MAIL", action, input }); return pending === null ? "done" : "held"; } catch (error) { return error.message; } };
        return {
          list: await tried("users.messages.list", { mailbox: ${JSON.stringify(mailbox.toUpperCase())} }),
          move: await tried("users.messages.move", { mailbox: ${JSON.stringify(mailbox)}, message: "m-1", destinationId: "archive" }),
        };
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
      teams: [await teamOf(named.userId)],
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
 * its output, or the code it was refused with.
 */
const calling = (name: string, action: string, input: unknown) =>
  codeStep(
    `export default async (self, env) => { try { return (await env.connectionsCall({ connection: ${JSON.stringify(name)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} })).output; } catch (error) { return error.code ?? error.message; } };`
  );

describe("a company connection's own mailbox", setUpTime, () => {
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

  it("is read in chat by whoever the connection is open to, at its own address, and by nobody else", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const outside = await signedInApi(idp, "user");
    const teamId = await newTeam(admin, [member]);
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
      outside: "connect.connection_not_found",
      nobodys: "connect.connection_not_found",
    });
  });

  it("sends nothing held from it once the person left the team it is open to", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const teamId = await newTeam(admin, [member]);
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
