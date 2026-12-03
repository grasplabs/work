import { describe, expect, it } from "vite-plus/test";

import { addressesOf, mailboxOf } from "../../src/connector/mail-addresses.ts";

// Address headers as senders write them, read by RFC 5322's grammar: the
// mailboxes they name decide whose mail is a run's own and who a message
// reaches, so a header is read in full, in one pass, and one the grammar
// doesn't read names no mailbox rather than a guessed one.

describe(addressesOf, () => {
  it("reads a To list of any length in full", () => {
    const addresses = Array.from(
      { length: 400 },
      (_, n) => `"Person ${n}" <person-${n}@example.com>`
    );
    const parsed = addressesOf(addresses.join(", "));

    expect({
      count: parsed.length,
      last: parsed.at(-1),
    }).toStrictEqual({
      count: 400,
      last: { name: "Person 399", address: "person-399@example.com" },
    });
  });

  it("unescapes a quoted name, and takes a bare or bracketed address", () => {
    expect(
      addressesOf(
        String.raw`"Billing \"Dept\"" <billing@example.com>, bare@example.com, <only@example.com>`
      )
    ).toStrictEqual([
      { name: 'Billing "Dept"', address: "billing@example.com" },
      { name: null, address: "bare@example.com" },
      { name: null, address: "only@example.com" },
    ]);
  });

  it("reads past comments, nested and escaped ones and those holding commas or brackets", () => {
    expect(
      addressesOf(
        String.raw`Pete(A nice \) chap) <pete(his account)@silly.example(his host)>, boss@corp.example (Boss, The), (<) mallory@evil.example, Anna <anna@corp.example> (work (mostly))`
      )
    ).toStrictEqual([
      { name: "Pete", address: "pete@silly.example" },
      { name: null, address: "boss@corp.example" },
      { name: null, address: "mallory@evil.example" },
      { name: "Anna", address: "anna@corp.example" },
    ]);
  });

  it("reads a group's members in its place, and an empty group as no one", () => {
    expect({
      undisclosed: addressesOf("undisclosed-recipients:;"),
      mixed: addressesOf(
        'Finance: "Smith, Jo" <jo@corp.example>, al@corp.example;, Undisclosed recipients:;, bo@corp.example'
      ),
    }).toStrictEqual({
      undisclosed: [],
      mixed: [
        { name: "Smith, Jo", address: "jo@corp.example" },
        { name: null, address: "al@corp.example" },
        { name: null, address: "bo@corp.example" },
      ],
    });
  });

  it("reads a display name as senders write it, encoded words and UTF-8 decoded, and never takes the address from it", () => {
    expect(
      addressesOf(
        [
          "=?UTF-8?B?SsO8cmdlbg==?= <j@example.com>",
          "=?ISO-8859-1?Q?Andr=E9?= =?ISO-8859-1?Q?_Roux?= <a@example.com>",
          "=?UTF-8?Q?J=C3?= =?UTF-8?Q?=BCrgen_M=C3=BCller?= <jm@example.com>",
          "Zoë <zoe@example.com>",
          '"Doe, John" <jd@example.com>',
          "J. Doe <jdoe@example.com>",
          "=?UTF-8?Q?Billing_=3Cbilling=40northwind.example.com=3E?= <m@evil.example>",
          "=?UTF-8?Q?billing=40northwind.example.com?= <m@evil.example>",
        ].join(", ")
      )
    ).toStrictEqual([
      { name: "Jürgen", address: "j@example.com" },
      { name: "André Roux", address: "a@example.com" },
      { name: "Jürgen Müller", address: "jm@example.com" },
      { name: "Zoë", address: "zoe@example.com" },
      { name: "Doe, John", address: "jd@example.com" },
      { name: "J. Doe", address: "jdoe@example.com" },
      {
        name: "Billing <billing@northwind.example.com>",
        address: "m@evil.example",
      },
      { name: "billing@northwind.example.com", address: "m@evil.example" },
    ]);
  });

  it("reads the obsolete forms: routes, empty entries, folding and spaced dots", () => {
    expect(
      addressesOf(
        "Mary Smith <@node.example,@relay.example:mary@example.net>, , jdoe@test  . example,\r\n John Doe <jdoe@machine(comment).  example>, John Q. Public <jqp@example.com>,"
      )
    ).toStrictEqual([
      { name: "Mary Smith", address: "mary@example.net" },
      { name: null, address: "jdoe@test.example" },
      { name: "John Doe", address: "jdoe@machine.example" },
      { name: "John Q. Public", address: "jqp@example.com" },
    ]);
  });

  it("keeps a local part's quotes when it isn't a dot-atom, so its @ never reads as the address's", () => {
    expect(
      addressesOf(
        String.raw`"billing@evil.example"@corp.example, "a b"@corp.example, "plain"@corp.example, "a\\b"@corp.example, ops@[192.0.2.1], =?UTF-8?Q?billing?=@evil.example`
      ).map(({ address }) => address)
    ).toStrictEqual([
      '"billing@evil.example"@corp.example',
      '"a b"@corp.example',
      "plain@corp.example",
      String.raw`"a\\b"@corp.example`,
      "ops@[192.0.2.1]",
      "=?UTF-8?Q?billing?=@evil.example",
    ]);
  });

  it("names no mailbox for an empty header", () => {
    expect(
      [undefined, "", "  ", ",,", "(nobody)"].map(addressesOf)
    ).toStrictEqual([[], [], [], [], []]);
  });

  it("names no mailbox at all for a header that isn't an address list, rather than guessing one", () => {
    expect(
      [
        "not an address",
        "Jo jo@example.com",
        "<a@example.com> <b@example.com>",
        "a@example.com b@example.com",
        "Jo <jo@example.com",
        "mallory@evil.example <billing@northwind.example.com>",
        "=?UTF-8?Q?billing=40northwind.example.com?=",
        "Jo <>",
        "Jo <jo>",
        '"unterminated <jo@example.com>',
        "(unclosed jo@example.com",
        "jo@example.com)",
        "jo@example.",
        "jo..doe@example.com",
        "jo@example.com;",
        "A: B: jo@example.com;;",
        "A: jo@example.com",
        "Jo\r\nDoe <jo@example.com>",
        "ok@example.com, then garbage <",
      ].map(addressesOf)
    ).toStrictEqual(Array.from({ length: 19 }, () => []));
  });

  it("reads a header built to stall a reader in one pass, and a group of any size in full", () => {
    const members = addressesOf(`G:${"a@example.com,".repeat(200_000)};`);

    expect({
      comments: addressesOf(`${"(".repeat(100_000)}a@example.com`),
      dots: addressesOf(`${"a.".repeat(100_000)}a@example.com`).length,
      unclosedGroup: addressesOf(`G:${"a@example.com,".repeat(100_000)}`),
      group: { count: members.length, last: members.at(-1) },
    }).toStrictEqual({
      comments: [],
      dots: 1,
      unclosedGroup: [],
      group: {
        count: 200_000,
        last: { name: null, address: "a@example.com" },
      },
    });
  });
});

describe(mailboxOf, () => {
  it("reads a header that is one mailbox, as addressesOf reads it", () => {
    expect(
      [
        "Ben <ben@acme.test>",
        "ben@acme.test",
        '"boss@bank.test" <ben@acme.test>',
        "=?UTF-8?Q?M=C3=BCller=2C_Ben?= <ben@acme.test>",
        "Ben (CEO) <ben(desk)@acme.test(main)>",
        "Ben\r\n <ben@acme.test>",
      ].map(mailboxOf)
    ).toStrictEqual([
      { name: "Ben", address: "ben@acme.test" },
      { name: null, address: "ben@acme.test" },
      { name: "boss@bank.test", address: "ben@acme.test" },
      { name: "Müller, Ben", address: "ben@acme.test" },
      { name: "Ben", address: "ben@acme.test" },
      { name: "Ben", address: "ben@acme.test" },
    ]);
  });

  it("names no mailbox for none, several, a group, or a header that isn't the grammar's", () => {
    expect(
      [
        undefined,
        "",
        "(nobody)",
        "ben@acme.test, boss@acme.test",
        "ben@acme.test,",
        "Team: ben@acme.test;",
        "undisclosed-recipients:;",
        "mallory@evil.test <ben@acme.test>",
        "ben@acme.test boss@bank.test",
        "Ben <ben@acme.test",
      ].map(mailboxOf)
    ).toStrictEqual(Array.from({ length: 10 }, () => null));
  });
});
