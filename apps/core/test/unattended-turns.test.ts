import { describe, expect, it, vi } from "vite-plus/test";

import {
  askHolding,
  chatOf,
  codeResults,
  codeStep,
  model,
  readResult,
  says,
  returnedText,
  transcript,
  turnEnded,
  waitingStep,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection } from "./mail-connection.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// A turn nobody asked for there and then (`Workspace.askUnattended`): what
// wakes an agent asks through it. These start from the ways it can fail:
// a change going out with nobody there; a change held for good; a write
// that never passes connect (offering a workflow) made anyway; the same
// chat's next turn, which a person asks, still only reading.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

const invoiceMail = { to: "ben@acme.test", subject: "Invoice INV-7" };

/** The chat's code calls `action` of the mail app with `input`, and says how it went. */
const calls = (action: string, input: unknown) =>
  codeStep(
    `export default async (self, env) => { try { const { pending } = await env.connections.call("MAIL", ${JSON.stringify(action)}, ${JSON.stringify(input)}); return pending === null ? "done" : "held"; } catch (error) { return error.message; } };`
  );

const filing = { query: "invoices due" };

/** Any held call's ID, as a step's result names it. */
const anId: unknown = expect.any(String);

/** What a held call that ran answered, whatever it was. */
const answered: unknown = expect.anything();

/**
 * A change of the company's own things: the mail app's search, which the
 * admin here didn't mark as a read, so connect takes it for a change of
 * what it reaches, the company's.
 */
const changes = calls("mail.search", filing);

/** Reaches someone outside the chat: mail to Ben. */
const sendsMail = calls("mail.send", invoiceMail);

/** The chat's person, a mail connection its agent may send through, and both ways to ask. */
const setUp = async (...replies: Parameters<typeof chatOf>[1][]) => {
  const person = await signedInApi(idp, "user");
  const admin = await signedInApi(idp, "admin");
  const mail = await mailConnection([], ["mail.send", "mail.search"], {
    audience: "everyone",
  });
  const chat = await chatOf(person.userId, ...replies);
  await requestGranted(idp, admin, {
    subject: chat.agent,
    object: { type: "connection", connectionId: mail.id },
    actions: ["mail.send", "mail.search"],
    binding: "MAIL",
  });
  const woken = async (text: string) =>
    await chat.stub.askUnattended(chat.chat.id, { text, model });
  const said = async () => {
    const results = await codeResults(chat.stub, chat.chat.id);
    return results.map(({ text }) => text);
  };
  return { person, mail, chat, woken, said };
};

describe("a turn nobody was there for", setUpTime, () => {
  it("holds a change through a connection for its person, said as unattended and ending with the day, and makes it once they confirm", async () => {
    const { person, mail, chat, woken, said } = await setUp(
      changes,
      says("Filed.")
    );
    let before: unknown;
    let again = "";
    const answer = await askHolding(
      person,
      chat,
      woken("File the invoices that are due."),
      async ({ held: [held] }) => {
        const others = await person.api.pendingActions.list();
        before = {
          action: held?.action,
          input: held?.input,
          unattended: held?.unattended,
          ends: held?.endsAt === undefined ? "never" : "with the day",
          others: others.length - 1,
          searched: await mail.searched(),
        };
        await person.api.pendingActions.confirm(
          held?.id ?? "",
          held?.inputHash ?? ""
        );
        // Taken: it can't be confirmed, and so made, a second time.
        again = await outcome(
          person.api.pendingActions.confirm(
            held?.id ?? "",
            held?.inputHash ?? ""
          )
        );
      }
    );

    const [result] = await said();
    expect({
      before,
      again,
      answer,
      result: readResult(result),
      searched: await mail.searched(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      before: {
        action: "mail.search",
        input: JSON.stringify(filing),
        unattended: true,
        ends: "with the day",
        others: 0,
        searched: [],
      },
      again: "connect.pending_not_found",
      answer: "Filed.",
      result: {
        readFrom: [`connection ${mail.id} (mail.search)`],
        returned: "held",
        held: [{ id: anId, action: "mail.search", output: answered }],
      },
      searched: [filing.query],
      waiting: [],
    });
  });

  it("holds a Composio tool's change for its person, as its admin allowed it, and sends nothing meanwhile", async () => {
    const { person, mail, chat, woken, said } = await setUp(
      sendsMail,
      says("It wasn't sent.")
    );
    let before: unknown;
    await askHolding(
      person,
      chat,
      woken("Send the invoices that are due."),
      async ({ step, held }) => {
        before = {
          waiting: held.map(({ action }) => action),
          sent: await mail.did(),
        };
        await person.api.chats.decide(
          chat.chat.id,
          step.step,
          held.map(({ id }) => ({ id, decision: "decline" as const }))
        );
      }
    );
    const [result] = await said();
    expect({
      before,
      result: readResult(result),
      sent: await mail.did(),
    }).toStrictEqual({
      before: { waiting: ["mail.send"], sent: { calls: 0, sent: [] } },
      result: {
        returned: "held",
        held: [
          { id: anId, action: "mail.send", notRun: "the person declined it" },
        ],
      },
      sent: { calls: 0, sent: [] },
    });
  });

  it("holds what a person asks for in the same chat without saying unattended, and for as long as they take", async () => {
    const { person, chat } = await setUp(sendsMail, says("It wasn't sent."));
    let held: unknown;
    await askHolding(
      person,
      chat,
      chat.ask("Send Ben the invoice."),
      async ({ step, held: [waiting] }) => {
        held = {
          unattended: waiting !== undefined && "unattended" in waiting,
          ends: waiting?.endsAt === undefined ? "never" : "with the day",
        };
        await person.api.chats.decide(chat.chat.id, step.step, [
          { id: waiting?.id ?? "", decision: "decline" },
        ]);
      }
    );
    expect(held).toStrictEqual({ unattended: false, ends: "never" });
  });

  it("stops once its person writes while its step waits on them, declining what waits, and answers them in a turn of their own", async () => {
    const { person, mail, chat, woken } = await setUp(
      sendsMail,
      says("Nothing was sent. Two invoices are due.")
    );
    const asked = await woken("Send the invoices that are due.");
    await waitingStep(person, chat.chat.id, 1);

    // Sent as the page sends it while the chat shows its turn running.
    await person.api.chats.send(chat.chat.id, {
      text: "Don't send anything. What is due?",
      model,
    });
    await vi.waitFor(
      async () => {
        const messages = await transcript(chat.stub, chat.chat.id);
        const last = messages.findLast(({ role }) => role === "assistant");
        expect(
          last?.role === "assistant"
            ? last.content.flatMap((part) =>
                part.type === "text" ? [part.text] : []
              )
            : []
        ).toStrictEqual(["Nothing was sent. Two invoices are due."]);
      },
      { timeout: 20_000, interval: 50 }
    );
    await turnEnded(chat);

    expect({
      asked: asked.outcome,
      // The wake's step ended where it stood, as a stop ends it.
      results: await codeResults(chat.stub, chat.chat.id),
      toModel: JSON.stringify(chat.provider.requests.at(-1)?.body).includes(
        "Don't send anything. What is due?"
      ),
      sent: await mail.did(),
      waiting: await person.api.pendingActions.list(),
    }).toStrictEqual({
      asked: "waiting",
      results: [{ isError: true, text: "Tool executeCode was aborted" }],
      toModel: true,
      sent: { calls: 0, sent: [] },
      waiting: [],
    });
  });

  it("offers no workflow to start on a card, in a chat that came through a chat app", async () => {
    const person = await signedInApi(idp, "user");
    const chat = await chatOf(
      person.userId,
      codeStep(
        'export default async (self, env) => { try { await env.workflows.offer("workflow-1", {}); return "offered"; } catch (error) { return error.message; } };'
      ),
      says("I can't offer that now.")
    );
    const inTeams = await chat.stub.createChat(
      "From Teams",
      person.userId,
      chat.agent.agentId,
      undefined,
      "teams"
    );
    await chat.stub.askUnattended(inTeams.id, { text: "Start it.", model });
    const [result] = await codeResults(chat.stub, inTeams.id);
    expect(result?.text).toBe(
      returnedText(
        "Nobody asked for this just now, so the agent can only read. What it wants to change waits for its person."
      )
    );
  });
});
