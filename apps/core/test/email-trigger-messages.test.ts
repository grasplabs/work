import type { Role } from "@grasp-os/shared/roles";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  addedSince,
  deliver,
  emailTriggerFor,
  inputOf,
  invoiceMail,
  messagesOf,
  messageTriggerFor,
  objectOf,
  addressFor,
  runsOf,
  storedObjects,
} from "./email-triggers.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";
import { idleStep } from "./workflow-publishing.ts";

// Email triggers (email-triggers.ts): what of a message reaches the run it
// starts, and which messages are bounced as unreadable or too large.

const idp = mockIdp();

const personApi = async (role: Role) => await signedInApi(idp, role);

/** A builder's email trigger at a name made of `prefix`, and its address. */
const triggerAt = async (prefix: string) => {
  const { tag, id } = await messageTriggerFor(
    await personApi("builder"),
    prefix
  );
  return { id, to: addressFor(tag) };
};

/** A name and address, as a message's run takes it. */
const mailboxField = objectOf({
  name: { kind: "string" },
  address: { kind: "string" },
});

/**
 * A builder's email trigger whose runs take a message's subject and who
 * it is from and to, and its address.
 */
const peopleTrigger = async () => {
  const { trigger, address } = await emailTriggerFor(
    await personApi("builder"),
    {
      definition: () =>
        JSON.stringify({
          $schema: workflowSchemaUrl,
          args: objectOf({
            subject: { kind: "string" },
            from: mailboxField,
            to: { kind: "array", item: mailboxField },
            cc: { kind: "array", item: mailboxField },
          }),
          returns: objectOf({ subject: { kind: "string" } }),
          result: { subject: { $expr: "args.subject" } },
          steps: [idleStep],
        }),
      input: {
        fields: { subject: "/subject", from: "/from", to: "/to", cc: "/cc" },
        defaults: {},
      },
    }
  );
  return { id: trigger.id, address };
};

const peopleSchema = z.object({
  subject: z.string(),
  from: z.unknown(),
  to: z.unknown(),
  cc: z.unknown(),
});

/** Who each message trigger `id`'s runs took was from and to, by subject. */
const peopleOf = async (id: string) => {
  const runs = await runsOf(id);
  return Object.fromEntries(
    runs.map(({ input }) => {
      const { subject, ...people } = peopleSchema.parse(inputOf(input));
      return [subject, people];
    })
  );
};

/** What the only run trigger `id` started took of its message. */
const messageOf = async (id: string) => {
  const [message] = await messagesOf(id);
  if (message === undefined) {
    throw new Error(`Trigger ${id} started no run`);
  }
  return message;
};

/** An HTML-only message, with `subject` and `body`. */
const unclosed = (subject: string, body: string): string =>
  [
    "From: Ben <ben@acme.test>",
    "To: unclosed@grasp.test",
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "",
    body,
    "",
  ].join("\r\n");

/** A message whose one attachment is inline: an image in its HTML. */
const inlineOnly = [
  "From: Ben <ben@acme.test>",
  "To: unkept@grasp.test",
  "Subject: Inline",
  "MIME-Version: 1.0",
  'Content-Type: multipart/related; boundary="r"',
  "",
  "--r",
  "Content-Type: text/html; charset=utf-8",
  "",
  '<p>Logo: <img src="cid:logo"></p>',
  "--r",
  "Content-Type: image/png",
  "Content-ID: <logo>",
  "Content-Disposition: inline",
  "Content-Transfer-Encoding: base64",
  "",
  "iVBORw0K",
  "--r--",
  "",
].join("\r\n");

/** A message of multiparts nested `depth` deep. */
const nestedMail = (depth: number): string =>
  [
    "From: Ben <ben@acme.test>",
    "To: invoices@grasp.test",
    "Subject: Nested",
    "MIME-Version: 1.0",
    ...Array.from({ length: depth }, (_, level) => [
      `Content-Type: multipart/mixed; boundary="b${level}"`,
      "",
      `--b${level}`,
    ]).flat(),
    "Content-Type: text/plain",
    "",
    "Deep.",
    "",
  ].join("\r\n");

describe("email triggers", () => {
  it("read who a message is from and to by RFC 5322's grammar, never by a guess", async () => {
    const { id, address } = await peopleTrigger();
    // By subject, each case. What a sender writes in a comment or a
    // quoted name is never an address, and never splits one; a group
    // gives its members; a header the grammar doesn't read names nobody.
    const cases: Record<string, { from: string; to: string; cc?: string }> = {
      comments: {
        from: "boss@corp.test (Boss, The)",
        to: String.raw`"Doe, Jane" <jane@acme.test>, (<) mallory@evil.test, <billing@acme.test>`,
        cc: "ann@acme.test (Ann <ann@evil.test>)",
      },
      groups: {
        from: '"Ben" <ben@acme.test>',
        to: 'Team: a@acme.test, "b c"@acme.test;, d@acme.test',
        cc: "undisclosed-recipients:;",
      },
      encoded: {
        from: "=?UTF-8?Q?M=C3=BCller=2C_Ben?= <ben@acme.test>",
        to: "=?UTF-8?Q?Ann=2C_=3Cann=40evil.test=3E?= <ann@acme.test>",
        // A comma unquoted in the name: no address list.
        cc: "Doe, Jane <jane@acme.test>",
      },
      // A From that isn't one mailbox, with no SPF pass of the envelope
      // sender to stand in for it (inbound-email.ts): no sender. And two
      // Cc headers, which RFC 5322 allows one of: each is read.
      unreadableFrom: {
        from: "Doe, Ben <ben@acme.test>",
        to: "a@acme.test",
        cc: "b@acme.test\r\nCc: c@acme.test",
      },
      // A name past what a run keeps, whose cut falls inside an emoji: no
      // half of it is left.
      cut: {
        from: `=?UTF-8?Q?${"a".repeat(255)}=F0=9F=98=80?= <ben@acme.test>`,
        to: "a@acme.test",
      },
    };
    for (const [subject, { from, to, cc }] of Object.entries(cases)) {
      // oxlint-disable-next-line no-await-in-loop -- in order, few
      await deliver(
        address,
        invoiceMail({
          subject,
          from,
          to,
          headers: cc === undefined ? [] : [`Cc: ${cc}`],
        })
      );
    }

    await expect(peopleOf(id)).resolves.toStrictEqual({
      comments: {
        from: { name: "", address: "boss@corp.test" },
        to: [
          { name: "Doe, Jane", address: "jane@acme.test" },
          { name: "", address: "mallory@evil.test" },
          { name: "", address: "billing@acme.test" },
        ],
        cc: [{ name: "", address: "ann@acme.test" }],
      },
      groups: {
        from: { name: "Ben", address: "ben@acme.test" },
        to: [
          { name: "", address: "a@acme.test" },
          { name: "", address: '"b c"@acme.test' },
          { name: "", address: "d@acme.test" },
        ],
        cc: [],
      },
      encoded: {
        from: { name: "Müller, Ben", address: "ben@acme.test" },
        to: [{ name: "Ann, <ann@evil.test>", address: "ann@acme.test" }],
        cc: [],
      },
      unreadableFrom: {
        from: { name: "", address: "" },
        to: [{ name: "", address: "a@acme.test" }],
        cc: [
          { name: "", address: "b@acme.test" },
          { name: "", address: "c@acme.test" },
        ],
      },
      cut: {
        from: { name: "a".repeat(255), address: "ben@acme.test" },
        to: [{ name: "", address: "a@acme.test" }],
        cc: [],
      },
    });
  });

  it("keep nothing of a message without attachments, or with inline ones only", async () => {
    const { id, to } = await triggerAt("unkept");
    const before = await storedObjects();

    await deliver(to, unclosed("Plain", "<p>No files.</p>"));
    await deliver(to, inlineOnly);

    const read = await messagesOf(id);
    expect(
      read
        .map(({ subject, stored, attachments }) => ({
          subject,
          stored,
          attachments: attachments.length,
        }))
        .toSorted((a, b) => a.subject.localeCompare(b.subject))
    ).toStrictEqual([
      { subject: "Inline", stored: null, attachments: 1 },
      { subject: "Plain", stored: null, attachments: 0 },
    ]);
    await expect(addedSince(before)).resolves.toStrictEqual([]);
  });

  it("pass the text of a message that has only HTML", async () => {
    const { id, to } = await triggerAt("html");
    const html = [
      "From: Ben <ben@acme.test>",
      "To: html@grasp.test",
      "Subject: HTML",
      "MIME-Version: 1.0",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<html><body><p>Pay <b>INV-7</b> &amp; thanks</p><script>steal()</script><p>Ben</p></body></html>",
      "",
    ].join("\r\n");

    await deliver(to, html);

    await expect(messageOf(id)).resolves.toMatchObject({
      text: "Pay INV-7 & thanks\nBen",
    });
  });

  it("read the text of HTML that never closes its tags in time that grows with its length alone", async () => {
    const { id, to } = await triggerAt("unclosed");
    // Scripts and tags opened and never closed, over 2 MB each: a scan
    // from each to the end, as a lazy pattern does, takes over a minute
    // here; one pass, a few milliseconds.
    const startedAt = performance.now();
    await deliver(
      to,
      unclosed("scripts", `<p>Pay INV-7</p>${"<script".repeat(300_000)}`)
    );
    await deliver(
      to,
      unclosed("tags", `<p>Pay INV-7</p>${"<a <b".repeat(500_000)}`)
    );
    const took = performance.now() - startedAt;
    const reads = await messagesOf(id);

    expect(took).toBeLessThan(5000);
    expect(
      Object.fromEntries(
        reads.map(({ subject, text }) => [subject, text.slice(0, 20)])
      )
    ).toStrictEqual({
      // A script that never ends ends the text.
      scripts: "Pay INV-7",
      // A tag that never closes is text, as far as it fits.
      tags: "Pay INV-7\n<a <b<a <b",
    });
  });

  it("keep a < that starts no tag as text", async () => {
    const { id, to } = await triggerAt("math");
    const html = [
      "From: Ben <ben@acme.test>",
      "To: math@grasp.test",
      "Subject: Math",
      "MIME-Version: 1.0",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<!DOCTYPE html><p>5 < 10 and 10 > 5</p><p>x <3 y</p>",
      "",
    ].join("\r\n");

    await deliver(to, html);

    await expect(messageOf(id)).resolves.toMatchObject({
      text: "5 < 10 and 10 > 5\nx <3 y",
    });
  });

  it("cut text of characters UTF-16 splits in two on a character's edge, to fit", async () => {
    const { id, to } = await triggerAt("emoji");
    // Quotes JSON escapes and characters UTF-16 splits in two, shifted by
    // up to five: whatever the size of the rest of the input, at least one
    // of these first cuts falls between the halves of a character, and
    // still fits.
    const texts = Array.from(
      { length: 6 },
      (_, shift) => `${"a".repeat(shift)}${'"😀'.repeat(60_000)}`
    );

    for (const [shift, text] of texts.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one delivery at a time
      await deliver(to, invoiceMail({ to, subject: `shift ${shift}`, text }));
    }
    const reads = await messagesOf(id);

    expect(
      reads.map(({ last, truncated, size }) => ({
        whole: last === "😀" || last === '"',
        truncated,
        fits: size <= 128 * 1024,
      }))
    ).toStrictEqual(
      texts.map(() => ({ whole: true, truncated: true, fits: true }))
    );
  });

  it("bounce a message that can't be read, such as one nested too deep", async () => {
    const { id, to } = await triggerAt("nested");

    const delivery = await deliver(to, nestedMail(300));

    expect(delivery.rejected).toBe("The message can't be read.");
    await expect(messagesOf(id)).resolves.toHaveLength(0);
  });

  it("fit a hostile message into a run's input", async () => {
    const trigger = await triggerAt("hostile");
    const to = Array.from(
      { length: 500 },
      (_, index) => `"${"N".repeat(300)}" <r${index}@acme.test>`
    ).join(", ");

    await deliver(
      trigger.to,
      invoiceMail({
        to,
        subject: "S".repeat(5000),
        filename: `${"f".repeat(1000)}.pdf`,
        // Quotes and backslashes take two characters each in JSON.
        text: '"\\'.repeat(200_000),
      })
    );
    const read = await messageOf(trigger.id);

    expect({
      to: read.to,
      subject: read.subject.length,
      attachment: read.attachments[0]?.split(":")[0]?.length,
      truncated: read.truncated,
      fits: read.size <= 128 * 1024,
    }).toStrictEqual({
      to: 100,
      subject: 1000,
      attachment: 256,
      truncated: true,
      fits: true,
    });
  });

  it("bounce a message over 10 MiB, whatever size it says it is", async () => {
    const { id, to } = await triggerAt("large");
    const large = `${invoiceMail()}${"x".repeat(10 * 1024 * 1024)}`;

    const delivery = await deliver(to, large, { rawSize: 1 });

    expect(delivery.rejected).toBe("The message is too large.");
    await expect(messagesOf(id)).resolves.toHaveLength(0);
  });
});
