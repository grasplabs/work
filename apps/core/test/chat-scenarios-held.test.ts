import type { ChatHeldStep } from "@grasp-os/shared/chat-held";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { codeStep, model, pausedReply, says } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { heldStepOf } from "./chat-follow.ts";
import {
  answered,
  ask,
  connectionOf,
  heldMail,
  member,
  openTab,
  restartChat,
  sendMailCode,
  sentText,
  settled,
  startChat,
  wakeChat,
  writing,
} from "./chat-scenarios.ts";
import type { Chats, Person, Tab } from "./chat-scenarios.ts";
import {
  askedAnd,
  consentCode,
  stephenGoogleUrl,
} from "./connect-providers.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { suiteToolsChosen } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import { fakeProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { acmeTenant, signInConfig } from "./sign-in-config.ts";
import { routed, signedInApi } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// A call the chat's agent makes that needs its person's yes, end to end:
// the model's code sends a mail through a shared connection, connect holds
// the send, the page shows the step waiting with the held call's real
// values, and the person decides on it there. What it shows, what the mail
// server did and what the model is told afterwards are all read from the
// outside. A chat holds every side effect of a connection for its person,
// so a code step's side effect is always one approved first. The ways it
// can fail: a restart loses the wait or sends twice, also while the
// outside system is sending;
// the model is told something other than what happened; a stop leaves the
// call held, or sends it.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };

/**
 * How each call of the step the page shows stands, as connect's record
 * says: a decided one shows until the person's next question. None for
 * no step.
 */
const statesOf = (step: ChatHeldStep | null) =>
  step?.calls.map(({ state }) => state) ?? null;

/** What the page shows waiting in the chat, once a step waits on one call. */
const waitingCall = async (
  chats: Chats,
  chatId: string
): Promise<ChatHeldStep> =>
  await vi.waitFor(
    async () => {
      const step = await heldStepOf(chats, chatId);
      expect(step?.calls).toHaveLength(1);
      return step ?? { step: "", calls: [] };
    },
    { timeout: 20_000, interval: 20 }
  );

/**
 * A held send set up and asked for, waiting on its person's decision; the
 * model's replies after the step are `last`, then those `later` makes with
 * the send's binding.
 */
const sendHeld = async (
  person: Person,
  {
    plan = [],
    last = says("Done."),
    later = () => [],
  }: {
    plan?: MailAnswer[];
    last?: ProviderReply;
    later?: (binding: string) => ProviderReply[];
  } = {}
) => {
  // The chat's agent is every test's: a binding name of this test's own.
  const binding = `MAIL_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
  const mail = await heldMail(idp, binding, plan);
  const provider = await fakeProvider(
    codeStep(sendMailCode(binding)),
    last,
    ...later(binding)
  );
  const chatId = await startChat(person.api.chats, "Send Ben the invoice.");
  const tab = await openTab(person.api.chats, chatId);
  const step = await waitingCall(person.api.chats, chatId);
  // The card shows the call as connect holds it: what it sends, hashed.
  const [call] = await inboxHeld(person);
  const approve = {
    id: call?.id ?? "",
    decision: "approve" as const,
    inputHash: call?.inputHash ?? "",
  };
  return { mail, provider, chatId, tab, step, approve };
};

/** What the page's last message says, once its turn ended. */
const lastSaid = async (tab: Tab) => {
  await settled(tab);
  return tab.shown().at(-1);
};

/** The model refuses the request: the turn ends failed, cut off. */
const refused = { status: 400, errorType: "invalid_request_error" } as const;

/**
 * Has `person` continue chat `chatId` once `tab` offers it, and answers
 * what the page shows once the continued turn answered `text`.
 */
const continued = async (
  person: Person,
  chatId: string,
  tab: Tab,
  text: string
) => {
  await vi.waitFor(
    () => {
      expect(tab.state().running).toBeFalsy();
      expect(tab.cutOff()).toBeTruthy();
    },
    { timeout: 20_000, interval: 20 }
  );
  await person.api.chats.continueTurn(chatId, { model });
  await vi.waitFor(
    () => {
      expect(tab.shown().at(-1)?.text).toBe(text);
      expect(tab.state().running).toBeFalsy();
    },
    { timeout: 20_000, interval: 20 }
  );
  return tab.shown();
};

describe("a call held for its person", slow, () => {
  it("waits through a restart of its chat's object, is sent once approved, and the model reads what really happened", async () => {
    const ann = await member(idp);
    const done = pausedReply(says("Done."), 2);
    const { mail, provider, chatId, tab, step, approve } = await sendHeld(ann, {
      last: done.reply,
    });
    const inbox = await inboxHeld(ann);
    const waiting = {
      running: tab.state().running,
      inbox: inbox.map(({ id, action }) => ({ id, action })),
      sent: await mail.did(),
    };

    // It holds nothing open while it waits on its person: no alarm wakes
    // it, the decision does.
    await restartChat(ann, chatId);
    // The page reads it again, on a connection of its own, as after a reload.
    const { chats } = await connectionOf(ann);
    const again = await waitingCall(chats, chatId);
    const asked = provider.requests.length;
    await chats.decide(chatId, [approve]);
    // Its alarm fires as the turn goes on, the answer being written: the
    // send is never made twice.
    await writing(tab, "Do");
    await wakeChat(ann, chatId);
    done.release();

    expect({
      waiting,
      sameCall: again.calls.map(({ id }) => id),
      said: await lastSaid(tab),
      sent: await mail.did(),
      toldBefore: sentText(provider.requests.slice(0, asked)).includes(
        "message-1"
      ),
      told: sentText(provider.requests.slice(asked)).includes("message-1"),
      inbox: await inboxHeld(ann),
      waitingNow: statesOf(await heldStepOf(chats, chatId)),
    }).toStrictEqual({
      waiting: {
        // Its turn ended with the change waiting: nothing runs meanwhile.
        running: false,
        inbox: step.calls.map(({ id }) => ({ id, action: "mail.send" })),
        sent: { calls: 0, sent: [] },
      },
      sameCall: [approve.id],
      said: { role: "assistant", text: "Done.", end: "done" },
      sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "Invoice" }] },
      toldBefore: false,
      told: true,
      inbox: [],
      waitingNow: ["done"],
    });
  });

  it("is sent once though its chat's object restarts while the mail server has the approved send", async () => {
    const ann = await member(idp);
    const { mail, chatId, tab, approve } = await sendHeld(ann, {
      plan: ["slow"],
    });
    // Answered once connect sent it, as the Inbox's press is.
    const deciding = ann.api.chats.decide(chatId, [approve]);
    await vi.waitFor(
      async () => {
        await expect(mail.holding()).resolves.toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );

    await restartChat(ann, chatId);
    await mail.release();
    // Connect tells the chat once it sent it, whatever the chat did since.
    const { decided } = await deciding;

    // Read once the resumed turn ended: a send made twice in the recovery
    // would be in by then.
    const said = await lastSaid(tab);
    const { calls } = await mail.did();
    expect({
      decided: decided.map(({ outcome }) => outcome),
      said,
      // The server got the send once, never again, however it ended.
      calls,
      inbox: await inboxHeld(ann),
      waiting: statesOf(await heldStepOf(ann.api.chats, chatId)),
    }).toStrictEqual({
      decided: ["decided"],
      said: { role: "assistant", text: "Done.", end: "done" },
      calls: 1,
      inbox: [],
      waiting: ["done"],
    });
  });

  it("is never sent once declined, and the model is told its person declined it", async () => {
    const ann = await member(idp);
    const { mail, provider, chatId, tab, step } = await sendHeld(ann);
    const asked = provider.requests.length;

    await ann.api.chats.decide(
      chatId,
      step.calls.map(({ id }) => ({ id, decision: "decline" as const }))
    );

    expect({
      said: await lastSaid(tab),
      sent: await mail.did(),
      told: sentText(provider.requests.slice(asked)).includes(
        "the person declined it"
      ),
      inbox: await inboxHeld(ann),
    }).toStrictEqual({
      said: { role: "assistant", text: "Done.", end: "done" },
      sent: { calls: 0, sent: [] },
      told: true,
      inbox: [],
    });
  });

  it("is never sent once its person stops the turn that waits on it, nothing waits after, and the next question alone reaches the model", async () => {
    const ann = await member(idp);
    const { mail, provider, chatId, tab } = await sendHeld(ann);
    const asked = provider.requests.length;

    await ann.api.chats.cancel(chatId);
    await vi.waitFor(
      () => {
        expect(tab.state().running).toBeFalsy();
      },
      { timeout: 20_000, interval: 20 }
    );
    const after = {
      sent: await mail.did(),
      inbox: await inboxHeld(ann),
      waiting: statesOf(await heldStepOf(ann.api.chats, chatId)),
    };
    // The model's one reply left is for the next question.
    await ask(ann.api.chats, chatId, "Anything new?");
    await answered(tab, "Anything new?");
    const added = provider.requests.slice(asked);

    expect({
      after,
      said: tab.shown().at(-1),
      added: added.length,
      carries: sentText(added).includes("Anything new?"),
    }).toStrictEqual({
      after: {
        sent: { calls: 0, sent: [] },
        inbox: [],
        // Shown as declined until the next question.
        waiting: ["declined"],
      },
      said: { role: "assistant", text: "Done.", end: "done" },
      added: 1,
      carries: true,
    });
  });

  it("is never carried out by continuing the turn that failed after its person declined it: the model reads it declined once, and nothing waits", async () => {
    const ann = await member(idp);
    const { mail, provider, chatId, tab, step } = await sendHeld(ann, {
      last: refused,
      later: () => [says("I didn't send it.")],
    });
    await ann.api.chats.decide(
      chatId,
      step.calls.map(({ id }) => ({ id, decision: "decline" as const }))
    );

    const shown = await continued(ann, chatId, tab, "I didn't send it.");
    const [, failed, again] = provider.requests;

    expect({
      steps: shown.filter(({ role }) => role === "result").length,
      asked: provider.requests.length,
      told: [failed, again].map(
        (sent) =>
          sentText(sent === undefined ? [] : [sent]).split(
            "the person declined it"
          ).length - 1
      ),
      sent: await mail.did(),
      inbox: await inboxHeld(ann),
      waiting: await heldStepOf(ann.api.chats, chatId),
    }).toStrictEqual({
      steps: 1,
      asked: 3,
      told: [1, 1],
      sent: { calls: 0, sent: [] },
      inbox: [],
      waiting: null,
    });
  });

  it("is sent once when approved before its turn failed, and never again by continuing that turn", async () => {
    const ann = await member(idp);
    const { mail, provider, chatId, tab, approve } = await sendHeld(ann, {
      last: refused,
      later: () => [says("Sent it.")],
    });
    await ann.api.chats.decide(chatId, [approve]);

    const shown = await continued(ann, chatId, tab, "Sent it.");

    expect({
      steps: shown.filter(({ role }) => role === "result").length,
      asked: provider.requests.length,
      sent: await mail.did(),
      inbox: await inboxHeld(ann),
    }).toStrictEqual({
      steps: 1,
      asked: 3,
      sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "Invoice" }] },
      inbox: [],
    });
  });

  it("is held again for a new yes when the model tries it again in the turn that continues one cut off after it was declined", async () => {
    const ann = await member(idp);
    const { mail, chatId, tab, approve } = await sendHeld(ann, {
      last: refused,
      later: (binding) => [
        codeStep(sendMailCode(binding)),
        says("Sent it now."),
      ],
    });
    await ann.api.chats.decide(chatId, [
      { id: approve.id, decision: "decline" },
    ]);
    await vi.waitFor(
      () => {
        expect(tab.state().running).toBeFalsy();
        expect(tab.cutOff()).toBeTruthy();
      },
      { timeout: 20_000, interval: 20 }
    );

    await ann.api.chats.continueTurn(chatId, { model });
    // The model sends it again: connect holds it again, as a new call.
    await waitingCall(ann.api.chats, chatId);
    const [held] = await inboxHeld(ann);
    const meanwhile = {
      sent: await mail.did(),
      newCall: held !== undefined && held.id !== approve.id,
    };
    await ann.api.chats.decide(chatId, [
      {
        id: held?.id ?? "",
        decision: "approve",
        inputHash: held?.inputHash ?? "",
      },
    ]);
    await vi.waitFor(
      () => {
        expect(tab.shown().at(-1)?.text).toBe("Sent it now.");
        expect(tab.state().running).toBeFalsy();
      },
      { timeout: 20_000, interval: 20 }
    );

    expect({
      meanwhile,
      sent: await mail.did(),
      inbox: await inboxHeld(ann),
    }).toStrictEqual({
      meanwhile: { sent: { calls: 0, sent: [] }, newCall: true },
      sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "Invoice" }] },
      inbox: [],
    });
  });
});

/** Text as Gmail's API encodes a part's data: its UTF-8 in base64url, unpadded. */
const base64Url = (text: string): string => {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
};

/** A plain-text message from Ben, as Gmail holds it (`format=full`). */
const gmailMessage = (id: string, body: string) => ({
  id,
  threadId: id,
  labelIds: ["INBOX"],
  snippet: "Quote",
  internalDate: String(Date.parse("2026-11-12T09:00:00Z")),
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: "Ben <ben@acme.test>" },
      { name: "Subject", value: "Quote" },
      { name: "Message-ID", value: `<${id}@mail.gmail.com>` },
    ],
    body: {
      size: new TextEncoder().encode(body).byteLength,
      data: base64Url(body),
    },
  },
});

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The rights `ownGmail` grants: reading and drafting the person's own mail. */
const gmailRights = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
].join(" ");

/**
 * `person`'s own Google account, their sign-in's address, connected with
 * `gmailRights`; its mailbox holds `messages` at the tests' Google
 * (stephen-google-fake.ts).
 */
const ownGmail = async (person: Person, messages: unknown[]) => {
  const subject = String(person.person.email).replace(/@.*$/u, "");
  const mailbox = `${subject}@acme.test`;
  const { url } = await person.api.connections.start({
    provider: "google",
    scope: "personal",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(
      authorization,
      signInConfig.google.hostedDomain,
      subject,
      askedAnd(authorization, gmailRights)
    ),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: person.session },
  });
  const listed = await person.api.connections.list();
  const connection = listed.find(({ accountName }) => accountName === mailbox);
  const providers = testBinding("CONNECT_PROVIDERS");
  if (connection === undefined || !isFetcher(providers)) {
    throw new Error(`Expected ${subject}'s connection and the providers`);
  }
  await providers.fetch(stephenGoogleUrl, {
    method: "POST",
    body: JSON.stringify({ mailbox, events: [], messages }),
  });
  // Each tool allowed in chats as what it is (GRA-2383).
  await suiteToolsChosen(connection.id, "google");
  return { connectionId: connection.id, mailbox };
};

/** A code call of `action` through `binding` with `input`, as a statement. */
const calling = (binding: string, action: string, input: unknown): string =>
  `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} });`;

describe(
  "a mail call held after its chat read its person's own mail",
  slow,
  () => {
    it("waits on a card that warns it may carry what only its person may read, and drafts nothing", async () => {
      const ann = await member(idp);
      const id = `quote-${crypto.randomUUID()}`;
      const { connectionId, mailbox } = await ownGmail(ann, [
        gmailMessage(id, "The quote is EUR 4,200."),
      ]);
      const binding = `MAIL_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
      const admin = await signedInApi(idp, "admin");
      await requestGranted(idp, admin, {
        subject: { type: "agent", agentId: chatAgentId },
        object: { type: "connection", connectionId },
        actions: ["gmail.users.messages.get", "gmail.users.drafts.create"],
        binding,
      });
      admin.core[Symbol.dispose]();
      const draft = {
        userId: mailbox,
        to: ["ben@acme.test"],
        subject: "Re: Quote",
        body: "Thanks, EUR 4,200 works.",
      };
      await fakeProvider(
        codeStep(
          `${calling(binding, "gmail.users.messages.get", { userId: mailbox, id })} return ${calling(binding, "gmail.users.drafts.create", draft)}`
        ),
        says("Done.")
      );
      const chatId = await startChat(ann.api.chats, "Draft Ben a yes.");
      await openTab(ann.api.chats, chatId);
      await waitingCall(ann.api.chats, chatId);

      const held = await inboxHeld(ann);
      expect(
        held.map(({ action, warning, description }) => ({
          action,
          warning,
          title: description?.title,
        }))
      ).toStrictEqual([
        {
          action: "gmail.users.drafts.create",
          // Its chat read Ann's own mailbox: what it writes may carry that.
          warning: "privateRead",
          title: "Create a draft email",
        },
      ]);
    });
  }
);

/** The rights `ownMicrosoft` grants: the sign-in, and writing their calendar. */
const microsoftRights =
  "openid profile email offline_access User.Read Calendars.ReadWrite";

/** `person`'s own Microsoft 365 account, connected with `microsoftRights`. */
const ownMicrosoft = async (person: Person) => {
  const subject = String(person.person.oid);
  const { url } = await person.api.connections.start({
    provider: "microsoft",
    scope: "personal",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(
      authorization,
      acmeTenant,
      subject,
      askedAnd(authorization, microsoftRights)
    ),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: person.session },
  });
  const listed = await person.api.connections.list();
  const mailbox = `${subject}@acme.test`;
  const connection = listed.find(({ accountName }) => accountName === mailbox);
  if (connection === undefined) {
    throw new Error(`Expected ${subject}'s connection`);
  }
  // Each tool allowed in chats as what it is (GRA-2383).
  await suiteToolsChosen(connection.id, "microsoft");
  return { connectionId: connection.id, mailbox };
};

describe("a Microsoft 365 event held for its person", slow, () => {
  it("waits on a card that shows it as the event it puts in their calendar, and makes nothing", async () => {
    const ann = await member(idp);
    const { connectionId, mailbox } = await ownMicrosoft(ann);
    const binding = `OUTLOOK_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
    const admin = await signedInApi(idp, "admin");
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId },
      actions: ["users.events.create"],
      binding,
    });
    admin.core[Symbol.dispose]();
    const event = {
      mailbox,
      subject: "Focus time",
      start: { dateTime: "2026-12-04T14:00", timeZone: "Europe/Amsterdam" },
      end: { dateTime: "2026-12-04T15:00", timeZone: "Europe/Amsterdam" },
      location: { displayName: "Desk 3" },
    };
    await fakeProvider(
      codeStep(
        `return ${calling(binding, "users.events.create", event).replace(/;$/u, "")};`
      ),
      says("Done.")
    );
    const chatId = await startChat(ann.api.chats, "Block focus time.");
    await openTab(ann.api.chats, chatId);
    await waitingCall(ann.api.chats, chatId);

    const held = await inboxHeld(ann);
    expect(
      held.map(({ action, description }) => ({
        action,
        title: description?.title,
        shows: description?.shows,
      }))
    ).toStrictEqual([
      {
        action: "users.events.create",
        title: "Put an event in your calendar",
        // Graph's own shape: its card reads each value where it sits.
        shows: {
          kind: "event",
          title: ["subject"],
          start: ["start", "dateTime"],
          end: ["end", "dateTime"],
          startTimeZone: ["start", "timeZone"],
          endTimeZone: ["end", "timeZone"],
          location: ["location", "displayName"],
          notes: ["body", "content"],
        },
      },
    ]);
  });
});
