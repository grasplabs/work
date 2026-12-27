import { describe, expect, it } from "vite-plus/test";

import { chatHeldDecisionSchema } from "../src/chat-held.ts";
import { confirmActionSchema } from "../src/held-actions.ts";
import { editedInput, heldEditsSchema } from "../src/held-edits.ts";

// A forged decision could change the dispatch target, replace an unrelated
// field called "to", inject a mail header, erase a required recipient or
// discard Graph metadata by replacing a whole object. Reject the entire
// batch before sending, including when mixed with a legitimate text edit.
const approval = {
  id: "80d88748-8575-42ec-b69f-bd7f6d280b39",
  decision: "approve",
  inputHash: "a".repeat(64),
};
const subject = { path: ["message", "subject"], text: "Revised" };

describe("a chat approval with edits", () => {
  it("changes just the named text, preserving recipients and body format", () => {
    const message = {
      subject: "Draft",
      to: ["ben@example.com"],
      body: { contentType: "Text", content: "Hi" },
    };
    const edits = heldEditsSchema.parse([
      subject,
      { path: ["message", "body", "content"], text: "Hi\nBen" },
    ]);
    expect(editedInput(JSON.stringify({ message }), edits)).toBe(
      JSON.stringify({
        message: {
          ...message,
          subject: "Revised",
          body: { contentType: "Text", content: "Hi\nBen" },
        },
      })
    );
  });

  it.each([
    { path: ["connectionId"], text: "other" },
    { path: ["tool"], text: "other" },
    { path: ["message", "to", "0"], text: "eve@example.com" },
    { path: ["message", "body", "contentType"], text: "HTML" },
    { path: ["attachments", "0", "title"], text: "other" },
    { path: ["__proto__", "title"], text: "other" },
    { path: ["message.subject"], text: "other" },
    { path: ["body"], text: { content: "other" } },
    { path: ["title"], text: "other", action: "other" },
    subject,
  ])("rejects the whole approval with $path", (edit) => {
    expect(
      chatHeldDecisionSchema.safeParse({ ...approval, edits: [subject, edit] })
        .success
    ).toBeFalsy();
  });

  it("requires an existing string at every approved path", () => {
    const edits = heldEditsSchema.parse([
      subject,
      { path: ["body"], text: "Hello" },
    ]);
    expect(
      editedInput('{"message":{"subject":"Draft"},"body":{}}', edits)
    ).toBeUndefined();
    expect(
      editedInput('{"message":{"subject":"Draft"}}', edits)
    ).toBeUndefined();
  });
});

const ben = "ben@example.com";
const jo = "jo@example.com";
const graph = (address: string) => ({ emailAddress: { address } });
const confirmation = {
  id: approval.id,
  inputHash: approval.inputHash,
  capability: "capability",
  person: {
    userId: "person",
    role: "user",
    staff: false,
    email: ben,
    accounts: [],
  },
};
const to = { path: ["to"], emails: [jo] };
describe("recipient edits on a held call", () => {
  it("carries Graph and text changes across both approval schemas without changing other fields", () => {
    const edits = [
      subject,
      { path: ["message", "toRecipients"], emails: [jo, ben] },
    ];
    const decision = chatHeldDecisionSchema.parse({ ...approval, edits });
    if (decision.decision !== "approve") {
      throw new Error("Expected an approval");
    }
    const request = confirmActionSchema.parse({
      ...confirmation,
      edits: decision.edits,
    });
    const message = {
      subject: "Draft",
      toRecipients: [graph(ben)],
      ccRecipients: [graph(jo)],
      bccRecipients: [],
      replyTo: [graph(ben)],
    };
    expect(editedInput(JSON.stringify({ message }), request.edits ?? [])).toBe(
      JSON.stringify({
        message: {
          ...message,
          subject: "Revised",
          toRecipients: [graph(jo), graph(ben)],
        },
      })
    );
  });

  it("preserves scalar and list shapes and leaves other addresses alone", () => {
    const input = {
      to: ben,
      cc: [jo],
      bcc: [],
      attendees: [graph(ben)],
      body: "Original",
    };
    expect(editedInput(JSON.stringify(input), [to])).toBe(
      JSON.stringify({ ...input, to: jo })
    );
    expect(
      editedInput(JSON.stringify({ to: [ben] }), [
        { path: ["to"], emails: [jo, ben] },
      ])
    ).toBe(JSON.stringify({ to: [jo, ben] }));
  });

  it("accepts a 254-character address and rejects one more character", () => {
    const address = `${"a".repeat(64)}@${"b".repeat(62)}.${"c".repeat(62)}.${"d".repeat(60)}.co`;
    expect(address).toHaveLength(254);
    expect(
      editedInput(JSON.stringify({ to: [ben] }), [{ ...to, emails: [address] }])
    ).toBe(JSON.stringify({ to: [address] }));
    expect(
      editedInput(JSON.stringify({ to: [ben] }), [
        { ...to, emails: [`${address}m`] },
      ])
    ).toBeUndefined();
  });

  it.each([
    [{ ...to, path: ["cc"] }],
    [{ ...to, path: ["bcc"] }],
    [{ ...to, path: ["attendees"] }],
    [{ ...to, path: ["message", "ccRecipients"] }],
    [{ ...to, path: ["message", "bccRecipients"] }],
    [{ ...to, emails: [`${ben}\r\nBcc: ${jo}`] }],
    [{ ...to, emails: Array.from({ length: 51 }, () => ben) }],
    [{ path: ["to"], emails: [] }],
    [{ path: ["message", "toRecipients"], emails: [] }],
    [{ path: ["to"], emails: ["ben"] }],
    [{ path: ["to"], emails: [graph(ben)] }],
    [{ path: ["to"], text: jo }],
    [{ ...to, text: jo }],
    [{ ...to, path: ["body"] }],
    [{ ...to, path: ["message", "replyTo"] }],
    [{ ...to, path: ["message", "toRecipients", "emailAddress", "address"] }],
    [{ ...to, path: ["options", "to"] }],
    [{ ...to, path: ["__proto__", "to"] }],
    [to, to],
  ])(
    "rejects forged recipient batches at both boundaries (%#)",
    (...invalid) => {
      const edits = [subject, ...invalid];
      expect(
        chatHeldDecisionSchema.safeParse({ ...approval, edits }).success
      ).toBeFalsy();
      expect(
        confirmActionSchema.safeParse({ ...confirmation, edits }).success
      ).toBeFalsy();
    }
  );

  it.each([
    {},
    { to: null },
    { to: 123 },
    { to: "folder" },
    { to: [] },
    { to: [graph(ben)] },
    { to: [ben, graph(ben)] },
    { to: [{ emailAddress: { address: ben, name: "Ben" } }] },
    { to: [{ ...graph(ben), type: "required" }] },
    { to: [[ben]] },
  ])(
    "refuses missing, ambiguous or enriched recipients without applying the other edit (%#)",
    (input) => {
      expect(
        editedInput(JSON.stringify({ ...input, subject: "Original" }), [
          { path: ["subject"], text: "Revised" },
          to,
        ])
      ).toBeUndefined();
    }
  );

  it.each(
    [
      [],
      [ben],
      ben,
      [graph(ben), jo],
      [{ emailAddress: { address: ben, name: "Ben" } }],
    ].map((value) => ({ value }))
  )(
    "rejects a Graph field without an existing list of plain Graph recipients (%#)",
    ({ value }) => {
      expect(
        editedInput(JSON.stringify({ message: { toRecipients: value } }), [
          { path: ["message", "toRecipients"], emails: [jo] },
        ])
      ).toBeUndefined();
    }
  );

  it("does not turn a single address into a list or add a missing Graph property", () => {
    expect(
      editedInput(JSON.stringify({ to: ben }), [{ ...to, emails: [ben, jo] }])
    ).toBeUndefined();
    expect(
      editedInput('{"message":{}}', [
        { path: ["message", "toRecipients"], emails: [jo] },
      ])
    ).toBeUndefined();
  });
});
