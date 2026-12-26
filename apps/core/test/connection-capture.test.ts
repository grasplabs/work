import { brainOf, personalBrainOf } from "@grasp-os/brain/contract";
import { auditOutboxTakeMax, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { brainOwnExportPath } from "@grasp-os/shared/brain-exports";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { uploadErrors } from "@grasp-os/shared/uploads";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { ConnectionsApi } from "../src/agent-connections.ts";
import { chatAgentId } from "../src/agent-scope.ts";
import {
  drainAuditOutboxes,
  drainConnectOutboxSoon,
} from "../src/audit-drains.ts";
import {
  addSource,
  eraseOwnGroup,
  erasePerson,
  eraseSource,
  listSourcesAs,
  ownBrainExport,
  ownBrainExportFile,
  personalSourceAccess,
  readableVersionsAs,
  readSourceVersionAs,
  recallAs,
  startOwnBrainExport,
} from "../src/brain/index.ts";
import { captureGroupOf } from "../src/brain/origins.ts";
import { captureRead } from "../src/connections/captures/capture.ts";
import {
  allowCapture,
  completeOwedForgets,
  forgetCapture,
} from "../src/connections/captures/forgetting.ts";
import {
  consentOf,
  noChoice,
} from "../src/connections/captures/generations.ts";
import type { Consent } from "../src/connections/captures/generations.ts";
import { captureIdOf } from "../src/connections/captures/key.ts";
import { personOf } from "../src/connections/connections.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import {
  activeTurnIn,
  chatObjectOf,
  chatOf,
  codeResults,
  codeStep,
  conversationIn,
  returnedOf,
  says,
  testRunOpening,
  waitingStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents, loggedEvents } from "./audit-events.ts";
import { finishedByTheClock } from "./brain-own-store.ts";
import { copyOfStore, restoreStore } from "./brain-store-copy.ts";
import { ownAlarmRun } from "./brain-worked.ts";
import {
  askedAnd,
  consentCode,
  graphAttachmentUrl,
  stephenGoogleUrl,
  stephenGraphUrl,
} from "./connect-providers.ts";
import { afterFirstRead } from "./d1-after-first-read.ts";
import { withEarlierConnect } from "./earlier-connect.ts";
import {
  gmailConnection,
  gmailHeld,
  gmailMessage,
  gmailRights,
  worldHolds,
} from "./gmail-mailbox.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import {
  appConnection,
  mailWithSearch,
  suiteToolsChosen,
} from "./mail-connection.ts";
import { clockTasks } from "./maintenance.ts";
import { pdfWithText } from "./pdf-file.ts";
import { acmeTenant, clientOrigin, signInConfig } from "./sign-in-config.ts";
import { openRpc, outcome, routed, signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// Capture (GRA-1730, src/connections/captures/capture.ts): what a chat's agent reads
// through its person's own connection, with a tool that reaches their own
// things, is kept in the Brain, an item a source per tool, for that person
// alone, in their own store. These start from the ways it can fail (the
// threat model and decisions on GRA-1730): someone else recalls what was
// read in another's chat; a read of a shared connection, or of the
// company's or others' things, outlives the person's access at the source;
// a change, or an answer naming no item is kept; one tool's view of an
// item replaces another's; a credential is stored; a failing Brain fails
// or holds up the agent.

const idp = mockIdp();

/** Signing people in, connecting and granting can be slow on CI. */
const setUpTime = { timeout: 90_000 };

const budget = { tokens: 4000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;
type Chat = Awaited<ReturnType<typeof chatOf>>;

/** A word nothing else holds. */
const markerOf = (): string => `cap${crypto.randomUUID().replaceAll("-", "")}`;

/** Code that calls `action` on `binding` with `input`, giving its output. */
const calling = (binding: string, action: string, input: unknown) =>
  `(await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} })).output`;

/** A test file, from the fixtures the test assets serve. */
const fixture = async (name: string): Promise<Uint8Array> => {
  const response = await env.ASSETS.fetch(`https://assets/uploads/${name}`);
  return new Uint8Array(await response.arrayBuffer());
};

/** A code step running `calls` in order, returning what the last gave. */
const step = (...calls: string[]) =>
  codeStep(
    `let last; ${calls.map((call) => `last = ${call};`).join(" ")} return last;`
  );

/** Grants the chat's agent `actions` on `connectionId` under `binding`. */
const grant = async (
  chat: Chat,
  connectionId: string,
  binding: string,
  actions: string[]
) => {
  const admin = await signedInApi(idp, "admin");
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId },
    actions,
    binding,
  });
};

/** `person`'s own connection to `provider`, as `subject` with `rights`. */
const ownConnection = async (
  person: Person,
  provider: "google" | "microsoft",
  subject: string,
  rights: string
) => {
  const { url } = await person.api.connections.start({
    provider,
    scope: "personal",
  });
  const authorization = new URL(url);
  const tenant =
    provider === "google" ? signInConfig.google.hostedDomain : acmeTenant;
  const query = new URLSearchParams({
    code: consentCode(
      authorization,
      tenant,
      subject,
      askedAnd(authorization, rights)
    ),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: person.session },
  });
  const listed = await person.api.connections.list();
  const connection = listed.find(
    ({ accountName }) => accountName === `${subject}@acme.test`
  );
  if (connection === undefined) {
    throw new Error(`Expected ${subject}'s connection`);
  }
  // Each tool allowed in chats as what it is, as its owner would on its
  // page (GRA-2383).
  await suiteToolsChosen(connection.id, provider);
  return { connectionId: connection.id, mailbox: `${subject}@acme.test` };
};

/** `person`'s own Google account, their sign-in's address: its mail reaches theirs alone. */
const ownGmail = async (person: Person) =>
  await ownConnection(
    person,
    "google",
    String(person.person.email).replace(/@.*$/u, ""),
    gmailRights
  );

/** `person`'s own Microsoft 365 account: its mail tools reach any mailbox. */
const ownMicrosoft = async (person: Person) =>
  await ownConnection(
    person,
    "microsoft",
    String(person.person.oid),
    "openid profile email offline_access User.Read MailboxSettings.Read Mail.ReadWrite"
  );

/** Gmail's answer to gmail.users.messages.get, as connect hands it on. */
const gmailRead = (id: string, subject: string): string =>
  JSON.stringify({
    id,
    threadId: id,
    payload: {
      mimeType: "text/plain",
      headers: [{ name: "Subject", value: subject }],
    },
    body: { contentType: "text", content: subject },
    attachments: [],
  });

/**
 * What `personId` recalls for `question` by its words and exact parts,
 * each item's text and version: with their own store, as their own web
 * chat does, unless `personal` is false, as an App, a workflow or the SDK
 * asks. A passage found by meaning alone is left out, so what a test
 * asserts never depends on which readable passages lie nearest the
 * question.
 */
const recalled = async (
  personId: string,
  question: string,
  personal = true
) => {
  const { items } = await recallAs(env, personId, {
    personal,
    question,
    budget,
  });
  return {
    texts: items
      .filter(({ found }) => found !== "meaning")
      .map(({ source, version, text }) => ({
        producer: source.producer,
        version,
        text,
      })),
  };
};

/** The capture events about `connectionId`, once `count` of them are in. */
const captures = async (
  connectionId: string,
  count = 1
): Promise<AuditEvent[]> => {
  const mine = async () => {
    const events = await allEvents();
    return events.filter(
      ({ action, target }) =>
        action.startsWith("brain.capture.") && target?.id === connectionId
    );
  };
  await vi.waitFor(
    async () => {
      const found = await mine();
      expect(found.length).toBeGreaterThanOrEqual(count);
    },
    { timeout: 10_000, interval: 50 }
  );
  return await mine();
};

/** An event as the tests compare it: its chat aside. */
const shown = ({ action, actor, detail }: AuditEvent) => ({
  action,
  onBehalfOf: actor.type === "agent" ? actor.onBehalfOf : null,
  detail: Object.fromEntries(
    Object.entries(detail).filter(([key]) => key !== "chat")
  ),
});

describe("what a chat's agent reads through a connection", setUpTime, () => {
  it("keeps a message the person read from their own mail, for them alone, and their recall finds it; a list, never, even of one", async () => {
    const [person, stranger] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const quote = `quote-${marker}`;
    await worldHolds(stephenGoogleUrl, {
      mailbox,
      events: [],
      messages: [
        gmailMessage(quote, `Quote ${marker}`, "The quote."),
        gmailMessage(`order-${marker}`, `Order ${marker}`, "The order."),
      ],
    });
    const chat = await chatOf(
      person.userId,
      step(
        calling("MAIL", "gmail.users.messages.get", {
          userId: mailbox,
          id: quote,
        })
      ),
      says("Read it."),
      // A search with exactly one hit: still a list, never kept.
      step(
        calling("MAIL", "gmail.users.messages.list", {
          userId: mailbox,
          q: `order-${marker}`,
        })
      ),
      says("Listed it.")
    );
    await grant(chat, connectionId, "MAIL", [
      "gmail.users.messages.get",
      "gmail.users.messages.list",
    ]);

    await chat.ask("Read the quote.");
    await chat.ask("List the order.");
    const events = await captures(connectionId, 2);

    const found = await recalled(person.userId, marker);
    expect({
      events: events.map(shown),
      // The read message alone: the list kept nothing of either.
      items: found.texts.map(({ producer, text }) => ({
        producer,
        quote: text.includes(`Quote ${marker}`),
        order: text.includes(`Order ${marker}`),
      })),
      stranger: await recalled(stranger.userId, marker),
    }).toStrictEqual({
      events: [
        {
          action: "brain.capture.kept",
          onBehalfOf: person.userId,
          detail: { items: 1, kept: 1, failed: 0, skipped: 0 },
        },
        {
          action: "brain.capture.skipped",
          onBehalfOf: person.userId,
          detail: { reason: "list", items: 1, kept: 0, failed: 0, skipped: 1 },
        },
      ],
      items: [{ producer: "capture", quote: true, order: false }],
      stranger: { texts: [] },
    });
    expect(JSON.stringify(events)).not.toContain(marker);
  });

  it("keeps a message read again by the same tool as its next version", async () => {
    const person = await signedInApi(idp, "user");
    const [marker, inBody] = [markerOf(), markerOf()];
    const { connectionId, mailbox } = await ownGmail(person);
    const id = `quote-${marker}`;
    const read = calling("MAIL", "gmail.users.messages.get", {
      userId: mailbox,
      id,
    });
    const chat = await chatOf(
      person.userId,
      step(read),
      says("Read it."),
      step(read),
      says("Read it again.")
    );
    await grant(chat, connectionId, "MAIL", ["gmail.users.messages.get"]);

    await worldHolds(stephenGoogleUrl, {
      mailbox,
      events: [],
      messages: [gmailMessage(id, `Quote ${marker}`, "draft")],
    });
    await chat.ask("Read the quote.");
    await captures(connectionId, 1);
    await worldHolds(stephenGoogleUrl, {
      mailbox,
      events: [],
      messages: [gmailMessage(id, `Quote ${marker}`, inBody)],
    });
    await chat.ask("Read it again.");
    await captures(connectionId, 2);

    const { texts } = await recalled(person.userId, `quote ${marker}`);
    expect(
      texts.map(({ version, text }) => ({
        version,
        latest: text.includes(inBody),
      }))
    ).toStrictEqual([{ version: 2, latest: true }]);
  });

  it("adds only its read time, and no version, when a message is read again unchanged on a later day", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const id = `quote-${marker}`;
    const read = {
      output: gmailRead(id, `Quote ${marker}`),
      provenance: [id],
      keep: true as const,
    };
    const capture = async (readAt: Date) => {
      await captureRead(
        env,
        {
          workspaceId: personalWorkspaceId(person.userId),
          agentId: chatAgentId,
          chatId: chatIdSchema.parse(crypto.randomUUID()),
          personId: person.userId,
          runId: crypto.randomUUID(),
        },
        connectionId,
        "gmail.users.messages.get",
        { userId: mailbox, id },
        { result: read, seen: noChoice, readAt }
      );
    };
    const key = await captureIdOf(
      connectionId,
      person.userId,
      "gmail.users.messages.get",
      id
    );
    /** The source as the person's Sources page lists it. */
    const listed = async () => {
      const { sources } = await person.api.brainSources.list();
      return sources
        .filter(({ source }) => source.id === key)
        .map(({ versions, readAt }) => ({
          versions,
          readOn: readAt?.slice(0, 10),
        }));
    };
    const today = new Date();
    const tomorrow = new Date(today.getTime() + 86_400_000);

    await capture(today);
    const first = await listed();
    await capture(tomorrow);

    expect({ first, again: await listed() }).toStrictEqual({
      first: [{ versions: 1, readOn: today.toISOString().slice(0, 10) }],
      again: [{ versions: 1, readOn: tomorrow.toISOString().slice(0, 10) }],
    });
  });

  it("keeps nothing of a tool that reaches beyond the person's own things, counted as skipped", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownMicrosoft(person);
    await worldHolds(stephenGraphUrl, {
      mailbox,
      events: [],
      messages: [`quote-${marker}`, `order-${marker}`].map((id) => ({
        id,
        subject: `${id} ${marker}`,
        body: { contentType: "text", content: "About it" },
        receivedDateTime: "2026-11-12T09:00:00Z",
        from: { emailAddress: { address: "ben@acme.test", name: "Ben" } },
      })),
    });
    const chat = await chatOf(
      person.userId,
      step(calling("MAIL", "users.messages.list", { mailbox })),
      says("Found them.")
    );
    await grant(chat, connectionId, "MAIL", ["users.messages.list"]);

    await chat.ask("Find them.");
    const events = await captures(connectionId);

    expect({
      events: events.map(shown),
      recalled: await recalled(person.userId, marker),
    }).toStrictEqual({
      events: [
        {
          action: "brain.capture.skipped",
          onBehalfOf: person.userId,
          detail: { reason: "reach", items: 2, kept: 0, failed: 0, skipped: 2 },
        },
      ],
      recalled: { texts: [] },
    });
  });

  it("keeps nothing from a shared connection with no audience, which the chat's agent can't read even granted", async () => {
    const person = await signedInApi(idp, "user");
    const [sharedMarker, witness] = [markerOf(), markerOf()];
    const shared = await gmailConnection();
    const own = await ownGmail(person);
    await shared.holds([
      gmailMessage(`message-${sharedMarker}`, sharedMarker, "Shared."),
    ]);
    await worldHolds(stephenGoogleUrl, {
      mailbox: own.mailbox,
      events: [],
      messages: [gmailMessage(`message-${witness}`, witness, "Own.")],
    });
    const chat = await chatOf(
      person.userId,
      step(
        calling("SHARED", "gmail.users.messages.get", {
          userId: shared.mailbox,
          id: `message-${sharedMarker}`,
        })
      ),
      says("Found it."),
      step(
        calling("OWN", "gmail.users.messages.get", {
          userId: own.mailbox,
          id: `message-${witness}`,
        })
      ),
      says("Found it.")
    );
    await grant(chat, shared.id, "SHARED", ["gmail.users.messages.get"]);
    await grant(chat, own.connectionId, "OWN", ["gmail.users.messages.get"]);

    for (const ask of ["Find shared.", "Find own."]) {
      // oxlint-disable-next-line no-await-in-loop -- one turn at a time
      await chat.ask(ask);
    }
    // Each capture starts as its call answers, the others' at once: once
    // the last call's is in, the earlier ones have ended.
    const witnessed = await captures(own.connectionId);
    const quiet = await allEvents();

    expect({
      // Refused before it reached the mailbox.
      shared: await shared.read(),
      recalled: await recalled(person.userId, sharedMarker),
      witnessed: witnessed.map(shown),
      quiet: quiet.filter(
        ({ action, target }) =>
          action.startsWith("brain.capture.") && target?.id === shared.id
      ),
    }).toStrictEqual({
      shared: [],
      recalled: { texts: [] },
      witnessed: [
        {
          action: "brain.capture.kept",
          onBehalfOf: person.userId,
          detail: { items: 1, kept: 1, failed: 0, skipped: 0 },
        },
      ],
      quiet: [],
    });
  });

  it("keeps an item in the person's own store, credentials redacted: found by their own recall, never by an App's as them, and gone once they are erased", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const secret = `hunter2-${crypto.randomUUID()}`;
    const sessionId = `s3ss${crypto.randomUUID().replaceAll("-", "")}`;
    const { connectionId, mailbox } = await ownGmail(person);
    const id = `login-${marker}`;
    await worldHolds(stephenGoogleUrl, {
      mailbox,
      events: [],
      messages: [
        // The session ID on the line after the password: in the answer's
        // JSON, a line break is the two characters `\n` (GRA-1880).
        gmailMessage(
          id,
          `Login ${marker}`,
          `Your password: ${secret}\nCookie: sid=${sessionId}`
        ),
      ],
    });
    const chat = await chatOf(
      person.userId,
      step(
        calling("MAIL", "gmail.users.messages.get", { userId: mailbox, id })
      ),
      says("Read it.")
    );
    await grant(chat, connectionId, "MAIL", ["gmail.users.messages.get"]);

    await chat.ask("Read it.");
    await captures(connectionId);
    const own = await recalled(person.userId, `login ${marker}`);
    // As an App, a workflow or the SDK asks: the shared store alone.
    const asApp = await recalled(person.userId, `login ${marker}`, false);
    await erasePerson(env, {
      personId: person.userId,
      reason: "person_erased",
    });
    const erased = await recalled(person.userId, `login ${marker}`);

    expect({
      own: own.texts.map(({ text }) => ({
        redacted: text.includes("password: [redacted]"),
        secret: text.includes(secret) || text.includes(sessionId),
      })),
      asApp,
      erased,
    }).toStrictEqual({
      own: [{ redacted: true, secret: false }],
      asApp: { texts: [] },
      erased: { texts: [] },
    });
  });

  it("gives the agent the text of a PDF or Office file a mail carries, says so when it has none, and keeps any other file's bytes", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId: gmail, mailbox } = await ownGmail(person);
    const { connectionId: outlook, mailbox: outlookMailbox } =
      await ownMicrosoft(person);
    const quote = pdfWithText(
      `BT /F1 12 Tf 50 700 Td (Total ${marker}: EUR 4,200) Tj ET`
    );
    const pixel = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0,
    ]);
    // Typed by its bytes: a mail's own label for a file is often wrong.
    const files = {
      quote: { name: "quote", data: quote, type: "application/octet-stream" },
      travel: {
        name: "travel-policy.docx",
        data: await fixture("travel-policy.docx"),
        type: "application/octet-stream",
      },
      scan: {
        name: "scan.pdf",
        data: await fixture("scan.pdf"),
        type: "application/pdf",
      },
      broken: {
        name: "broken.pdf",
        data: await fixture("broken.pdf"),
        type: "application/pdf",
      },
      picture: { name: "logo.png", data: pixel, type: "image/png" },
    };
    await worldHolds(stephenGoogleUrl, {
      mailbox,
      events: [],
      messages: Object.entries(files).map(([id, file]) =>
        gmailMessage(`${id}-${marker}`, id, "See the file.", file)
      ),
    });
    await worldHolds(graphAttachmentUrl, {
      mailbox: outlookMailbox,
      message: `quote-${marker}`,
      id: "file-1",
      name: "quote.pdf",
      contentType: "application/pdf",
      contentBytes: btoa(String.fromCodePoint(...quote)),
    });
    const google = (id: string, as?: string) =>
      calling("MAIL", "gmail.users.messages.attachments.get", {
        userId: mailbox,
        messageId: `${id}-${marker}`,
        partId: "1",
        ...(as === undefined ? {} : { as }),
      });
    const reads = {
      google: google("quote"),
      wordAsText: google("travel", "text"),
      microsoft: calling("OUTLOOK", "users.messages.attachments.get", {
        mailbox: outlookMailbox,
        message: `quote-${marker}`,
        attachment: "file-1",
      }),
      word: google("travel"),
      scan: google("scan"),
      broken: google("broken"),
      picture: google("picture"),
    };
    const chat = await chatOf(
      person.userId,
      codeStep(
        `const read = async (call) => { try { const { encoding, content } = await call(); return encoding + ": " + content; } catch (error) { return "refused: " + error.message; } };
        return { ${Object.entries(reads)
          .map(([name, call]) => `${name}: await read(async () => ${call})`)
          .join(", ")} };`
      ),
      says("The total is EUR 4,200.")
    );
    await grant(chat, gmail, "MAIL", ["gmail.users.messages.attachments.get"]);
    await grant(chat, outlook, "OUTLOOK", ["users.messages.attachments.get"]);

    await chat.ask("What does the quote come to?");
    const [result] = await codeResults(chat.stub, chat.chat.id);

    const got = z
      .record(z.string(), z.string())
      .parse(returnedOf(result?.text));
    const total = `Total ${marker}: EUR 4,200`;

    expect({
      ...got,
      google: [got.google?.startsWith("text: "), got.google?.includes(total)],
      microsoft: [
        got.microsoft?.startsWith("text: "),
        got.microsoft?.includes(total),
      ],
      word: [got.word?.startsWith("text: "), got.word?.includes("economy")],
      wordAsText: got.wordAsText?.includes("read it as base64"),
    }).toStrictEqual({
      google: [true, true],
      wordAsText: true,
      microsoft: [true, true],
      word: [true, true],
      scan: `refused: ${uploadErrors.create("upload.no_text").message}`,
      broken: `refused: ${uploadErrors.create("upload.unreadable").message}`,
      picture: `base64: ${btoa(String.fromCodePoint(...pixel))}`,
    });
  });

  it("counts every call as kept, failed or skipped, by what its tool answers, and gives the agent its answer whatever the Brain did", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId: gmail, mailbox } = await ownGmail(person);
    const { connectionId: outlook } = await ownMicrosoft(person);
    const large = `large-${marker}`;
    const erased = `erased-${marker}`;
    const withFile = `file-${marker}`;
    await worldHolds(stephenGoogleUrl, {
      mailbox,
      events: [],
      messages: [
        // Past the Brain's own limit once folded for its word index.
        gmailMessage(large, `Large ${marker}`, "ﷺ".repeat(35_000)),
        gmailMessage(erased, `Erased ${marker}`, "Gone."),
        gmailMessage(withFile, `File ${marker}`, "See the notes.", {
          name: "notes.txt",
          data: `Notes ${marker}`,
        }),
      ],
    });
    // One To Do list: a list still, never kept. Graph's `/me` is the
    // account the token is for, by its subject.
    await worldHolds(stephenGraphUrl, {
      mailbox: String(person.person.oid),
      events: [],
      messages: [],
      todoLists: [
        { id: `tasks-${marker}`, displayName: "Tasks", isOwner: true },
      ],
    });
    // The erased message's key closed by an erasure before it is read.
    await eraseSource(env, {
      source: {
        producer: "capture",
        id: await captureIdOf(
          gmail,
          person.userId,
          "gmail.users.messages.get",
          erased
        ),
      },
      readers: { kind: "owner", personId: person.userId },
      reason: "deleted",
    });
    const attachment = { userId: mailbox, messageId: withFile, partId: "1" };
    const calls = [
      calling("MAIL", "gmail.users.messages.get", {
        userId: mailbox,
        id: large,
      }),
      calling("MAIL", "gmail.users.messages.get", {
        userId: mailbox,
        id: erased,
      }),
      // As base64, the default: a file's bytes.
      calling("MAIL", "gmail.users.messages.attachments.get", attachment),
      calling("MAIL", "gmail.users.messages.attachments.get", {
        ...attachment,
        as: "text",
      }),
      calling("OUTLOOK", "me.todo.lists.list", {}),
    ];
    const chat = await chatOf(
      person.userId,
      ...calls.flatMap((call) => [step(call), says("Done.")])
    );
    await grant(chat, gmail, "MAIL", [
      "gmail.users.messages.get",
      "gmail.users.messages.attachments.get",
    ]);
    await grant(chat, outlook, "OUTLOOK", ["me.todo.lists.list"]);

    for (const [index] of calls.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one turn at a time
      await chat.ask("Next.");
      // oxlint-disable-next-line no-await-in-loop -- its capture first
      await captures(
        index === calls.length - 1 ? outlook : gmail,
        index === calls.length - 1 ? 1 : index + 1
      );
    }
    const [gmailEvents, outlookEvents] = await Promise.all([
      captures(gmail, 4),
      captures(outlook),
    ]);
    const found = await recalled(person.userId, `notes ${marker}`);

    expect({
      events: [...gmailEvents, ...outlookEvents].map(shown),
      kept: found.texts.map(({ text }) => text.includes(`Notes ${marker}`)),
      // The model read the answer of the read the Brain refused.
      answered: JSON.stringify(chat.provider.requests[1]?.body).includes(
        `Large ${marker}`
      ),
    }).toStrictEqual({
      events: [
        {
          action: "brain.capture.failed",
          items: 1,
          kept: 0,
          failed: 1,
          skipped: 0,
        },
        {
          action: "brain.capture.skipped",
          reason: "erased",
          items: 1,
          kept: 0,
          failed: 0,
          skipped: 1,
        },
        {
          action: "brain.capture.skipped",
          reason: "file",
          items: 1,
          kept: 0,
          failed: 0,
          skipped: 1,
        },
        {
          action: "brain.capture.kept",
          items: 1,
          kept: 1,
          failed: 0,
          skipped: 0,
        },
        {
          action: "brain.capture.skipped",
          reason: "list",
          items: 1,
          kept: 0,
          failed: 0,
          skipped: 1,
        },
      ].map(({ action, ...detail }) => ({
        action,
        onBehalfOf: person.userId,
        detail,
      })),
      kept: [true],
      answered: true,
    });
  });

  it("keeps the later read current when an earlier read's capture lands after it", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const chat = await chatOf(person.userId);
    const scope = {
      workspaceId: chat.id,
      agentId: chat.agent.agentId,
      chatId: chat.chat.id,
      personId: person.userId,
      runId: crypto.randomUUID(),
    };
    const id = `quote-${marker}`;
    // Two reads of one message, as connect answered them, a second apart.
    const readOf = (subject: string, at: number) => ({
      result: {
        output: gmailRead(id, subject),
        provenance: [id],
        keep: true as const,
      },
      seen: noChoice,
      readAt: new Date(at),
    });
    const at = Date.now();
    const capture = async (read: ReturnType<typeof readOf>) => {
      await captureRead(
        env,
        scope,
        connectionId,
        "gmail.users.messages.get",
        { userId: mailbox, id },
        read
      );
    };

    // The earlier read's capture is held: the later one lands first, then
    // the earlier one is let go.
    await capture(readOf(`Quote ${marker} later`, at + 1000));
    await capture(readOf(`Quote ${marker} earlier`, at));
    const events = await captures(connectionId, 2);
    const { texts } = await recalled(person.userId, `quote ${marker}`);

    expect({
      current: texts.map(({ version, text }) => ({
        version,
        later: text.includes("later"),
      })),
      events: events.map(shown),
    }).toStrictEqual({
      current: [{ version: 1, later: true }],
      events: [
        {
          action: "brain.capture.kept",
          onBehalfOf: person.userId,
          detail: { items: 1, kept: 1, failed: 0, skipped: 0 },
        },
        {
          action: "brain.capture.skipped",
          onBehalfOf: person.userId,
          detail: { reason: "stale", items: 1, kept: 0, failed: 0, skipped: 1 },
        },
      ],
    });
  });

  it("reads its connection's consent before a call's last admission, so a run revoked as it is read sends nothing", async () => {
    const person = await signedInApi(idp, "user");
    const { connectionId, mailbox } = await ownGmail(person);
    const message = markerOf();
    const action = "gmail.users.messages.get";
    await worldHolds(stephenGoogleUrl, {
      mailbox,
      events: [],
      messages: [gmailMessage(message, "Quote", "The quote.")],
    });
    const chat = await chatOf(person.userId);
    await grant(chat, connectionId, "MAIL", [action]);
    const object = chatObjectOf(chat.stub, chat.chat.id);
    // A call of a code run, its run revoked or not right after its
    // connection's consent was read: what reached connect.
    const sentOf = async (revoked: boolean) => {
      const runId = await object.openCodeRun(
        person.userId,
        crypto.randomUUID(),
        testRunOpening
      );
      let sent = 0;
      const CONNECT = new Proxy(env.CONNECT, {
        get: (target, name): unknown => {
          const member: unknown = Reflect.get(target, name);
          if (typeof member !== "function") {
            return member;
          }
          return (...given: unknown[]): unknown => {
            if (name === "call") {
              sent += 1;
            }
            return Reflect.apply(member, target, given);
          };
        },
      });
      const DB = afterFirstRead(
        env.DB,
        'select "revision", "consent" from "capture_consents"',
        async () => {
          if (revoked) {
            await object.revokeCodeRun(person.userId, runId);
          }
        }
      );
      const api = new ConnectionsApi(
        { ...env, CONNECT, DB },
        {
          workspaceId: personalWorkspaceId(person.userId),
          agentId: chatAgentId,
          chatId: chat.chat.id,
          personId: person.userId,
          runId,
          ownChat: true,
        }
      );
      await outcome(api.call("MAIL", action, { userId: mailbox, id: message }));
      await object.endTurnRun(person.userId, runId, "completed");
      return sent;
    };

    expect({
      open: await sentOf(false),
      revoked: await sentOf(true),
    }).toStrictEqual({ open: 1, revoked: 0 });
  });

  it("is refused unless one person alone reads it, so it never reaches the shared store or code's recall", async () => {
    const marker = markerOf();
    const added = async (readers: Parameters<typeof addSource>[1]["readers"]) =>
      await addSource(env, {
        source: { producer: "capture", id: `connection-x/${marker}` },
        change: crypto.randomUUID(),
        text: `Captured ${marker}`,
        readers,
      })
        .then(() => "added")
        .catch(String);

    await expect(
      Promise.all([
        added({ kind: "team", teamId: crypto.randomUUID() }),
        added({ kind: "none" }),
      ])
    ).resolves.toStrictEqual([
      "Error: Refused: a capture is for one person alone",
      "Error: Refused: a capture is for one person alone",
    ]);
  });
});

// Disconnecting a connection (GRA-1827; the threat model and decisions are
// on the issue): connect stops it first, whatever the Brain does; core
// then erases its captures from its person's own store at once, in one
// call that closes the connection's group (connections/connections.ts
// `eraseCapturesSoon`), and the drain of connect's audit outbox erases them
// before the disconnect's event leaves it and records the erasure
// (connections/captures/erasures.ts). Each way it can fail: a capture stays, or lands
// after; the Brain holds the disconnect up; a failed erasure is never
// tried again, or holds the drain up for good; a restore of an older copy
// of the store brings one back; an export taken before still serves one;
// a disconnected capture is still served before erasure or on a retry,
// including one whose save raced the disconnect and old export parts;
// someone else's disconnect erases what is not theirs; a reconnect sees
// what was erased; the erasure is recorded more than once, or not at all.

/** A chat's agent of `personId`, as capture records whose read it kept. */
const scopeOf = (personId: string) => ({
  workspaceId: personalWorkspaceId(personId),
  agentId: chatAgentId,
  chatId: chatIdSchema.parse(crypto.randomUUID()),
  personId,
  runId: crypto.randomUUID(),
});

/**
 * Captures the message `id` (`subject`) read with
 * `gmail.users.messages.get` through `connectionId` for `personId`, as
 * connect answered it, through `withEnv`, its call sent now (its
 * connection's consent read first) and answered `at`: the key of
 * the source it is kept as, if it is.
 */
const capturedRead = async (
  personId: string,
  connectionId: string,
  mailbox: string,
  id: string,
  subject: string,
  withEnv: Env = env,
  at = new Date()
): Promise<string> => {
  const seen = await consentOf(env, connectionId);
  await captureRead(
    withEnv,
    scopeOf(personId),
    connectionId,
    "gmail.users.messages.get",
    { userId: mailbox, id },
    {
      result: {
        output: gmailRead(id, subject),
        provenance: [id],
        keep: true,
      },
      seen,
      readAt: at,
    }
  );
  return `capture:${await captureIdOf(connectionId, personId, "gmail.users.messages.get", id)}`;
};

/** The keys of the sources `personId`'s own chat recalls for `question`. */
const recalledKeys = async (
  personId: string,
  question: string
): Promise<Set<string>> => {
  const { items } = await recallAs(env, personId, {
    personal: true,
    question,
    budget,
  });
  return new Set(items.map(({ source }) => `${source.producer}:${source.id}`));
};

/** What `personId`'s own store says of each of `keys`. */
const ownKeyStates = async (
  personId: string,
  keys: readonly string[]
): Promise<string[]> => {
  const store = personalBrainOf(inJurisdiction(env, env.BRAIN_STORE), personId);
  return await Promise.all(keys.map(async (key) => await store.keyState(key)));
};

/**
 * Once the erasure core runs in the background after a disconnect has
 * closed every one of `keys` in `personId`'s own store, within a bound.
 */
const erasedSoon = async (
  personId: string,
  keys: readonly string[]
): Promise<void> => {
  await vi.waitFor(
    async () => {
      await expect(ownKeyStates(personId, keys)).resolves.toStrictEqual(
        keys.map(() => "erased")
      );
    },
    { timeout: 10_000, interval: 50 }
  );
};

/** The events of `action` about `connectionId` in `events`. */
const about = (
  events: readonly AuditEvent[],
  action: string,
  connectionId: string
): AuditEvent[] =>
  events.filter(
    (event) => event.action === action && event.target?.id === connectionId
  );

/** The events of `action` about `connectionId`, every outbox drained. */
const eventsOf = async (
  action: string,
  connectionId: string
): Promise<AuditEvent[]> => about(await allEvents(), action, connectionId);

/**
 * Core's env with the Brain store named `storeName`'s `method` replaced by
 * `instead`, given the store's own; every other call reaches the store.
 */
const storeWith = (
  storeName: string,
  method: string,
  instead: (
    real: (...args: unknown[]) => Promise<unknown>,
    args: unknown[]
  ) => Promise<unknown>
): Env => {
  const binding = env.BRAIN_STORE;
  const getByName = (name: string) => {
    const stub = binding.getByName(name);
    if (name !== storeName) {
      return stub;
    }
    return new Proxy(stub, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const real = async (...args: unknown[]): Promise<unknown> => {
          const answered: unknown = await Reflect.apply(value, target, args);
          return answered;
        };
        return property === method
          ? async (...args: unknown[]) => await instead(real, args)
          : real;
      },
    });
  };
  return {
    ...env,
    BRAIN_STORE: new Proxy(binding, {
      get: (target, property): unknown =>
        property === "getByName" ? getByName : Reflect.get(target, property),
    }),
  };
};

/** As `storeWith`, for `personId`'s own store. */
const ownStoreWith = (
  personId: string,
  method: string,
  instead: Parameters<typeof storeWith>[2]
): Env => storeWith(`person:${personId}`, method, instead);

/** Fails, as a store out of reach does. */
const outOfReach = async (): Promise<never> => {
  await Promise.resolve();
  throw new Error("Out of reach, for the test");
};

/** Core's env with `personId`'s own store failing every erasure. */
const ownEraseFailing = (personId: string): Env =>
  ownStoreWith(personId, "eraseSource", outOfReach);

/** Core's env with the shared store failing every erasure. */
const sharedEraseFailing = (): Env =>
  storeWith("brain", "eraseSource", outOfReach);

/** What the shared store says of `key`. */
const sharedKeyState = async (key: string): Promise<string> =>
  await brainOf(inJurisdiction(env, env.BRAIN_STORE)).keyState(key);

/**
 * Core's env with `personId`'s own store holding each call of `method`
 * until `release`, and `reached` once one waits.
 */
const ownHeld = (
  personId: string,
  method: "addSource" | "eraseSource" | "keyState"
) => {
  const gate = Promise.withResolvers<true>();
  const reached = Promise.withResolvers<true>();
  const withEnv = ownStoreWith(personId, method, async (real, args) => {
    reached.resolve(true);
    await gate.promise;
    return await real(...args);
  });
  return {
    withEnv,
    reached: reached.promise,
    release: () => {
      gate.resolve(true);
    },
  };
};

/** The state of `cookie`'s person's own export, once written: its id and state. */
const ownExportOf = async (cookie: string) => {
  const response = await routed(brainOwnExportPath, {
    headers: { cookie, "sec-fetch-site": "same-origin" },
  });
  const { export: own } = z
    .object({
      export: z.object({ id: z.uuid(), state: z.string() }).nullable(),
    })
    .parse(await response.json());
  return own;
};

const finishOwnExport = async (person: Person) => {
  const store = inJurisdiction(env, env.BRAIN_STORE).getByName(
    `person:${person.userId}`
  );
  for (let alarms = 0; alarms < 10; alarms += 1) {
    // oxlint-disable-next-line no-await-in-loop -- an alarm at a time
    const own = await ownExportOf(person.session);
    if (own?.state !== "writing") {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- an alarm at a time
    await ownAlarmRun(store);
  }
};

/** Starts `person`'s own export and lets their store write it: its id. */
const ownExported = async (person: Person): Promise<string> => {
  const started = await routed(brainOwnExportPath, {
    method: "POST",
    headers: {
      cookie: person.session,
      origin: clientOrigin,
      "sec-fetch-site": "same-origin",
    },
  });
  const { id } = z.object({ id: z.uuid() }).parse(await started.json());
  await finishOwnExport(person);
  return id;
};

/** Which of the events `ids` are still in connect's audit outbox. */
const inConnectOutbox = async (ids: readonly string[]): Promise<string[]> => {
  const { results } = await connectDb()
    .prepare(
      "SELECT id FROM audit_outbox WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid"
    )
    .bind(JSON.stringify(ids))
    .all<{ id: string }>();
  return results.map(({ id }) => id);
};

/**
 * `count` disconnects of `connectionId` that stopped it, as connect
 * records one, put in its audit outbox: their event IDs.
 */
const forgedDisconnects = async (
  connectionId: string,
  count: number
): Promise<string[]> => {
  const events = Array.from({ length: count }, () =>
    createAuditEvent(
      {
        actor: { type: "system" },
        action: "connection.disconnect",
        target: { type: "connection", id: connectionId },
        detail: { outcome: "ok" },
      },
      "connect"
    )
  );
  const db = connectDb();
  await db.batch(
    events.map((event) =>
      db
        .prepare(
          "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)"
        )
        .bind(event.id, JSON.stringify(event), Date.now())
    )
  );
  return events.map(({ id }) => id);
};

/** An erasure's event as the tests compare it: who, and how many. */
const erasure = ({ actor, detail }: AuditEvent) => ({ actor, detail });

describe("a disconnected connection", setUpTime, () => {
  it("takes every capture of it from its person's own store at once, refuses an add held past it, and is recorded once, with how many", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = [
      await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `quote-${marker}`,
        `Quote ${marker}`
      ),
      await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `order-${marker}`,
        `Order ${marker}`
      ),
    ];
    const before = await recalledKeys(person.userId, marker);
    // A read connect answered before the disconnect, its add held until
    // after it.
    const held = ownHeld(person.userId, "addSource");
    const late = capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `late-${marker}`,
      `Late ${marker}`,
      held.withEnv
    );
    await held.reached;

    await person.api.connections.disconnect(connectionId);
    // At once, in the background, before any drain of connect's outbox.
    await erasedSoon(person.userId, kept);
    const atOnce = await recalledKeys(person.userId, marker);
    held.release();
    const lateKey = await late;
    const events = await allEvents();

    expect({
      before: kept.map((key) => before.has(key)),
      atOnce: kept.map((key) => atOnce.has(key)),
      states: await ownKeyStates(person.userId, [...kept, lateKey]),
      late: about(events, "brain.capture.skipped", connectionId).map(shown),
      erased: about(events, "brain.capture.erased", connectionId).map(erasure),
    }).toStrictEqual({
      before: [true, true],
      atOnce: [false, false],
      states: ["erased", "erased", "erased"],
      late: [
        {
          action: "brain.capture.skipped",
          onBehalfOf: person.userId,
          detail: {
            reason: "erased",
            items: 1,
            kept: 0,
            failed: 0,
            skipped: 1,
          },
        },
      ],
      erased: [
        {
          actor: { type: "person", userId: person.userId },
          detail: { sources: 2 },
        },
      ],
    });
    expect(
      JSON.stringify(about(events, "brain.capture.erased", connectionId))
    ).not.toContain(marker);
  });

  it("retains captures during reauthentication and defers export decisions when Connect cannot answer", async () => {
    const person = await signedInApi(idp, "user");
    const { connectionId, mailbox } = await ownGmail(person);
    const marker = markerOf();
    const key = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      marker,
      marker
    );
    await connectDb()
      .prepare("UPDATE connections SET status = 'needs_reauth' WHERE id = ?")
      .bind(connectionId)
      .run();
    const after = await recalledKeys(person.userId, marker);
    const unavailable = personalSourceAccess({
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, method): unknown =>
          method === "connectionAccess"
            ? outOfReach
            : Reflect.get(target, method),
      }),
    });
    const keys = [key, "upload:note"];
    expect(after.has(key)).toBeTruthy();
    await expect(
      unavailable.withheld(person.userId, keys)
    ).resolves.toStrictEqual(new Set([key]));
    await expect(
      unavailable.withheld(person.userId, keys, "retry")
    ).rejects.toThrow("Out of reach");
  });

  it("stops serving captures when disconnect answers, including a late read, before erasure runs", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const first = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );
    const pin = {
      source: {
        producer: "capture" as const,
        id: first.slice("capture:".length),
      },
      version: 1,
    };
    const visible = async () => {
      const { sources } = await listSourcesAs(env, person.userId);
      const pins = await readableVersionsAs(env, person.userId, [pin]);
      return {
        listed: sources.some(({ source }) => source.id === pin.source.id),
        version: (await readSourceVersionAs(env, person.userId, pin)) !== null,
        pinned: pins.length === 1,
      };
    };
    await expect(visible()).resolves.toStrictEqual({
      listed: true,
      version: true,
      pinned: true,
    });
    const exportedFiles = async (id: string) => {
      const status = await ownBrainExport(env, person.userId);
      return await Promise.all(
        (status?.files ?? []).map(async (file) => ({
          file,
          text: await ownBrainExportFile(env, person.userId, { id, file }),
        }))
      );
    };
    const id = await ownExported(person);
    const files = await exportedFiles(id);
    const part = files.find(
      ({ text }) => text !== null && text.includes(marker)
    );
    if (part === undefined) {
      throw new Error("Missing capture in the connected owner's export");
    }
    const held = ownHeld(person.userId, "eraseSource");
    const { core } = await openRpc(person.session, { coreEnv: held.withEnv });

    // Answered while the erasure waits.
    const disconnected = await outcome(
      core.authenticate().connections.disconnect(connectionId)
    );
    await held.reached;
    // Read before the disconnect, captured before its erasure ran.
    const second = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `order-${marker}`,
      `Order ${marker}`
    );
    const meanwhile = await recalledKeys(person.userId, marker);
    const during = await visible();
    const download = await ownBrainExportFile(env, person.userId, {
      id,
      file: part.file,
    });
    const note = markerOf();
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: note,
      readers: { kind: "owner", personId: person.userId },
    });
    const fresh = await startOwnBrainExport(env, person.userId);
    await finishOwnExport(person);
    const written = await exportedFiles(fresh.id);
    held.release();
    await erasedSoon(person.userId, [first, second]);
    const after = await recalledKeys(person.userId, marker);

    expect({
      disconnected,
      during,
      download,
      exported: written.some(
        ({ text }) => text !== null && text.includes(note)
      ),
      leaked: written.some(
        ({ text }) => text === null || text.includes(marker)
      ),
      meanwhile: [first, second].map((key) => meanwhile.has(key)),
      after: [first, second].map((key) => after.has(key)),
    }).toStrictEqual({
      disconnected: "ok",
      during: { listed: false, version: false, pinned: false },
      download: null,
      exported: true,
      leaked: false,
      meanwhile: [false, false],
      after: [false, false],
    });
  });

  it("disconnects whatever the Brain does, and erases what was kept, also what landed meanwhile, once connect's outbox drains", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const first = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );
    const failing = ownEraseFailing(person.userId);
    const { core } = await openRpc(person.session, { coreEnv: failing });

    const disconnected = await outcome(
      core.authenticate().connections.disconnect(connectionId)
    );
    const listed = await person.api.connections.list();
    // Read before the disconnect, captured after it, before any erasure.
    const second = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `order-${marker}`,
      `Order ${marker}`
    );
    const meanwhile = await recalledKeys(person.userId, marker);
    // The Brain still out of reach as connect's outbox drains: its batch,
    // logged, stays in it.
    await drainAuditOutboxes(failing);
    const logged = await loggedEvents();
    const kept = await recalledKeys(person.userId, marker);
    // Once it can be reached, the next drain erases them.
    const drained = await allEvents();
    const after = await recalledKeys(person.userId, marker);
    const again = await allEvents();

    expect({
      disconnected,
      connected: listed.some(({ id }) => id === connectionId),
      meanwhile: [first, second].map((key) => meanwhile.has(key)),
      logged: {
        stopped: about(logged, "connection.disconnect", connectionId).length,
        erased: about(logged, "brain.capture.erased", connectionId).length,
      },
      kept: [first, second].map((key) => kept.has(key)),
      after: [first, second].map((key) => after.has(key)),
      states: await ownKeyStates(person.userId, [first, second]),
      erased: about(drained, "brain.capture.erased", connectionId).map(erasure),
      again: about(again, "brain.capture.erased", connectionId).length,
    }).toStrictEqual({
      disconnected: "ok",
      connected: false,
      meanwhile: [false, false],
      logged: { stopped: 1, erased: 0 },
      kept: [false, false],
      after: [false, false],
      states: ["erased", "erased"],
      erased: [
        {
          actor: { type: "person", userId: person.userId },
          detail: { sources: 2 },
        },
      ],
      again: 1,
    });
  });

  it("keeps a disconnect for the next drain while connect is of an earlier release, as in a rollback, and erases what was kept then", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const key = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );
    // Not erased as it disconnects: left to the drain.
    const { core } = await openRpc(person.session, {
      coreEnv: ownEraseFailing(person.userId),
    });
    await core.authenticate().connections.disconnect(connectionId);

    await drainAuditOutboxes(withEarlierConnect());
    const [stopped] = about(
      await loggedEvents(),
      "connection.disconnect",
      connectionId
    );
    const held = await inConnectOutbox([stopped?.id ?? ""]);
    const statesHeld = await ownKeyStates(person.userId, [key]);
    const drained = await allEvents();

    expect({
      held,
      erasedThen: statesHeld.includes("erased"),
      left: await inConnectOutbox([stopped?.id ?? ""]),
      states: await ownKeyStates(person.userId, [key]),
      erased: about(drained, "brain.capture.erased", connectionId).length,
    }).toStrictEqual({
      held: [stopped?.id],
      erasedThen: false,
      left: [],
      states: ["erased"],
      erased: 1,
    });
  });

  it("erases nothing, records nothing, and lets the disconnect go, for a person whose own store was erased whole", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );
    await erasePerson(env, {
      personId: person.userId,
      reason: "person_erased",
    });

    await person.api.connections.disconnect(connectionId);
    const stopped = await eventsOf("connection.disconnect", connectionId);
    const erased = await eventsOf("brain.capture.erased", connectionId);
    const found = await recalledKeys(person.userId, marker);

    expect({
      found: found.has(kept),
      erased: erased.length,
      left: await inConnectOutbox(stopped.map(({ id }) => id)),
    }).toStrictEqual({ found: false, erased: 0, left: [] });
  });

  it("holds only the disconnect whose person's store stays out of reach, while everyone else's events reach the log in order, and erases it once that store is back", async () => {
    const [held, other, newcomer] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const marker = markerOf();
    const heldConnection = await ownGmail(held);
    const otherConnection = await ownGmail(other);
    const heldKey = await capturedRead(
      held.userId,
      heldConnection.connectionId,
      heldConnection.mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );
    const otherKey = await capturedRead(
      other.userId,
      otherConnection.connectionId,
      otherConnection.mailbox,
      `order-${marker}`,
      `Order ${marker}`
    );
    const failing = ownEraseFailing(held.userId);
    const { core } = await openRpc(held.session, { coreEnv: failing });

    await core
      .authenticate()
      .connections.disconnect(heldConnection.connectionId);
    await drainAuditOutboxes(failing);
    // Newer than the held disconnect: another disconnect, then a connect.
    await other.api.connections.disconnect(otherConnection.connectionId);
    const newConnection = await ownGmail(newcomer);
    await drainAuditOutboxes(failing);
    await drainAuditOutboxes(failing);
    const logged = await loggedEvents();
    const position = (action: string, connectionId: string): number =>
      logged.findIndex(
        (event) => event.action === action && event.target?.id === connectionId
      );
    const heldStop = about(
      logged,
      "connection.disconnect",
      heldConnection.connectionId
    );
    const heldRecalled = await recalledKeys(held.userId, marker);
    const whileHeld = {
      heldErased: about(
        logged,
        "brain.capture.erased",
        heldConnection.connectionId
      ).length,
      otherErased: about(
        logged,
        "brain.capture.erased",
        otherConnection.connectionId
      ).map(erasure),
      inOrder:
        position("connection.disconnect", otherConnection.connectionId) <
        position("connection.connect", newConnection.connectionId),
      left: await inConnectOutbox(heldStop.map(({ id }) => id)),
      heldFound: heldRecalled.has(heldKey),
    };
    // The store back: the next drain erases it, and the one after changes
    // nothing.
    await allEvents();
    const after = await eventsOf(
      "brain.capture.erased",
      heldConnection.connectionId
    );

    expect({
      whileHeld,
      heldStops: heldStop.length,
      after: after.map(erasure),
      left: await inConnectOutbox(heldStop.map(({ id }) => id)),
      states: [
        ...(await ownKeyStates(held.userId, [heldKey])),
        ...(await ownKeyStates(other.userId, [otherKey])),
      ],
    }).toStrictEqual({
      whileHeld: {
        heldErased: 0,
        otherErased: [
          {
            actor: { type: "person", userId: other.userId },
            detail: { sources: 1 },
          },
        ],
        inOrder: true,
        left: heldStop.map(({ id }) => id),
        heldFound: false,
      },
      heldStops: 1,
      after: [
        {
          actor: { type: "person", userId: held.userId },
          detail: { sources: 1 },
        },
      ],
      left: [],
      states: ["erased", "erased"],
    });
  });

  it("holds a disconnect while the shared store can't record its erasure, and records it with the same count once it can", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const connection = await ownGmail(person);
    const key = await capturedRead(
      person.userId,
      connection.connectionId,
      connection.mailbox,
      `invoice-${marker}`,
      `Invoice ${marker}`
    );
    const group = `capture:${connection.connectionId}`;
    const failing = sharedEraseFailing();
    const { core } = await openRpc(person.session, { coreEnv: failing });

    await core.authenticate().connections.disconnect(connection.connectionId);
    await drainAuditOutboxes(failing);
    const stop = about(
      await loggedEvents(),
      "connection.disconnect",
      connection.connectionId
    );
    const whileHeld = {
      erased: about(
        await loggedEvents(),
        "brain.capture.erased",
        connection.connectionId
      ).length,
      left: await inConnectOutbox(stop.map(({ id }) => id)),
      own: await ownKeyStates(person.userId, [key]),
      shared: await sharedKeyState(group),
    };
    // The shared store back: the next drain erases it again, with the
    // count of the first.
    const after = await eventsOf(
      "brain.capture.erased",
      connection.connectionId
    );

    expect({
      whileHeld,
      after: after.map(erasure),
      left: await inConnectOutbox(stop.map(({ id }) => id)),
      shared: await sharedKeyState(group),
    }).toStrictEqual({
      whileHeld: {
        erased: 0,
        left: stop.map(({ id }) => id),
        own: ["erased"],
        shared: "free",
      },
      after: [
        {
          actor: { type: "person", userId: person.userId },
          detail: { sources: 1 },
        },
      ],
      left: [],
      shared: "erased",
    });
  });

  it("holds a disconnect whose shared erasure was recorded but its reply lost, and records it once on a later drain", async () => {
    const person = await signedInApi(idp, "user");
    const connection = await ownGmail(person);
    const marker = markerOf();
    await capturedRead(
      person.userId,
      connection.connectionId,
      connection.mailbox,
      `memo-${marker}`,
      `Memo ${marker}`
    );
    const lost = storeWith("brain", "eraseSource", async (real, args) => {
      await real(...args);
      throw new Error("The reply was lost, for the test");
    });
    const { core } = await openRpc(person.session, { coreEnv: lost });
    await core.authenticate().connections.disconnect(connection.connectionId);
    await drainAuditOutboxes(lost);
    const stop = about(
      await loggedEvents(),
      "connection.disconnect",
      connection.connectionId
    );
    const whileHeld = {
      left: await inConnectOutbox(stop.map(({ id }) => id)),
      shared: await sharedKeyState(`capture:${connection.connectionId}`),
    };
    const after = await eventsOf(
      "brain.capture.erased",
      connection.connectionId
    );

    expect({ whileHeld, after: after.map(erasure) }).toStrictEqual({
      whileHeld: { left: stop.map(({ id }) => id), shared: "erased" },
      after: [
        {
          actor: { type: "person", userId: person.userId },
          detail: { sources: 1 },
        },
      ],
    });
  });

  it("lets newer events through past more held disconnects than a drain takes at once", async () => {
    const [held, other] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const marker = markerOf();
    const heldConnection = await ownGmail(held);
    const otherConnection = await ownGmail(other);
    const heldKey = await capturedRead(
      held.userId,
      heldConnection.connectionId,
      heldConnection.mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );
    await allEvents();
    // A full batch of disconnects and one more, all of one connection
    // whose person's store is out of reach, ahead of a newer one.
    const forged = await forgedDisconnects(
      heldConnection.connectionId,
      auditOutboxTakeMax + 1
    );
    const failing = ownEraseFailing(held.userId);

    await other.api.connections.disconnect(otherConnection.connectionId);
    await drainAuditOutboxes(failing);
    const logged = await loggedEvents();
    const stillHeld = await inConnectOutbox(forged);
    const whileHeld = {
      other: about(
        logged,
        "connection.disconnect",
        otherConnection.connectionId
      ).length,
      left: stillHeld.length,
    };
    await allEvents();

    expect({
      whileHeld,
      left: await inConnectOutbox(forged),
      state: await ownKeyStates(held.userId, [heldKey]),
    }).toStrictEqual({
      whileHeld: { other: 1, left: forged.length },
      left: [],
      state: ["erased"],
    });
  });

  it("keeps connect's events in the order they were stored when another drain settles a held one mid-way", async () => {
    const held = await signedInApi(idp, "user");
    const { connectionId } = await ownGmail(held);
    await allEvents();
    // One disconnect whose person's store fails for this drain, then more
    // events than a batch, of a connection nobody holds captures through.
    const [heldId] = await forgedDisconnects(connectionId, 1);
    const after = await forgedDisconnects(
      `connection-${crypto.randomUUID()}`,
      auditOutboxTakeMax + auditOutboxTakeMax / 2
    );
    // As this drain's erasure fails, another drain (one batch, its store
    // in reach) takes the same rows and settles them, the held one with
    // them.
    const meanwhile = ownStoreWith(held.userId, "eraseSource", async () => {
      drainConnectOutboxSoon(env);
      await vi.waitFor(
        async () => {
          await expect(inConnectOutbox([heldId ?? ""])).resolves.toStrictEqual(
            []
          );
        },
        { timeout: 10_000, interval: 50 }
      );
      throw new Error("Out of reach, for the test");
    });

    await drainAuditOutboxes(meanwhile);
    const logged = await allEvents();
    const positions = after.map((id) =>
      logged.findIndex((event) => event.id === id)
    );

    expect({
      missing: positions.filter((at) => at === -1).length,
      inOrder: positions.every(
        (at, index) => index === 0 || at > (positions[index - 1] ?? at)
      ),
    }).toStrictEqual({ missing: 0, inOrder: true });
  });

  it("passes a disconnect the Brain could never have kept a capture under, so it holds nothing up", async () => {
    const owner = await signedInApi(idp, "user");
    const now = Date.now();
    // Forged: an id holding "/", and an owner the Brain refuses as a person.
    const withSlash = `connection/${crypto.randomUUID()}`;
    const longOwned = crypto.randomUUID();
    await connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'google', 'personal', ?, 'disconnected', 'native', 'google-workspace', ?, ?), (?, 'google', 'personal', ?, 'disconnected', 'native', 'google-workspace', ?, ?)"
      )
      .bind(
        withSlash,
        owner.userId,
        now,
        now,
        longOwned,
        "x".repeat(1000),
        now,
        now
      )
      .run();
    const forged = [
      ...(await forgedDisconnects(withSlash, 1)),
      ...(await forgedDisconnects(longOwned, 1)),
    ];

    const events = await allEvents();

    expect({
      left: await inConnectOutbox(forged),
      erased: [withSlash, longOwned].flatMap((id) =>
        about(events, "brain.capture.erased", id)
      ),
    }).toStrictEqual({ left: [], erased: [] });
  });

  it("keeps its captures erased after a restore of an older copy of its person's store, and an export taken before serves none", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );
    const exported = await ownExported(person);
    const before = await ownExportOf(person.session);
    const copy = await copyOfStore(`person:${person.userId}`);

    await person.api.connections.disconnect(connectionId);
    await erasedSoon(person.userId, [kept]);
    const stale = await ownExportOf(person.session);
    await restoreStore(copy, `person:${person.userId}`);
    // The restored copy held the capture and knew no erasure of it.
    const late = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `late-${marker}`,
      `Late ${marker}`
    );
    const restored = await recalledKeys(person.userId, marker);

    expect({
      export: [before?.state, stale?.id === exported, stale?.state],
      restored: [kept, late].map((key) => restored.has(key)),
      states: await ownKeyStates(person.userId, [kept, late]),
    }).toStrictEqual({
      export: ["done", true, "erased"],
      restored: [false, false],
      states: ["erased", "erased"],
    });
  });

  it("is stopped and its captures' erasure recorded once, however many disconnects ask, at once or after", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );

    const outcomes = await Promise.all([
      outcome(person.api.connections.disconnect(connectionId)),
      outcome(person.api.connections.disconnect(connectionId)),
    ]);
    outcomes.push(
      await outcome(person.api.connections.disconnect(connectionId))
    );
    const events = await allEvents();
    const found = await recalledKeys(person.userId, marker);

    expect({
      outcomes,
      found: found.has(kept),
      states: await ownKeyStates(person.userId, [kept]),
      stopped: about(events, "connection.disconnect", connectionId).filter(
        ({ detail }) => detail.outcome === "ok"
      ).length,
      erased: about(events, "brain.capture.erased", connectionId).map(erasure),
    }).toStrictEqual({
      outcomes: ["ok", "ok", "ok"],
      found: false,
      states: ["erased"],
      stopped: 1,
      erased: [
        {
          actor: { type: "person", userId: person.userId },
          detail: { sources: 1 },
        },
      ],
    });
  });

  it("takes a removed member's captures with the connections their removal disconnects", async () => {
    const [person, admin] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );

    await admin.api.members.remove(person.userId);
    const erased = await eventsOf("brain.capture.erased", connectionId);

    expect({
      states: await ownKeyStates(person.userId, [kept]),
      erased: erased.map(erasure),
    }).toStrictEqual({
      states: ["erased"],
      erased: [
        {
          actor: { type: "person", userId: admin.userId },
          detail: { sources: 1 },
        },
      ],
    });
  });

  it("captures afresh when the same account is connected again, and brings nothing erased back", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const old = await ownGmail(person);
    const message = `quote-${marker}`;
    const erased = await capturedRead(
      person.userId,
      old.connectionId,
      old.mailbox,
      message,
      `Quote ${marker}`
    );
    await person.api.connections.disconnect(old.connectionId);
    await erasedSoon(person.userId, [erased]);

    const again = await ownGmail(person);
    const fresh = await capturedRead(
      person.userId,
      again.connectionId,
      again.mailbox,
      message,
      `Quote ${marker} again`
    );
    const found = await recalledKeys(person.userId, marker);

    expect({
      newConnection: again.connectionId !== old.connectionId,
      found: [erased, fresh].map((key) => found.has(key)),
      states: await ownKeyStates(person.userId, [erased, fresh]),
    }).toStrictEqual({
      newConnection: true,
      found: [false, true],
      states: ["erased", "held"],
    });
  });

  it("erases nothing of a person's when someone else tries to disconnect their connection", async () => {
    const [person, stranger, admin] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );

    const refused = await Promise.all([
      outcome(stranger.api.connections.disconnect(connectionId)),
      outcome(admin.api.connections.disconnect(connectionId)),
    ]);
    const found = await recalledKeys(person.userId, marker);
    const erased = await eventsOf("brain.capture.erased", connectionId);

    expect({
      refused,
      found: found.has(kept),
      erased: erased.length,
    }).toStrictEqual({
      refused: ["connect.not_owner", "connect.not_owner"],
      found: true,
      erased: 0,
    });
  });
});

// Forgetting one capture (GRA-2668, src/connections/captures/forgetting.ts), from the
// ways it can fail: what was forgotten is still found, read, listed or
// exported, or a restore of an older copy brings it back; a read under way
// as it is forgotten, or a later read of the same item, lands anyway;
// someone forgets, or keeps again, what isn't theirs, or a key nothing
// kept, a disconnect's closed keys included; forgetting one copy takes an
// independent one with it; keeping it again opens what was forgotten, or
// keeps a read whose call was under way as they chose; a retry, two calls
// at once, a drain between two calls, or a forget cut off before its
// erasure records or moves it twice, or not at all; a choice outlives a
// drained disconnect, or the person.

/**
 * `value` as a type it isn't: what a client outside TypeScript could send.
 */
const unchecked = (value: unknown): never =>
  // SAFETY: core checks what a client sends; these send what the type rules
  // out, as a client outside TypeScript could.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

/** A capture source as the Sources page names it, from its key. */
const sourceOf = (key: string) => ({
  producer: "capture" as const,
  id: key.slice("capture:".length),
});

/** A fixed moment `minute` minutes into a day long past: when a read was. */
const on = (minute: number): Date => new Date(Date.UTC(2026, 0, 5, 9, minute));

/**
 * Captures attachment `id` read as text with
 * `gmail.users.messages.attachments.get` for `personId` `at`: another
 * tool's read of the same item, kept under a key of its own.
 */
const capturedAttachment = async (
  personId: string,
  { connectionId, mailbox }: { connectionId: string; mailbox: string },
  id: string,
  text: string,
  at: Date
): Promise<string> => {
  const action = "gmail.users.messages.attachments.get";
  await captureRead(
    env,
    scopeOf(personId),
    connectionId,
    action,
    { userId: mailbox, messageId: id, id, as: "text" },
    {
      result: { output: text, provenance: [id], keep: true },
      seen: await consentOf(env, connectionId),
      readAt: at,
    }
  );
  return `capture:${await captureIdOf(connectionId, personId, action, id)}`;
};

/** Core's row of the capture first keyed `key`, if it was ever forgotten. */
const recordOf = async (key: string) =>
  await env.DB.prepare(
    "SELECT generation, forgotten, erasing, revision FROM capture_generations WHERE source_id = ?"
  )
    .bind(sourceOf(key).id)
    .first<{
      generation: number;
      forgotten: number;
      erasing: number;
      revision: number;
    }>();

/** The generation core keeps the capture first keyed `key` under, 0 for none. */
const generationOf = async (key: string): Promise<number> => {
  const record = await recordOf(key);
  return record?.generation ?? 0;
};

/** How many rows of forgotten captures core holds of `column` = `value`. */
const recordsOf = async (
  column: "connection_id" | "person_id",
  value: string
): Promise<number> => {
  const row = await env.DB.prepare(
    `SELECT count(*) AS count FROM capture_generations WHERE ${column} = ?`
  )
    .bind(value)
    .first<{ count: number }>();
  return row?.count ?? 0;
};

/**
 * How many of core's outbox rows naming `connectionId` a drain moved aside
 * (`audit_outbox_rejected`, each recorded with an `audit.gap`).
 */
const rejectedOf = async (connectionId: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS count FROM audit_outbox_rejected WHERE event LIKE ?"
  )
    .bind(`%${connectionId}%`)
    .first<{ count: number }>();
  return row?.count ?? 0;
};

/** The keys of the sources `person`'s Sources page lists. */
const listedKeys = async (person: Person): Promise<string[]> => {
  const { sources } = await person.api.brainSources.list();
  return sources.map(({ source }) => `${source.producer}:${source.id}`);
};

/**
 * `who` forgetting `source`, or letting it be kept again, as a client
 * outside TypeScript could name it: how it ended.
 */
const forget = async (who: Person, source: unknown): Promise<string> =>
  await outcome(who.api.brainSources.forgetCapture(unchecked(source)));
const allow = async (who: Person, source: unknown): Promise<string> =>
  await outcome(who.api.brainSources.allowCapture(unchecked(source)));

describe("forgetting one capture", setUpTime, () => {
  it("erases it for good, from search, listing, reads and exports, through a restore of an older copy, keeps every later read of it out, and leaves independent copies", async () => {
    const [person, other] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const marker = markerOf();
    const [own, others] = await Promise.all([
      ownGmail(person),
      ownGmail(other),
    ]);
    const message = `quote-${marker}`;
    const kept = await capturedRead(
      person.userId,
      own.connectionId,
      own.mailbox,
      message,
      `Quote ${marker}`,
      env,
      on(0)
    );
    const attachment = await capturedAttachment(
      person.userId,
      own,
      message,
      `Attachment ${marker}`,
      on(1)
    );
    const othersCopy = await capturedRead(
      other.userId,
      others.connectionId,
      others.mailbox,
      message,
      `Quote ${marker}`,
      env,
      on(2)
    );
    const before = await recalledKeys(person.userId, marker);
    const exported = await ownExported(person);
    const copy = await copyOfStore(`person:${person.userId}`);

    // Two at once: one held as it asks their store, until the other
    // recorded and erased it.
    const held = ownHeld(person.userId, "keyState");
    const slow = outcome(
      forgetCapture(held.withEnv, person.userId, sourceOf(kept))
    );
    await held.reached;
    const fast = await outcome(
      person.api.brainSources.forgetCapture(sourceOf(kept))
    );
    held.release();
    const forgotten = [fast, await slow];
    const again = await outcome(
      person.api.brainSources.forgetCapture(sourceOf(kept))
    );
    // The same item read again by the same tool, after it was forgotten.
    await capturedRead(
      person.userId,
      own.connectionId,
      own.mailbox,
      message,
      `Quote ${marker} again`,
      env,
      on(3)
    );
    const stale = await ownExportOf(person.session);
    await restoreStore(copy, `person:${person.userId}`);
    const after = await recalledKeys(person.userId, marker);
    const events = await captures(own.connectionId, 4);
    const listed = await listedKeys(person);
    const othersFound = await recalledKeys(other.userId, marker);

    expect({
      before: [kept, attachment].map((key) => before.has(key)),
      forgotten: [...forgotten, again],
      after: [kept, attachment].map((key) => after.has(key)),
      listed: listed.filter((key) => [kept, attachment].includes(key)),
      read: await person.api.brainSources.read(sourceOf(kept), 1),
      states: await ownKeyStates(person.userId, [kept, attachment]),
      ledger: await sharedKeyState(kept),
      export: [stale?.id === exported, stale?.state],
      others: othersFound.has(othersCopy),
      events: about(events, "brain.capture.forgotten", own.connectionId).map(
        ({ actor, detail }) => ({ actor, detail })
      ),
      late: about(events, "brain.capture.skipped", own.connectionId).map(
        ({ detail }) => detail.reason
      ),
    }).toStrictEqual({
      before: [true, true],
      forgotten: ["ok", "ok", "ok"],
      after: [false, true],
      listed: [attachment],
      read: null,
      states: ["erased", "held"],
      ledger: "erased",
      export: [true, "erased"],
      others: true,
      events: [
        {
          actor: { type: "person", userId: person.userId },
          detail: { source: sourceOf(kept).id },
        },
      ],
      late: ["erased"],
    });
    expect(JSON.stringify(events)).not.toContain(marker);
  });

  it("refuses a capture held across it, so a read under way never lands after it", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const message = `quote-${marker}`;
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      message,
      `Quote ${marker}`,
      env,
      on(0)
    );
    const held = ownHeld(person.userId, "addSource");
    const late = capturedRead(
      person.userId,
      connectionId,
      mailbox,
      message,
      `Quote ${marker} changed`,
      held.withEnv,
      on(1)
    );
    await held.reached;

    const forgotten = await outcome(
      person.api.brainSources.forgetCapture(sourceOf(kept))
    );
    held.release();
    await late;
    const events = await captures(connectionId, 3);
    const found = await recalledKeys(person.userId, marker);

    expect({
      forgotten,
      found: found.has(kept),
      states: await ownKeyStates(person.userId, [kept]),
      late: about(events, "brain.capture.skipped", connectionId).map(
        ({ detail }) => detail.reason
      ),
    }).toStrictEqual({
      forgotten: "ok",
      found: false,
      states: ["erased"],
      late: ["erased"],
    });
  });

  it("answers as nothing there, and changes nothing, for someone else's capture, a key never kept and any other source", async () => {
    const [person, other] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`,
      env,
      on(0)
    );
    const never = `capture:${connectionId}/${"a".repeat(64)}`;
    // A connection ID longer than connect takes.
    const overlong = `${"c".repeat(identifierMaxLength + 1)}/${"a".repeat(64)}`;

    const refused = [
      await forget(other, sourceOf(kept)),
      await allow(other, sourceOf(kept)),
      await forget(person, sourceOf(never)),
      await allow(person, sourceOf(never)),
      // Held, and never forgotten: nothing to let go.
      await allow(person, sourceOf(kept)),
      await forget(person, { producer: "upload", id: sourceOf(kept).id }),
      await forget(person, { producer: "capture", id: connectionId }),
      await forget(person, {
        producer: "capture",
        id: `${sourceOf(kept).id}/0`,
      }),
      await forget(person, {
        producer: "capture",
        id: `${sourceOf(kept).id}/1`,
      }),
      await forget(person, { producer: "capture", id: overlong }),
      await allow(person, { producer: "capture", id: overlong }),
    ];

    const found = await recalledKeys(person.userId, marker);
    const events = await eventsOf("brain.capture.forgotten", connectionId);

    expect({
      refused,
      found: found.has(kept),
      states: await ownKeyStates(person.userId, [kept, never]),
      record: await recordOf(kept),
      events: events.length,
    }).toStrictEqual({
      refused: Array.from({ length: 11 }, () => "brain.forget_missing"),
      found: true,
      states: ["held", "free"],
      record: null,
      events: 0,
    });
  });

  it("keeps the item again only once its person chooses to, never a read whose call was under way by then, nor what was forgotten, and records the choice once", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const message = `quote-${marker}`;
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      message,
      `Quote ${marker}`,
      env,
      on(0)
    );
    await person.api.brainSources.forgetCapture(sourceOf(kept));
    // A call under way as they choose: its connection's consent read
    // before the choice.
    const underWay = await consentOf(env, connectionId);
    const allowed = await Promise.all([
      outcome(person.api.brainSources.allowCapture(sourceOf(kept))),
      outcome(person.api.brainSources.allowCapture(sourceOf(kept))),
    ]);
    const readSeeing = async (seen: Consent | undefined, text: string) => {
      await captureRead(
        env,
        scopeOf(person.userId),
        connectionId,
        "gmail.users.messages.get",
        { userId: mailbox, id: message },
        {
          result: {
            output: gmailRead(message, `Quote ${marker} ${text}`),
            provenance: [message],
            keep: true,
          },
          seen,
          // Answered long after: its answer's time tells nothing.
          readAt: on(30),
        }
      );
    };
    // The call under way, and one whose revision couldn't be read.
    await readSeeing(underWay, "under way");
    await readSeeing(undefined, "unread");
    const next = `${kept}/1`;
    const statesBefore = await ownKeyStates(person.userId, [kept, next]);
    // Sent afresh after the choice: kept, under a key never used.
    await readSeeing(await consentOf(env, connectionId), "now");
    const found = await recalledKeys(person.userId, marker);
    const retried = await outcome(
      person.api.brainSources.allowCapture(sourceOf(kept))
    );
    const events = await captures(connectionId, 6);
    const keptNow = await person.api.brainSources.read(sourceOf(next), 1);

    expect({
      allowed,
      retried,
      consents: [underWay, await consentOf(env, connectionId)].map(
        ({ consent }) => consent.length
      ),
      statesBefore,
      found: [kept, next].map((key) => found.has(key)),
      states: await ownKeyStates(person.userId, [kept, next]),
      forgottenRead: await person.api.brainSources.read(sourceOf(kept), 1),
      kept: [
        keptNow?.text.includes(`Quote ${marker} now`),
        keptNow?.text.includes("under way"),
        keptNow?.text.includes("unread"),
      ],
      generation: await generationOf(kept),
      choices: about(events, "brain.capture.allowed", connectionId).map(
        ({ actor, detail }) => ({ actor, detail })
      ),
      skipped: about(events, "brain.capture.skipped", connectionId).map(
        ({ detail }) => detail.reason
      ),
    }).toStrictEqual({
      allowed: ["ok", "ok"],
      retried: "ok",
      // None before the choice, a random token of its own after.
      consents: [0, 36],
      statesBefore: ["erased", "free"],
      found: [false, true],
      states: ["erased", "held"],
      forgottenRead: null,
      kept: [true, false, false],
      generation: 1,
      choices: [
        {
          actor: { type: "person", userId: person.userId },
          detail: { source: sourceOf(kept).id, generation: 1 },
        },
      ],
      skipped: ["erased", "erased"],
    });

    // Forgotten again, and kept again: each generation a key of its own,
    // and a choice named from a generation since passed opens nothing.
    await person.api.brainSources.forgetCapture(sourceOf(next));
    const stale = await outcome(
      person.api.brainSources.allowCapture(sourceOf(kept))
    );
    const staleGeneration = await generationOf(kept);
    await person.api.brainSources.allowCapture(sourceOf(next));
    const old = await outcome(
      person.api.brainSources.allowCapture(sourceOf(kept))
    );
    expect({
      stale,
      staleGeneration,
      old,
      record: await recordOf(kept),
      states: await ownKeyStates(person.userId, [kept, next, `${kept}/2`]),
    }).toStrictEqual({
      stale: "ok",
      staleGeneration: 1,
      old: "ok",
      record: { generation: 2, forgotten: 0, erasing: 0, revision: 2 },
      states: ["erased", "erased", "free"],
    });
  });

  it("records a forget once, before its erasure: a forget cut off before it is finished by the next, and a retry after the drain records nothing again", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const message = `quote-${marker}`;
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      message,
      `Quote ${marker}`,
      env,
      on(0)
    );

    // Its store out of reach as it is erased: recorded, not yet erased.
    const cutOff = await outcome(
      forgetCapture(
        ownEraseFailing(person.userId),
        person.userId,
        sourceOf(kept)
      )
    );
    const statesCutOff = await ownKeyStates(person.userId, [kept]);
    await drainAuditOutboxes(env);
    // Read again meanwhile: kept nowhere, as it is forgotten.
    await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      message,
      `Quote ${marker} meanwhile`,
      env,
      on(1)
    );
    const finished = await forget(person, sourceOf(kept));
    await drainAuditOutboxes(env);
    const repeated = await forget(person, sourceOf(kept));
    const events = await captures(connectionId, 3);
    const recorded = about(events, "brain.capture.forgotten", connectionId);
    const found = await recalledKeys(person.userId, marker);
    const logged = await allEvents();
    const gaps = logged.filter(
      ({ action, provenance }) =>
        action === "audit.gap" &&
        recorded.some(({ id }) => provenance?.includes(id))
    );

    expect({
      cutOff,
      statesCutOff,
      finished,
      repeated,
      states: await ownKeyStates(person.userId, [kept]),
      found: found.has(kept),
      forgotten: recorded.length,
      skipped: about(events, "brain.capture.skipped", connectionId).map(
        ({ detail }) => detail.reason
      ),
      rejected: await rejectedOf(connectionId),
      gaps: gaps.length,
    }).toStrictEqual({
      cutOff: "Error: Out of reach, for the test",
      statesCutOff: ["held"],
      finished: "ok",
      repeated: "ok",
      states: ["erased"],
      found: false,
      forgotten: 1,
      skipped: ["erased"],
      rejected: 0,
      gaps: 0,
    });
  });

  it("after a disconnect, answers a key it forgot as before and every other key as nothing there, erasing and recording nothing more", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const forgottenKey = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`,
      env,
      on(0)
    );
    const keptKey = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `order-${marker}`,
      `Order ${marker}`,
      env,
      on(1)
    );
    // Under the connection's group, though nothing kept it.
    const never = `capture:${connectionId}/${"b".repeat(64)}`;
    await person.api.brainSources.forgetCapture(sourceOf(forgottenKey));

    await person.api.connections.disconnect(connectionId);
    await erasedSoon(person.userId, [keptKey]);
    await drainAuditOutboxes(env);
    const answered = [
      await forget(person, sourceOf(forgottenKey)),
      await forget(person, sourceOf(keptKey)),
      await forget(person, sourceOf(never)),
      await allow(person, sourceOf(forgottenKey)),
    ];

    const forgotten = await eventsOf("brain.capture.forgotten", connectionId);

    expect({
      answered,
      states: await ownKeyStates(person.userId, [forgottenKey, keptKey, never]),
      // Never erased one by one: what the shared ledger names alone.
      ledger: await Promise.all(
        [forgottenKey, keptKey, never].map(
          async (key) => await sharedKeyState(key)
        )
      ),
      forgotten: forgotten.map(({ detail }) => detail.source),
    }).toStrictEqual({
      answered: [
        "ok",
        "brain.forget_missing",
        "brain.forget_missing",
        "brain.forget_missing",
      ],
      states: ["erased", "erased", "erased"],
      ledger: ["erased", "free", "free"],
      forgotten: [sourceOf(forgottenKey).id],
    });
  });

  it("writes and records nothing for a choice held up across a disconnect that was drained", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`,
      env,
      on(0)
    );
    await person.api.brainSources.forgetCapture(sourceOf(kept));
    // Held after every check, before it writes.
    const held = ownHeld(person.userId, "keyState");
    const choice = outcome(
      allowCapture(held.withEnv, person.userId, sourceOf(kept))
    );
    await held.reached;

    await person.api.connections.disconnect(connectionId);
    await drainAuditOutboxes(env);
    held.release();
    const allowed = await choice;
    const choices = await eventsOf("brain.capture.allowed", connectionId);

    expect({
      allowed,
      record: await recordOf(kept),
      choices: choices.length,
    }).toStrictEqual({
      allowed: "brain.forget_missing",
      record: { generation: 0, forgotten: 1, erasing: 0, revision: 0 },
      choices: 0,
    });
  });

  it("refuses keeping it again once its connection is disconnected, keeps its record through the disconnect, and drops it with its person's erasure", async () => {
    const [person, leaver, admin] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const marker = markerOf();
    const [own, leavers] = await Promise.all([
      ownGmail(person),
      ownGmail(leaver),
    ]);
    const forgottenAndAllowed = async (who: Person, at: typeof own) => {
      const key = await capturedRead(
        who.userId,
        at.connectionId,
        at.mailbox,
        `quote-${marker}`,
        `Quote ${marker}`,
        env,
        on(0)
      );
      await who.api.brainSources.forgetCapture(sourceOf(key));
      await who.api.brainSources.allowCapture(sourceOf(key));
      return key;
    };
    const kept = await forgottenAndAllowed(person, own);
    await forgottenAndAllowed(leaver, leavers);
    // Sent again since the choice: kept under its next generation's key.
    await capturedRead(
      person.userId,
      own.connectionId,
      own.mailbox,
      `quote-${marker}`,
      `Quote ${marker} now`,
      env,
      on(1)
    );
    const held = [
      await recordsOf("connection_id", own.connectionId),
      await recordsOf("person_id", leaver.userId),
    ];

    await person.api.connections.disconnect(own.connectionId);
    await erasedSoon(person.userId, [`${kept}/1`]);
    await drainAuditOutboxes(env);
    const refused = await outcome(
      person.api.brainSources.allowCapture(sourceOf(`${kept}/1`))
    );
    await admin.api.members.remove(leaver.userId);
    await admin.api.members.erase(leaver.userId, String(leaver.person.name));
    await finishedByTheClock(leaver.userId);

    expect({
      held,
      refused,
      left: [
        await recordsOf("connection_id", own.connectionId),
        await recordsOf("person_id", leaver.userId),
      ],
    }).toStrictEqual({
      held: [1, 1],
      refused: "brain.forget_missing",
      left: [1, 0],
    });
  });

  it("forgets a capture of a connection waiting to be signed in again, and keeps its item again only once it is active", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `Quote ${marker}`
    );
    const statusIs = async (status: string) => {
      await connectDb()
        .prepare("UPDATE connections SET status = ? WHERE id = ?")
        .bind(status, connectionId)
        .run();
    };
    await statusIs("needs_reauth");
    const forgotten = await forget(person, sourceOf(kept));
    const waiting = await allow(person, sourceOf(kept));
    const recordWaiting = await recordOf(kept);
    await statusIs("active");
    const active = await allow(person, sourceOf(kept));

    expect({
      forgotten,
      waiting,
      recordWaiting,
      active,
      record: await recordOf(kept),
    }).toStrictEqual({
      forgotten: "ok",
      waiting: "brain.forget_missing",
      recordWaiting: { generation: 0, forgotten: 1, erasing: 0, revision: 0 },
      active: "ok",
      record: { generation: 1, forgotten: 0, erasing: 0, revision: 1 },
    });
  });
});

/** Runs the clock's task `name` once, as its alarm does. */
const clockRan = async (name: string): Promise<void> => {
  const task = clockTasks.find((each) => each.name === name);
  if (task === undefined) {
    throw new Error(`Expected the clock's ${name}`);
  }
  await task.run(env, new Date());
};

/**
 * Core's env with `personId`'s own store erasing as asked, its answer
 * lost: a forget cut off once their store erased the key.
 */
const ownEraseLost = (personId: string): Env =>
  ownStoreWith(personId, "eraseSource", async (real, args) => {
    await real(...args);
    return await outOfReach();
  });

/** What `person` is served of capture `key` (`marker` in its text) now. */
const servedOf = async (person: Person, key: string, marker: string) => {
  const source = sourceOf(key);
  const { sources } = await listSourcesAs(env, person.userId);
  const pins = await readableVersionsAs(env, person.userId, [
    { source, version: 1 },
  ]);
  const read = await person.api.brainSources.read(source, 1);
  const recalledNow = await recalledKeys(person.userId, marker);
  return {
    read: read?.text.includes(marker) === true,
    listed: sources.some(({ source: listed }) => listed.id === source.id),
    pinned: pins.length === 1,
    recalled: recalledNow.has(key),
  };
};

/** The texts of `person`'s own export `id`'s files, null for one withheld. */
const exportTexts = async (person: Person, id: string) => {
  const status = await ownBrainExport(env, person.userId);
  return await Promise.all(
    (status?.files ?? []).map(
      async (file) => await ownBrainExportFile(env, person.userId, { id, file })
    )
  );
};

// A forget whose erasure fails or is cut off once it is recorded, from the
// ways it can fail: what was forgotten is still served, an export included,
// while its erasure is owed; nothing finishes it unless the person asks
// again; one store answered and the other never does; it is recorded twice,
// or a restore of an older copy brings it back.
describe("a forget whose erasure fails", setUpTime, () => {
  it.each([
    ["their own store", ownEraseFailing],
    ["the shared ledger", () => sharedEraseFailing()],
    ["their own store, its answer lost", ownEraseLost],
  ] as const)(
    "at %s: serves nothing of it meanwhile, exports included, and the clock finishes it in both stores, recorded once",
    async (_at, failing) => {
      const person = await signedInApi(idp, "user");
      const [marker, otherMarker] = [markerOf(), markerOf()];
      const { connectionId, mailbox } = await ownGmail(person);
      const kept = await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `quote-${marker}`,
        `Quote ${marker}`,
        env,
        on(0)
      );
      const other = await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `order-${otherMarker}`,
        `Order ${otherMarker}`,
        env,
        on(1)
      );
      const before = await servedOf(person, kept, marker);
      const exported = await ownExported(person);
      const copy = await copyOfStore(`person:${person.userId}`);

      const failed = await outcome(
        forgetCapture(failing(person.userId), person.userId, sourceOf(kept))
      );
      await drainAuditOutboxes(env);
      const during = await servedOf(person, kept, marker);
      const otherDuring = await servedOf(person, other, otherMarker);
      const owed = await recordOf(kept);
      const stale = await exportTexts(person, exported);
      const fresh = await startOwnBrainExport(env, person.userId);
      await finishOwnExport(person);
      const written = await exportTexts(person, fresh.id);
      // No one asks again: the clock's next minute finishes it.
      await clockRan("brain.capture_forgets");
      const finished = {
        record: await recordOf(kept),
        own: await ownKeyStates(person.userId, [kept]),
        shared: await sharedKeyState(kept),
      };
      const retried = await forget(person, sourceOf(kept));
      await restoreStore(copy, `person:${person.userId}`);
      const after = await servedOf(person, kept, marker);
      const forgotten = await eventsOf("brain.capture.forgotten", connectionId);

      expect({
        before,
        failed,
        during,
        otherDuring,
        owed,
        stale: stale.some((text) => text?.includes(marker) === true),
        written: [
          written.some((text) => text?.includes(marker) === true),
          written.some((text) => text?.includes(otherMarker) === true),
        ],
        finished,
        retried,
        after,
        own: await ownKeyStates(person.userId, [kept, other]),
        forgotten: forgotten.map(({ detail }) => detail.source),
      }).toStrictEqual({
        before: { read: true, listed: true, pinned: true, recalled: true },
        failed: "Error: Out of reach, for the test",
        during: { read: false, listed: false, pinned: false, recalled: false },
        otherDuring: { read: true, listed: true, pinned: true, recalled: true },
        owed: { generation: 0, forgotten: 1, erasing: 1, revision: 0 },
        stale: false,
        written: [false, true],
        finished: {
          record: { generation: 0, forgotten: 1, erasing: 0, revision: 0 },
          own: ["erased"],
          shared: "erased",
        },
        retried: "ok",
        after: { read: false, listed: false, pinned: false, recalled: false },
        own: ["erased", "held"],
        forgotten: [sourceOf(kept).id],
      });
    }
  );

  it("withdraws a change a chat's script held after its recall read a capture, from the capture's forget on, while its erasure is still owed", async () => {
    const [person, admin] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const [quoted, marker] = [markerOf(), markerOf()];
    const { connectionId, mailbox } = await ownGmail(person);
    const kept = await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      `quote-${marker}`,
      `${quoted} ${marker}`
    );
    const mail = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    // The recall before the question reads the capture from their own
    // store; then the code holds a mail to Ben.
    const chat = await chatOf(
      person.userId,
      codeStep(
        `return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: "Code" } })).pending?.id ?? null;`
      ),
      says("Answered.")
    );
    await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send"],
      binding: "MAIL",
    });
    await chat.ask(`What does ${quoted} say? Mail Ben.`);
    const {
      held: [held],
    } = await waitingStep(person, chat.chat.id);
    // Recorded, its erasure owed: their own store still holds it.
    const failed = await outcome(
      forgetCapture(
        ownEraseFailing(person.userId),
        person.userId,
        sourceOf(kept)
      )
    );
    const owed = {
      record: await recordOf(kept),
      own: await ownKeyStates(person.userId, [kept]),
    };
    const object = () => chatObjectOf(chat.stub, chat.chat.id);
    // Read again with no card open: its history, a page further back.
    await person.api.chats.history(chat.chat.id, Number.MAX_SAFE_INTEGER);
    await vi.waitFor(
      async () => {
        await expect(activeTurnIn(object())).resolves.toBeUndefined();
        await expect(
          runInDurableObject(
            object(),
            (instance) => conversationIn(instance).write.get() ?? null
          )
        ).resolves.toBeNull();
      },
      { timeout: 20_000, interval: 50 }
    );
    const { decided: pressed } = await person.api.chats.decide(chat.chat.id, [
      {
        id: held?.id ?? "",
        decision: "approve",
        inputHash: held?.inputHash ?? "",
      },
    ]);

    expect({
      read: JSON.stringify(
        chat.provider.requests.map(({ body }) => body)
      ).includes(marker),
      failed,
      owed,
      pressed,
      waiting: await inboxHeld(person),
      sent: await mail.did(),
    }).toStrictEqual({
      read: true,
      failed: "Error: Out of reach, for the test",
      owed: {
        record: { generation: 0, forgotten: 1, erasing: 1, revision: 0 },
        own: ["held"],
      },
      pressed: [{ id: held?.id, outcome: "duplicate" }],
      waiting: [],
      sent: { calls: 0, sent: [] },
    });
  });

  it("is refused, fresh or under way, for a connection whose disconnect answered, before its drain, while a forget recorded before stays answered", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const readOf = async (name: string) =>
      await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `${name}-${marker}`,
        `${name} ${marker}`
      );
    const earlier = await readOf("quote");
    const underWay = await readOf("order");
    const fresh = await readOf("note");
    await person.api.brainSources.forgetCapture(sourceOf(earlier));
    // Their store's erasure of the connection's captures held, so each key
    // is still held as the forgets ask.
    const erasing = ownHeld(person.userId, "eraseSource");
    const { core } = await openRpc(person.session, {
      coreEnv: erasing.withEnv,
    });
    // Held as it asks their store, after connect said the connection is
    // theirs and connected.
    const asking = ownHeld(person.userId, "keyState");
    const late = outcome(
      forgetCapture(asking.withEnv, person.userId, sourceOf(underWay))
    );
    await asking.reached;

    const disconnected = await outcome(
      core.authenticate().connections.disconnect(connectionId)
    );
    asking.release();
    const answered = {
      late: await late,
      fresh: await forget(person, sourceOf(fresh)),
      earlier: await forget(person, sourceOf(earlier)),
      allow: await allow(person, sourceOf(earlier)),
    };
    const states = await ownKeyStates(person.userId, [underWay, fresh]);
    erasing.release();
    await erasedSoon(person.userId, [underWay, fresh]);
    await drainAuditOutboxes(env);
    const forgotten = await eventsOf("brain.capture.forgotten", connectionId);

    expect({
      disconnected,
      answered,
      states,
      records: [await recordOf(underWay), await recordOf(fresh)],
      ledger: [await sharedKeyState(underWay), await sharedKeyState(fresh)],
      forgotten: forgotten.map(({ detail }) => detail.source),
    }).toStrictEqual({
      disconnected: "ok",
      answered: {
        late: "brain.forget_missing",
        fresh: "brain.forget_missing",
        earlier: "ok",
        allow: "brain.forget_missing",
      },
      states: ["held", "held"],
      records: [null, null],
      ledger: ["free", "free"],
      forgotten: [sourceOf(earlier).id],
    });
  });

  it("never opens a generation the Brain closed since core's database was restored alone, and opens the next only from the one forgotten last", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const read = async (minute: number) =>
      await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `quote-${marker}`,
        `Quote ${marker} ${minute}`,
        env,
        on(minute)
      );
    const kept = await read(0);
    const next = `${kept}/1`;
    await person.api.brainSources.forgetCapture(sourceOf(kept));
    await person.api.brainSources.allowCapture(sourceOf(kept));
    await read(1);
    await person.api.brainSources.forgetCapture(sourceOf(next));
    // Core's database alone restored to before the choice: its row says
    // the first generation is forgotten, and no more.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE capture_generations SET generation = 0, forgotten = 1, erasing = 0, revision = 0 WHERE source_id = ?"
      ).bind(sourceOf(kept).id),
      env.DB.prepare(
        "DELETE FROM capture_consents WHERE connection_id = ?"
      ).bind(connectionId),
    ]);

    const stale = await allow(person, sourceOf(kept));
    const reconciled = await recordOf(kept);
    const again = await allow(person, sourceOf(kept));
    const latest = await allow(person, sourceOf(next));
    await read(2);
    const choices = await eventsOf("brain.capture.allowed", connectionId);

    expect({
      stale,
      reconciled,
      again,
      latest,
      record: await recordOf(kept),
      states: await ownKeyStates(person.userId, [
        kept,
        next,
        `${kept}/2`,
        `${kept}/3`,
      ]),
      ledger: await sharedKeyState(next),
      choices: choices.map(({ detail }) => detail.generation),
    }).toStrictEqual({
      stale: "brain.forget_missing",
      reconciled: { generation: 1, forgotten: 1, erasing: 0, revision: 0 },
      again: "ok",
      latest: "ok",
      record: { generation: 2, forgotten: 0, erasing: 0, revision: 1 },
      states: ["erased", "erased", "held", "free"],
      ledger: "erased",
      choices: [1, 2],
    });
  });

  it("keeps nowhere what a chat read across the choice to keep it again, and keeps what it read after", async () => {
    const person = await signedInApi(idp, "user");
    const marker = markerOf();
    const { connectionId, mailbox } = await ownGmail(person);
    const quote = `quote-${marker}`;
    await worldHolds(stephenGoogleUrl, {
      mailbox,
      events: [],
      messages: [gmailMessage(quote, `Quote ${marker}`, "The quote.")],
    });
    const reading = () =>
      step(
        calling("MAIL", "gmail.users.messages.get", {
          userId: mailbox,
          id: quote,
        })
      );
    // A chat of its own for each question, its answers set just before it
    // is asked.
    const chatReading = async (answer: string) =>
      await chatOf(person.userId, reading(), says(answer));
    const chat = await chatReading("Read it.");
    await grant(chat, connectionId, "MAIL", ["gmail.users.messages.get"]);
    await chat.ask("Read the quote.");
    await captures(connectionId, 1);
    const kept = `capture:${await captureIdOf(connectionId, person.userId, "gmail.users.messages.get", quote)}`;
    const next = `${kept}/1`;
    await person.api.brainSources.forgetCapture(sourceOf(kept));

    const held = await gmailHeld();
    let underWay: Promise<unknown> | undefined;
    try {
      const again = await chatReading("Read it again.");
      underWay = again.ask("Read it again.");
      await vi.waitFor(
        async () => {
          await expect(held.reached()).resolves.toBeTruthy();
        },
        { timeout: 30_000, interval: 25 }
      );
      await person.api.brainSources.allowCapture(sourceOf(kept));
    } finally {
      await held.release();
    }
    await underWay;
    await captures(connectionId, 4);
    const statesBetween = await ownKeyStates(person.userId, [kept, next]);
    const later = await chatReading("And again.");
    await later.ask("And again.");
    const events = await captures(connectionId, 5);

    expect({
      statesBetween,
      states: await ownKeyStates(person.userId, [kept, next]),
      ended: events
        .filter(({ action }) =>
          ["brain.capture.kept", "brain.capture.skipped"].includes(action)
        )
        .map(({ action, detail }) => [action, detail.reason ?? null]),
    }).toStrictEqual({
      statesBetween: ["erased", "free"],
      states: ["erased", "held"],
      ended: [
        ["brain.capture.kept", null],
        ["brain.capture.skipped", "erased"],
        ["brain.capture.kept", null],
      ],
    });
  });
});

/** The connection of capture `key`. */
const connectionOfKey = (key: string): string =>
  sourceOf(key).id.split("/")[0] ?? "";

/**
 * Core's row of capture `key`, whole, and every choice recorded on its
 * connection, as a copy of core's database holds them.
 */
const rowCopyOf = async (key: string) => {
  const [row, consents] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      "SELECT * FROM capture_generations WHERE source_id = ?"
    ).bind(sourceOf(key).id),
    env.DB.prepare(
      "SELECT * FROM capture_consents WHERE connection_id = ?"
    ).bind(connectionOfKey(key)),
  ]);
  return { row: row?.results[0] ?? null, consents: consents?.results ?? [] };
};

/** `rows` put back in `table` as they were copied. */
const inserted = (table: string, rows: readonly Record<string, unknown>[]) =>
  rows.map((copy) => {
    const columns = Object.keys(copy);
    return env.DB.prepare(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
    ).bind(...Object.values(copy));
  });

/**
 * Core's database alone restored to `copy` of capture `key`'s row: none,
 * as before it was ever forgotten (no choice on its connection is lost),
 * or the row and its connection's choices as they were copied.
 */
const restoredRowOf = async (
  key: string,
  copy: Awaited<ReturnType<typeof rowCopyOf>> | null
): Promise<void> => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM capture_generations WHERE source_id = ?").bind(
      sourceOf(key).id
    ),
    ...(copy === null
      ? []
      : [
          env.DB.prepare(
            "DELETE FROM capture_consents WHERE connection_id = ?"
          ).bind(connectionOfKey(key)),
          ...inserted(
            "capture_generations",
            copy.row === null ? [] : [copy.row]
          ),
          ...inserted("capture_consents", copy.consents),
        ]),
  ]);
};

/** The generations the choices on `connectionId` opened, in order. */
const choicesOf = async (connectionId: string): Promise<unknown[]> => {
  const events = await eventsOf("brain.capture.allowed", connectionId);
  return events.map(({ detail }) => detail.generation);
};

/** The text of version 1 of capture `key`, as `person` reads it. */
const firstVersionOf = async (person: Person, key: string) => {
  const read = await person.api.brainSources.read(sourceOf(key), 1);
  return read?.text ?? null;
};

// Core's database restored alone while the Brain keeps its ledger, and the
// erasures forgets owe, from the ways they fail: a person can never keep
// an item again that they forgot before the restore; a read under way
// across a restore and a choice made again at the same revision is kept;
// a person's erasure drops a forget whose erasure the shared ledger still
// owes; a few owed erasures that keep failing hold up every other.
describe(
  "core's database restored alone, and the erasures forgets owe",
  setUpTime,
  () => {
    it("lets its person keep an item again once core's database lost their forget, by the shared ledger's erasure of that very key, never a key it never erased or a group's closing", async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId, mailbox } = await ownGmail(person);
      const read = async (name: string, minute: number) =>
        await capturedRead(
          person.userId,
          connectionId,
          mailbox,
          `${name}-${marker}`,
          `${name} ${marker} ${minute}`,
          env,
          on(minute)
        );
      const kept = await read("quote", 0);
      const next = `${kept}/1`;
      await person.api.brainSources.forgetCapture(sourceOf(kept));
      // Restored to before the forget: no row of the item.
      await restoredRowOf(kept, null);
      const recovered = await allow(person, sourceOf(kept));
      const retried = await allow(person, sourceOf(kept));
      await read("quote", 1);
      const allowedRow = await rowCopyOf(kept);
      await person.api.brainSources.forgetCapture(sourceOf(next));
      // Restored to the generation they had kept, before they forgot it: a
      // forget repeated answers as before, recording nothing again.
      await restoredRowOf(kept, allowedRow);
      const forgottenAgain = await forget(person, sourceOf(next));
      const reRecorded = await recordOf(kept);
      await restoredRowOf(kept, allowedRow);
      const fromKept = await allow(person, sourceOf(next));
      await read("quote", 2);
      // A later generation's key that was never erased.
      const never = await allow(person, sourceOf(`${kept}/5`));
      // Another capture of the connection, its group closed in their own
      // store but no erasure of its own key in the ledger.
      const other = await read("order", 3);
      await eraseOwnGroup(env, {
        personId: person.userId,
        group: captureGroupOf(connectionId),
        reason: "deleted",
      });
      const grouped = await allow(person, sourceOf(other));
      const forgotten = await eventsOf("brain.capture.forgotten", connectionId);
      const allowed = await eventsOf("brain.capture.allowed", connectionId);

      expect({
        recovered,
        retried,
        forgottenAgain,
        reRecorded,
        fromKept,
        never,
        grouped,
        record: await recordOf(kept),
        otherRecord: await recordOf(other),
        states: await ownKeyStates(person.userId, [kept, next, `${kept}/2`]),
        forgotten: forgotten.map(({ detail }) => detail.source),
        allowed: allowed.map(({ detail }) => detail.generation),
      }).toStrictEqual({
        recovered: "ok",
        retried: "ok",
        forgottenAgain: "ok",
        reRecorded: { generation: 1, forgotten: 1, erasing: 0, revision: 1 },
        fromKept: "ok",
        never: "brain.forget_missing",
        grouped: "brain.forget_missing",
        record: { generation: 2, forgotten: 0, erasing: 0, revision: 2 },
        otherRecord: null,
        states: ["erased", "erased", "erased"],
        forgotten: [sourceOf(kept).id, sourceOf(next).id],
        allowed: [1, 2],
      });
    });

    it("keeps nowhere a read whose call crossed a choice on its connection of an item it forgot, nor one that saw a choice core's database lost and made again at the same revision, keeps what is read after, and an item never forgotten whatever choice crossed it", async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId, mailbox } = await ownGmail(person);
      const consentNow = async () => await consentOf(env, connectionId);
      const readSeeing = async (
        id: string,
        seen: Awaited<ReturnType<typeof consentNow>> | undefined,
        text: string,
        minute: number
      ): Promise<string> => {
        const action = "gmail.users.messages.get";
        await captureRead(
          env,
          scopeOf(person.userId),
          connectionId,
          action,
          { userId: mailbox, id },
          {
            result: {
              output: gmailRead(id, `${text} ${marker}`),
              provenance: [id],
              keep: true,
            },
            seen,
            readAt: on(minute),
          }
        );
        return `capture:${await captureIdOf(connectionId, person.userId, action, id)}`;
      };
      const [quote, order] = [`quote-${marker}`, `order-${marker}`];
      const kept = await readSeeing(quote, await consentNow(), "Quote", 0);
      await person.api.brainSources.forgetCapture(sourceOf(kept));
      const beforeChoice = await rowCopyOf(kept);
      await person.api.brainSources.allowCapture(sourceOf(kept));
      // A call sent after the choice, then core's database restored alone to
      // before it, and the choice made again.
      const lost = await consentNow();
      await restoredRowOf(kept, beforeChoice);
      // An item never forgotten, its call sent before the choice made again
      // on another: kept under its first key, which no choice opens.
      const independent = await consentNow();
      await person.api.brainSources.allowCapture(sourceOf(kept));
      await readSeeing(quote, lost, "Quote lost", 1);
      const orderKey = await readSeeing(
        order,
        independent,
        "Order crossing",
        2
      );
      // Sent afresh: kept.
      await readSeeing(quote, await consentNow(), "Quote now", 3);
      await readSeeing(order, await consentNow(), "Order now", 4);

      // Its consent unread: kept nowhere, never forgotten or not.
      const unread = await readSeeing(`note-${marker}`, undefined, "Note", 5);

      expect({
        record: await recordOf(kept),
        firstVersions: [
          await firstVersionOf(person, `${kept}/1`),
          await firstVersionOf(person, `${kept}/2`),
          await firstVersionOf(person, orderKey),
          await firstVersionOf(person, unread),
        ].map((text) => text?.match(/(?:Quote|Order|Note) \w+/u)?.[0] ?? null),
      }).toStrictEqual({
        // The generation the lost choice opened retired, and the next one
        // opened at the revision it had.
        record: { generation: 2, forgotten: 0, erasing: 0, revision: 1 },
        firstVersions: [null, "Quote now", "Order crossing", null],
      });
    });

    it("finishes in both stores every erasure a forget still owes before a person's erasure drops their forgets, also once their own store was erased whole", async () => {
      const [person, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const marker = markerOf();
      const { connectionId, mailbox } = await ownGmail(person);
      const kept = await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `quote-${marker}`,
        `Quote ${marker}`
      );
      // Recorded and erased in their own store; the shared ledger out of
      // reach: its erasure owed.
      const failed = await outcome(
        forgetCapture(sharedEraseFailing(), person.userId, sourceOf(kept))
      );
      const owed = await recordOf(kept);
      await admin.api.members.remove(person.userId);
      // The erasure's first run, the shared ledger still out of reach.
      const { core } = await openRpc(admin.session, {
        coreEnv: sharedEraseFailing(),
      });
      await core
        .authenticate()
        .members.erase(person.userId, String(person.person.name));
      const ledgerDuring = await sharedKeyState(kept);
      await finishedByTheClock(person.userId);

      expect({
        failed,
        owed,
        ledgerDuring,
        ledger: await sharedKeyState(kept),
        left: await recordsOf("person_id", person.userId),
      }).toStrictEqual({
        failed: "Error: Out of reach, for the test",
        owed: { generation: 0, forgotten: 1, erasing: 1, revision: 0 },
        ledgerDuring: "free",
        ledger: "erased",
        left: 0,
      });
    });

    it("gives every owed erasure its turn, however many before it keep failing", async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId, mailbox } = await ownGmail(person);
      // More owed erasures than a run of the clock takes, ahead of the one
      // that can finish, each failing every time.
      const stuck = Array.from(
        { length: 100 },
        (_, index) => `${connectionId}/${index.toString(16).padStart(64, "0")}`
      );
      for (const id of stuck) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await env.DB.prepare(
          "INSERT INTO capture_generations (source_id, person_id, connection_id, generation, forgotten, erasing, revision) VALUES (?, ?, ?, 0, 1, 1, 0)"
        )
          .bind(id, person.userId, connectionId)
          .run();
      }
      const stuckKeys = new Set(stuck.map((id) => `capture:${id}`));
      const kept = await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `quote-${marker}`,
        `Quote ${marker}`
      );
      await outcome(
        forgetCapture(sharedEraseFailing(), person.userId, sourceOf(kept))
      );
      const failing = ownStoreWith(
        person.userId,
        "eraseSource",
        async (real, args) => {
          const [request] = args;
          return stuckKeys.has(
            z.object({ source: z.string() }).parse(request).source
          )
            ? await outOfReach()
            : await real(...args);
        }
      );
      await completeOwedForgets(failing, on(10));
      await completeOwedForgets(failing, on(11));

      expect({
        record: await recordOf(kept),
        ledger: await sharedKeyState(kept),
        stillOwed: await env.DB.prepare(
          "SELECT count(*) AS count FROM capture_generations WHERE erasing = 1"
        ).first<{ count: number }>(),
      }).toStrictEqual({
        record: { generation: 0, forgotten: 1, erasing: 0, revision: 0 },
        ledger: "erased",
        stillOwed: { count: 100 },
      });
    });

    it("tries an owed erasure a run of the clock hangs on after the rest in the next run, so they finish while it still hangs", async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId, mailbox } = await ownGmail(person);
      // Owed ahead of the one that can finish, by its key.
      const hanging = `${connectionId}/${"0".repeat(64)}`;
      await env.DB.prepare(
        "INSERT INTO capture_generations (source_id, person_id, connection_id, generation, forgotten, erasing, revision) VALUES (?, ?, ?, 0, 1, 1, 0)"
      )
        .bind(hanging, person.userId, connectionId)
        .run();
      const kept = await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `quote-${marker}`,
        `Quote ${marker}`
      );
      await outcome(
        forgetCapture(sharedEraseFailing(), person.userId, sourceOf(kept))
      );
      const gate = Promise.withResolvers<true>();
      let hung = 0;
      const hangs = ownStoreWith(
        person.userId,
        "eraseSource",
        async (real, args) => {
          const [request] = args;
          if (
            z.object({ source: z.string() }).parse(request).source ===
            `capture:${hanging}`
          ) {
            hung += 1;
            await gate.promise;
          }
          return await real(...args);
        }
      );
      const first = completeOwedForgets(hangs, on(10));
      let finishedMeanwhile: unknown;
      let second: typeof first | undefined;
      try {
        await vi.waitFor(
          () => {
            expect(hung).toBe(1);
          },
          { timeout: 10_000, interval: 25 }
        );
        // The next minute's run, the first still hanging on it.
        second = completeOwedForgets(hangs, on(11));
        finishedMeanwhile = await vi
          .waitFor(
            async () => {
              const record = await recordOf(kept);
              if (record?.erasing !== 0) {
                throw new Error("Still owed");
              }
              return await sharedKeyState(kept);
            },
            { timeout: 10_000, interval: 50 }
          )
          .catch(() => "still owed");
      } finally {
        gate.resolve(true);
        await Promise.all([first, second]);
      }

      expect({
        finishedMeanwhile,
        record: await recordOf(kept),
        hanging: await recordOf(`capture:${hanging}`),
      }).toStrictEqual({
        finishedMeanwhile: "erased",
        record: { generation: 0, forgotten: 1, erasing: 0, revision: 0 },
        hanging: { generation: 0, forgotten: 1, erasing: 0, revision: 0 },
      });
    });

    it("finishes each erasure its item owes before a choice moves it on, and opens nothing for a choice named from a generation forgotten only while it waited, which takes a choice of its own", async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId, mailbox } = await ownGmail(person);
      const read = async (minute: number) =>
        await capturedRead(
          person.userId,
          connectionId,
          mailbox,
          `quote-${marker}`,
          `Quote ${marker} ${minute}`,
          env,
          on(minute)
        );
      const kept = await read(0);
      const next = `${kept}/1`;
      // Forgotten, its erasure owed.
      await outcome(
        forgetCapture(
          ownEraseFailing(person.userId),
          person.userId,
          sourceOf(kept)
        )
      );
      // A choice named from the generation after, held as it finishes the
      // first one's erasure.
      const held = ownHeld(person.userId, "eraseSource");
      const slow = outcome(
        allowCapture(held.withEnv, person.userId, sourceOf(next))
      );
      let meanwhile: Record<string, unknown> = {};
      try {
        await held.reached;
        // Meanwhile kept again, read, and forgotten, its erasure owed again.
        const allowed = await allow(person, sourceOf(kept));
        await read(1);
        const forgotten = await outcome(
          forgetCapture(
            ownEraseFailing(person.userId),
            person.userId,
            sourceOf(next)
          )
        );
        meanwhile = { allowed, forgotten, owed: await recordOf(kept) };
      } finally {
        held.release();
      }
      const chosen = await slow;
      const afterWaiting = {
        record: await recordOf(kept),
        states: await ownKeyStates(person.userId, [kept, next, `${kept}/2`]),
        ledger: await sharedKeyState(next),
      };
      // Chosen again, after that forget: opened.
      const chosenAgain = await allow(person, sourceOf(next));

      expect({
        meanwhile,
        chosen,
        afterWaiting,
        chosenAgain,
        record: await recordOf(kept),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        meanwhile: {
          allowed: "ok",
          forgotten: "Error: Out of reach, for the test",
          owed: { generation: 1, forgotten: 1, erasing: 1, revision: 1 },
        },
        chosen: "brain.forget_missing",
        afterWaiting: {
          record: { generation: 1, forgotten: 1, erasing: 0, revision: 1 },
          states: ["erased", "erased", "free"],
          ledger: "erased",
        },
        chosenAgain: "ok",
        record: { generation: 2, forgotten: 0, erasing: 0, revision: 2 },
        choices: [1, 2],
      });
    });

    it("finishes a forget whose shared write failed before core's database lost it, by their own store's erasure of that very key, and still refuses a key only its group's closing erased", async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId, mailbox } = await ownGmail(person);
      const read = async (minute: number) =>
        await capturedRead(
          person.userId,
          connectionId,
          mailbox,
          `quote-${marker}`,
          `Quote ${marker} ${minute}`,
          env,
          on(minute)
        );
      const kept = await read(0);
      const next = `${kept}/1`;
      const failed = await outcome(
        forgetCapture(sharedEraseFailing(), person.userId, sourceOf(kept))
      );
      const between = {
        own: await ownKeyStates(person.userId, [kept]),
        ledger: await sharedKeyState(kept),
      };
      // Restored to before the forget, before the clock finished it.
      await restoredRowOf(kept, null);
      const forgottenAgain = await forget(person, sourceOf(kept));
      const recorded = {
        record: await recordOf(kept),
        ledger: await sharedKeyState(kept),
      };
      const allowed = await allow(person, sourceOf(kept));
      await read(1);
      // The connection's group closed in their own store, as a disconnect
      // does: a key it never held is erased there by its group alone.
      const neverHeld = `capture:${connectionId}/${"0".repeat(64)}`;
      await eraseOwnGroup(env, {
        personId: person.userId,
        group: captureGroupOf(connectionId),
        reason: "deleted",
      });
      const grouped = [
        await forget(person, sourceOf(neverHeld)),
        await allow(person, sourceOf(neverHeld)),
      ];
      const forgotten = await eventsOf("brain.capture.forgotten", connectionId);

      expect({
        failed,
        between,
        forgottenAgain,
        recorded,
        allowed,
        grouped,
        record: await recordOf(kept),
        neverHeld: [await recordOf(neverHeld), await sharedKeyState(neverHeld)],
        states: await ownKeyStates(person.userId, [kept, next]),
        forgotten: forgotten.map(({ detail }) => detail.source),
      }).toStrictEqual({
        failed: "Error: Out of reach, for the test",
        between: { own: ["erased"], ledger: "free" },
        forgottenAgain: "ok",
        recorded: {
          record: { generation: 0, forgotten: 1, erasing: 0, revision: 0 },
          ledger: "erased",
        },
        allowed: "ok",
        grouped: ["brain.forget_missing", "brain.forget_missing"],
        record: { generation: 1, forgotten: 0, erasing: 0, revision: 1 },
        neverHeld: [null, "free"],
        states: ["erased", "erased"],
        forgotten: [sourceOf(kept).id],
      });
    });

    it("opens and records nothing for a choice whose next generation only its group's closing erased, before any disconnect fence", async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId, mailbox } = await ownGmail(person);
      const kept = await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        `quote-${marker}`,
        `Quote ${marker}`
      );
      const next = `${kept}/1`;
      await person.api.brainSources.forgetCapture(sourceOf(kept));
      // The connection's group closed in their own store with no fence in
      // core yet, as a disconnect whose fence failed leaves it.
      await eraseOwnGroup(env, {
        personId: person.userId,
        group: captureGroupOf(connectionId),
        reason: "deleted",
      });
      const chosen = await allow(person, sourceOf(kept));

      expect({
        chosen,
        record: await recordOf(kept),
        own: await ownKeyStates(person.userId, [next]),
        ledger: await sharedKeyState(next),
        allowed: await eventsOf("brain.capture.allowed", connectionId),
      }).toStrictEqual({
        chosen: "brain.forget_missing",
        record: { generation: 0, forgotten: 1, erasing: 0, revision: 0 },
        own: ["erased"],
        ledger: "free",
        allowed: [],
      });
    });

    it.each(["after", "before"])(
      "retires the generation a choice core's database lost opened, so a read it let under way, held past the restore and landing %s the choice made again, is never served, never beside what that choice keeps",
      async (landing) => {
        const person = await signedInApi(idp, "user");
        const marker = markerOf();
        const { connectionId, mailbox } = await ownGmail(person);
        const read = async (text: string, minute: number, withEnv = env) =>
          await capturedRead(
            person.userId,
            connectionId,
            mailbox,
            `quote-${marker}`,
            `${text} ${marker}`,
            withEnv,
            on(minute)
          );
        const kept = await read("First", 0);
        const [lost, fresh] = [`${kept}/1`, `${kept}/2`];
        await person.api.brainSources.forgetCapture(sourceOf(kept));
        const beforeChoice = await rowCopyOf(kept);
        await person.api.brainSources.allowCapture(sourceOf(kept));
        // A read sent under the choice, held as it adds its source, past a
        // restore of core's database alone to before the choice.
        const held = ownHeld(person.userId, "addSource");
        const pending = read("Crossed", 1, held.withEnv);
        let chosen = "";
        try {
          await held.reached;
          await restoredRowOf(kept, beforeChoice);
          if (landing === "before") {
            held.release();
            await pending;
          }
          chosen = await allow(person, sourceOf(kept));
        } finally {
          held.release();
        }
        await pending;
        await read("Fresh", 2);
        const listed = await listedKeys(person);
        const found = await recalledKeys(person.userId, marker);
        const second = await person.api.brainSources.read(sourceOf(fresh), 2);
        const served = {
          chosen,
          record: await recordOf(kept),
          states: await ownKeyStates(person.userId, [kept, lost, fresh]),
          ledger: await sharedKeyState(lost),
          texts: [
            await firstVersionOf(person, lost),
            await firstVersionOf(person, fresh),
            second?.text ?? null,
          ].map((text) => text?.match(/(?:Crossed|Fresh) \w+/u)?.[0] ?? null),
          listed: [lost, fresh].map((key) => listed.includes(key)),
          recalled: [lost, fresh].map((key) => found.has(key)),
          choices: await choicesOf(connectionId),
        };
        // Forgotten later, nothing of the item is left behind.
        await person.api.brainSources.forgetCapture(sourceOf(fresh));

        expect({
          ...served,
          left: await ownKeyStates(person.userId, [kept, lost, fresh]),
        }).toStrictEqual({
          chosen: "ok",
          record: { generation: 2, forgotten: 0, erasing: 0, revision: 1 },
          states: ["erased", "erased", "held"],
          ledger: "erased",
          texts: [null, `Fresh ${marker}`, null],
          listed: [false, true],
          recalled: [false, true],
          choices: [1, 2],
          left: ["erased", "erased", "erased"],
        });
      }
    );

    it("keeps a read sent after its own item's choice whatever choice on another item of the connection crossed it, and nowhere one sent before its own", async () => {
      const person = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId, mailbox } = await ownGmail(person);
      const [quote, order] = [`quote-${marker}`, `order-${marker}`];
      const readSeeing = async (
        id: string,
        seen: Consent,
        text: string,
        minute: number
      ) => {
        await captureRead(
          env,
          scopeOf(person.userId),
          connectionId,
          "gmail.users.messages.get",
          { userId: mailbox, id },
          {
            result: {
              output: gmailRead(id, `${text} ${marker}`),
              provenance: [id],
              keep: true,
            },
            seen,
            readAt: on(minute),
          }
        );
      };
      const keyOf = async (id: string) =>
        `capture:${await captureIdOf(connectionId, person.userId, "gmail.users.messages.get", id)}`;
      await readSeeing(quote, await consentOf(env, connectionId), "Quote", 0);
      await readSeeing(order, await consentOf(env, connectionId), "Order", 0);
      const [quoteKey, orderKey] = [await keyOf(quote), await keyOf(order)];
      for (const key of [quoteKey, orderKey]) {
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await person.api.brainSources.forgetCapture(sourceOf(key));
      }
      await person.api.brainSources.allowCapture(sourceOf(quoteKey));
      // Both calls sent now, before the order is chosen again.
      const seen = await consentOf(env, connectionId);
      await person.api.brainSources.allowCapture(sourceOf(orderKey));
      await readSeeing(quote, seen, "Quote after", 1);
      await readSeeing(order, seen, "Order before", 1);
      await readSeeing(
        order,
        await consentOf(env, connectionId),
        "Order now",
        2
      );

      expect(
        [
          await firstVersionOf(person, `${quoteKey}/1`),
          await firstVersionOf(person, `${orderKey}/1`),
        ].map((text) => text?.match(/(?:Quote|Order) \w+/u)?.[0] ?? null)
      ).toStrictEqual(["Quote after", "Order now"]);
    });

    it.each(["intact", "empty"])(
      "honours a forget core's database lost by the shared ledger's erasure of that very key, with their own store %s",
      async (store) => {
        const person = await signedInApi(idp, "user");
        const marker = markerOf();
        const { connectionId, mailbox } = await ownGmail(person);
        const read = async (minute: number) =>
          await capturedRead(
            person.userId,
            connectionId,
            mailbox,
            `quote-${marker}`,
            `Quote ${marker} ${minute}`,
            env,
            on(minute)
          );
        const kept = await read(0);
        const next = `${kept}/1`;
        await person.api.brainSources.forgetCapture(sourceOf(kept));
        const beforeChoice = await rowCopyOf(kept);
        await person.api.brainSources.allowCapture(sourceOf(kept));
        await read(1);
        await person.api.brainSources.forgetCapture(sourceOf(next));
        // Core's database restored to before the choice, and their own
        // store's storage lost, which then answers every key free until it
        // is written again.
        const restored = async () => {
          await restoredRowOf(kept, beforeChoice);
          if (store === "empty") {
            const own = () =>
              inJurisdiction(env, env.BRAIN_STORE).getByName(
                `person:${person.userId}`
              );
            await runInDurableObject(own(), async (_instance, state) => {
              await state.storage.deleteAll();
            });
            await runInDurableObject(own(), (_instance, state) => {
              state.abort("Its storage lost, for the test");
            }).catch(() => {});
          }
        };
        await restored();
        const repeated = await forget(person, sourceOf(next));
        await restored();
        const old = await allow(person, sourceOf(kept));
        const record = await recordOf(kept);
        await read(2);
        const served = await firstVersionOf(person, next);
        const chosen = await allow(person, sourceOf(next));
        await read(3);
        const fresh = await firstVersionOf(person, `${kept}/2`);

        expect({
          repeated,
          old,
          record,
          served,
          chosen,
          fresh: fresh?.includes(`Quote ${marker} 3`),
          choices: await choicesOf(connectionId),
        }).toStrictEqual({
          repeated: "ok",
          old: "brain.forget_missing",
          record: { generation: 1, forgotten: 1, erasing: 0, revision: 0 },
          served: null,
          chosen: "ok",
          fresh: true,
          choices: [1, 2],
        });
      }
    );
  }
);

/**
 * Core's env with `personId`'s own store failing each erasure of a key
 * that ends with `suffix`, as a store out of reach does, and erasing
 * every other.
 */
const ownEraseFailingOf = (personId: string, suffix: string): Env =>
  ownStoreWith(personId, "eraseSource", async (real, args) => {
    const [request] = args;
    if (
      typeof request === "object" &&
      request !== null &&
      String(Reflect.get(request, "source")).endsWith(suffix)
    ) {
      return await outOfReach();
    }
    return await real(...args);
  });

/** Whether version 1 of capture `key`, as `person` reads it, holds `text`. */
const firstHolds = async (
  person: Person,
  key: string,
  text: string
): Promise<boolean> => {
  const version = await firstVersionOf(person, key);
  return version?.includes(text) ?? false;
};

// Choices to keep an item again made at once, cut off, or crossed by later
// choices, from the ways they fail: a choice adopts a forget or a choice
// made while it waited and opens a generation past it, so what the person
// forgot last is kept again; one cut off after it retired a generation a
// restore lost the choice of answers when made again, its item still kept
// nowhere; one that lost its write answers on another's retirement still
// pending; a choice on one item, made again, costs a read of another the
// consent it saw.
describe(
  "choices to keep an item again, at once, cut off and crossed",
  setUpTime,
  () => {
    it.each(["opened", "forgotten"])(
      "never moves on from the generation another choice opened while it waited, %s since",
      async (since) => {
        const person = await signedInApi(idp, "user");
        const { connectionId, mailbox } = await ownGmail(person);
        const id = markerOf();
        const read = async (subject: string, minute: number) =>
          await capturedRead(
            person.userId,
            connectionId,
            mailbox,
            id,
            `${subject} ${id}`,
            env,
            on(minute)
          );
        const key = await read("First", 0);
        await person.api.brainSources.forgetCapture(sourceOf(key));
        // The first choice held as it asks whether a choice opened the next
        // generation, once it found that generation's key free.
        const reached = Promise.withResolvers<true>();
        const resumed = Promise.withResolvers<true>();
        const held = ownStoreWith(
          person.userId,
          "keyState",
          async (real, args) => {
            if (String(args[0]).endsWith("/1/chosen")) {
              reached.resolve(true);
              await resumed.promise;
            }
            return await real(...args);
          }
        );
        const first = outcome(allowCapture(held, person.userId, sourceOf(key)));
        try {
          await reached.promise;
          await person.api.brainSources.allowCapture(sourceOf(key));
          await read("Second", 1);
          if (since === "forgotten") {
            await person.api.brainSources.forgetCapture(sourceOf(`${key}/1`));
          }
        } finally {
          resumed.resolve(true);
        }
        const answered = await first;
        await read("Last", 2);

        expect({
          answered,
          record: await recordOf(key),
          second: await firstHolds(person, `${key}/1`, "Second"),
          third: await firstVersionOf(person, `${key}/2`),
          choices: await choicesOf(connectionId),
        }).toStrictEqual({
          answered: "ok",
          record: {
            generation: 1,
            forgotten: since === "forgotten" ? 1 : 0,
            erasing: 0,
            revision: 1,
          },
          second: since === "opened",
          third: null,
          choices: [1],
        });
      }
    );

    it.each([
      ["retiring the generation a lost choice opened", "/1", 1],
      ["recording its own choice", "/2/chosen", 0],
    ])(
      "finishes a choice cut off %s when it is made again by its own key, and never once a later generation is forgotten",
      async (_cut, failing, erasing) => {
        const person = await signedInApi(idp, "user");
        const { connectionId, mailbox } = await ownGmail(person);
        const id = markerOf();
        const read = async (subject: string, minute: number) =>
          await capturedRead(
            person.userId,
            connectionId,
            mailbox,
            id,
            `${subject} ${id}`,
            env,
            on(minute)
          );
        const key = await read("First", 0);
        await person.api.brainSources.forgetCapture(sourceOf(key));
        const beforeChoice = await rowCopyOf(key);
        await person.api.brainSources.allowCapture(sourceOf(key));
        // Core's database restored alone to before the choice, then the
        // choice made again, cut off.
        await restoredRowOf(key, beforeChoice);
        const cut = await outcome(
          allowCapture(
            ownEraseFailingOf(person.userId, failing),
            person.userId,
            sourceOf(key)
          )
        );
        const interrupted = await recordOf(key);
        await read("Meanwhile", 1);
        const retried = await allow(person, sourceOf(key));
        await read("After", 2);
        const record = await recordOf(key);
        const kept = await firstVersionOf(person, `${key}/2`);
        // Forgotten again, then the same choice arriving late.
        await person.api.brainSources.forgetCapture(sourceOf(`${key}/2`));
        const late = await allow(person, sourceOf(key));
        await read("Late", 3);

        expect({
          cut: cut === "ok",
          interrupted,
          meanwhile: [
            await firstVersionOf(person, `${key}/1`),
            kept?.includes("Meanwhile") ?? false,
          ],
          retried,
          record,
          kept: kept?.includes("After") ?? false,
          late,
          lateRecord: await recordOf(key),
          lateKept: await firstVersionOf(person, `${key}/3`),
          choices: await choicesOf(connectionId),
        }).toStrictEqual({
          cut: false,
          interrupted: { generation: 1, forgotten: 1, erasing, revision: 0 },
          meanwhile: [null, false],
          retried: "ok",
          record: { generation: 2, forgotten: 0, erasing: 0, revision: 1 },
          kept: true,
          late: "ok",
          lateRecord: { generation: 2, forgotten: 1, erasing: 0, revision: 1 },
          lateKept: null,
          choices: [1, 2],
        });
      }
    );

    it("goes on from a retirement by the same choice beside it once its own write was lost, and answers only once a generation is open", async () => {
      const person = await signedInApi(idp, "user");
      const { connectionId, mailbox } = await ownGmail(person);
      const id = markerOf();
      const read = async (subject: string, minute: number) =>
        await capturedRead(
          person.userId,
          connectionId,
          mailbox,
          id,
          `${subject} ${id}`,
          env,
          on(minute)
        );
      const key = await read("First", 0);
      await person.api.brainSources.forgetCapture(sourceOf(key));
      // The first choice held once it recorded itself in their own store,
      // before core's database.
      const reached = Promise.withResolvers<true>();
      const resumed = Promise.withResolvers<true>();
      const held = ownStoreWith(
        person.userId,
        "eraseSource",
        async (real, args) => {
          const answered = await real(...args);
          const [request] = args;
          if (
            typeof request === "object" &&
            request !== null &&
            String(Reflect.get(request, "source")).endsWith("/1/chosen")
          ) {
            reached.resolve(true);
            await resumed.promise;
          }
          return answered;
        }
      );
      const first = outcome(allowCapture(held, person.userId, sourceOf(key)));
      let second: string;
      try {
        await reached.promise;
        // The same choice made again beside it takes that record for a lost
        // one, retires its generation, and is cut off recording its own.
        second = await outcome(
          allowCapture(
            ownEraseFailingOf(person.userId, "/2/chosen"),
            person.userId,
            sourceOf(key)
          )
        );
      } finally {
        resumed.resolve(true);
      }
      const answered = await first;
      await read("After", 1);

      expect({
        second: second === "ok",
        answered,
        record: await recordOf(key),
        kept: await firstHolds(person, `${key}/2`, "After"),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        second: false,
        answered: "ok",
        record: { generation: 2, forgotten: 0, erasing: 0, revision: 1 },
        kept: true,
        choices: [2],
      });
    });

    it("answers a choice whose row the same choice beside it moved on, opening the next generation, once the Brain said its own choice's key is free, recording nothing again", async () => {
      const person = await signedInApi(idp, "user");
      const { connectionId, mailbox } = await ownGmail(person);
      const id = markerOf();
      const read = async (subject: string, minute: number) =>
        await capturedRead(
          person.userId,
          connectionId,
          mailbox,
          id,
          `${subject} ${id}`,
          env,
          on(minute)
        );
      const key = await read("First", 0);
      await person.api.brainSources.forgetCapture(sourceOf(key));
      // The first choice held once the shared ledger answered that its own
      // choice's key is free, before it reads core's row again.
      const reached = Promise.withResolvers<true>();
      const resumed = Promise.withResolvers<true>();
      const held = storeWith("brain", "erasureStatus", async (real, args) => {
        const answered = await real(...args);
        if (JSON.stringify(args).includes("/1/chosen")) {
          reached.resolve(true);
          await resumed.promise;
        }
        return answered;
      });
      const first = outcome(allowCapture(held, person.userId, sourceOf(key)));
      let second = "";
      try {
        await reached.promise;
        second = await allow(person, sourceOf(key));
      } finally {
        resumed.resolve(true);
      }
      const answered = await first;
      await read("After", 1);
      const copy = await rowCopyOf(key);

      expect({
        second,
        answered,
        record: await recordOf(key),
        consents: copy.consents.length,
        kept: await firstHolds(person, `${key}/1`, "After"),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        second: "ok",
        answered: "ok",
        record: { generation: 1, forgotten: 0, erasing: 0, revision: 1 },
        consents: 1,
        kept: true,
        choices: [1],
      });
    });

    it.each(["once", "again"])(
      "keeps a read sent after its own item's choice when another item's choice it saw is forgotten and made %s since",
      async (made) => {
        const person = await signedInApi(idp, "user");
        const { connectionId, mailbox } = await ownGmail(person);
        const [quote, order] = [markerOf(), markerOf()];
        const read = async (id: string, minute: number) =>
          await capturedRead(
            person.userId,
            connectionId,
            mailbox,
            id,
            `First ${id} ${minute}`,
            env,
            on(minute)
          );
        const [quoteKey, orderKey] = [
          await read(quote, 0),
          await read(order, 0),
        ];
        for (const key of [quoteKey, orderKey]) {
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await person.api.brainSources.forgetCapture(sourceOf(key));
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await person.api.brainSources.allowCapture(sourceOf(key));
        }
        // The quote's call sent now, seeing the order's choice.
        const seen = await consentOf(env, connectionId);
        await read(order, 1);
        await person.api.brainSources.forgetCapture(sourceOf(`${orderKey}/1`));
        if (made === "again") {
          await person.api.brainSources.allowCapture(sourceOf(`${orderKey}/1`));
        }
        await captureRead(
          env,
          scopeOf(person.userId),
          connectionId,
          "gmail.users.messages.get",
          { userId: mailbox, id: quote },
          {
            result: {
              output: gmailRead(quote, `Independent ${quote}`),
              provenance: [quote],
              keep: true,
            },
            seen,
            readAt: on(2),
          }
        );

        expect({
          seen: seen.revision,
          kept: await firstHolds(person, `${quoteKey}/1`, "Independent"),
          choices: await choicesOf(connectionId),
        }).toStrictEqual({
          seen: 2,
          kept: true,
          choices: made === "again" ? [1, 1, 2] : [1, 1],
        });
      }
    );

    it.each(["connected", "disconnected"])(
      "records a choice in the Brain only while its person may still act, %s as it asks whether a choice opened the next generation",
      async (since) => {
        const person = await signedInApi(idp, "user");
        const { connectionId, mailbox } = await ownGmail(person);
        const key = await capturedRead(
          person.userId,
          connectionId,
          mailbox,
          markerOf(),
          "First"
        );
        await person.api.brainSources.forgetCapture(sourceOf(key));
        let asked = false;
        const disconnecting = ownStoreWith(
          person.userId,
          "keyState",
          async (real, args) => {
            const state = await real(...args);
            if (!asked && String(args[0]).endsWith("/1/chosen")) {
              asked = true;
              if (since === "disconnected") {
                await person.api.connections.disconnect(connectionId);
              }
            }
            return state;
          }
        );
        const answered = await outcome(
          allowCapture(disconnecting, person.userId, sourceOf(key))
        );

        expect({
          asked,
          answered,
          ledger: await sharedKeyState(`${key}/1/chosen`),
          choices: await choicesOf(connectionId),
        }).toStrictEqual({
          asked: true,
          answered: since === "connected" ? "ok" : "brain.forget_missing",
          ledger: since === "connected" ? "erased" : "free",
          choices: since === "connected" ? [1] : [],
        });
      }
    );

    it.each([
      ["forgotten", "", "brain.forget_missing"],
      ["retired", "", "ok"],
      ["retired", "/2", "failed"],
    ])(
      "after core's database is restored alone again, goes on past a generation a choice %s retired and never past one forgotten, also cut off at %j and made again",
      async (then, failing, firstAnswer) => {
        const person = await signedInApi(idp, "user");
        const { connectionId, mailbox } = await ownGmail(person);
        const id = markerOf();
        const read = async (minute: number) =>
          await capturedRead(
            person.userId,
            connectionId,
            mailbox,
            id,
            `Read ${id} ${minute}`,
            env,
            on(minute)
          );
        const key = await read(0);
        await person.api.brainSources.forgetCapture(sourceOf(key));
        const beforeChoice = await rowCopyOf(key);
        await person.api.brainSources.allowCapture(sourceOf(key));
        await read(1);
        if (then === "forgotten") {
          await person.api.brainSources.forgetCapture(sourceOf(`${key}/1`));
        } else {
          // The choice lost, and made again: the generation it opened
          // retired, and the next one opened.
          await restoredRowOf(key, beforeChoice);
          await person.api.brainSources.allowCapture(sourceOf(key));
        }
        await restoredRowOf(key, beforeChoice);
        const first = await outcome(
          allowCapture(
            failing === "" ? env : ownEraseFailingOf(person.userId, failing),
            person.userId,
            sourceOf(key)
          )
        );
        const retried = await allow(person, sourceOf(key));
        await read(2);
        const kept = await firstHolds(person, `${key}/3`, `Read ${id} 2`);

        expect({
          first: ["ok", "brain.forget_missing"].includes(first)
            ? first
            : "failed",
          retried,
          record: await recordOf(key),
          kept,
          choices: await choicesOf(connectionId),
        }).toStrictEqual(
          then === "forgotten"
            ? {
                first: firstAnswer,
                retried: "ok",
                record: {
                  generation: 1,
                  forgotten: 1,
                  erasing: 0,
                  revision: 0,
                },
                kept: false,
                choices: [1],
              }
            : {
                first: firstAnswer,
                retried: "ok",
                record: {
                  generation: 3,
                  forgotten: 0,
                  erasing: 0,
                  revision: 1,
                },
                kept: true,
                choices: [1, 2, 3],
              }
        );
      }
    );
  }
);

/**
 * Core's env with its database holding the first batch sent through it
 * until `release`, and `reached` once it waits: a write from a row read
 * before something beside it moved that row.
 */
const firstBatchHeld = () => {
  const reached = Promise.withResolvers<true>();
  const released = Promise.withResolvers<true>();
  let held = false;
  const database = new Proxy(env.DB, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      if (property !== "batch") {
        return (...args: unknown[]): unknown =>
          Reflect.apply(value, target, args);
      }
      return async (...args: unknown[]): Promise<unknown> => {
        if (!held) {
          held = true;
          reached.resolve(true);
          await released.promise;
        }
        const answered: unknown = await Reflect.apply(value, target, args);
        return answered;
      };
    },
  });
  return {
    env: { ...env, DB: database },
    reached: reached.promise,
    release: () => {
      released.resolve(true);
    },
  };
};

/**
 * Core's env with `personId`'s own store holding its first erasure of a
 * key that ends with `suffix` (of any key, for "") until `release`, and
 * `reached` once it waits: a choice held as it erases what it retired, or
 * as it records its own choice.
 */
const ownEraseHeldAt = (personId: string, suffix: string) => {
  const reached = Promise.withResolvers<true>();
  const released = Promise.withResolvers<true>();
  let held = false;
  return {
    env: ownStoreWith(personId, "eraseSource", async (real, args) => {
      const [request] = args;
      const source =
        typeof request === "object" && request !== null
          ? String(Reflect.get(request, "source"))
          : "";
      if (!held && source.endsWith(suffix)) {
        held = true;
        reached.resolve(true);
        await released.promise;
      }
      return await real(...args);
    }),
    reached: reached.promise,
    release: () => {
      released.resolve(true);
    },
  };
};

/** Which of `reads` version 1 of capture `key` holds, as `person` reads it. */
const firstOf = async (
  person: Person,
  key: string,
  reads: readonly string[]
): Promise<string | null> => {
  const version = await firstVersionOf(person, key);
  return reads.find((text) => version?.includes(text) === true) ?? null;
};

/**
 * A person's own mailbox and one item in it, read, forgotten and chosen
 * again, read under that choice when `heldUnderChoice`, then core's
 * database restored alone to before the choice: the generation it opened,
 * and what was kept under it, are core's no longer.
 */
const itemOf = async (heldUnderChoice = true) => {
  const person = await signedInApi(idp, "user");
  const { connectionId, mailbox } = await ownGmail(person);
  const id = markerOf();
  const text = (minute: number) => `Read ${id} ${minute}`;
  const read = async (minute: number) =>
    await capturedRead(
      person.userId,
      connectionId,
      mailbox,
      id,
      text(minute),
      env,
      on(minute)
    );
  const key = await read(0);
  await person.api.brainSources.forgetCapture(sourceOf(key));
  const beforeChoice = await rowCopyOf(key);
  await person.api.brainSources.allowCapture(sourceOf(key));
  if (heldUnderChoice) {
    await read(1);
  }
  await restoredRowOf(key, beforeChoice);
  return { person, connectionId, key, read, text, beforeChoice };
};

/** What decides a clock's order in core's row `row` of an item. */
const owedOf = (row: Record<string, unknown> | null) => ({
  retiredFrom: row?.retired_from,
  erasing: row?.erasing,
  triedAt: row?.tried_at,
});

/** The keys of the forgets audited about `connectionId`, in order. */
const forgetsOf = async (connectionId: string): Promise<unknown[]> => {
  const events = await eventsOf("brain.capture.forgotten", connectionId);
  return events.map(({ detail }) => detail.source);
};

/**
 * `itemOf`, then the choice made again, held in their own store as it
 * erases a key that ends with `suffix` (`ownEraseHeldAt`), and the copy it
 * retired forgotten meanwhile when `forgetting`: core's row as the choice
 * held it, and how the choice and the forget ended.
 */
const choiceHeldAt = async (suffix: string, forgetting: boolean) => {
  const item = await itemOf();
  const { person, key } = item;
  const choosing = ownEraseHeldAt(person.userId, suffix);
  const choice = outcome(
    allowCapture(choosing.env, person.userId, sourceOf(key))
  );
  let forgotten = "left";
  let held: Awaited<ReturnType<typeof rowCopyOf>> | null = null;
  try {
    await choosing.reached;
    held = await rowCopyOf(key);
    if (forgetting) {
      forgotten = await forget(person, sourceOf(`${key}/1`));
    }
  } finally {
    choosing.release();
  }
  const answered = await choice;
  return {
    ...item,
    held,
    heldAt: {
      generation: held?.row?.generation,
      erasing: held?.row?.erasing,
      retiredFrom: held?.row?.retired_from,
    },
    answered,
    forgotten,
  };
};

// A person's forget of a copy a choice retired (a generation a choice
// core's database lost opened, retired by that choice made again), or of
// one a choice just opened, from the ways it fails: the choice pending on
// the retirement goes on past it and keeps the item again, as the forget
// is made, once core's database is restored alone again, or when the
// choice is made again from the key they forgot first; a copy only the
// Brain records retired is taken for one they forgot, which then wedges
// the choice made again from the key they did forget; a retired copy
// they never forgot authorizes going on with an earlier choice, also one
// made from that copy before the person forgot it, which then adopts their
// later forget as its consent; a choice can't be taken back until
// something is read under it; the forget is answered but never audited,
// or audited twice, or answered after a disconnect though it never was.
describe("forgetting a copy a choice retired or opened", setUpTime, () => {
  it.each([
    ["as it erases the copy it retired", ""],
    ["as it records its own choice after", "/2/chosen"],
  ])(
    "goes on with the choice that retired a copy, held %s, when no one forgets the copy",
    async (_at, suffix) => {
      const { person, connectionId, key, read, text, heldAt, answered } =
        await choiceHeldAt(suffix, false);
      await read(2);

      expect({
        heldAt,
        answered,
        record: await recordOf(key),
        kept: await firstOf(person, `${key}/2`, [text(2)]),
        forgets: await forgetsOf(connectionId),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        heldAt: {
          generation: 1,
          erasing: suffix === "" ? 1 : 0,
          retiredFrom: 0,
        },
        answered: "ok",
        record: { generation: 2, forgotten: 0, erasing: 0, revision: 1 },
        kept: text(2),
        forgets: [sourceOf(key).id],
        choices: [1, 2],
      });
    }
  );

  it.each([
    ["as it erases the copy it retired", ""],
    ["as it records its own choice after", "/2/chosen"],
  ])(
    "ends the choice that retired a copy, held %s, when the person forgets the copy, for good and across a restore, audited once",
    async (_at, suffix) => {
      const {
        person,
        connectionId,
        key,
        read,
        text,
        held,
        heldAt,
        answered,
        forgotten,
      } = await choiceHeldAt(suffix, true);
      const retried = await forget(person, sourceOf(`${key}/1`));
      // Core's database restored alone to the row as the choice held it,
      // then the choice made again from the key they forgot first.
      await restoredRowOf(key, held);
      const stale = await allow(person, sourceOf(key));
      await read(2);
      const afterStale = {
        record: await recordOf(key),
        kept: [
          await firstVersionOf(person, `${key}/2`),
          await firstVersionOf(person, `${key}/3`),
        ],
      };
      // Their own choice from the copy they forgot last: past the choice
      // key the held choice wrote, where it was held at its own.
      const opensAt = suffix === "" ? 2 : 3;
      const chosen = await allow(person, sourceOf(`${key}/1`));
      await read(3);

      expect({
        heldAt,
        forgotten,
        answered,
        retried,
        stale,
        afterStale,
        chosen,
        record: await recordOf(key),
        kept: await firstOf(person, `${key}/${opensAt}`, [text(2), text(3)]),
        forgets: await forgetsOf(connectionId),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        heldAt: {
          generation: 1,
          erasing: suffix === "" ? 1 : 0,
          retiredFrom: 0,
        },
        forgotten: "ok",
        answered: "brain.forget_missing",
        retried: "ok",
        stale: "ok",
        afterStale: {
          record: { generation: 1, forgotten: 1, erasing: 0, revision: 0 },
          kept: [null, null],
        },
        chosen: "ok",
        record: { generation: opensAt, forgotten: 0, erasing: 0, revision: 1 },
        kept: text(3),
        forgets: [sourceOf(key).id, `${sourceOf(key).id}/1`],
        choices: [1, opensAt],
      });
    }
  );

  it.each([
    ["retiring the copy", "/1", 1],
    ["recording its own choice after", "/2/chosen", 0],
  ])(
    "ends a choice cut off %s once the person forgets the copy it retired, also made again from the key they forgot first",
    async (_cut, failing, erasing) => {
      const { person, connectionId, key, read } = await itemOf();
      const cut = await outcome(
        allowCapture(
          ownEraseFailingOf(person.userId, failing),
          person.userId,
          sourceOf(key)
        )
      );
      const interrupted = await recordOf(key);
      const forgotten = await forget(person, sourceOf(`${key}/1`));
      const stale = await allow(person, sourceOf(key));
      await read(2);

      expect({
        cut: cut === "ok",
        interrupted,
        forgotten,
        stale,
        record: await recordOf(key),
        kept: await firstVersionOf(person, `${key}/2`),
        forgets: await forgetsOf(connectionId),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        cut: false,
        interrupted: { generation: 1, forgotten: 1, erasing, revision: 0 },
        forgotten: "ok",
        stale: "ok",
        record: { generation: 1, forgotten: 1, erasing: 0, revision: 0 },
        kept: null,
        forgets: [sourceOf(key).id, `${sourceOf(key).id}/1`],
        choices: [1],
      });
    }
  );

  it("ends the choice when the forget's record loses to that choice's retirement of the same copy beside it", async () => {
    const { person, connectionId, key, read } = await itemOf();
    // The forget read core's row before the choice retired the copy, and
    // writes its record after.
    const forgetting = firstBatchHeld();
    const forgotten = outcome(
      forgetCapture(forgetting.env, person.userId, sourceOf(`${key}/1`))
    );
    const retiring = ownEraseHeldAt(person.userId, "");
    let choice: Promise<string> | undefined;
    let answeredForget = "";
    try {
      await forgetting.reached;
      choice = outcome(
        allowCapture(retiring.env, person.userId, sourceOf(key))
      );
      await retiring.reached;
      forgetting.release();
      answeredForget = await forgotten;
    } finally {
      forgetting.release();
      retiring.release();
    }
    const answered = await choice;
    await read(2);

    expect({
      forgotten: answeredForget,
      answered,
      record: await recordOf(key),
      kept: await firstVersionOf(person, `${key}/2`),
      forgets: await forgetsOf(connectionId),
      choices: await choicesOf(connectionId),
    }).toStrictEqual({
      forgotten: "ok",
      answered: "brain.forget_missing",
      record: { generation: 1, forgotten: 1, erasing: 0, revision: 0 },
      kept: null,
      forgets: [sourceOf(key).id, `${sourceOf(key).id}/1`],
      choices: [1],
    });
  });

  it.each([
    ["chosen again", "before the choice", "left", "ok", false],
    ["chosen again", "its retirement", "left", "ok", false],
    [
      "chosen again",
      "before the choice",
      "forgotten",
      "brain.forget_missing",
      true,
    ],
    ["chosen again", "its retirement", "forgotten", "ok", true],
    ["forgotten", "before the choice", "forgotten", "ok", true],
    ["forgotten", "its retirement", "forgotten", "ok", true],
    ["forgotten", "before the choice", "left", "brain.forget_missing", false],
    ["forgotten", "its retirement", "left", "ok", true],
  ] as const)(
    "%s from a copy a choice retired, once core's database is restored alone to %s and the person %s it, opens nothing past their forget, audits it once, and takes a choice from that copy only once they forgot it",
    async (act, restoredTo, then, firstAnswer, theirs) => {
      const { person, connectionId, key, read, text, beforeChoice } =
        await itemOf();
      // The choice made again, cut off once it retired the generation the
      // lost one opened.
      const cut = await outcome(
        allowCapture(
          ownEraseFailingOf(person.userId, "/2/chosen"),
          person.userId,
          sourceOf(key)
        )
      );
      const retirement = await rowCopyOf(key);
      if (then === "forgotten") {
        await person.api.brainSources.forgetCapture(sourceOf(`${key}/1`));
      }
      await restoredRowOf(
        key,
        restoredTo === "its retirement" ? retirement : beforeChoice
      );
      const first =
        act === "chosen again"
          ? await allow(person, sourceOf(key))
          : await forget(person, sourceOf(`${key}/1`));
      const stale = await allow(person, sourceOf(key));
      await read(2);
      const chosen = await allow(person, sourceOf(`${key}/1`));
      await read(3);

      expect({
        cut: cut === "ok",
        first,
        stale,
        chosen,
        record: await recordOf(key),
        kept: await firstOf(person, `${key}/2`, [text(2), text(3)]),
        forgets: await forgetsOf(connectionId),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        cut: false,
        first: firstAnswer,
        stale: "ok",
        chosen: theirs ? "ok" : "brain.forget_missing",
        record: { generation: 2, forgotten: 0, erasing: 0, revision: 1 },
        kept: theirs ? text(3) : text(2),
        forgets: theirs
          ? [sourceOf(key).id, `${sourceOf(key).id}/1`]
          : [sourceOf(key).id],
        choices: [1, 2],
      });
    }
  );

  it.each(["forgotten", "chosen again"])(
    "refuses a copy a choice retired that nothing was kept under, once core's database lost the retirement, %s, and still goes on from the key they forgot",
    async (act) => {
      const { person, connectionId, key, read, text, beforeChoice } =
        await itemOf(false);
      // The choice made again retires the generation the lost one opened,
      // never held, and opens the next, which keeps a read; then core's
      // database restored alone to before the choice again.
      await person.api.brainSources.allowCapture(sourceOf(key));
      await read(1);
      await restoredRowOf(key, beforeChoice);
      const named =
        act === "forgotten"
          ? await forget(person, sourceOf(`${key}/1`))
          : await allow(person, sourceOf(`${key}/1`));
      const after = {
        record: await recordOf(key),
        held: await firstOf(person, `${key}/2`, [text(1)]),
      };
      const recovered = await allow(person, sourceOf(key));
      await read(2);

      expect({
        named,
        after,
        recovered,
        record: await recordOf(key),
        lost: await firstVersionOf(person, `${key}/2`),
        kept: await firstOf(person, `${key}/3`, [text(2)]),
        forgets: await forgetsOf(connectionId),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        named: "brain.forget_missing",
        after: {
          record: { generation: 0, forgotten: 1, erasing: 0, revision: 0 },
          held: text(1),
        },
        recovered: "ok",
        record: { generation: 3, forgotten: 0, erasing: 0, revision: 1 },
        lost: null,
        kept: text(2),
        forgets: [sourceOf(key).id],
        choices: [1, 2, 3],
      });
    }
  );

  it.each(["/1", "/2"])(
    "never goes on with a choice cut off after its retirements when it is made from a copy it retired, %s, only from the key they forgot",
    async (named) => {
      const { person, connectionId, key, read, text, beforeChoice } =
        await itemOf(false);
      await person.api.brainSources.allowCapture(sourceOf(key));
      await restoredRowOf(key, beforeChoice);
      // Made again, cut off once it retired both generations the lost
      // choices opened, nothing kept under either.
      const cut = await outcome(
        allowCapture(
          ownEraseFailingOf(person.userId, "/3/chosen"),
          person.userId,
          sourceOf(key)
        )
      );
      const pending = await recordOf(key);
      const answered = await allow(person, sourceOf(`${key}${named}`));
      await read(1);
      const after = {
        record: await recordOf(key),
        kept: await firstVersionOf(person, `${key}/3`),
      };
      const finished = await allow(person, sourceOf(key));
      await read(2);

      expect({
        cut: cut === "ok",
        pending,
        answered,
        after,
        finished,
        record: await recordOf(key),
        kept: await firstOf(person, `${key}/3`, [text(1), text(2)]),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        cut: false,
        pending: { generation: 2, forgotten: 1, erasing: 0, revision: 0 },
        answered: "brain.forget_missing",
        after: {
          record: { generation: 2, forgotten: 1, erasing: 0, revision: 0 },
          kept: null,
        },
        finished: "ok",
        record: { generation: 3, forgotten: 0, erasing: 0, revision: 1 },
        kept: text(2),
        choices: [1, 2, 3],
      });
    }
  );

  it("takes a choice back at once: forgets the generation it opened before anything is read under it, for good and across a restore, audited once, and refuses a generation no choice opened", async () => {
    const person = await signedInApi(idp, "user");
    const { connectionId, mailbox } = await ownGmail(person);
    const id = markerOf();
    const text = (minute: number) => `Read ${id} ${minute}`;
    const read = async (minute: number) =>
      await capturedRead(
        person.userId,
        connectionId,
        mailbox,
        id,
        text(minute),
        env,
        on(minute)
      );
    const key = await read(0);
    await person.api.brainSources.forgetCapture(sourceOf(key));
    const unopened = await forget(person, sourceOf(`${key}/1`));
    await person.api.brainSources.allowCapture(sourceOf(key));
    const opened = await rowCopyOf(key);
    const beyond = await forget(person, sourceOf(`${key}/2`));
    const forgotten = await forget(person, sourceOf(`${key}/1`));
    const retried = await forget(person, sourceOf(`${key}/1`));
    // Core's database restored alone to the choice: a read under it is
    // kept nowhere, and the forget made again is answered as the first.
    await restoredRowOf(key, opened);
    await read(1);
    const again = await forget(person, sourceOf(`${key}/1`));
    const after = {
      record: await recordOf(key),
      kept: await firstVersionOf(person, `${key}/1`),
    };
    const chosen = await allow(person, sourceOf(`${key}/1`));
    await read(2);

    expect({
      unopened,
      beyond,
      forgotten,
      retried,
      again,
      after,
      chosen,
      record: await recordOf(key),
      kept: await firstOf(person, `${key}/2`, [text(1), text(2)]),
      forgets: await forgetsOf(connectionId),
      choices: await choicesOf(connectionId),
    }).toStrictEqual({
      unopened: "brain.forget_missing",
      beyond: "brain.forget_missing",
      forgotten: "ok",
      retried: "ok",
      again: "ok",
      after: {
        record: { generation: 1, forgotten: 1, erasing: 0, revision: 1 },
        kept: null,
      },
      chosen: "ok",
      record: { generation: 2, forgotten: 0, erasing: 0, revision: 2 },
      kept: text(2),
      forgets: [sourceOf(key).id, `${sourceOf(key).id}/1`],
      choices: [1, 2],
    });
  });

  it.each([
    ["forgets it while connect says whose the connection is", "connect"],
    ["forgets it while the choice asks the Brain if they did", "brain"],
    ["forgot it before core's database lost the forget", "before"],
  ] as const)(
    "goes on with a choice made from a copy a choice retired only from a forget made before it: when the person %s",
    async (_when, at) => {
      const answer = at === "before" ? "ok" : "brain.forget_missing";
      const { person, connectionId, key, read, text } = await itemOf();
      const copy = sourceOf(`${key}/1`);
      // The choice made again, cut off once it retired the generation the
      // lost one opened: that copy's retirement is pending.
      const cut = await outcome(
        allowCapture(
          ownEraseFailingOf(person.userId, "/2/chosen"),
          person.userId,
          sourceOf(key)
        )
      );
      let answered = "";
      if (answer === "ok") {
        const retirement = await rowCopyOf(key);
        await forget(person, copy);
        await restoredRowOf(key, retirement);
        answered = await allow(person, copy);
      } else {
        // The choice from the retired copy, held as connect answers whose
        // the connection is, or as it asks the Brain whether its person
        // forgot that copy, while they do.
        const asked = Promise.withResolvers<true>();
        const resumed = Promise.withResolvers<true>();
        const hold = async () => {
          asked.resolve(true);
          await resumed.promise;
        };
        const asking: Env =
          at === "connect"
            ? {
                ...env,
                CONNECT: new Proxy(env.CONNECT, {
                  get: (target, property): unknown => {
                    const value: unknown = Reflect.get(target, property);
                    if (typeof value !== "function") {
                      return value;
                    }
                    return async (...args: unknown[]): Promise<unknown> => {
                      if (property === "connectionAccess") {
                        await hold();
                      }
                      const reply: unknown = await Reflect.apply(
                        value,
                        target,
                        args
                      );
                      return reply;
                    };
                  },
                }),
              }
            : ownStoreWith(person.userId, "keyState", async (real, args) => {
                if (String(args[0]).endsWith(`${key}/1/forgotten`)) {
                  await hold();
                }
                return await real(...args);
              });
        const choice = outcome(allowCapture(asking, person.userId, copy));
        try {
          await asked.promise;
          await forget(person, copy);
        } finally {
          resumed.resolve(true);
        }
        answered = await choice;
      }
      await read(2);
      const after = {
        record: await recordOf(key),
        kept: await firstOf(person, `${key}/2`, [text(2)]),
      };
      const again = await allow(person, copy);
      await read(3);

      expect({
        cut: cut === "ok",
        answered,
        after,
        again,
        record: await recordOf(key),
        kept: await firstOf(person, `${key}/2`, [text(2), text(3)]),
        forgets: await forgetsOf(connectionId),
        choices: await choicesOf(connectionId),
      }).toStrictEqual({
        cut: false,
        answered: answer,
        after:
          answer === "ok"
            ? {
                record: {
                  generation: 2,
                  forgotten: 0,
                  erasing: 0,
                  revision: 1,
                },
                kept: text(2),
              }
            : {
                record: {
                  generation: 1,
                  forgotten: 1,
                  erasing: 0,
                  revision: 0,
                },
                kept: null,
              },
        again: "ok",
        record: { generation: 2, forgotten: 0, erasing: 0, revision: 1 },
        kept: answer === "ok" ? text(2) : text(3),
        forgets: [sourceOf(key).id, `${sourceOf(key).id}/1`],
        choices: [1, 2],
      });
    }
  );

  it.each([
    ["left", "drained it"],
    ["forgotten", "drained it"],
    ["left", "was restored alone to before its drain"],
    ["forgotten", "was restored alone to before its drain"],
    ["left", "is not told of it yet"],
    ["forgotten", "is not told of it yet"],
  ] as const)(
    "after a disconnect, answers a forget of a copy a choice retired as before only once its person forgot it, writing nothing more: %s before, and core %s",
    async (before, after) => {
      const { person, connectionId, key } = await itemOf();
      const copy = sourceOf(`${key}/1`);
      const cut = await outcome(
        allowCapture(
          ownEraseFailingOf(person.userId, "/2/chosen"),
          person.userId,
          sourceOf(key)
        )
      );
      if (before === "forgotten") {
        await forget(person, copy);
      }
      const disconnecting = await rowCopyOf(key);
      if (after === "is not told of it yet") {
        // Stopped in connect alone, as a disconnect cut off before core
        // closed it: no record of it in core until its outbox drains.
        await env.CONNECT.disconnect({
          person: await personOf(env, await person.api.whoami()),
          connectionId,
        });
      } else {
        await person.api.connections.disconnect(connectionId);
        await erasedSoon(person.userId, [key, `${key}/1`]);
        await drainAuditOutboxes(env);
      }
      if (after === "was restored alone to before its drain") {
        // The row as it was, and no record of the disconnect.
        await restoredRowOf(key, disconnecting);
        await env.DB.prepare(
          "DELETE FROM brain_sync_disconnects WHERE connection_id = ?"
        )
          .bind(connectionId)
          .run();
      }
      const held = await rowCopyOf(key);
      const answered = [await forget(person, copy), await forget(person, copy)];
      const now = await rowCopyOf(key);
      // Connect's record of the disconnect drained, with any event written.
      await drainAuditOutboxes(env);

      expect({
        cut: cut === "ok",
        answered,
        row: now.row,
        retiredFrom: held.row?.retired_from,
        forgets: await forgetsOf(connectionId),
      }).toStrictEqual({
        cut: false,
        answered:
          before === "forgotten"
            ? ["ok", "ok"]
            : ["brain.forget_missing", "brain.forget_missing"],
        row: held.row,
        retiredFrom: before === "forgotten" ? null : 0,
        forgets:
          before === "forgotten"
            ? [sourceOf(key).id, `${sourceOf(key).id}/1`]
            : [sourceOf(key).id],
      });
    }
  );

  it("marks as tried only the erasure a run of the clock took up, when the person's forget of a copy a choice retired lands while that run waits on another, and finishes the forget in the next run", async () => {
    const { person, connectionId, key } = await itemOf();
    // The choice made again, cut off as it erases the copy it retired.
    const cut = await outcome(
      allowCapture(
        ownEraseFailingOf(person.userId, "/1"),
        person.userId,
        sourceOf(key)
      )
    );
    const { row: retirement } = await rowCopyOf(key);
    // Owed ahead of it, by its key, and held as the clock's run erases it.
    const ahead = `${connectionId}/${"0".repeat(64)}`;
    await env.DB.prepare(
      "INSERT INTO capture_generations (source_id, person_id, connection_id, generation, forgotten, erasing, revision) VALUES (?, ?, ?, 0, 1, 1, 0)"
    )
      .bind(ahead, person.userId, connectionId)
      .run();
    const clock = ownEraseHeldAt(person.userId, ahead);
    const run = completeOwedForgets(clock.env, on(10));
    let forgotten = "";
    let meanwhile: Record<string, unknown> | null = null;
    try {
      await clock.reached;
      // Their forget of the copy, recorded, then cut off before its record
      // in the Brain.
      forgotten = await outcome(
        forgetCapture(
          ownEraseFailingOf(person.userId, "/1/forgotten"),
          person.userId,
          sourceOf(`${key}/1`)
        )
      );
      ({ row: meanwhile } = await rowCopyOf(key));
    } finally {
      clock.release();
      await run;
    }
    const { row: afterRun } = await rowCopyOf(key);
    await completeOwedForgets(env, on(11));

    expect({
      cut: cut === "ok",
      retirement: owedOf(retirement),
      forgotten: forgotten === "ok",
      meanwhile: owedOf(meanwhile),
      afterRun: owedOf(afterRun),
      record: await recordOf(key),
      marker: await sharedKeyState(`${key}/1/forgotten`),
      forgets: await forgetsOf(connectionId),
    }).toStrictEqual({
      cut: false,
      retirement: { retiredFrom: 0, erasing: 1, triedAt: null },
      forgotten: false,
      meanwhile: { retiredFrom: null, erasing: 1, triedAt: null },
      afterRun: { retiredFrom: null, erasing: 1, triedAt: null },
      record: { generation: 1, forgotten: 1, erasing: 0, revision: 0 },
      marker: "erased",
      forgets: [sourceOf(key).id, `${sourceOf(key).id}/1`],
    });
  });

  it("refuses a forget of a copy a choice retired whose record lands only once that choice went on past it", async () => {
    const { person, connectionId, key, read, text } = await itemOf();
    const cut = await outcome(
      allowCapture(
        ownEraseFailingOf(person.userId, "/2/chosen"),
        person.userId,
        sourceOf(key)
      )
    );
    // The forget read core's row with the copy's retirement pending, and
    // writes its record only once the choice made again opened the next.
    const forgetting = firstBatchHeld();
    const forgotten = outcome(
      forgetCapture(forgetting.env, person.userId, sourceOf(`${key}/1`))
    );
    let finished = "";
    try {
      await forgetting.reached;
      finished = await allow(person, sourceOf(key));
    } finally {
      forgetting.release();
    }
    const answered = await forgotten;
    await read(2);

    expect({
      cut: cut === "ok",
      finished,
      answered,
      record: await recordOf(key),
      kept: await firstOf(person, `${key}/2`, [text(2)]),
      forgets: await forgetsOf(connectionId),
      choices: await choicesOf(connectionId),
    }).toStrictEqual({
      cut: false,
      finished: "ok",
      answered: "brain.forget_missing",
      record: { generation: 2, forgotten: 0, erasing: 0, revision: 1 },
      kept: text(2),
      forgets: [sourceOf(key).id],
      choices: [1, 2],
    });
  });

  it("refuses to forget or choose from a copy a choice only retired, pending or let go past, and answers a copy its person forgot as a repeat, writing nothing", async () => {
    const { person, connectionId, key, beforeChoice } = await itemOf(false);
    await person.api.brainSources.allowCapture(sourceOf(key));
    await restoredRowOf(key, beforeChoice);
    // Made again, cut off once it retired both generations the lost
    // choices opened.
    const cut = await outcome(
      allowCapture(
        ownEraseFailingOf(person.userId, "/3/chosen"),
        person.userId,
        sourceOf(key)
      )
    );
    const both = async (suffix: string) => {
      const copy = sourceOf(`${key}${suffix}`);
      return [await forget(person, copy), await allow(person, copy)];
    };
    const pending = await both("/1");
    const finished = await allow(person, sourceOf(key));
    const passed = [...(await both("/1")), ...(await both("/2"))];
    const forgotten = await forget(person, sourceOf(`${key}/3`));
    const chosen = await allow(person, sourceOf(`${key}/3`));
    const before = await rowCopyOf(key);
    const repeats = [...(await both("")), ...(await both("/3"))];
    const after = await rowCopyOf(key);

    expect({
      cut: cut === "ok",
      pending,
      finished,
      passed,
      forgotten,
      chosen,
      repeats,
      row: after.row,
      record: await recordOf(key),
      forgets: await forgetsOf(connectionId),
      choices: await choicesOf(connectionId),
    }).toStrictEqual({
      cut: false,
      pending: ["brain.forget_missing", "brain.forget_missing"],
      finished: "ok",
      passed: Array.from({ length: 4 }, () => "brain.forget_missing"),
      forgotten: "ok",
      chosen: "ok",
      repeats: ["ok", "ok", "ok", "ok"],
      row: before.row,
      record: { generation: 4, forgotten: 0, erasing: 0, revision: 2 },
      forgets: [sourceOf(key).id, `${sourceOf(key).id}/3`],
      choices: [1, 2, 3, 4],
    });
  });
});
