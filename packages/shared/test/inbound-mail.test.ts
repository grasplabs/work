import { describe, expect, it } from "vite-plus/test";

import { clientIdProblem } from "../src/deployer/client-id.ts";
import { mailInboxSchema } from "../src/deployment-config.ts";
import { toBase32 } from "../src/encoding.ts";
import {
  inboundRecipientOf,
  teammateRecipientOf,
  taggedAddress,
  tokenMarkers,
  tokenTag,
  tokenTagPattern,
} from "../src/inbound-mail.ts";
import { organizationInbox } from "../src/names.ts";
import { newClientIdSchema } from "../src/router.ts";

// Every address the platform makes at an organization's inbox fits RFC
// 5321's 64 characters before the `@`, by construction: the longest id a
// new organization may take, with a `+` and the longest tag the platform
// makes itself, is exactly that.

/** The part of `address` before its `@`. */
const localPart = (address: string): string =>
  address.slice(0, address.indexOf("@"));

describe("an organization's inbox", () => {
  it("keeps a managed address separate from workflow tags", () => {
    expect(
      [
        "Nova@ACME-4821.graspmail.com",
        "nova+x@acme-4821.graspmail.com",
        "nova@acme-123.graspmail.com",
      ].map(teammateRecipientOf)
    ).toStrictEqual([
      {
        handle: "nova",
        organization: "acme",
        number: "4821",
        address: "nova@acme-4821.graspmail.com",
      },
      undefined,
      undefined,
    ]);
  });

  it("fits a run's reply tag and a trigger's address exactly within 64 characters at the longest id a new organization may take", () => {
    const longest = "a".repeat(35);
    const inbox = organizationInbox(longest, "production");
    const token = new Uint8Array(16).fill(255);

    const reply = taggedAddress(inbox, tokenTag(tokenMarkers.reply, token));
    const random = taggedAddress(inbox, tokenTag(tokenMarkers.trigger, token));

    expect({
      longestTaken: newClientIdSchema.safeParse(longest).success,
      oneLonger: clientIdProblem(`${longest}a`),
      reply: localPart(reply).length,
      random: localPart(random).length,
      replyShape: tokenTagPattern(tokenMarkers.reply).test(
        reply.slice(36, reply.indexOf("@"))
      ),
    }).toStrictEqual({
      longestTaken: true,
      oneLonger: "Keep it to 35 characters at most.",
      reply: 64,
      random: 64,
      replyShape: true,
    });
  });

  it("is never a mailbox every domain is expected to have", () => {
    expect(
      [
        "postmaster",
        "abuse",
        "hostmaster",
        "mailer-daemon",
        "webmaster",
        "noreply",
        "no-reply",
      ].map((id) => newClientIdSchema.safeParse(id).success)
    ).toStrictEqual(Array.from({ length: 7 }, () => false));
  });

  it("is set on an install only as one every platform address fits beside", () => {
    expect(
      [
        `${"g".repeat(35)}@mail.corp.test`,
        `${"g".repeat(36)}@mail.corp.test`,
        "Grasp@mail.corp.test",
        "grasp+x@mail.corp.test",
      ].map((inbox) => mailInboxSchema.safeParse(inbox).success)
    ).toStrictEqual([true, false, false, false]);
  });
});

describe("a recipient, read by the rule", () => {
  it("names an inbox and a tag only in printable ASCII, so no other spelling lower-cases into one", () => {
    expect({
      kelvin: inboundRecipientOf("Kcme@joingrasp.email"),
      space: inboundRecipientOf("acme +x@joingrasp.email"),
      plain: inboundRecipientOf("ACME+Invoices@JoinGrasp.email."),
    }).toStrictEqual({
      kelvin: undefined,
      space: undefined,
      plain: { inbox: "acme@joingrasp.email", tag: "invoices" },
    });
  });
});

/** `value`'s UTF-8 bytes in base32. */
const base32Of = (value: string) => toBase32(new TextEncoder().encode(value));

describe("base32", () => {
  it("spells bytes as RFC 4648 does, in lower case and without padding", () => {
    expect(
      ["", "f", "fo", "foo", "foob", "fooba", "foobar"].map(base32Of)
    ).toStrictEqual([
      "",
      "my",
      "mzxq",
      "mzxw6",
      "mzxw6yq",
      "mzxw6ytb",
      "mzxw6ytboi",
    ]);
  });
});
