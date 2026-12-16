import { describe, expect, it } from "vite-plus/test";

import { syncContentResultSchemaOf } from "../../src/connector/brain-content.ts";
import { fitContents, mailAbout } from "../../src/connector/brain-item.ts";
import { maxContentBytes } from "../../src/connector/content.ts";

const id = "message";
const content = { type: "text", text: "Review" };
const about = {
  at: "2026-12-01T10:00:00.000Z",
  title: "Review",
  thread: "thread",
  sent: null,
  inInbox: true,
  category: null,
  from: "buyer@example.test",
  to: ["sales@example.test"],
  automated: false,
};
const answer = (entry: unknown) =>
  syncContentResultSchemaOf([id]).safeParse({
    resultType: "complete",
    contents: [entry],
  }).success;

describe("mail and event content answers", () => {
  it.each([
    ["Feedback-ID", "campaign"],
    ["X-Auto-Response-Suppress", "All"],
    ["X-SES-Outgoing", "abc"],
    ["X-SG-EID", "a"],
    ["X-Mailgun-Sid", "a"],
    ["X-Postmark-Message-Id", "a"],
    ["X-MC-User", "a"],
    ["X-Campaign-Id", "a"],
    ["Return-Path", "<bounce+123@example.test>"],
    ["Return-Path", "<list+alice=company.test@example.test>"],
  ])("recognises automated delivery via %s", (name, value) => {
    const mail = { ...about, at: Date.parse(about.at) };
    expect(mailAbout(mail, [{ name, value }])).toMatchObject({
      automated: true,
    });
    expect(
      mailAbout(mail, [{ name: "Return-Path", value: "<alice@example.test>" }])
    ).toMatchObject({ automated: false });
  });

  it("takes only bounded mail and event facts with text", () => {
    expect(answer({ id, content, about })).toBeTruthy();
    for (const invalid of [
      { ...about, extra: true },
      { ...about, pending: true },
      { ...about, at: "today" },
      { ...about, to: Array.from({ length: 51 }, () => "a@example.test") },
      { ...about, to: ["A@example.test"] },
      { ...about, thread: "x".repeat(1025) },
    ]) {
      expect(answer({ id, content, about: invalid })).toBeFalsy();
    }
    expect(answer({ id, content: null, about })).toBeFalsy();
    expect(
      answer({
        id,
        content: { type: "file", contentType: "text/plain", base64: "YQ==" },
        about,
      })
    ).toBeFalsy();
  });

  it.each([
    { ...about, at: "2016-12-31T23:59:60Z" },
    { ...about, to: ["İ".repeat(513)] },
    { title: "Meeting", pending: true, at: "9999-12-31T23:00:00-02:00" },
  ])(
    "keeps every text and normalises valid facts when one item's facts do not fit (%#)",
    (invalid) => {
      const ids = Array.from({ length: 50 }, (_, index) => String(index));
      const mail = {
        ...about,
        at: "2026-12-01T11:00:00+01:00",
        from: "Buyer@Example.test",
        to: ["Sales@Example.test"],
      };
      const entries = ids.map((key, index) => ({
        id: key,
        content,
        about: index === 1 ? invalid : mail,
      }));
      const read = syncContentResultSchemaOf(ids).parse({
        resultType: "complete",
        contents: fitContents(ids, entries, maxContentBytes),
      });
      expect(read.contents).toStrictEqual(
        ids.map((key, index) =>
          index === 1 ? { id: key, content } : { id: key, content, about }
        )
      );
    }
  );

  it("charges facts to the same byte budget in the isolate and at connect", () => {
    const entry = { id, content, about };
    const bytes = new TextEncoder().encode(JSON.stringify(content)).length;
    expect(fitContents([id], [entry], bytes)).toStrictEqual([
      { id, content: null },
    ]);
    expect(fitContents([id], [entry], maxContentBytes)).toStrictEqual([entry]);
    const full = { type: "text", text: "x".repeat(maxContentBytes - 50) };
    expect(answer({ id, content: full })).toBeTruthy();
    expect(answer({ id, content: full, about })).toBeFalsy();
  });
});
