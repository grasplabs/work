import type { AuditEvent } from "@grasp-os/shared/audit";
import type { ConnectResult } from "@grasp-os/shared/connect";
import type { PendingAction } from "@grasp-os/shared/held-actions";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { bindingsFor } from "../src/bindings/bindings.ts";
import { ConnectionBinding } from "../src/connections/binding.ts";
import { chatOf, codeStep, says, waitingOne } from "./agent-chat.ts";
import { requestGranted, revokedUntold } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { connectionIn } from "./contexts.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import {
  letSessionRecheckPass,
  outcome,
  signedInApi,
  unique,
} from "./sign-in.ts";

// Side effects from chat, as a person sees and decides them through core
// (threat model R7, CN8). Connect holds the write; core shows it only to
// the person it acts for and runs it only on their word, after checking
// the agent's permission, its chat and the person again.
// The ways it can fail come first: the write goes out before the person
// confirms; confirming twice sends twice; someone else confirms it (another
// member, a person who was removed); it is confirmed after its
// permission was revoked.

const idp = mockIdp();

const person = async (role: Role = "user") => await signedInApi(idp, role);
type Person = Awaited<ReturnType<typeof person>>;

const invoiceMail = { to: "ben@acme.test", subject: "Invoice INV-7" };

/**
 * An agent that may send mail on a mail connection of its own, working in
 * a chat for `owner`, whose code asks to send the mail (`hold`): connect
 * holds it, and the chat waits on it for its person.
 */
const setUp = async () => {
  const owner = await person();
  const admin = await person("admin");
  const mail = await appConnection([], ["mail.send"], {
    audience: "everyone",
  });
  const asked = await chatOf(
    owner.userId,
    codeStep(
      `return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(invoiceMail)} })).pending?.id ?? null;`
    ),
    says("Done.")
  );
  const { agent } = asked;
  const permissionId = await requestGranted(idp, admin, {
    subject: agent,
    object: { type: "connection", connectionId: mail.id },
    actions: ["mail.send"],
    binding: "MAIL",
  });
  const chat = {
    type: "chat" as const,
    workspaceId: asked.id,
    chatId: chatIdSchema.parse(asked.chat.id),
  };
  /**
   * The agent's code asks to send the mail: how its turn stands then, and
   * the call its chat's step waits on.
   */
  const hold = async (): Promise<{ outcome: string; id: string }> => {
    const { outcome: turn } = await asked.ask("Send Ben the invoice.");
    const { id } = await waitingOne(owner, asked.chat.id);
    return { outcome: turn, id };
  };
  /** The agent asks to send the mail again, with key `key`. */
  const send = async (key: string): Promise<ConnectResult> => {
    const bindings = await bindingsFor(
      env,
      authoritySchema.parse({
        subject: agent,
        onBehalfOf: owner.userId,
        mode: "interactive",
      }),
      chat
    );
    const stub = connectionIn(bindings, "MAIL");
    if (!stub) {
      throw new Error("No MAIL binding");
    }
    return await stub.call("mail.send", invoiceMail, { idempotencyKey: key });
  };
  return { owner, admin, mail, agent, chat, permissionId, hold, send };
};

/** The one held action waiting for `someone`. */
const heldFor = async (someone: Person): Promise<PendingAction> => {
  const [held, ...others] = await inboxHeld(someone);
  if (held === undefined || others.length > 0) {
    throw new Error("Expected one held action");
  }
  return held;
};

const confirm = async (
  someone: Pick<Person, "api">,
  held: PendingAction
): Promise<string> =>
  await outcome(someone.api.pendingActions.confirm(held.id, held.inputHash));

/** The audit events about held action `id`, once the log has `count`. */
const eventsOf = async (id: string, count: number): Promise<AuditEvent[]> =>
  await vi.waitFor(async () => {
    const all = await allEvents();
    const events = all.filter(({ detail }) => detail.pendingActionId === id);
    if (events.length < count) {
      throw new Error("Not every event is in the audit log yet");
    }
    return events;
  }, 10_000);

describe("a side effect an agent asks for in chat", () => {
  it("waits for its person, who sees the exact mail, and is sent once on their word", async () => {
    const { owner, mail, hold, send } = await setUp();
    const asked = await hold();
    const held = await heldFor(owner);
    const before = await mail.did();
    const confirmed = await owner.api.pendingActions.confirm(
      held.id,
      held.inputHash
    );
    const again = await confirm(owner, held);
    // The agent asking again gets the answer, and sends nothing more.
    const repeat = await send(held.idempotencyKey);
    expect({
      asked,
      shown: held.input,
      before,
      confirmed: confirmed.output,
      again,
      repeat: repeat.output,
      after: await mail.did(),
      waiting: await inboxHeld(owner),
    }).toStrictEqual({
      asked: { outcome: "waiting", id: held.id },
      shown: JSON.stringify(invoiceMail),
      before: { calls: 0, sent: [] },
      confirmed: '{"messageId":"message-1"}',
      again: "connect.pending_not_found",
      repeat: '{"messageId":"message-1"}',
      after: { calls: 1, sent: [invoiceMail] },
      waiting: [],
    });
    const events = await eventsOf(held.id, 4);
    // Held and run as the agent's calls; confirmed, and confirmed again in
    // vain, by the person.
    expect(
      events
        .map(({ action, actor }) => ({
          action,
          by: actor.type === "person" ? actor.userId : actor.type,
        }))
        .toSorted((one, other) => one.action.localeCompare(other.action))
    ).toStrictEqual([
      { action: "connection.action.confirm_refused", by: owner.userId },
      { action: "connection.action.confirmed", by: owner.userId },
      { action: "connection.call", by: "agent" },
      { action: "connection.call", by: "agent" },
    ]);
  });

  // What the agent's code gets back: with the disposer of core's own call
  // to connect on it, the answer would hold the binding's call open until
  // that code let go of it (packages/shared/src/rpc-answers.ts).
  it("is answered to the agent's code as data alone, holding nothing of core's call to connect", async () => {
    const { owner, mail, agent, chat, permissionId } = await setUp();
    // The binding as `bindingsFor` makes it for the agent in this chat.
    const binding: unknown = Reflect.construct(ConnectionBinding, [
      {
        props: {
          context: chat,
          permissionId,
          connection: { type: "connection", connectionId: mail.id },
          authority: authoritySchema.parse({
            subject: agent,
            onBehalfOf: owner.userId,
            mode: "interactive",
          }),
        },
        waitUntil: () => {},
        passThroughOnException: () => {},
      },
      env,
    ]);
    if (!(binding instanceof ConnectionBinding)) {
      throw new TypeError("expected the connection binding");
    }

    const answer = await binding.call("mail.send", invoiceMail, {
      idempotencyKey: `chat:${unique()}`,
    });

    expect({
      held: answer.pending === undefined ? "not held" : "held",
      functions: Reflect.ownKeys(answer).filter(
        (key) => typeof Reflect.get(answer, key) === "function"
      ),
    }).toStrictEqual({ held: "held", functions: [] });
  });

  it("is seen and decided by nobody else: not another member or someone removed", async () => {
    const { owner, admin, mail, hold } = await setUp();
    await hold();
    const held = await heldFor(owner);
    const other = await person("admin");
    const others = {
      otherList: await inboxHeld(other),
      other: await confirm(other, held),
      otherDecline: await outcome(other.api.pendingActions.decline(held.id)),
    };
    await admin.api.members.remove(owner.userId);
    using _clock = letSessionRecheckPass();
    expect({
      ...others,
      removed: await confirm(owner, held),
      sent: await mail.did(),
    }).toStrictEqual({
      otherList: [],
      other: "connect.pending_not_found",
      otherDecline: "connect.pending_not_found",
      removed: "auth.unauthenticated",
      sent: { calls: 0, sent: [] },
    });
  });

  it("is dropped once an admin revokes the agent's permission, never sent, and recorded as dropped for it", async () => {
    const { owner, admin, mail, hold, permissionId } = await setUp();
    await hold();
    const held = await heldFor(owner);
    await admin.api.permissions.revoke(permissionId);
    const events = await eventsOf(held.id, 2);
    expect({
      waiting: await inboxHeld(owner),
      confirmed: await confirm(owner, held),
      sent: await mail.did(),
      dropped: events
        .filter(({ action }) => action === "connection.action.dropped")
        .map(({ detail }) => detail.reason),
    }).toStrictEqual({
      waiting: [],
      confirmed: "connect.pending_not_found",
      sent: { calls: 0, sent: [] },
      dropped: ["permission.revoked"],
    });
  });

  it("isn't sent once the agent's permission is revoked, which is recorded under the person", async () => {
    const { owner, mail, hold, permissionId } = await setUp();
    await hold();
    const held = await heldFor(owner);
    await revokedUntold(permissionId);
    const revoked = await confirm(owner, held);
    const stillWaiting = await inboxHeld(owner);
    expect({
      revoked,
      sent: await mail.did(),
      stillWaiting: stillWaiting.map(({ id }) => id),
    }).toStrictEqual({
      revoked: "permission.denied",
      sent: { calls: 0, sent: [] },
      stillWaiting: [held.id],
    });
    const events = await eventsOf(held.id, 2);
    expect(
      events
        .filter(({ action }) => action === "connection.action.confirm_refused")
        .map(({ actor, detail }) => ({ actor, reason: detail.reason }))
    ).toStrictEqual([
      {
        actor: { type: "person", userId: owner.userId },
        reason: "permission.denied",
      },
    ]);
  });

  it("is dropped when its person declines it, recorded under them", async () => {
    const { owner, mail, hold } = await setUp();
    await hold();
    const held = await heldFor(owner);
    await owner.api.pendingActions.decline(held.id);
    expect({
      waiting: await inboxHeld(owner),
      confirmed: await confirm(owner, held),
      sent: await mail.did(),
    }).toStrictEqual({
      waiting: [],
      confirmed: "connect.pending_not_found",
      sent: { calls: 0, sent: [] },
    });
    const events = await eventsOf(held.id, 2);
    expect(
      events.find(({ action }) => action === "connection.action.declined")
        ?.actor
    ).toStrictEqual({ type: "person", userId: owner.userId });
  });
});
