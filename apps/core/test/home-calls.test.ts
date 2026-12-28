import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  latestOf,
  sendInThread,
  freeSlotsOf,
  isTaken,
  lookupInputOf,
  recipientsOf,
} from "../src/home/calls.ts";
import { carriesFromTheirs } from "../src/home/drafts.ts";
import { workingDayAfter } from "../src/organization/company-day.ts";
import { ownGmail, reachingOthers } from "./home-mail-harness.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi, outcome } from "./sign-in.ts";

// What Home works out itself rather than ask a model (home/calls.ts,
// home/drafts.ts): who a reply reaches, when the person is free, what a
// lookup asks and whether a draft says what isn't its card's to say. The
// ways it can fail: a reply reaches someone who wasn't on the message, or
// leaves out the one it asks to answer; a taken time is offered, or one at
// night; a tool is called with an input nobody gave; one client's figure
// reaches another.

const idp = mockIdp();

describe("a reply with attachments", () => {
  it(
    "binds the attachments to the same press even when a retry changes the file",
    { timeout: 60_000 },
    async () => {
      await reachingOthers(true);
      const person = await signedInApi(idp, "user");
      const gmail = await ownGmail(person);
      const suite = {
        provider: "google",
        connectionId: connectionIdSchema.parse(gmail.connectionId),
        mailbox: gmail.mailbox,
      } as const;
      const thread = "invoice";
      const from = "bob@customer.test";
      await gmail.receive({
        thread,
        from,
        subject: "Invoice",
        body: "Did you pay?",
        ago: 1,
      });
      const latest = await latestOf(
        env,
        person.userId,
        suite,
        thread,
        new Set([suite.mailbox])
      );
      const send = async (content: string) => {
        const bytes = new Uint8Array(new TextEncoder().encode(content));
        const sha256 = await sha256HexOfBytes(bytes);
        return await outcome(
          sendInThread(env, person.userId, suite, {
            latest,
            thread,
            recipients: { to: [from], cc: [], bcc: [] },
            body: "Attached.",
            attempt: 0,
            files: {
              entries: [
                {
                  name: "notes.txt",
                  type: "text/plain",
                  size: bytes.length,
                  sha256,
                },
              ],
              bytes: { [sha256]: bytes },
            },
          })
        );
      };
      expect([
        await send("Paid"),
        await send("Paid"),
        await send("Changed"),
      ]).toStrictEqual(["ok", "ok", "connect.idempotency_conflict"]);
      await expect(gmail.sent()).resolves.toHaveLength(1);
    }
  );
});

const own = new Set(["sam@acme.test"]);
const message = {
  own: false,
  from: "bob@customer.test",
  replyTo: [],
  to: ["sam@acme.test", "ann@customer.test"],
  cc: ["cleo@customer.test", "bob@customer.test"],
};
const alone = { all: false, introduced: false };

describe("who a reply reaches", () => {
  it("is its sender, everyone on it, whom it asks to answer, or the people introduced, never the person themself", () => {
    expect({
      sender: recipientsOf(message, own, alone),
      everyone: recipientsOf(message, own, { ...alone, all: true }),
      askedFor: recipientsOf(
        { ...message, replyTo: ["desk@customer.test"] },
        own,
        alone
      ),
      introduced: recipientsOf(message, own, {
        all: true,
        introduced: true,
      }),
      nobody: recipientsOf({ ...message, from: null }, own, alone),
      afterTheirOwn: recipientsOf(
        { ...message, own: true, from: "sam@acme.test", replyTo: [] },
        own,
        { ...alone, all: true }
      ),
      toThemself: recipientsOf(
        { ...message, own: true, from: "sam@acme.test", to: ["sam@acme.test"] },
        own,
        alone
      ),
    }).toStrictEqual({
      sender: { to: ["bob@customer.test"], cc: [], bcc: [] },
      everyone: {
        to: ["bob@customer.test", "ann@customer.test"],
        cc: ["cleo@customer.test"],
        bcc: [],
      },
      askedFor: { to: ["desk@customer.test"], cc: [], bcc: [] },
      introduced: {
        to: ["ann@customer.test"],
        cc: ["cleo@customer.test"],
        bcc: ["bob@customer.test"],
      },
      nobody: null,
      afterTheirOwn: {
        to: ["ann@customer.test"],
        cc: ["cleo@customer.test", "bob@customer.test"],
        bcc: [],
      },
      toThemself: null,
    });
  });
});

describe("a working day after another", () => {
  it("is in no weekend, across a month and a year", () => {
    expect(
      ["2027-03-08", "2027-03-11", "2027-03-13", "2027-12-30"].map((date) =>
        workingDayAfter(date, 3)
      )
    ).toStrictEqual(["2027-03-11", "2027-03-16", "2027-03-17", "2028-01-04"]);
  });
});

describe("a free time", () => {
  it("is in working hours where the company works, on a weekday, and overlaps nothing", () => {
    // A Friday morning, and Monday until noon taken.
    const now = new Date("2027-03-05T09:30:00Z");
    const busy = [
      {
        start: Date.parse("2027-03-08T07:00:00Z"),
        end: Date.parse("2027-03-08T11:00:00Z"),
      },
    ];
    const free = freeSlotsOf(busy, now, "Europe/Amsterdam");
    const hours = free.map(({ start }) =>
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Amsterdam",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(start))
    );

    expect({ first: hours.slice(0, 4), count: free.length }).toStrictEqual({
      first: ["Fri 13:00", "Mon 12:00", "Tue 09:00", "Tue 12:00"],
      count: 8,
    });
  });

  it("may touch what is taken, but not overlap it", () => {
    const busy = [{ start: 10, end: 20 }];
    expect([
      isTaken({ start: 0, end: 10 }, busy),
      isTaken({ start: 20, end: 30 }, busy),
      isTaken({ start: 19, end: 30 }, busy),
      isTaken({ start: 12, end: 13 }, busy),
    ]).toStrictEqual([false, false, true, true]);
  });
});

/** A tool's input schema, as its connection describes it. */
const schema = (properties: Record<string, unknown>, required: string[] = []) =>
  JSON.stringify({ type: "object", properties, required });

describe("a lookup's input", () => {
  it("holds the words, and beside them only what the skill or the tool's schema says", () => {
    const text = { type: "string" };
    expect([
      lookupInputOf(schema({ query: text }, ["query"]), "Acme"),
      lookupInputOf(
        schema(
          { search_term: text, object: { type: "string", enum: ["deals"] } },
          ["object"]
        ),
        "Acme"
      ),
      lookupInputOf(schema({ query: text, id: text }, ["id"]), "Acme"),
      lookupInputOf(schema({ record_id: text }), "Acme"),
      lookupInputOf("not a schema", "Acme"),
      // As Attio's search takes it.
      lookupInputOf(
        schema({ query: text, object: text }, ["query", "object"]),
        "Acme",
        { object: "companies" }
      ),
      // What the skill gives never stands in for the words.
      lookupInputOf(schema({ query: text }, ["query"]), "Acme", {
        query: "Other",
      }),
    ]).toStrictEqual([
      { query: "Acme" },
      { search_term: "Acme", object: "deals" },
      null,
      null,
      null,
      { query: "Acme", object: "companies" },
      { query: "Acme" },
    ]);
  });
});

describe("what isn't a card's to say", () => {
  it("is another's address, figure or phrase, and nothing both hold or anyone says", () => {
    const its = "The budget is 12,000 euro for the new office in Utrecht.";
    const theirs =
      "Our price is 48.250 euro. Mail lena@partner.test. We plan to close the Berlin site next spring.";
    expect([
      carriesFromTheirs("It is 48,250 euro.", its, theirs),
      carriesFromTheirs("Ask lena@partner.test.", its, theirs),
      carriesFromTheirs(
        "They plan to close the Berlin site next spring.",
        its,
        theirs
      ),
      carriesFromTheirs("12,000 euro is fine, thanks.", its, theirs),
      carriesFromTheirs("Happy to help with the office.", its, theirs),
    ]).toStrictEqual([true, true, true, false, false]);
  });
});
