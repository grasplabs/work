import { describe, expect, it } from "vite-plus/test";

import { syncContentResultSchemaOf } from "../../src/connector/brain-content.ts";
import {
  eventAbout,
  fitContents,
  mailAbout,
} from "../../src/connector/brain-item.ts";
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
  fromName: "Buyer",
  link: null,
  bodyLength: content.text.length,
  to: ["sales@example.test"],
  automated: false,
};
const meeting = {
  title: "Meeting",
  at: about.at,
  end: null,
  allDay: false,
  html: false,
  bodyLength: content.text.length,
  organizer: null,
  attendees: [],
  myResponse: "pending",
  pending: true,
  location: null,
  joinUrl: null,
  eventUrl: null,
};
const answer = (entry: unknown) =>
  syncContentResultSchemaOf([id]).safeParse({
    resultType: "complete",
    contents: [entry],
  }).success;

describe("sync content answers", () => {
  it("distinguishes lost access from a skipped or changed version", () => {
    const unavailable = { id, content: null, unavailable: true };
    expect(fitContents([id], [unavailable], maxContentBytes)).toStrictEqual([
      unavailable,
    ]);
    expect(answer(unavailable)).toBeTruthy();
    expect(answer({ ...unavailable, content })).toBeFalsy();
    expect(answer({ ...unavailable, version: "1" })).toBeFalsy();
    expect(answer({ ...unavailable, moved: true })).toBeFalsy();
  });

  it.each([
    ["Feedback-ID", "campaign"],
    ["X-Auto-Response-Suppress", "All"],
    ["X-Auto-Response-Suppress", "AutoReply"],
    ["X-Auto-Response-Suppress", "OOF, RN"],
    ["X-MC-User", "a"],
    ["X-Campaign-Id", "a"],
    ["Return-Path", "<bounce+123@example.test>"],
    ["Return-Path", "<list+alice=company.test@example.test>"],
  ])("recognises automated delivery via %s", (name, value) => {
    const mail = { ...about, at: Date.parse(about.at) };
    expect(mailAbout(mail, [{ name, value }])).toMatchObject({
      automated: true,
    });
  });

  it.each([
    ["X-Auto-Response-Suppress", "None"],
    ["X-Auto-Response-Suppress", "  "],
    ["Return-Path", "<alice@example.test>"],
    ["Return-Path", "<SRS0=abc=def=example.test=alice@forward.test>"],
    ["Return-Path", "SRS1=hash=domain=alice@forward.test"],
    ["Return-Path", "<bounces+SRS=alice=company.test@forward.test>"],
    ["Return-Path", "<alice+caf_=bob=company.test@forward.test>"],
  ])("keeps personal mail with %s %s", (name, value) => {
    expect(
      mailAbout({ ...about, at: Date.parse(about.at) }, [{ name, value }])
    ).toMatchObject({ automated: false });
  });

  it.each([
    "X-SES-Outgoing",
    "X-SG-EID",
    "X-Mailgun-Sid",
    "X-Postmark-Message-Id",
  ])("treats %s as a delivery hint even for personal replies", (name) => {
    const mail = { ...about, at: Date.parse(about.at) };
    const service = { name, value: "abc" };
    const facts = mailAbout(mail, [service]);
    expect(facts).toMatchObject({ automated: false, viaService: true });
    expect(answer({ id, content, about: facts })).toBeTruthy();
    expect(
      mailAbout(mail, [
        service,
        { name: "Auto-Submitted", value: "auto-replied" },
      ])
    ).toMatchObject({ automated: true });
  });

  it.each([
    ["2026-12-01T09:30:00-01:00", "2026-12-01T10:30:00.000Z"],
    ["2026-12-01T12:00:00+02:00", null],
    ["2026-12-01T11:30:00+02:00", null],
  ])(
    "keeps a meeting's UTC end only when %s follows its start",
    (end, expected) => {
      const event = { ...meeting, at: "2026-12-01T11:00:00+01:00", end };
      const fitted = fitContents(
        [id],
        [{ id, content, about: event }],
        maxContentBytes
      );
      expect(fitted).toStrictEqual([
        { id, content, about: { ...meeting, end: expected } },
      ]);
      expect(answer(fitted?.[0])).toBeTruthy();
    }
  );

  it("keeps a meeting and the first attendees that fit its facts budget", () => {
    const attendees = Array.from({ length: 80 }, (_, i) => ({
      name: "李".repeat(900),
      address: `person${i}@example.test`,
      response: null,
    }));
    const [entry] =
      fitContents(
        [id],
        [{ id, content, about: { ...meeting, attendees, selfAuthored: true } }],
        maxContentBytes
      ) ?? [];
    expect(answer(entry)).toBeTruthy();
    const kept =
      entry?.about && "attendees" in entry.about ? entry.about.attendees : [];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(attendees.length);
    expect(entry?.about).toStrictEqual({
      ...meeting,
      selfAuthored: false,
      attendees: attendees.slice(0, kept.length),
    });
    expect(
      eventAbout({
        ...meeting,
        at: Date.parse(meeting.at),
        end: Number.NaN,
        myResponse: "needsAction",
        selfAuthored: true,
        attendees,
      })
    ).toStrictEqual(entry?.about);
  });

  it("takes only bounded mail and event facts with text", () => {
    expect(answer({ id, content, about })).toBeTruthy();
    expect(answer({ id, content, about: meeting })).toBeTruthy();
    for (const invalid of [
      { ...meeting, myResponse: "tentativelyAccepted" },
      {
        ...meeting,
        attendees: [{ name: "Ann", address: "Ann@acme.test", response: null }],
      },
      { ...meeting, eventUrl: "x".repeat(2049) },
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
    { ...meeting, at: "9999-12-31T23:00:00-02:00" },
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

  it("keeps a complete body after a truncated title without cutting a character", () => {
    const body = "📨";
    const text = { type: "text", text: `From: someone\n\n${body}` };
    const mail = {
      ...about,
      title: `${"x".repeat(1023)}${body}`,
      bodyLength: body.length,
    };
    const fitted = fitContents(
      [id],
      [{ id, content: text, about: mail }],
      maxContentBytes
    );
    expect(fitted?.[0]?.about).toMatchObject({
      title: "x".repeat(1023),
      bodyLength: 2,
    });
    expect(answer(fitted?.[0])).toBeTruthy();
    for (const bodyLength of [-1, 1, text.text.length + 1]) {
      const invalid = { id, content: text, about: { ...about, bodyLength } };
      expect(answer(invalid)).toBeFalsy();
      expect(fitContents([id], [invalid], maxContentBytes)).toStrictEqual([
        { id, content: text },
      ]);
    }
  });

  it("takes HTML mail facts only with separately supplied headers and no precomputed text length", () => {
    const html = {
      type: "file",
      contentType: "text/html",
      base64: btoa("<p>Reply</p>"),
    };
    const mail = { ...about, bodyLength: 0 };
    const withHeaders = { ...html, headers: "From: Buyer" };
    expect(answer({ id, content: html, about: mail })).toBeFalsy();
    expect(answer({ id, content: withHeaders, about })).toBeFalsy();
    expect(answer({ id, content: withHeaders, about: mail })).toBeTruthy();
    expect(
      answer({ id, content: withHeaders, about: { ...meeting, bodyLength: 0 } })
    ).toBeFalsy();
    expect(
      answer({
        id,
        content: { ...withHeaders, contentType: "application/pdf" },
      })
    ).toBeFalsy();
  });

  it("keeps searchable text when the serialized facts exceed the listing budget", () => {
    const mail = {
      ...about,
      to: Array.from({ length: 50 }, () => "é".repeat(1024)),
    };
    const entry = { id, content, about: mail };
    expect(mailAbout({ ...mail, at: Date.parse(mail.at) }, [])).toBeUndefined();
    expect(answer(entry)).toBeFalsy();
    expect(fitContents([id], [entry], maxContentBytes)).toStrictEqual([
      { id, content },
    ]);
  });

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
