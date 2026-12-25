import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import {
  mailFromHeader,
  mailIngressPath,
  inboundMailMaxBytes,
  mailRejectedStatus,
  mailSentAtHeader,
  mailSha256Header,
  mailSignatureHeader,
  mailSizeHeader,
  mailToHeader,
  signMail,
} from "@grasp-os/shared/mail-ingress";
import type { SignedMail } from "@grasp-os/shared/mail-ingress";
import type { Role } from "@grasp-os/shared/roles";
import { routerSecretHeader } from "@grasp-os/shared/router";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import worker from "../src/index.ts";
import {
  addressFor,
  inboxDomain,
  invoiceMail,
  messagesOf,
  messageTriggerFor,
} from "./email-triggers.ts";
import { mockIdp } from "./idp.ts";
import { clientOrigin, testInbox } from "./sign-in-config.ts";
import { signedInApi } from "./sign-in.ts";

// Mail the router's mail sorter posts to core's raw-mail ingress, signed,
// which starts runs as mail from Email Routing does (email-triggers.ts).

const idp = mockIdp();

const personApi = async (role: Role) => await signedInApi(idp, role);

/** A builder's email trigger at a name made of `prefix`: its name and ID. */
const triggerAt = async (prefix: string) => {
  const { tag, id } = await messageTriggerFor(
    await personApi("builder"),
    prefix
  );
  return { name: tag, id };
};

/**
 * How a delivery to the raw-mail ingress is sent: signed with `secret`
 * (core's router secret unless said) for `signed`, which is what's sent
 * unless a test sends something else than it signed.
 */
interface Posting {
  secret?: string;
  signed?: Partial<SignedMail>;
  sent?: Partial<SignedMail>;
  body?: string;
  changes?: Partial<Env>;
  /** Leave the signature out. */
  unsigned?: boolean;
}

/**
 * Posts `raw` for `to` to core's raw-mail ingress, as the router's mail
 * sorter does: through the router-secret check, signed for its recipient,
 * sender, hash, size and time.
 */
const post = async (
  to: string,
  raw: string,
  posting: Posting = {}
): Promise<Response> => {
  const bytes = new TextEncoder().encode(raw);
  const mail: SignedMail = {
    to,
    from: "bounces@acme.test",
    sha256: await sha256HexOfBytes(bytes),
    size: bytes.byteLength,
    sentAt: new Date().toISOString(),
    ...posting.signed,
  };
  const sent = { ...mail, ...posting.sent };
  const signature = await signMail(posting.secret ?? env.ROUTER_SECRET, mail);
  return await worker.fetch(
    new Request(`https://core${mailIngressPath}`, {
      method: "POST",
      headers: {
        [routerSecretHeader]: env.ROUTER_SECRET,
        [mailToHeader]: sent.to,
        [mailFromHeader]: sent.from,
        [mailSha256Header]: sent.sha256,
        [mailSizeHeader]: String(sent.size),
        [mailSentAtHeader]: sent.sentAt,
        ...(posting.unsigned === true
          ? {}
          : { [mailSignatureHeader]: signature }),
      },
      body: posting.body ?? raw,
    }),
    { ...env, ...posting.changes },
    createExecutionContext()
  );
};

/** The time `n` minutes from now, ISO 8601. */
const minutes = (n: number): string =>
  new Date(Date.now() + n * 60_000).toISOString();

/** The local part of the organization's inbox (`testInbox`). */
const inboxName = testInbox.slice(0, testInbox.indexOf("@"));

describe("mail posted to core's raw-mail ingress", () => {
  it("bounces a message larger than core takes, with the reason", async () => {
    const response = await post(testInbox, invoiceMail(), {
      signed: { size: inboundMailMaxBytes + 1 },
    });

    expect(response.status).toBe(mailRejectedStatus);
    await expect(response.json()).resolves.toStrictEqual({
      reason: "The message is too large.",
    });
  });

  it("starts a run as mail from Email Routing does", async () => {
    const { name, id } = await triggerAt("posted");

    const response = await post(addressFor(name), invoiceMail());
    const [read] = await messagesOf(id);

    expect(response.status).toBe(202);
    expect(read).toMatchObject({
      from: "ben@acme.test",
      subject: "Invoice INV-7",
      attachments: ["inv-7.pdf:5"],
    });
  });

  it("answers a bounce with core's reason: a tag nothing receives at, or the inbox with no tag", async () => {
    const responses = [
      await post(addressFor("nobody-here"), invoiceMail()),
      await post(testInbox, invoiceMail()),
    ];

    await expect(
      Promise.all(
        responses.map(async (response) => [
          response.status,
          await response.json(),
        ])
      )
    ).resolves.toStrictEqual([
      [422, { reason: "No such address." }],
      [422, { reason: "No such address." }],
    ]);
  });

  it("takes the previous router secret's signature only while rotating", async () => {
    const { name, id } = await triggerAt("rotated");
    const previous = "previous-router-secret";

    const before = await post(addressFor(name), invoiceMail(), {
      secret: previous,
    });
    const rotating = await post(addressFor(name), invoiceMail(), {
      secret: previous,
      changes: { ROUTER_SECRET_PREVIOUS: previous },
    });

    expect([before.status, rotating.status]).toStrictEqual([403, 202]);
    await expect(messagesOf(id)).resolves.toHaveLength(1);
  });

  it("refuses a delivery that isn't signed for exactly what it carries, and starts nothing", async () => {
    const { name, id } = await triggerAt("guarded");
    const to = addressFor(name);
    const mail = invoiceMail();
    // Same length, other bytes: what a message swapped on the way looks like.
    const swapped = mail.replace("Friday", "Monday");

    const refusals = {
      // The router secret alone: any public request through the router.
      unsigned: await post(to, mail, { unsigned: true }),
      otherKey: await post(to, mail, { secret: "another-client-secret" }),
      // Signed for one address, sent to another.
      otherRecipient: await post(addressFor("someone-else"), mail, {
        sent: { to },
      }),
      otherSender: await post(to, mail, {
        sent: { from: "ceo@acme.test" },
      }),
      otherBody: await post(to, mail, { body: swapped }),
      shorterBody: await post(to, mail, { body: mail.slice(0, -10) }),
      stale: await post(to, mail, {
        signed: { sentAt: minutes(-10) },
      }),
      ahead: await post(to, mail, { signed: { sentAt: minutes(10) } }),
      notConfigured: await post(to, mail, {
        changes: { ROUTER_SECRET: "" },
        secret: "",
      }),
    };

    expect(
      Object.fromEntries(
        Object.entries(refusals).map(([refusal, response]) => [
          refusal,
          response.status,
        ])
      )
    ).toStrictEqual(
      Object.fromEntries(Object.keys(refusals).map((refusal) => [refusal, 403]))
    );
    await expect(messagesOf(id)).resolves.toHaveLength(0);
  });

  it("takes mail for the organization's inbox however its case or end is written, as the router sorts it", async () => {
    const { name, id } = await triggerAt("folded");

    const statuses = [
      await post(addressFor(name).toUpperCase(), invoiceMail()),
      await post(
        `${addressFor(name)}.`,
        invoiceMail({ subject: "Invoice INV-8" })
      ),
    ].map(({ status }) => status);

    expect(statuses).toStrictEqual([202, 202]);
    await expect(messagesOf(id)).resolves.toHaveLength(2);
  });

  it("bounces signed mail for any inbox but the organization's own, so a wrong route in the router delivers nothing, and logs no address", async () => {
    const { name, id } = await triggerAt("sorted");
    const warned = vi.spyOn(console, "warn");
    // The router's map sending another organization's mail here, the
    // address form before inboxes, and domains that only look like the
    // inbox's.
    const recipients = [
      `globex+${name}@${inboxDomain}`,
      `globex@${inboxDomain}`,
      `${name}@${inboxDomain}`,
      `${inboxName}x+${name}@${inboxDomain}`,
      `${name}@${new URL(clientOrigin).hostname}`,
      `${inboxName}+${name}@other.grasp.test`,
      `${inboxName}+${name}@grasp.test`,
      `${inboxName}+${name}@mail.${inboxDomain}`,
      `${inboxName}+${name}@${inboxDomain}.evil.test`,
      `${inboxName}+${name}@evil-${inboxDomain}`,
      `${inboxName}+${name}@${inboxDomain}..`,
      // A Cyrillic look-alike, as punycode: header values are ASCII.
      `${inboxName}+${name}@xn--nbound-5cd.grasp.test`,
      // One recipient per delivery: a list names no inbox.
      `${addressFor(name)},${name}@other.grasp.test`,
      `${name}@other.grasp.test,${addressFor(name)}`,
      `${inboxName}+${name}`,
      `+${name}@${inboxDomain}`,
      `@${inboxDomain}`,
    ];

    try {
      const answers = await Promise.all(
        recipients.map(async (to) => {
          // The envelope recipient is what's checked: the To header says
          // whatever the sender wrote.
          const response = await post(
            to,
            invoiceMail({ to: addressFor(name) })
          );
          return [to, response.status, await response.json()];
        })
      );

      expect(answers).toStrictEqual(
        recipients.map((to) => [to, 422, { reason: "No such address." }])
      );
      await expect(messagesOf(id)).resolves.toHaveLength(0);
      expect(warned).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "mail.ingress_refused",
          reason: "foreign_recipient",
        })
      );
      expect(JSON.stringify(warned.mock.calls)).not.toContain("grasp.test");
    } finally {
      warned.mockRestore();
    }
  });

  it("takes mail by the same rule at whichever inbox the deployment is set, as an install on its own premises sets its own", async () => {
    const { name, id } = await triggerAt("premises");
    const onPremises = { MAIL_INBOX: "grasp@mail.corp.test" };

    const answers = await Promise.all(
      [
        `grasp+${name}@mail.corp.test`,
        // The hosted inbox is no longer its address.
        addressFor(name),
        // Any other name on its domain is no inbox of its.
        `someone+${name}@mail.corp.test`,
      ].map(
        async (to) => await post(to, invoiceMail(), { changes: onPremises })
      )
    );
    const [ownInbox, hosted, otherName] = answers.map(({ status }) => status);
    // A colleague at the company's domain starts a run; mail from the
    // inbox itself is a loop, taken and dropped.
    const colleague = await post(
      `grasp+${name}@mail.corp.test`,
      invoiceMail({
        from: "Alice <alice@mail.corp.test>",
        subject: "Invoice INV-9",
      }),
      { changes: onPremises, signed: { from: "alice@mail.corp.test" } }
    );
    const itself = await post(
      `grasp+${name}@mail.corp.test`,
      invoiceMail({
        from: "Grasp <grasp@mail.corp.test>",
        subject: "Invoice INV-10",
      }),
      { changes: onPremises }
    );
    const statuses = {
      ownInbox,
      hosted,
      otherName,
      colleague: colleague.status,
      itself: itself.status,
    };

    expect(statuses).toStrictEqual({
      ownInbox: 202,
      hosted: 422,
      otherName: 422,
      colleague: 202,
      itself: 202,
    });
    await expect(messagesOf(id)).resolves.toHaveLength(2);
  });

  it("refuses mail, for the router to try again, while the deployment has no inbox set, or one that isn't an inbox", async () => {
    const { name, id } = await triggerAt("unset");

    const answers = await Promise.all(
      [undefined, "Acme@inbound.grasp.test", testInbox.replace("@", "+x@")].map(
        async (inbox) =>
          await post(addressFor(name), invoiceMail(), {
            changes: { MAIL_INBOX: inbox },
          })
      )
    );
    const statuses = answers.map(({ status }) => status);

    expect(statuses).toStrictEqual([403, 403, 403]);
    await expect(messagesOf(id)).resolves.toHaveLength(0);
  });
});
