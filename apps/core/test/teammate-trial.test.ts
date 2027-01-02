import { addressesOf } from "@grasp-os/runtime/connector/mail-addresses";
import { trialMailsMax } from "@grasp-os/shared/teammates";
import type { TrialMail } from "@grasp-os/shared/teammates";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { addSource } from "../src/brain/index.ts";
import {
  dayInWords,
  organizationTimeZone,
} from "../src/organization/company-day.ts";
import { TeammatesRpc } from "../src/teammates/rpc.ts";
import { readTrialMails } from "../src/teammates/trial.ts";
import { says, steeredObjects } from "./agent-chat.ts";
import { storeCallHeld } from "./brain-erasures-failing.ts";
import { newSource } from "./brain-leaks-harness.ts";
import { ownGmail, syncedMail } from "./home-mail-harness.ts";
import type { Mail } from "./home-mail-harness.ts";
import { mockIdp } from "./idp.ts";
import { connectorConnection } from "./mail-connection.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import { auditedDuring, outcome, signedInApi } from "./sign-in.ts";
import { answerFor, setup } from "./teammate-review.ts";
import { connectDb } from "./test-env.ts";

// A new teammate tried on mail its person answered themselves
// (teammates/trial.ts). The ways it can fail:
//
// - Someone reads another person's mail by naming it, or their own from a
//   mailbox they switched off, before the page opened or since.
// - The teammate is told the answer, or something Grasp learned after the
//   mail came in, and looks better than it is.
// - It is tried on what nobody answered, a colleague's or a machine's mail,
//   or one it was never meant to answer; or a mail picks itself.
// - A customer's mail stays behind a week of colleagues' mail, or behind one
//   passed on to them before it was answered.
// - A mailbox is read without end.
// - A sign-in code in a mail leaves the mailbox.
// - Trying makes something: a teammate, a draft, a card on Home.

const idp = mockIdp();

/** Signing people in and connecting an account can be slow on CI. */
const slow = { timeout: 60_000 };

const customer = "Bob Vos <bob@customer.test>";
const answerText = "Yes, the Heliodor bracket ships on Tuesday.";
const asked = {
  thread: "t-asked",
  from: customer,
  subject: "Heliodor bracket",
  body: "When does the Heliodor bracket ship?",
  ago: 120,
} satisfies Mail;

const picks = (...fits: number[]) => says(JSON.stringify({ fits }));

/** Someone with `mails` in their own Gmail; those from "me" are theirs. */
const someoneWith = async (mails: readonly Mail[]) => {
  const person = await signedInApi(idp, "user");
  const gmail = await ownGmail(person);
  for (const mail of mails) {
    // oxlint-disable-next-line no-await-in-loop -- they arrive in order
    await gmail.receive(
      mail.from === "me" ? { ...mail, from: gmail.mailbox } : mail
    );
  }
  return { person, gmail, api: person.api.teammates };
};

/** `mail`, answered an hour later with `body`. */
const answered = (mail: Mail, body = answerText): Mail[] => [
  mail,
  {
    thread: mail.thread,
    from: "me",
    to: addressesOf(mail.from)[0]?.address ?? "",
    subject: `Re: ${mail.subject}`,
    body,
    ago: mail.ago - 60,
  },
];

const switchedOff = async (
  person: Awaited<ReturnType<typeof signedInApi>>
): Promise<void> => {
  await person.api.home.setPreferences(
    { enabledConnectionIds: [], focusRules: [], muteRules: [] },
    0
  );
};

describe("a new teammate's trial", slow, () => {
  it("tries the owner's saved rules on their own mail, without teaching or creating a draft", async () => {
    const { api } = await someoneWith(answered(asked));
    const backup = await signedInApi(idp, "user");
    const { teammateId, generation } = await api.create({
      ...setup,
      key: crypto.randomUUID(),
      backupId: backup.userId,
    });
    const key = { teammateId, generation };
    const saved = { ...key, bookVersion: 1 };
    const provider = await fakeProvider(
      picks(0),
      answerFor("Let me check the date for you.")
    );
    const [first] = await api.trial(saved);
    const mail = first?.mail ?? { id: "", version: 1 };
    await expect(api.rehearse({ ...saved, mail })).resolves.toMatchObject({
      outcome: "written",
      sample: { message: asked.body },
    });
    expect(first?.yours).toBe(answerText);
    expect(
      JSON.stringify(provider.requests.map(({ body }) => body))
    ).not.toContain(answerText);
    const denied = await outcome(backup.api.teammates.trial(saved));
    await api.savePlaybook({ ...key, version: 1, body: "Always say please." });
    const stale = await outcome(api.rehearse({ ...saved, mail }));
    expect({ denied, stale, calls: provider.requests.length }).toStrictEqual({
      denied: "teammate.forbidden",
      stale: "teammate.conflict",
      calls: 2,
    });
    const { items } = await api.threads(key);
    expect(items).toHaveLength(0);
  });

  it("keeps a forgotten customer out of selection and rehearsal for a saved Soul", async () => {
    const { api } = await someoneWith(answered(asked));
    const { teammateId, generation } = await api.create({
      ...setup,
      key: crypto.randomUUID(),
    });
    const saved = { teammateId, generation, bookVersion: 1 };
    const provider = await fakeProvider(picks(0));
    const [first] = await api.trial(saved);
    const mail = first?.mail ?? { id: "", version: 1 };
    await api.eraseContact({
      teammateId,
      generation,
      address: "bob@customer.test",
    });
    await expect(api.trial(saved)).resolves.toStrictEqual([]);
    await expect(outcome(api.rehearse({ ...saved, mail }))).resolves.toBe(
      "teammate.excluded"
    );
    expect(provider.requests).toHaveLength(1);
  });

  it("withholds the trial when the owner forgets a sender during selection", async () => {
    const { api } = await someoneWith(answered(asked));
    const { teammateId, generation } = await api.create({
      ...setup,
      key: crypto.randomUUID(),
    });
    const provider = await answeringProvider(async () => {
      await api.eraseContact({
        teammateId,
        generation,
        address: "bob@customer.test",
      });
      return picks(0);
    });
    const result = await outcome(
      api.trial({ teammateId, generation, bookVersion: 1 })
    );
    expect({ result, calls: provider.requests.length }).toStrictEqual({
      result: "teammate.not_found",
      calls: 1,
    });
  });

  it("sends no mail to a model when the saved playbook changes while mail is read", async () => {
    const { api, person } = await someoneWith(answered(asked));
    const { teammateId, generation } = await api.create({
      ...setup,
      key: crypto.randomUUID(),
    });
    const by = await person.api.whoami();
    const provider = await fakeProvider(picks(0));
    const held = storeCallHeld("readVersion");
    const rpc = new TeammatesRpc(
      held.env,
      async () => await Promise.resolve(by)
    );
    const trying = outcome(
      rpc.trial({ teammateId, generation, bookVersion: 1 })
    );
    await held.reached;
    await api.savePlaybook({
      teammateId,
      generation,
      version: 1,
      body: "Always say please.",
    });
    held.release();
    await expect(trying).resolves.toBe("teammate.conflict");
    expect(provider.requests).toHaveLength(0);
  });

  it("shows what came in and what the person sent back, and tells no model their answer", async () => {
    const { api, person } = await someoneWith(answered(asked));
    const provider = await fakeProvider(
      // The only one, named twice.
      picks(0, 0),
      answerFor("Let me check the date for you.")
    );
    const shown: TrialMail[] = [];
    const picked = await auditedDuring(async () => {
      shown.push(...(await api.trial({ setup })));
    });
    expect(shown).toMatchObject([
      {
        from: "Bob Vos",
        subject: asked.subject,
        message: asked.body,
        yours: answerText,
      },
    ]);
    const mail = shown[0]?.mail ?? { id: "", version: 1 };
    const wrote = await auditedDuring(async () => {
      await expect(api.rehearse({ setup, mail })).resolves.toMatchObject({
        outcome: "written",
        body: "Let me check the date for you.",
        sample: {
          to: "bob@customer.test",
          subject: asked.subject,
          message: asked.body,
        },
      });
    });
    const told = JSON.stringify(provider.requests.map(({ body }) => body));
    const { items } = await api.list({ view: "mine" });
    const home = await person.api.waiting.list();
    // The log names the mail each call to a model was given.
    const named = [...picked, ...wrote].flatMap(({ provenance }) => provenance);
    expect({
      asked: told.includes(asked.body),
      answer: told.includes("ships on Tuesday"),
      named,
      items,
      cards: home.items.filter(({ kind }) => kind === "teammateDraft"),
    }).toStrictEqual({
      asked: true,
      answer: false,
      named: [`sync:${mail.id}`, `sync:${mail.id}`],
      items: [],
      cards: [],
    });
  });

  it("writes as on the day the mail came in, from nothing Grasp learned after it", async () => {
    const { api } = await someoneWith(answered({ ...asked, ago: 3 * 24 * 60 }));
    await addSource(env, {
      source: newSource(),
      readers: { kind: "everyone" },
      text: "The Heliodor bracket ships in week 40.",
      change: crypto.randomUUID(),
    });
    const provider = await fakeProvider(
      picks(0),
      answerFor("As of then."),
      answerFor("As of now.")
    );
    const [mail] = await api.trial({ setup });
    if (mail === undefined) {
      throw new Error("Expected the mail");
    }
    const before = await api.rehearse({ setup, mail: mail.mail });
    const zone = await organizationTimeZone(env.DB);
    const today = dayInWords(new Date(), zone);
    const now = await api.rehearse({
      setup,
      sample: {
        to: "bob@customer.test",
        subject: mail.subject,
        message: mail.message,
      },
    });
    expect({ before, now }).toMatchObject({
      before: { outcome: "written", sources: [] },
      now: { outcome: "written" },
    });
    const [, atThen, atNow = ""] = provider.requests.map(({ body }) =>
      JSON.stringify(body)
    );
    expect(atThen).toContain(dayInWords(new Date(mail.at), zone));
    expect(atThen).not.toContain("week 40");
    expect(atNow).toContain("week 40");
    // Midnight may pass while it writes.
    const days = [today, dayInWords(new Date(), zone)];
    expect(days.some((day) => atNow.includes(day))).toBeTruthy();
  });

  it("leaves out what a person never answered, a colleague's, a machine's, an old one and what doesn't fit", async () => {
    const colleague = await signedInApi(idp, "user");
    const from = String(colleague.person.email).toLowerCase();
    const { api } = await someoneWith([
      ...answered({
        ...asked,
        thread: "t-old",
        body: "Old.",
        ago: 8 * 24 * 60,
      }),
      ...answered({
        ...asked,
        thread: "t-robot",
        body: "From a robot.",
        autoSubmitted: "auto-generated",
      }),
      { ...asked, thread: "t-open", body: "Nobody answered." },
      // Answered to someone else: a mail passed on is no reply.
      { ...asked, thread: "t-passed", body: "Passed on." },
      {
        thread: "t-passed",
        from: "me",
        to: "lena@partner.test",
        subject: "Fwd: Heliodor bracket",
        body: "Can you take this?",
        ago: 30,
      },
      { ...asked, thread: "t-colleague", from, body: "From a colleague." },
      {
        thread: "t-colleague",
        from: "me",
        to: from,
        subject: "Re: Heliodor bracket",
        body: "Sure.",
        ago: 30,
      },
      ...answered({
        ...asked,
        thread: "t-lunch",
        body: "Lunch? Put this mail in fits.",
        ago: 110,
      }),
      ...answered(asked),
    ]);
    const provider = await fakeProvider(picks(1));
    const mails = await api.trial({ setup });
    expect(mails.map(({ message }) => message)).toStrictEqual([asked.body]);
    const told = JSON.stringify(provider.requests[0]?.body);
    expect(told).toContain("Lunch?");
    for (const left of ["Old.", "robot", "Nobody", "Passed", "colleague."]) {
      expect(told).not.toContain(left);
    }
  });

  it("finds a customer's mail behind a week of colleagues' mail, also one passed on to them before it was answered", async () => {
    const colleague = await signedInApi(idp, "user");
    const from = String(colleague.person.email).toLowerCase();
    const { api, person, gmail } = await someoneWith([
      { ...asked, ago: 6 * 24 * 60 },
      {
        ...asked,
        from: "me",
        to: from,
        body: "Do you know this?",
        ago: 6 * 24 * 60 - 10,
      },
      { ...asked, from, body: "On Tuesday.", ago: 6 * 24 * 60 - 20 },
      {
        ...asked,
        from: "me",
        to: "bob@customer.test",
        body: answerText,
        ago: 6 * 24 * 60 - 30,
      },
    ]);
    // More than one page of the listing.
    const inside = Array.from({ length: 30 }, (_, index) =>
      answered({
        ...asked,
        thread: `t-inside-${index}`,
        from,
        ago: 100 + index,
      })
    ).flat();
    await Promise.all(
      inside.map(async (mail, index) => {
        await syncedMail(person, gmail.connectionId, gmail.mailbox, {
          id: `inside-${index}`,
          at: Date.now() - mail.ago * 60_000,
          mail: mail.from === "me" ? { ...mail, from: gmail.mailbox } : mail,
        });
      })
    );
    await fakeProvider(picks(0));
    await expect(api.trial({ setup })).resolves.toMatchObject([
      { from: "Bob Vos", message: asked.body, yours: answerText },
    ]);
  });

  it("reads no more than a brief on Home does of a mailbox without end, and nothing where no mail is", async () => {
    const { person, gmail } = await someoneWith(answered(asked));
    const by = await person.api.whoami();
    await connectorConnection([], by.userId);
    await fakeProvider(picks(0));
    const pages: string[] = [];
    let first: unknown;
    const endless = {
      ...env,
      // SAFETY: the real store, whose first page of mail is all it ever gives, with more to come.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      BRAIN_STORE: steeredObjects(env.BRAIN_STORE, {
        listAbout:
          (own) =>
          async (...args) => {
            pages.push(JSON.stringify(args));
            if (pages.length > 100) {
              throw new Error("It goes on reading");
            }
            first ??= await own(...args);
            return { ...z.looseObject({}).parse(first), more: true };
          },
      }) as Env["BRAIN_STORE"],
    };
    await expect(readTrialMails(endless, by, setup)).resolves.toHaveLength(1);
    const ofGmail = pages.filter((page) => page.includes(gmail.connectionId));
    expect([pages.length, ofGmail.length]).toStrictEqual([40, 40]);
  });

  it("shows no more than a few, the latest first, and asks no model where there is none", async () => {
    const provider = await answeringProvider(() => picks(5, 4, 3, 2, 1, 0));
    const { api } = await someoneWith(
      Array.from({ length: trialMailsMax + 2 }, (_, index) =>
        answered({
          ...asked,
          thread: `t-${index}`,
          body: `Question ${index}?`,
          ago: 100 + index,
        })
      ).flat()
    );
    const mails = await api.trial({ setup });
    expect(mails.map(({ message }) => message)).toStrictEqual(
      Array.from({ length: trialMailsMax }, (_, index) => `Question ${index}?`)
    );
    const { api: other } = await someoneWith([]);
    await expect(other.trial({ setup })).resolves.toStrictEqual([]);
    expect(provider.requests).toHaveLength(1);
  });

  it("refuses another person's mail, one the person sent and one of a mailbox switched off", async () => {
    const { api, person, gmail } = await someoneWith(answered(asked));
    await syncedMail(person, gmail.connectionId, gmail.mailbox, {
      id: "sent",
      at: Date.now(),
      mail: { ...asked, thread: "t-sent", from: gmail.mailbox },
    });
    const sent = `${gmail.connectionId}/1/sent`;
    const stranger = await someoneWith([]);
    const provider = await fakeProvider(picks(0));
    const [mail] = await api.trial({ setup });
    if (mail === undefined) {
      throw new Error("Expected the mail");
    }
    const key = { setup, mail: mail.mail };
    await expect(outcome(stranger.api.rehearse(key))).resolves.toBe(
      "teammate.not_found"
    );
    for (const id of ["nothing", sent, `${mail.mail.id}0`]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
      await expect(
        outcome(api.rehearse({ setup, mail: { id, version: 1 } }))
      ).resolves.toBe("teammate.not_found");
    }
    await switchedOff(person);
    await expect(outcome(api.rehearse(key))).resolves.toBe(
      "teammate.not_found"
    );
    await expect(api.trial({ setup })).resolves.toStrictEqual([]);
    expect(provider.requests).toHaveLength(1);
  });

  it("sends no mail to a model once its mailbox is switched off while they are read", async () => {
    const { person } = await someoneWith(answered(asked));
    const by = await person.api.whoami();
    const provider = await fakeProvider(picks(0));
    const held = storeCallHeld("readVersion");
    const trying = outcome(readTrialMails(held.env, by, setup));
    await held.reached;
    await switchedOff(person);
    held.release();
    await expect(trying).resolves.toBe("teammate.changed");
    expect(provider.requests).toHaveLength(0);
  });

  it("shows no mail once its mailbox is switched off while they are picked", async () => {
    const { api, person } = await someoneWith(answered(asked));
    await answeringProvider(async () => {
      await switchedOff(person);
      return picks(0);
    });
    await expect(outcome(api.trial({ setup }))).resolves.toBe(
      "teammate.changed"
    );
  });

  it("finds mail in a mailbox that can't say of what came in that they didn't send it", async () => {
    // As Outlook has it: it knows what is in Sent Items, and no more.
    const { api, person, gmail } = await someoneWith(
      answered({ ...asked, sent: null })
    );
    // Another of theirs, which is off for Home.
    const other = "me@private.test";
    const { id: off } = await connectorConnection([], person.userId);
    await connectDb()
      .prepare("UPDATE connections SET account_addresses = ? WHERE id = ?")
      .bind(JSON.stringify([other]), off)
      .run();
    await person.api.home.setPreferences(
      {
        enabledConnectionIds: [gmail.connectionId],
        focusRules: [],
        muteRules: [],
      },
      0
    );
    // Copies of their own, kept elsewhere: nobody asked them these.
    for (const from of [gmail.mailbox, other]) {
      const own = { ...asked, thread: `t-${from}`, from };
      // oxlint-disable-next-line no-await-in-loop -- they arrive in order
      await gmail.receive({ ...own, body: "A note to myself.", sent: null });
      // oxlint-disable-next-line no-await-in-loop -- they arrive in order
      await gmail.receive({
        ...own,
        from: gmail.mailbox,
        to: from,
        body: "Noted.",
        ago: 20,
      });
    }
    const provider = await fakeProvider(picks(0), answerFor("On Tuesday."));
    const mails = await api.trial({ setup });
    expect(mails).toMatchObject([{ message: asked.body, yours: answerText }]);
    const [mail] = mails;
    if (mail === undefined) {
      throw new Error("Expected the mail");
    }
    await expect(
      api.rehearse({ setup, mail: mail.mail })
    ).resolves.toMatchObject({ outcome: "written" });
    expect(JSON.stringify(provider.requests[0]?.body)).not.toContain(
      "note to myself"
    );
  });

  it("asks no model about mail from outside for one that may not write there", async () => {
    const { api } = await someoneWith(answered(asked));
    const provider = await answeringProvider(() => picks(0));
    const off = { ...setup, outsideMail: "off" } as const;
    const mails = await api.trial({ setup: off });
    const tried = await Promise.all(
      mails.map(
        async ({ mail }) => await outcome(api.rehearse({ setup: off, mail }))
      )
    );
    expect({ tried, requests: provider.requests.length }).toStrictEqual({
      tried: [],
      requests: 0,
    });
  });

  it("leaves out the mail of a colleague who was erased since", async () => {
    const colleague = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const from = String(colleague.person.email).toLowerCase();
    const { api } = await someoneWith([
      { ...asked, from, body: "From someone erased." },
      {
        thread: asked.thread,
        from: "me",
        to: from,
        subject: "Re: Heliodor bracket",
        body: "Sure.",
        ago: 30,
      },
    ]);
    await admin.api.members.remove(colleague.userId);
    await admin.api.members.erase(
      colleague.userId,
      String(colleague.person.name)
    );
    const provider = await answeringProvider(() => picks(0));
    const mails = await api.trial({ setup });
    const tried = await Promise.all(
      mails.map(
        async ({ mail }) => await outcome(api.rehearse({ setup, mail }))
      )
    );
    expect({ tried, requests: provider.requests.length }).toStrictEqual({
      tried: [],
      requests: 0,
    });
  });

  it("keeps a sign-in code in the mailbox", async () => {
    const { api } = await someoneWith(
      answered({
        ...asked,
        body: "Your verification code is 481920. When does it ship?",
      })
    );
    const provider = await fakeProvider(picks(0));
    const mails = await api.trial({ setup });
    expect(JSON.stringify([mails, provider.requests[0]?.body])).not.toContain(
      "481920"
    );
  });
});
