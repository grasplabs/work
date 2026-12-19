import {
  connectErrors,
  defaultToolClassAudiences,
} from "@grasp-os/shared/connect";
import { env } from "cloudflare:workers";
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { nativeToolClasses } from "../src/native-tool-classes.gen.ts";
import { checkedClassOf, classOff } from "../src/tool-classes.ts";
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
import { allEvents, eventsAfter, logHead } from "./audit-events.ts";
import { chooseAudience } from "./brain-audiences.ts";
import {
  consentCode,
  googleHoldUrl,
  graphSentUrl,
} from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import { fakeShopHost } from "./shopify-fake.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { auditedDuring, outcome, routed, signedInApi } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// The classes a company turned on, as core keeps them, and the gate core
// checks the chat's agent's calls of a suite's tools against before it
// signs anything for connect: each tool's choice on its connection
// (GRA-2383), and its class on for anyone, as Grasp asks the suite only
// for the rights of those. These start from the ways it can fail: a tool
// nobody allowed, or whose class is off, reaches connect (and so
// Microsoft) anyway; a tool is allowed while Grasp asks no right for it; a
// change leaves no trace, or is made by someone who isn't the company's
// admin; a change to nothing is recorded as one.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

type Admin = Awaited<ReturnType<typeof signedInApi>>;

/**
 * A shared Microsoft 365 mailbox, as an admin connects it: granted
 * `granted`, if given, or what the consent asked for, its callback
 * answered by core with `coreEnv`.
 */
const connectShared = async (
  admin: Admin,
  granted?: string,
  coreEnv: Env = env
) => {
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
  await routed(
    `/api/connections/callback?${query.toString()}`,
    { headers: { cookie: admin.session } },
    coreEnv
  );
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
 * Core's env, with `act` run as core asks connect to finish a connection:
 * once core read the classes it sends, before connect stores it.
 */
const whileConnecting = (act: () => Promise<void>): Env => ({
  ...env,
  CONNECT: new Proxy(env.CONNECT, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (name === "finishConnection" && typeof value === "function") {
        return async (...args: unknown[]): Promise<unknown> => {
          await act();
          return await Reflect.apply(value, target, args);
        };
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  }),
});

/**
 * A grant that holds the defaults' rights (a consent short of them isn't
 * kept), Read company's, and a shared mailbox's, to read and send from
 * it, as pointing Stephen at one asks for: none to send from its own.
 */
const readCompanyGrant =
  "openid profile email offline_access User.Read MailboxSettings.Read Mail.ReadWrite Mail.ReadWrite.Shared Mail.Send.Shared Calendars.ReadWrite Calendars.Read.Shared Files.ReadWrite.All Files.Read.All Sites.Read.All Tasks.ReadWrite Tasks.Read Notes.ReadWrite";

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

/**
 * Someone's own Google Workspace connection, through core's callback:
 * a consent started, coming back granted all it asked (the refusal it
 * ends with, if any), and their connections' statuses.
 */
const googleConsent = (person: Admin) => {
  const mailbox = String(person.person.email);
  const [subject = "", domain = ""] = mailbox.split("@");
  return {
    consent: async (): Promise<URL> => {
      const { url } = await person.api.connections.start({
        provider: "google",
        scope: "personal",
      });
      return new URL(url);
    },
    comeBack: async (authorization: URL): Promise<string | null> => {
      const response = await routed(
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
      return new URL(
        response.headers.get("location") ?? "/",
        "https://acme.test"
      ).searchParams.get("connectionError");
    },
    connected: async (): Promise<string[]> => {
      const listed = await person.api.connections.list();
      return listed
        .filter(({ accountName }) => accountName === mailbox)
        .map(({ status }) => status);
    },
  };
};

/** Tells the providers' fakes at `url` what `body` says. */
const providersAt = async (url: string, body?: unknown): Promise<Response> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return await providers.fetch(
    url,
    body === undefined
      ? undefined
      : { method: "POST", body: JSON.stringify(body) }
  );
};

/** Waits, a bounded while, until a call held at Google is reached. */
const heldAtGoogle = async (): Promise<void> => {
  for (let tries = 0; tries < 200; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- until it is reached
    const response = await providersAt(googleHoldUrl);
    // oxlint-disable-next-line no-await-in-loop -- until it is reached
    const body: unknown = await response.json();
    const { reached } = z.object({ reached: z.boolean() }).parse(body);
    if (reached) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- until it is reached
    await scheduler.wait(25);
  }
  throw new Error("The held call was never reached");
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
      `const tried = async (action, input) => { try { const { pending } = await tools.connectionsCall({ connection: "MAIL", action, input }); return pending === null ? "done" : "held"; } catch (error) { return error.message; } };
        return {
          list: await tried("users.messages.list", { mailbox: ${JSON.stringify(mailbox)} }),
          send: await tried("users.sendMail", { mailbox: ${JSON.stringify(mailbox)}, message: { toRecipients: [{ emailAddress: { address: "ben@acme.test" } }], subject: ${JSON.stringify(subject)}, body: { content: "Attached." } } }),
        };`
    ),
    says("Done.")
  );
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId },
    actions: ["users.messages.list", "users.sendMail"],
    binding: "MAIL",
  });
  return {
    subject,
    answered: async () => {
      await askSettled(chat, "List the mailbox and send Ben the invoice.");
      const [result] = await codeResults(chat.stub, chat.chat.id);
      return result === undefined ? undefined : settledResult(result.text);
    },
  };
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

/** What the chat's agent reads of a class that is off. */
const off = classOff().message;

/** What it reads of a tool nobody allowed on its connection, or Never. */
const notChosen = connectErrors.create("connect.tool_off").message;

/** What it reads of a tool an admin blocked over its connection. */
const blockedByAdmin = connectErrors.create("connect.tool_blocked").message;

/**
 * What `person` chooses for `tool` of `connectionId` on its page
 * (GRA-2383): "ok", or the code it was refused with.
 */
const choose = async (
  person: Admin,
  connectionId: string,
  tool: string,
  choice: "never" | "read" | "write"
): Promise<string> =>
  await outcome(
    person.api.connections.setToolChoices({
      connectionId,
      choices: [{ tool, choice }],
    })
  );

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
 * A chat of `personId`'s whose code sends one mail from the Gmail mailbox
 * `mailbox`, through `MAIL`, which the admin granted its agent, then says
 * what the call answered, or why it was refused.
 */
const chatSending = async (
  admin: Admin,
  personId: string,
  mailbox: string,
  connectionId: string
) => {
  const mail = {
    userId: mailbox,
    to: ["ben@acme.test"],
    subject: `Invoice ${crypto.randomUUID()}`,
    body: "Attached.",
  };
  const chat = await chatOf(
    personId,
    codeStep(
      `try { const { pending } = await tools.connectionsCall({ connection: "MAIL", action: "gmail.users.messages.send", input: ${JSON.stringify(mail)} }); return pending === null ? "sent" : "held"; } catch (error) { return error.message; }`
    ),
    says("Done.")
  );
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId },
    actions: ["gmail.users.messages.send"],
    binding: "MAIL",
  });
  await askSettled(chat, "Send Ben the invoice.");
  const [result] = await codeResults(chat.stub, chat.chat.id);
  return result === undefined ? undefined : settledResult(result.text);
};

/**
 * A Shopify shop, connected for the company by `admin` with the ID and
 * secret of its app, and open to everyone in it: a native connector that
 * is no suite, every tool of which reads the company's.
 */
const connectShop = async (admin: Admin): Promise<{ id: string }> => {
  const clientId = `shop-${crypto.randomUUID()}`;
  await admin.api.connections.connectWithKey({
    source: "native",
    provider: "shopify",
    scope: "shared",
    fields: { clientId, clientSecret: "a-secret" },
    hosts: { "{shop}.myshopify.com": fakeShopHost },
    returnTo: "/connectors/native:shopify",
  });
  const listed = await admin.api.connections.list();
  const connection = listed.find(({ accountName }) => accountName === clientId);
  if (connection === undefined) {
    throw new Error("Expected the shop's connection");
  }
  await chooseAudience(admin.api, connection.id, { kind: "everyone" });
  return { id: connection.id };
};

/**
 * What a new chat of `personId`'s says of listing the shop's orders through
 * `SHOP`, which the admin granted its agent: "done", or why it was refused.
 */
const chatListing = async (
  admin: Admin,
  personId: string,
  connectionId: string
) => {
  const chat = await chatOf(
    personId,
    codeStep(
      `try { await tools.connectionsCall({ connection: "SHOP", action: "orders.list", input: {} }); return "done"; } catch (error) { return error.message; }`
    ),
    says("Done.")
  );
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId },
    actions: ["orders.list"],
    binding: "SHOP",
  });
  await askSettled(chat, "List the shop's orders.");
  const [result] = await codeResults(chat.stub, chat.chat.id);
  return result === undefined ? undefined : settledResult(result.text);
};

/** The classes on for everyone until an admin changes them. */
const onByDefault = new Set(
  Object.entries(defaultToolClassAudiences).flatMap(([toolClass, audience]) =>
    audience.who === "nobody" ? [] : [toolClass]
  )
);

// Whatever a native tool's class is on for by default, Grasp asks the
// suite's rights for before any admin chooses, and the tool may be allowed
// on a connection without turning a class on: reading and changing what is
// the person's own, and nothing that reaches anyone else. A tool moving
// into one of these classes, by what its manifest says it reaches, needs a
// review here: for some, such as Google's
// gmail.users.messages.send (a token that may change mail may send
// it too), the class is the only guard of the right.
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
        "google calendar.calendars.events.create",
        // The person's own primary calendar, by Google's keyword: the read
        // action of the Brain's calendar sync.
        "google calendar.calendars.primary.events.list",
        "google drive.changes.list",
        // The files the person owns in their My Drive, listed: metadata
        // only, no content.
        "google drive.files.own.list",
        "google gmail.users.drafts.create",
        "google gmail.users.labels.list",
        "google gmail.users.me.messages.list",
        "google gmail.users.messages.attachments.get",
        "google gmail.users.messages.get",
        "google gmail.users.messages.list",
        "google gmail.users.messages.modify",
        "google gmail.users.threads.get",
        "google upload.drive.files.create",
        "microsoft me.calendarView.list",
        "microsoft me.drive.items.content.download",
        "microsoft me.drive.root.content.upload",
        "microsoft me.mailFolders.messages.list",
        "microsoft me.onenote.pages.get",
        "microsoft me.onenote.sections.list",
        "microsoft me.onenote.sections.pages.create",
        "microsoft me.onenote.sections.pages.list",
        "microsoft me.todo.lists.list",
        "microsoft me.todo.lists.tasks.create",
        "microsoft me.todo.lists.tasks.list",
        "microsoft me.todo.lists.tasks.update",
        "microsoft users.events.create",
        "microsoft users.events.update",
        "microsoft users.mailFolders.messages.list",
        "microsoft users.messages.attachments.get",
        "microsoft users.messages.get",
        "microsoft users.messages.list",
        "microsoft users.messages.move",
        "microsoft users.messages.update",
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
      env.DB.prepare("DELETE FROM agent_tool_classes"),
    ]);
  });

  it("refuse a suite's tool nobody allowed on its connection in core, so connect never sees it", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await connectShared(admin, everyRightGrant);
    await pointedAt(admin, mailbox);
    await admin.api.connections.setToolClass("reach-others", {
      who: "everyone",
    });
    const chat = await chatCalling(admin, person.userId, mailbox, id);
    // The list as Read; the send nobody chose, then Never.
    await expect(
      choose(admin, id, "users.messages.list", "read")
    ).resolves.toBe("ok");
    await expect(chat.answered()).resolves.toBe(
      answer({ list: "done", send: notChosen })
    );
    await choose(admin, id, "users.sendMail", "never");
    const never = await chatCalling(admin, person.userId, mailbox, id);
    await expect(never.answered()).resolves.toBe(
      answer({ list: "done", send: notChosen })
    );

    const calls = await connectCalls(id);
    expect({
      sends: calls.filter(({ detail }) => detail.action === "users.sendMail"),
      sent: await sentWith(chat.subject),
    }).toStrictEqual({ sends: [], sent: [] });
  });

  it("keep a suite's send from being allowed while Reach others is off for everyone, so connect never sees it", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await connectShared(admin, readCompanyGrant);
    await pointedAt(admin, mailbox);
    const chat = await chatCalling(admin, person.userId, mailbox, id);

    expect({
      list: await choose(admin, id, "users.messages.list", "read"),
      // Grasp asks Microsoft for no right to send while the class is off.
      send: await choose(admin, id, "users.sendMail", "write"),
    }).toStrictEqual({ list: "ok", send: "connection.tool_class_off" });
    await expect(chat.answered()).resolves.toBe(
      answer({ list: "done", send: notChosen })
    );
    const calls = await connectCalls(id);
    expect(
      calls.filter(({ detail }) => detail.action === "users.sendMail")
    ).toStrictEqual([]);
  });

  it("keep the send from a person's own Gmail from being allowed, by its owner too, while Reach others is off", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await ownGmail(person);

    await expect(
      choose(person, id, "gmail.users.messages.send", "write")
    ).resolves.toBe("connection.tool_class_off");
    await expect(chatSending(admin, person.userId, mailbox, id)).resolves.toBe(
      returnedText(notChosen)
    );
    const calls = await connectCalls(id);
    expect(
      calls.filter(
        ({ detail }) => detail.action === "gmail.users.messages.send"
      )
    ).toStrictEqual([]);
  });

  it("refuse a suite's tool chosen while its class was on once the class is off for everyone", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await connectShared(admin, everyRightGrant);
    await pointedAt(admin, mailbox);
    await admin.api.connections.setToolClass("reach-others", {
      who: "everyone",
    });
    await choose(admin, id, "users.messages.list", "read");
    await choose(admin, id, "users.sendMail", "write");
    await admin.api.connections.setToolClass("reach-others", {
      who: "nobody",
    });
    const chat = await chatCalling(admin, person.userId, mailbox, id);

    await expect(chat.answered()).resolves.toBe(
      answer({ list: "done", send: off })
    );
  });

  it("let a suite's tool chosen as Write through for everyone its connection is open to, once its class is on, and the send waits for its person", async () => {
    const admin = await signedInApi(idp, "admin");
    const inTeam = await signedInApi(idp, "user");
    const outside = await signedInApi(idp, "user");
    // Granted every right already, so turning it on asks no one to connect
    // again.
    const { id, mailbox } = await connectShared(admin, everyRightGrant);
    await pointedAt(admin, mailbox);
    // On, for the company: which rights Grasp asks for, not who may.
    await admin.api.connections.setToolClass("reach-others", {
      who: "everyone",
    });
    expect({
      list: await choose(admin, id, "users.messages.list", "read"),
      send: await choose(admin, id, "users.sendMail", "write"),
    }).toStrictEqual({ list: "ok", send: "ok" });

    const theirs = await chatCalling(admin, inTeam.userId, mailbox, id);
    await expect(theirs.answered()).resolves.toBe(
      answer({ list: "done", send: "held" })
    );
    const others = await chatCalling(admin, outside.userId, mailbox, id);
    await expect(others.answered()).resolves.toBe(
      answer({ list: "done", send: "held" })
    );
    // Held for the person to confirm: nothing has gone out yet.
    await expect(sentWith(theirs.subject)).resolves.toStrictEqual([]);
  });

  it("let a suite's tool be Read only when it only reads, and be chosen on a shared connection by its admins alone", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const { id } = await connectShared(admin, everyRightGrant);
    await admin.api.connections.setToolClass("reach-others", {
      who: "everyone",
    });
    const readOfSend = await choose(admin, id, "users.sendMail", "read");
    const byMember = await choose(member, id, "users.messages.list", "read");
    const { list, never, tools } =
      await admin.api.connections.connectionToolChoices(id);

    expect({
      readOfSend,
      member: byMember,
      // As connect answers them: a suite's list comes with its release,
      // and Microsoft 365's declares no tool Grasp never runs.
      list,
      never,
      shown: tools
        .filter(({ name }) =>
          ["users.messages.list", "users.sendMail"].includes(name)
        )
        .map(({ name, readOnly, choice }) => ({ name, readOnly, choice })),
    }).toStrictEqual({
      readOfSend: "connection.tool_not_read_only",
      member: "role.forbidden",
      list: "read",
      never: 0,
      // Connecting started its own mailbox's list allowed (Read own's).
      shown: [
        { name: "users.messages.list", readOnly: true, choice: "read" },
        { name: "users.sendMail", readOnly: false, choice: null },
      ],
    });
  });

  it("refuse a member's choices on a shared suite connection as theirs to make, before what the class allows, each refusal recorded", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    // Reach others off: an admin's Write of a send would be refused for
    // its class, a member's for who they are, first.
    const { id } = await connectShared(admin, readCompanyGrant);

    // Connect's events too: it records the refusals it makes.
    const after = await logHead();
    expect({
      memberSend: await choose(member, id, "users.sendMail", "write"),
      memberReads: await outcome(member.api.connections.allowReadTools(id)),
      adminSend: await choose(admin, id, "users.sendMail", "write"),
    }).toStrictEqual({
      memberSend: "role.forbidden",
      memberReads: "role.forbidden",
      adminSend: "connection.tool_class_off",
    });
    const events = await eventsAfter(after);

    expect(
      events
        .filter(
          ({ action, detail }) =>
            action === "connection.tool.chosen" && detail.outcome === "refused"
        )
        .map(({ detail }) => detail.reason)
    ).toStrictEqual([
      "role.forbidden",
      "role.forbidden",
      // The admin's, for what it asks: its class is off.
      "connection.tool_class_off",
    ]);
  });

  it("let an admin block a suite's tool over a person's own connection, which its owner then can't allow, and only an admin", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const person = await signedInApi(idp, "user");
    const { id, mailbox } = await ownGmail(person);
    const tool = "gmail.users.messages.list";
    const blockList = async (who: Admin, blocked: boolean) =>
      await outcome(
        who.api.connections.blockSuiteTools({
          provider: "google",
          changes: [{ tool, blocked }],
        })
      );
    onTestFinished(async () => {
      await blockList(admin, false);
    });
    const chosen = await choose(person, id, tool, "read");
    const byMember = await blockList(member, true);
    const byAdmin = await blockList(admin, true);
    const allowAgain = await choose(person, id, tool, "write");
    const chat = await chatOf(
      person.userId,
      codeStep(
        `try { await tools.connectionsCall({ connection: ${JSON.stringify(id)}, action: ${JSON.stringify(tool)}, input: { userId: ${JSON.stringify(mailbox)} } }); return "read"; } catch (error) { return error.message; }`
      ),
      says("Done.")
    );
    await chat.ask("What's in my inbox?");
    const [result] = await codeResults(chat.stub, chat.chat.id);
    const { tools: listed } = await admin.api.connections.suiteTools("google");

    expect({
      chosen,
      byMember,
      byAdmin,
      allowAgain,
      // Refused as blocked, before connect sees it: nobody asks its owner.
      called: result?.text,
      listed: listed.find(({ name }) => name === tool)?.blocked,
    }).toStrictEqual({
      chosen: "ok",
      byMember: "role.forbidden",
      byAdmin: "ok",
      allowAgain: "connect.tool_blocked",
      called: returnedText(blockedByAdmin),
      listed: true,
    });
    const calls = await connectCalls(id);
    expect(calls.filter(({ detail }) => detail.action === tool)).toStrictEqual(
      []
    );
  });

  it("start a shared suite connection with its reads allowed but those whose class is off for everyone, write none when a class is turned on later, and allow those in one go then", async () => {
    const admin = await signedInApi(idp, "admin");
    const { id } = await connectShared(admin, everyRightGrant);
    const toolsNow = async () => {
      const { tools } = await admin.api.connections.connectionToolChoices(id);
      const toolOf = (name: string) => tools.find((tool) => tool.name === name);
      return {
        list: toolOf("users.messages.list")?.choice,
        drive: toolOf("drives.items.children.list")?.choice,
        driveOff: toolOf("drives.items.children.list")?.classOff,
        teams: toolOf("me.chats.list")?.choice,
        send: toolOf("users.sendMail")?.choice,
      };
    };
    const connected = await toolsNow();
    await admin.api.connections.setToolClass("read-company", {
      who: "everyone",
    });
    const turnedOn = await toolsNow();
    const { allowed } = await admin.api.connections.allowReadTools(id);

    expect({
      connected,
      turnedOn,
      some: allowed > 0,
      allowedThen: await toolsNow(),
    }).toStrictEqual({
      // Its own mailbox's list is Read own's, on by default; Read the
      // company's and Read others' words are off: never started allowed,
      // and a change never is.
      connected: {
        list: "read",
        drive: null,
        driveOff: "read-company",
        teams: null,
        send: null,
      },
      // Turned on, it can be allowed, and nothing allowed it.
      turnedOn: {
        list: "read",
        drive: null,
        driveOff: undefined,
        teams: null,
        send: null,
      },
      some: true,
      allowedThen: {
        list: "read",
        drive: "read",
        driveOff: undefined,
        teams: null,
        send: null,
      },
    });
  });

  it("hold every read of an app connected with a login while Read company is off, and let the agent make one once it is on and the read allowed", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id } = await connectShop(admin);
    const choicesNow = async () => {
      const { tools } = await admin.api.connections.connectionToolChoices(id);
      return tools.map(({ choice, classOff: held }) => ({ choice, held }));
    };
    const held = await choicesNow();
    const whileOff = {
      one: await choose(admin, id, "orders.list", "read"),
      all: await admin.api.connections.allowReadTools(id),
      agent: await chatListing(admin, person.userId, id),
      calls: await connectCalls(id),
    };
    await admin.api.connections.setToolClass("read-company", {
      who: "everyone",
    });
    const { allowed } = await admin.api.connections.allowReadTools(id);

    expect(held.length).toBeGreaterThan(0);
    expect(new Set(held.map((each) => JSON.stringify(each)))).toStrictEqual(
      new Set([JSON.stringify({ choice: null, held: "read-company" })])
    );
    expect(whileOff).toMatchObject({
      one: "connection.tool_class_off",
      all: { allowed: 0 },
      agent: returnedText(notChosen),
      calls: [],
    });
    expect(allowed).toBe(held.length);
    await expect(chatListing(admin, person.userId, id)).resolves.toBe(
      returnedText("done")
    );
  });

  it("take back the reads a connection started with of a class turned off while connect stored it, keeping the other classes' reads and an earlier connection's, so turning it on again allows none", async () => {
    const admin = await signedInApi(idp, "admin");
    await admin.api.connections.setToolClass("read-company", {
      who: "everyone",
    });
    const earlier = await connectShared(admin, everyRightGrant);
    const after = await logHead();
    const made = await connectShared(
      admin,
      everyRightGrant,
      whileConnecting(async () => {
        await admin.api.connections.setToolClass("read-company", {
          who: "nobody",
        });
      })
    );
    await admin.api.connections.setToolClass("read-company", {
      who: "everyone",
    });
    const readsOf = async (id: string) => {
      const { tools } = await admin.api.connections.connectionToolChoices(id);
      return tools
        .filter(({ choice }) => choice === "read")
        .map(({ name }) => name);
    };
    const reads = {
      made: await readsOf(made.id),
      earlier: await readsOf(earlier.id),
    };
    const events = await eventsAfter(after);
    const counted = (action: string, key: string) =>
      events
        .filter(
          ({ action: each, target, detail }) =>
            each === action &&
            target?.id === made.id &&
            detail.outcome === "ok" &&
            detail[key] !== undefined
        )
        .map(({ actor, detail }) => ({
          actor: actor.type,
          [key]: detail[key],
        }));
    const withdrawn = reads.earlier.filter(
      (tool) => !reads.made.includes(tool)
    );

    expect({
      list: reads.made.includes("users.messages.list"),
      drive: {
        made: reads.made.includes("drives.items.children.list"),
        earlier: reads.earlier.includes("drives.items.children.list"),
      },
      // Exactly Read the company's: what the earlier one has and it hasn't.
      withdrawnClasses: [
        ...new Set(withdrawn.map((tool) => checkedClassOf("microsoft", tool))),
      ],
      connected: counted("connection.connect", "readsAllowed"),
      tookBack: counted("connection.tool.chosen", "withdrawn"),
    }).toStrictEqual({
      // Read own's, unchanged, stays.
      list: true,
      drive: { made: false, earlier: true },
      withdrawnClasses: ["read-company"],
      // The connect event counts what it wrote; the system's event what it
      // took back: what is left is the one less the other.
      connected: [
        { actor: "person", readsAllowed: reads.made.length + withdrawn.length },
      ],
      tookBack: [{ actor: "system", withdrawn: withdrawn.length }],
    });
  });

  it("take back a class's reads when it was turned off and on again while connect stored the connection, all within one millisecond", async () => {
    const admin = await signedInApi(idp, "admin");
    const turn = async (who: "everyone" | "nobody"): Promise<void> => {
      await admin.api.connections.setToolClass("read-company", { who });
    };
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await turn("everyone");
    const { id } = await connectShared(
      admin,
      everyRightGrant,
      whileConnecting(async () => {
        await turn("nobody");
        await turn("everyone");
      })
    );
    const { tools } = await admin.api.connections.connectionToolChoices(id);
    const choiceOf = (name: string) =>
      tools.find((tool) => tool.name === name)?.choice;

    expect({
      list: choiceOf("users.messages.list"),
      drive: choiceOf("drives.items.children.list"),
    }).toStrictEqual({ list: "read", drive: null });
  });

  it("keep Read others' words off by default, so the agent's read of Teams chats can't be allowed and is refused in core", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const { id } = await connectShared(admin, everyRightGrant);
    await expect(choose(admin, id, "me.chats.list", "read")).resolves.toBe(
      "connection.tool_class_off"
    );
    const chat = await chatOf(
      person.userId,
      codeStep(
        `try { await tools.connectionsCall({ connection: "TEAMS", action: "me.chats.list", input: {} }); return "read"; } catch (error) { return error.message; }`
      ),
      says("Done.")
    );
    await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "connection", connectionId: id },
      actions: ["me.chats.list"],
      binding: "TEAMS",
    });

    expect(defaultToolClassAudiences["read-others"]).toStrictEqual({
      who: "nobody",
    });
    await chat.ask("What did Lisa ask me in Teams?");
    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect(result?.text).toBe(returnedText(notChosen));
    const calls = await connectCalls(id);
    expect(
      calls.filter(({ detail }) => detail.action === "me.chats.list")
    ).toStrictEqual([]);
  });

  it("are changed by the company's admins only, and on for everyone or off, never some teams", async () => {
    const member = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");

    expect({
      member: await outcome(
        member.api.connections.setToolClass("reach-others", { who: "everyone" })
      ),
      memberReads: await outcome(member.api.connections.toolClasses()),
      // On for some teams restricts nobody: refused, a team it has too.
      someTeams: await outcome(
        admin.api.connections.setToolClass("reach-others", {
          who: "teams",
          teams: [await teamOf(member.userId)],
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
      someTeams: "connection.invalid",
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

  it("record each change in the audit log, and nothing for a change to nothing", async () => {
    const admin = await signedInApi(idp, "admin");

    const events = await auditedDuring(async () => {
      await admin.api.connections.setToolClass("change-company", {
        who: "everyone",
      });
      // The same again, and a default as it is: neither changes anything.
      await admin.api.connections.setToolClass("change-company", {
        who: "everyone",
      });
      await admin.api.connections.setToolClass("read-own", { who: "everyone" });
      await admin.api.connections.setToolClass("change-company", {
        who: "nobody",
      });
    });

    expect(
      events
        .filter(({ action }) => action === "connection.class.changed")
        .map(({ actor, target, detail }) => ({ actor, target, detail }))
    ).toStrictEqual([
      {
        actor: { type: "person", userId: admin.userId },
        target: { type: "tool_class", id: "change-company" },
        detail: { toolClass: "change-company", who: "everyone" },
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
      who: "everyone",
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

  it("keep someone's consent only if it was granted what the classes on as it comes back need", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const google = googleConsent(person);

    // Started while Change own was off; turned on before it came back.
    await admin.api.connections.setToolClass("change-own", { who: "nobody" });
    const started = await google.consent();
    await admin.api.connections.setToolClass("change-own", {
      who: "everyone",
    });
    const refused = await google.comeBack(started);
    const afterRefusal = await google.connected();
    const accepted = await google.comeBack(await google.consent());
    expect({
      refused,
      afterRefusal,
      accepted,
      afterAccepting: await google.connected(),
    }).toStrictEqual({
      refused: "connection.consent_partial",
      afterRefusal: [],
      accepted: null,
      afterAccepting: ["active"],
    });
  });

  it("ask a consent to be given again for a class turned on while it was being stored", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const google = googleConsent(person);
    // Started while Change own was off.
    await admin.api.connections.setToolClass("change-own", { who: "nobody" });
    const started = await google.consent();
    // Held after connect checked its grant, before it stores the connection.
    await providersAt(googleHoldUrl, { hold: true });
    const finishing = google.comeBack(started);
    try {
      await heldAtGoogle();
      await admin.api.connections.setToolClass("change-own", {
        who: "everyone",
      });
    } finally {
      await providersAt(googleHoldUrl, { hold: false });
    }
    expect({
      ended: await finishing,
      connections: await google.connected(),
    }).toStrictEqual({
      ended: "connection.consent_partial",
      connections: ["needs_reauth"],
    });
  });
});
