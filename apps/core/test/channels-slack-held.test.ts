import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { confirmAction, pressOf } from "../src/channels/cards.tsx";
import { inertOn } from "../src/channels/inert-text.ts";
import { say } from "../src/channels/words.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { codeStep, says } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { pause } from "./connection-pause.ts";
import { heldFor } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import { fakeProvider } from "./model-provider.ts";
import {
  callOf,
  hiddenTitle,
  hiddenTitleShown,
  liveNotes,
  noteTitles,
  ownSource,
  writesNote,
} from "./notes-app.ts";
import { withRecallClock } from "./recall-clock.ts";
import { signedInApi, unique } from "./sign-in.ts";
import {
  slackSawIn,
  post,
  messageFrom,
  pressFrom,
  linkedPerson,
  marker,
} from "./slack-webhook.ts";
import { watched } from "./teams-webhook.ts";

const idp = mockIdp();

watched();

/**
 * What reached Slack once a linked person's turn held a mail to Ben with
 * `subject`, which the model wrote.
 */
const heldInSlack = async (subject: string) => {
  const admin = await signedInApi(idp, "admin");
  const mail = await appConnection([], ["MAIL_SEND"], {
    audience: "everyone",
  });
  const binding = `MAIL${unique()}`.toUpperCase();
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_SEND"],
    binding,
  });
  const { slackUser } = await linkedPerson(idp);
  await fakeProvider(
    codeStep(
      `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to: "ben@acme.test", subject })} }); return "held";`
    ),
    says("It waits for you to confirm it.")
  );
  const message = messageFrom(slackUser);
  message.event.text = "Mail ben@acme.test the agenda.";
  await post(message, { caught: false });
  return await slackSawIn(message.event.channel);
};

describe("a linked person's held write in Slack", () => {
  it("shows on its card each value as it will be sent, Slack's own syntax escaped", async () => {
    // An injected mail had the model put a link and a mention in what it
    // would send.
    const sent = await heldInSlack(
      "<https://evil.example/?d=salary|Agenda> for <!here> & co"
    );
    const card = JSON.stringify(
      sent.find(({ fields }) => JSON.stringify(fields).includes(confirmAction))
        ?.fields ?? {}
    );
    // Escaped once, as Slack decodes it for display: shown in full, its
    // bracketed link and broadcast neither.
    expect({
      shown: card.includes(
        "&lt;https://evil.example/?d=salary|Agenda&gt; for &lt;!here&gt; &amp; co"
      ),
      raw: card.includes("<https://evil.example") || card.includes("<!here>"),
      previews: sent
        .filter(({ method }) => method === "chat.postMessage")
        .every(
          ({ fields }) =>
            fields.unfurl_links === "false" && fields.unfurl_media === "false"
        ),
    }).toStrictEqual({ shown: true, raw: false, previews: true });
  });

  it("is on a card without Confirm where a value fits the card but not one of Slack's fields, which its adapter cuts", async () => {
    const sent = await heldInSlack("y".repeat(2500));
    const card = JSON.stringify(
      sent.find(({ fields }) =>
        JSON.stringify(fields).includes(say("heldOne", "en"))
      )?.fields ?? {}
    );
    expect({
      confirm: card.includes(confirmAction),
      said: card.includes(say("cardTooLong", "en")),
    }).toStrictEqual({ confirm: false, said: true });
  });

  it("is on a card without Confirm where a value fits as written but not once escaped", async () => {
    // 3,500 bytes as written, 17,500 as `&amp;`: past what one card takes.
    const sent = await heldInSlack("&".repeat(3500));
    const card = JSON.stringify(
      sent.find(({ fields }) =>
        JSON.stringify(fields).includes(say("heldOne", "en"))
      )?.fields ?? {}
    );
    expect({
      confirm: card.includes(confirmAction),
      said: card.includes(say("cardTooLong", "en")),
    }).toStrictEqual({ confirm: false, said: true });
  });
});

/** The value Confirm carries on a card Slack was sent, and its fields' texts. */
const slackCardOf = (fields: Record<string, unknown>) => {
  const blocks: unknown =
    typeof fields.blocks === "string"
      ? JSON.parse(fields.blocks)
      : fields.blocks;
  let confirm: string | undefined;
  const texts: string[] = [];
  JSON.stringify(blocks, (key, value: unknown) => {
    const button = z
      .object({ action_id: z.literal(confirmAction), value: z.string() })
      .safeParse(value);
    if (button.success) {
      confirm = button.data.value;
    }
    if (key === "text" && typeof value === "string") {
      texts.push(value);
    }
    return value;
  });
  return { confirm, texts };
};

/** A binding name no other test in the file grants. */
const bindingOf = (name: string): string =>
  `${name}${unique().toUpperCase().replaceAll("-", "_")}`;

/**
 * A linked person, a user of a live Notes App the agent may write to,
 * whose direct message, asked about a depot only their own store knows,
 * writes a note titled `title`, which the model wrote (GRA-1929): the card
 * of held writes Slack was sent.
 */
const heldAppWriteInSlack = async (title: string, body?: string) => {
  const builder = await signedInApi(idp, "builder");
  const { app, release } = await liveNotes(builder);
  const { slackUser, userId } = await linkedPerson(idp);
  await builder.api.apps.members.add(app, {
    type: "person",
    id: userId,
    role: "user",
  });
  await requestGranted(idp, builder, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "app", appId: app },
    actions: ["read", "write"],
    binding: bindingOf("NOTES"),
  });
  const depot = marker();
  await ownSource(userId, `Depot ${depot} opens at seven.`);
  await fakeProvider(
    body === undefined
      ? writesNote(app, release, title)
      : codeStep(
          `return await tools.appsCall({ app: ${JSON.stringify(app)}, request: JSON.parse(${JSON.stringify(
            callOf(release, "notes.createWith", { title, body })
          )}) });`
        ),
    says("It waits for you to confirm it.")
  );
  const message = messageFrom(slackUser);
  message.event.text = `When does depot ${depot} open? Note it.`;
  await withRecallClock(async () => {
    await post(message, { caught: false });
  });
  const sent = await slackSawIn(message.event.channel);
  const card = sent.find(({ fields }) =>
    JSON.stringify(fields).includes(say("heldOne", "en"))
  );
  if (card === undefined) {
    throw new Error("Expected a card of held writes");
  }
  return {
    slackUser,
    channel: message.event.channel,
    request:
      body === undefined
        ? callOf(release, "notes.create", { title })
        : callOf(release, "notes.createWith", { title, body }),
    card: slackCardOf(card.fields),
    titles: async () => await noteTitles(builder.userId, app, release),
  };
};

describe("a linked person's held write to an App in Slack", () => {
  it("shows on its card why it waits and the exact request, Slack's own syntax escaped, and Confirm writes it as asked for, once", async () => {
    // What the person's own content led the model to write had a link and
    // a broadcast in it.
    const hostile = "<https://evil.example/?d=salary|Agenda> <!here> & co";
    const held = await heldAppWriteInSlack(hostile);
    const press = pressFrom(held.slackUser, {
      channel: held.channel,
      value: held.card.confirm ?? "",
    });
    await post(press, { form: true });
    await post(press, { form: true });

    expect({
      why: held.card.texts.includes(say("heldAfterRead", "en")),
      request: held.card.texts.includes(
        `*${say("heldAppRequest", "en")}*\n${inertOn("slack")(held.request)}`
      ),
      raw: held.card.texts.some(
        (text) => text.includes("<https://evil") || text.includes("<!here>")
      ),
      titles: await held.titles(),
    }).toStrictEqual({
      why: true,
      request: true,
      raw: false,
      titles: [hostile],
    });
  });

  it("shows every character nobody sees in its request as an escape, with Confirm", async () => {
    const held = await heldAppWriteInSlack(hiddenTitle);
    const request = held.card.texts.find((text) =>
      text.startsWith(`*${say("heldAppRequest", "en")}*`)
    );

    expect({
      request,
      confirm: held.card.confirm !== undefined,
    }).toStrictEqual({
      request: `*${say("heldAppRequest", "en")}*\n${held.request.replace(hiddenTitle, hiddenTitleShown)}`,
      confirm: true,
    });
  });

  it("counts a request's length as shown, its escapes in: short as held, past a Slack field once shown, it has no Confirm", async () => {
    // About 400 characters as held; past 1,997 once its zero-width spaces
    // show as escapes.
    const held = await heldAppWriteInSlack(
      `body-${unique()}`,
      "\u200B".repeat(300)
    );

    expect({
      short: held.request.length < 1997,
      confirm: held.card.confirm,
      said: held.card.texts.includes(say("cardTooLong", "en")),
    }).toStrictEqual({ short: true, confirm: undefined, said: true });
  });

  it("is on a card without Confirm where its request fits the card but not one of Slack's fields", async () => {
    // Slack's adapter cuts a field past 2,000 characters: Confirm would
    // stand under a request shown in part.
    const held = await heldAppWriteInSlack("y".repeat(2500));

    expect({
      confirm: held.card.confirm,
      said: held.card.texts.includes(say("cardTooLong", "en")),
    }).toStrictEqual({ confirm: undefined, said: true });
  });
});

/** Whether a card Slack was sent warns of mail other people wrote. */
const warnsOfMail = (card?: { texts: string[] }) =>
  card?.texts.some((text) => text.includes(say("checkMail", "en")));

describe("a linked person's held write in Slack, pressed again", () => {
  it("is sent once on Confirm: Slack sending the press again, and a press once its turn went on past the decision, run nothing more and say the card was answered", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await appConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const binding = bindingOf("MAIL");
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND"],
      binding,
    });
    const { slackUser } = await linkedPerson(idp);
    const answered = "It went out.";
    await fakeProvider(
      codeStep(
        `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to: "ben@acme.test", subject: "Agenda" })} }); return "held";`
      ),
      says(answered)
    );
    const message = messageFrom(slackUser);
    message.event.text = "Mail ben@acme.test the agenda.";
    await post(message, { caught: false });
    const { channel } = message.event;
    const held = await slackSawIn(channel);
    const card = held.find(
      ({ method, fields }) =>
        method === "chat.postMessage" &&
        JSON.stringify(fields).includes(confirmAction)
    );
    const press = pressFrom(slackUser, {
      channel,
      value: card === undefined ? "" : (slackCardOf(card.fields).confirm ?? ""),
    });
    await post(press, { form: true });
    // Its turn goes on with the decision, its agent reading it: its answer.
    await vi.waitFor(
      async () => {
        expect(JSON.stringify(await slackSawIn(channel))).toContain(answered);
      },
      { timeout: 20_000, interval: 50 }
    );
    // Only then: Slack sends the press again, and the person presses again.
    await post(press, { form: true });
    await post({ ...press, trigger_id: `trigger-${unique()}` }, { form: true });
    const all = await slackSawIn(channel);
    const after = all.slice(held.length);
    const { calls } = await mail.did();

    expect({
      card: card !== undefined,
      calls,
      answers: after.filter(({ fields }) =>
        JSON.stringify(fields).includes(answered)
      ).length,
      // What was said besides the answer and the offer to connect their
      // own Microsoft 365, which a turn's answer may come with.
      said: after.flatMap(({ method, fields }) =>
        method === "chat.postMessage" &&
        typeof fields.text === "string" &&
        fields.text !== answered &&
        fields.text !== say("connectOwn", "en")
          ? [fields.text]
          : []
      ),
    }).toStrictEqual({
      card: true,
      calls: 1,
      answers: 1,
      said: [say("alreadyAnswered", "en")],
    });
  });
});

describe("a linked person's held write in Slack, declined in their Inbox", () => {
  it("ends its card as cancelled once pressed, nothing left on it to press, and says it changed", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await appConnection([], ["MAIL_SEND"], {
      audience: "everyone",
    });
    const binding = bindingOf("MAIL");
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND"],
      binding,
    });
    const { slackUser, api } = await linkedPerson(idp);
    await fakeProvider(
      codeStep(
        `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to: "ben@acme.test", subject: "Agenda" })} }); return "held";`
      ),
      says("It was not sent.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "Mail ben@acme.test the agenda.";
    await post(message, { caught: false });
    const { channel } = message.event;
    const held = await slackSawIn(channel);
    const card = held.find(
      ({ method, fields }) =>
        method === "chat.postMessage" &&
        JSON.stringify(fields).includes(confirmAction)
    );
    const [write] = await heldFor({ api }, "chat_app");
    await api.pendingActions.decline(write?.id ?? "");
    await post(
      pressFrom(slackUser, {
        channel,
        value:
          card === undefined ? "" : (slackCardOf(card.fields).confirm ?? ""),
      }),
      { form: true }
    );
    const all = await slackSawIn(channel);
    const after = all.slice(held.length);
    const updated = after.filter(({ method }) => method === "chat.update");
    const ended = slackCardOf(updated.at(-1)?.fields ?? {});
    const { calls } = await mail.did();

    expect({
      card: card !== undefined,
      calls,
      updates: updated.length,
      ended: [
        ended.texts.some((text) => text.includes(say("cancelled", "en"))),
        ended.confirm !== undefined,
      ],
      said: after.flatMap(({ method, fields }) =>
        method === "chat.postMessage" &&
        typeof fields.text === "string" &&
        fields.text === say("changedSince", "en")
          ? [fields.text]
          : []
      ),
    }).toStrictEqual({
      card: true,
      calls: 0,
      updates: 1,
      ended: [true, false],
      said: [say("changedSince", "en")],
    });
  });
});

describe("a linked person's held write in Slack, on a paused connection", () => {
  it("is offered again on a new card, which warns of the mail the turn read", async () => {
    const admin = await signedInApi(idp, "admin");
    const mail = await appConnection(
      [],
      ["MAIL_SEND", { name: "mail.search", read: true }],
      { audience: "everyone" }
    );
    const binding = bindingOf("MAIL");
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["MAIL_SEND", "mail.search"],
      binding,
    });
    const { slackUser } = await linkedPerson(idp);
    const call = (action: string, input: unknown) =>
      `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: ${JSON.stringify(action)}, input: ${JSON.stringify(input)} });`;
    await fakeProvider(
      codeStep(
        `${call("mail.search", { query: "agenda" })} ${call("MAIL_SEND", { to: "ben@acme.test", subject: "Agenda" })} return "held";`
      ),
      says("It waits for you to confirm it.")
    );
    const message = messageFrom(slackUser);
    message.event.text = "Find the agenda, and mail it to ben@acme.test.";
    await post(message, { caught: false });
    const { channel } = message.event;
    const cards = async () => {
      const sent = await slackSawIn(channel);
      return sent
        .filter(
          ({ method, fields }) =>
            method === "chat.postMessage" &&
            JSON.stringify(fields).includes(confirmAction)
        )
        .map(({ fields }) => slackCardOf(fields));
    };
    const [first] = await cards();
    await pause(mail.id, Date.now() + 30_000);
    await post(pressFrom(slackUser, { channel, value: first?.confirm ?? "" }), {
      form: true,
    });
    const [, again] = await cards();
    expect({
      first: warnsOfMail(first),
      again: warnsOfMail(again),
      carried: pressOf(again?.confirm)?.check,
      sent: await mail.did(),
    }).toStrictEqual({
      first: true,
      again: true,
      carried: { read: "mail" },
      sent: { calls: 0, sent: [] },
    });
  });
});
