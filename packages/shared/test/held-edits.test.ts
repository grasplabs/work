import { describe, expect, it } from "vite-plus/test";

import { chatHeldDecisionSchema } from "../src/chat.ts";
import { editedInput, heldEditsSchema } from "../src/held-edits.ts";

// A forged approval can mix legitimate corrections with changes to
// dispatch, recipients, connection or file metadata, or smuggle an object
// into a field displayed as text. Refuse the whole decision in each case.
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
