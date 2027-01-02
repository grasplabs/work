import { addDays } from "@grasp-os/shared/admin/org-record";
import { interviewLocales } from "@grasp-os/shared/onboarding";
import type { RosterInput } from "@grasp-os/shared/onboarding";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import {
  linkMail,
  reminderMail,
  updateMail,
} from "../src/onboarding/mail-text.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import type { Onboarding } from "../src/onboarding/store.ts";
import { adminCommands, adminSnapshot } from "./admin-command.ts";
import { mockIdp } from "./idp.ts";
import { holdAlarm, interviewOf, participate } from "./interview-link.ts";
import { objectIn } from "./loaded-object.ts";
import { captureMail, deliverUntil, setStoreEnv } from "./mail-capture.ts";
import { onboardingLog } from "./onboarding-log.ts";
import { interviewed } from "./onboarding-state.ts";
import { openLink } from "./onboarding-team.ts";
import { clientOrigin } from "./sign-in-config.ts";
import { auditedDuring, outcome, signedInApi } from "./sign-in.ts";

// Grasp emails everyone their interview link on its day, and one reminder
// to whoever hasn't finished three working days later; the company's
// onboarding admin gets an update twice a week (src/onboarding/store.ts,
// mail-text.ts), all through the mail outbox, with Email Sending stood in
// for (test/mail-capture.ts). What must not happen, tried here:
//
// - A link by email before its day, or a team's before its lead's turn.
// - A second reminder, or one to someone who finished.
// - A mail in another language than the interviews', or from the company's
//   own domain rather than Grasp's.
// - The admin's update naming anyone.
// - A failed mail lost: staff send it again, to the address the admin
//   corrected, and the audit log has that they did, not for whom.
// - The company's admin told whether someone finished by a failed mail:
//   its kind, its date, or a notice that appears once the reminder fails.

const idp = mockIdp();

/** A name nobody else uses, to look for where it must not be. */
const sentinel = "Zebulon Quillfeather";

const dayMs = 24 * 60 * 60 * 1000;

/** A Monday at least a week ahead: the interviews' first day. */
const startMonday = (): string => {
  let at = Date.now() + 7 * dayMs;
  while (new Date(at).getUTCDay() !== 1) {
    at += dayMs;
  }
  return new Date(at).toISOString().slice(0, 10);
};

/** Eight in the morning (UTC) on `day`, `days` days on. */
const morning = (day: string, days = 0): string =>
  `${addDays(day, days)}T08:00:00.000Z`;

const person = (id: string, name: string, email = `${id}@acme.test`) => ({
  id,
  name,
  email,
  team: "sales",
});

/** Sales, led by Lea; Sam and Sid in it, and Pia, who has no address. */
const roster: RosterInput = {
  teams: [{ id: "sales", name: "Sales", lead: "lea" }],
  people: [
    person("lea", `Lea ${sentinel}`),
    person("sam", "Sam Berg"),
    person("sid", "Sid Holm"),
    person("pia", "Pia Lund", ""),
  ],
};

/** A store of its own, its interviews planned from `start` and open. */
const plannedStore = async (start: string) => {
  const store = env.ONBOARDING.getByName(`emails-${crypto.randomUUID()}`);
  const by = { type: "system" } as const;
  await store.saveRoster(
    {
      teams: roster.teams.map((team) => ({ does: "", off: false, ...team })),
      people: roster.people.map((one) => ({
        email: "",
        title: "",
        away: false,
        ...one,
      })),
    },
    by
  );
  await store.savePlan({ start, days: 14 }, by);
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  return store;
};

/** Who each mail went to, and what it was about, from its subject. */
const sentTo = (mail: { sent: EmailMessageBuilder[] }) =>
  mail.sent.map(({ to, subject }) => ({ to, subject }));

// The company is named after its sign-in domain: acme.test gives Acme.
const linkSubject = "Talk with Stephen about your work at Acme";
const reminderSubject = "Reminder: talk with Stephen about your work at Acme";

/**
 * Whom a mail went to, and whether it was a reminder or the link: by its
 * subject's opening, whatever an earlier test renamed the company to.
 */
const whichTo = ({ to, subject }: EmailMessageBuilder) => [
  to,
  subject.startsWith("Reminder: ") ? "reminder" : "link",
];

/** The list, Lea on it at `email` or not at all. */
const listWith = (email: string | null) => ({
  teams: roster.teams.map((team) => ({
    does: "",
    off: false,
    ...team,
    lead: email === null ? null : team.lead,
  })),
  people: roster.people
    .filter((one) => email !== null || one.id !== "lea")
    .map((one) => ({
      email: "",
      title: "",
      away: false,
      ...one,
      ...(one.id === "lea" && email !== null ? { email } : {}),
    })),
});

describe("the interview link emails", () => {
  // Each test releases, reminds and delivers by hand, on the day it
  // means, as the store's alarm would on that day. The tests from "say
  // whose failed" on share the deployment's one store, and the alarm a
  // staff list's save sets half a second on ran amid a test on a slow
  // runner: it released the links of the people just saved under the plan
  // the test before left (started today), at the real time, and sent them
  // through that test's stand-in, so no mail failed that was meant to.
  beforeEach(holdAlarm);

  it("send a lead's link on the start day, the team's once the lead's turn is over, one reminder on the third working day, and no second", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const mail = await captureMail(store);
    /** Releases and reminds as the alarm does on `day`, and sends the mail. */
    const on = async (day: string) => {
      const released = await store.releaseDue(day);
      const reminded = await store.remindDue(day);
      await store.deliverMail(Date.parse(day));
      return { released, reminded };
    };
    const days = {
      sunday: await on(morning(start, -1)),
      monday: await on(morning(start)),
      tuesday: await on(morning(start, 1)),
    };
    const afterLead = mail.sent.length;
    // Lea talks on Tuesday; nobody has drawn her team's map, so Sales
    // waits out the lead's three working days.
    await interviewed(store, "lea", morning(start, 1));
    const later = {
      thursday: await on(morning(start, 3)),
      nextMonday: await on(morning(start, 7)),
    };
    // Sid finishes; Sam doesn't.
    await interviewed(store, "sid", morning(start, 7));
    const last = {
      nextTuesday: await on(morning(start, 8)),
      nextWednesday: await on(morning(start, 9)),
      nextThursday: await on(morning(start, 10)),
    };
    expect({ ...days, afterLead, ...later, ...last }).toStrictEqual({
      sunday: { released: [], reminded: [] },
      monday: { released: ["lea"], reminded: [] },
      tuesday: { released: [], reminded: [] },
      afterLead: 1,
      // Pia's link is out too, handed to her: she has no address.
      thursday: { released: ["sam", "sid", "pia"], reminded: [] },
      nextMonday: { released: [], reminded: [] },
      nextTuesday: { released: [], reminded: ["sam"] },
      nextWednesday: { released: [], reminded: [] },
      nextThursday: { released: [], reminded: [] },
    });
    expect(sentTo(mail)).toStrictEqual([
      { to: "lea@acme.test", subject: linkSubject },
      { to: "sam@acme.test", subject: linkSubject },
      { to: "sid@acme.test", subject: linkSubject },
      { to: "sam@acme.test", subject: reminderSubject },
    ]);
  });

  it("are from Grasp, in the language Stephen interviews in, naming the company, with the link to the interviews' page", async () => {
    const { api } = await signedInApi(idp, "admin");
    await api.organization.update({ name: "Acme Werke" });
    const start = startMonday();
    const store = await plannedStore(start);
    await store.saveStephen(
      { languages: ["de"], limits: [], terms: [] },
      { type: "system" }
    );
    const mail = await captureMail(store);
    await store.releaseDue(morning(start));
    await store.deliverMail(Date.parse(morning(start)));
    const [sent] = mail.sent;
    // The interviews' page, where they sign in: nothing after it.
    const link = new RegExp(
      `${clientOrigin}${interviewPagePath}(?![?#\\w/])`,
      "u"
    ).exec(sent?.text ?? "")?.[0];
    expect({
      from: sent?.from,
      replyTo: sent?.replyTo,
      subject: sent?.subject,
      hello: sent?.text?.startsWith("Hallo Lea,"),
      lead: sent?.text?.includes("um die Arbeit Ihres Teams"),
      link: link !== undefined && (sent?.html?.includes(link) ?? false),
      surname: sent?.text?.includes(sentinel),
      headers: sent?.headers,
    }).toStrictEqual({
      from: { name: "Stephen at Grasp", email: "onboarding@mail.grasp.test" },
      replyTo: "ada@acme.test",
      subject: "Sprechen Sie mit Stephen über Ihre Arbeit bei Acme Werke",
      hello: true,
      lead: true,
      link: true,
      surname: false,
      headers: {
        "List-Unsubscribe": "<mailto:ada@acme.test?subject=Unsubscribe>",
        "Content-Language": "de",
      },
    });
  });

  it("give the admin an update on Mondays and Thursdays, once a day, with numbers and no name", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const mail = await captureMail(store);
    await store.releaseDue(morning(start));
    await interviewed(store, "lea", morning(start, 1));
    const sends = [];
    // From the start day to the next Monday's, twice on Thursday, each
    // day's mail going that day.
    for (const days of [0, 1, 2, 3, 3, 4, 7]) {
      // oxlint-disable-next-line no-await-in-loop -- one day after another
      sends.push(await store.sendUpdate(morning(start, days)));
      // oxlint-disable-next-line no-await-in-loop -- one day after another
      await store.deliverMail(Date.parse(morning(start, days)));
    }
    const updates = mail.sent.filter(({ to }) => to === "ada@acme.test");
    expect({
      sends,
      updates: updates.length,
      leads: updates[0]?.text?.includes("Team leads who talked: 1 of 1."),
      names: updates.some(({ text, html }) =>
        roster.people.some(({ name }) =>
          [text, html].some((body) => body?.includes(name) === true)
        )
      ),
    }).toStrictEqual({
      sends: [false, false, false, true, false, false, true],
      updates: 2,
      leads: true,
      names: false,
    });
  });

  it("say whose failed, to staff and the company's admin, and are sent again by staff, audited without whom", async () => {
    const { api } = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    const mail = await captureMail(store, "E_RECIPIENT_SUPPRESSED");
    await api.onboarding.saveRoster({
      teams: [{ id: "ops", name: "Ops", lead: null }],
      people: [
        { id: "oli", name: sentinel, email: "oli@acme.test", team: "ops" },
        { id: "ona", name: "Ona", email: "ona@acme.test", team: "ops" },
      ],
    });
    await api.onboarding.savePlan({
      start: new Date().toISOString().slice(0, 10),
      days: 14,
    });
    await adminCommands().setAgreements({
      processing: true,
      assessment: true,
      council: "none",
    });
    await store.deliverMail();
    const failed = mail.tried.length - mail.sent.length;
    /** What staff and the company's admin are told of oli's and ona's mail. */
    const told = async () => {
      const snapshot = await adminSnapshot();
      const links = await api.onboarding.links();
      const failedMail =
        snapshot.links.find((link) => link.person === "oli")?.failedMail ??
        null;
      return {
        staff:
          failedMail === null
            ? null
            : { kind: failedMail.kind, reason: failedMail.reason },
        admin: links.map((link) => [link.person, link.mailFailed]),
      };
    };
    const toldFailed = await told();
    const audited = await auditedDuring(async () => {
      await adminCommands().sendMailAgain("oli");
      await store.deliverMail();
    });
    const nothingFailed = await outcome(adminCommands().sendMailAgain("ona"));
    const toldSent = await told();
    const entries = await onboardingLog("mail");
    const resent = audited.filter(
      ({ action }) => action === "onboarding.mail.resent"
    );
    expect({ toldFailed, toldSent }).toStrictEqual({
      toldFailed: {
        staff: { kind: "link", reason: "E_RECIPIENT_SUPPRESSED" },
        admin: [
          ["oli", true],
          ["ona", false],
        ],
      },
      toldSent: {
        staff: null,
        admin: [
          ["oli", false],
          ["ona", false],
        ],
      },
    });
    expect({
      failed,
      nothingFailed,
      sent: mail.sent.map(({ to }) => to),
      log: entries.map(({ what, about }) => [what, about ?? undefined]),
      resent: resent.map(({ actor, detail }) => [actor.type, detail]),
      audited: JSON.stringify(resent).includes("oli"),
    }).toStrictEqual({
      failed: 1,
      nothingFailed: "onboarding.no_failed_mail",
      sent: ["ona@acme.test", "oli@acme.test"],
      log: [
        ["mail.link.failed.recipient_suppressed", "oli"],
        ["mail.link.sent", "ona"],
        ["mail.link.again", "oli"],
        ["mail.link.sent", "oli"],
      ],
      resent: [["staff", {}]],
      audited: false,
    });
  });

  it("never tell the company's admin whether someone finished, remind nobody at an address that bounced, and are sent again to the address the admin corrected", async () => {
    const { api } = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    const start = startMonday();
    // Uli finishes; Uma doesn't, and her reminder fails; Ute's link fails,
    // so Grasp reminds her of nothing until it reached her.
    // Confirmed: new people on a list saved while a plan is set wait.
    await api.onboarding.confirmRoster({
      teams: [{ id: "fin", name: "Finance", lead: null }],
      people: [
        { id: "uli", name: "Uli", email: "uli@acme.test", team: "fin" },
        { id: "uma", name: "Uma", email: "uma@acme.test", team: "fin" },
        { id: "ute", name: "Ute", email: "ute@acme.test", team: "fin" },
      ],
    });
    await api.onboarding.savePlan({ start, days: 14 });
    await adminCommands().setAgreements({
      processing: true,
      assessment: true,
      council: "none",
    });
    const mail = await captureMail(
      store,
      "sent",
      "sent",
      "E_RECIPIENT_SUPPRESSED",
      "E_RECIPIENT_SUPPRESSED"
    );
    /** What the company's admin is told of each, every field but who. */
    const who = new Set(["person", "name", "email", "path"]);
    const told = async () => {
      const links = await api.onboarding.links();
      return Object.fromEntries(
        links.map((link) => [
          link.person,
          {
            ...Object.fromEntries(
              Object.entries(link).filter(([key]) => !who.has(key))
            ),
            out: link.path !== null,
          },
        ])
      );
    };
    await store.releaseDue(morning(start));
    await store.deliverMail(Date.parse(morning(start)));
    const afterLinks = await told();
    await interviewed(store, "uli", morning(start, 1));
    const reminded = await store.remindDue(morning(start, 3));
    await store.deliverMail(Date.parse(morning(start, 3)));
    const afterReminder = await told();
    const snapshot = await adminSnapshot();
    const staffSaw = snapshot.links
      .filter(({ failedMail }) => failedMail !== null)
      .map(({ person: id, failedMail }) => [id, failedMail?.kind]);
    /** The roster with Ute at `email`, as the admin saves it. */
    const uteAt = async (email: string) =>
      await api.onboarding.saveRoster({
        teams: [{ id: "fin", name: "Finance", lead: null }],
        people: [
          { id: "uli", name: "Uli", email: "uli@acme.test", team: "fin" },
          { id: "uma", name: "Uma", email: "uma@acme.test", team: "fin" },
          { id: "ute", name: "Ute", email, team: "fin" },
        ],
      });
    // With no address, staff are told so, and nothing goes.
    await uteAt("");
    const noAddress = await outcome(adminCommands().sendMailAgain("ute"));
    // The admin corrects Ute's address; Grasp sends her link again.
    await uteAt("ute@acme-mail.test");
    const sentBefore = mail.sent.length;
    const audited = await auditedDuring(async () => {
      await adminCommands().sendMailAgain("ute");
      await store.deliverMail(Date.parse(morning(start, 3)));
    });
    const resent = audited.filter(
      ({ action }) => action === "onboarding.mail.resent"
    );
    const afterAgain = await told();
    // Her link reached her: Grasp's reminder, its wait long passed, goes
    // on the next run.
    const remindedNext = await store.remindDue(morning(start, 4));
    await store.deliverMail(Date.parse(morning(start, 4)));
    // Emailed links aren't the admin's to send (`fresh`); Ute's failed, so hers is.
    const unfinished = { team: "Finance", out: true };
    expect({
      noAddress,
      // One event for both mails: no person, no kind, no count.
      resent: resent.map(({ actor, target, detail }) => [
        actor.type,
        target ?? null,
        detail,
      ]),
      names: JSON.stringify(resent).includes("ute"),
      reminded,
      remindedNext,
      tried: mail.tried.map(whichTo),
      again: mail.sent.slice(sentBefore).map(whichTo),
      afterLinks,
      afterReminder,
      staffSaw,
      afterAgain: afterAgain.ute,
    }).toStrictEqual({
      noAddress: "onboarding.no_address",
      resent: [["staff", { type: "onboarding", id: "onboarding" }, {}]],
      names: false,
      reminded: ["uma"],
      remindedNext: ["ute"],
      tried: [
        ["uli@acme.test", "link"],
        ["uma@acme.test", "link"],
        ["ute@acme.test", "link"],
        ["uma@acme.test", "reminder"],
        ["ute@acme-mail.test", "link"],
        ["ute@acme-mail.test", "reminder"],
      ],
      // Her link, then her reminder, to the address the admin corrected.
      again: [
        ["ute@acme-mail.test", "link"],
        ["ute@acme-mail.test", "reminder"],
      ],
      afterLinks: {
        uli: { ...unfinished, fresh: false, mailFailed: false, resends: false },
        uma: { ...unfinished, fresh: false, mailFailed: false, resends: false },
        ute: { ...unfinished, fresh: true, mailFailed: true, resends: false },
      },
      // Uma's reminder failed, Uli finished: to the admin, the same.
      afterReminder: {
        uli: { ...unfinished, fresh: false, mailFailed: false, resends: false },
        uma: { ...unfinished, fresh: false, mailFailed: false, resends: false },
        ute: { ...unfinished, fresh: true, mailFailed: true, resends: false },
      },
      staffSaw: [
        ["uma", "reminder"],
        ["ute", "link"],
      ],
      afterAgain: {
        ...unfinished,
        fresh: false,
        mailFailed: false,
        resends: false,
      },
    });
  });

  it("send a failed reminder again only to whoever is still owed one, when it is sent and when it goes", async () => {
    const { api } = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    // Running since yesterday, so their links open now.
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = addDays(today, -1);
    // Every reminder fails. Then Pam finishes, Pat withdraws, Pia deletes
    // her interview; Peg is sent hers again and finishes before it goes.
    // Pol's link failed, so Grasp's reminder waits until it reached him: it
    // goes on the run after staff send his link again. In the order their
    // mails go: by the roster for links, by id for reminders. Pip withdraws
    // before reminder day: never reminded at all.
    const [pam, pat, pia, pol, peg, pip] = ["pa", "pb", "pc", "pd", "pe", "pf"];
    const owed = [pam, pat, pia, pol, peg];
    const people = [...owed, pip];
    // Before anything goes: their links go out as the agreements are in.
    const mail = await captureMail(
      store,
      "sent",
      "sent",
      "sent",
      "E_RECIPIENT_SUPPRESSED",
      "sent",
      "sent",
      ...owed.filter((id) => id !== pol).map(() => "E_RECIPIENT_SUPPRESSED"),
      // Peg's, sent again: the service is busy, so it waits.
      "E_RATE_LIMIT_EXCEEDED"
    );
    await api.onboarding.confirmRoster({
      teams: [{ id: "rnd", name: "Research", lead: null }],
      people: people.map((id) => ({
        id,
        name: id,
        email: `${id}@acme.test`,
        team: "rnd",
      })),
    });
    await store.savePlan({ start: yesterday, days: 14 }, { type: "system" });
    await adminCommands().setAgreements({
      processing: true,
      assessment: true,
      council: "none",
    });
    await store.releaseDue();
    await store.deliverMail();
    const patLink = await openLink(pat);
    await participate(patLink);
    const piaLink = await openLink(pia);
    const pipLink = await openLink(pip);
    await participate(pipLink);
    await interviewOf(pipLink).withdraw();
    const remindOn = `${addDays(today, 5)}T08:00:00.000Z`;
    const reminded = await store.remindDue(remindOn);
    await store.deliverMail(Date.parse(remindOn));
    const triedBefore = mail.tried.length;
    const snapshot = await adminSnapshot();
    const pipReminded = snapshot.links.find(
      (link) => link.person === pip
    )?.remindedAt;

    const now = new Date().toISOString();
    await interviewed(store, pam, now);
    await interviewOf(patLink).withdraw();
    await interviewOf(piaLink).delete();
    const notOwed = [
      await outcome(adminCommands().sendMailAgain(pam)),
      await outcome(adminCommands().sendMailAgain(pat)),
      await outcome(adminCommands().sendMailAgain(pia)),
    ];
    // Peg's goes back in the outbox, is tried once, and waits.
    const pegAgain = await outcome(adminCommands().sendMailAgain(peg));
    await store.deliverMail();
    await interviewed(store, peg, now);
    await store.deliverMail(Date.now() + 2 * dayMs);
    const polAgain = await outcome(adminCommands().sendMailAgain(pol));
    await store.deliverMail(Date.now() + 2 * dayMs);
    const nextRun = `${addDays(today, 6)}T08:00:00.000Z`;
    const remindedNext = await store.remindDue(nextRun);
    await store.deliverMail(Date.parse(nextRun));

    expect({
      reminded,
      remindedNext,
      pipReminded,
      notOwed,
      pegAgain,
      polAgain,
      after: mail.tried.slice(triedBefore).map(whichTo),
    }).toStrictEqual({
      reminded: owed.filter((id) => id !== pol),
      remindedNext: [pol],
      pipReminded: null,
      notOwed: [
        "onboarding.reminder_not_owed",
        "onboarding.reminder_not_owed",
        "onboarding.reminder_not_owed",
      ],
      pegAgain: "ok",
      polAgain: "ok",
      after: [
        // Tried once while she was owed it; never again once she finished.
        [`${peg}@acme.test`, "reminder"],
        [`${pol}@acme.test`, "link"],
        [`${pol}@acme.test`, "reminder"],
      ],
    });
  });

  it("show staff a failed link the admin is told of, though a reminder reached them since, so staff can send it again", async () => {
    const { api } = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    const start = startMonday();
    // Vic's link fails; the admin puts his address right on the list and
    // nudges his team, so a reminder reaches him (Grasp's own never
    // follows a link that bounced).
    const mail = await captureMail(store, "E_RECIPIENT_SUPPRESSED");
    const vicAt = async (email: string) =>
      await api.onboarding.confirmRoster({
        teams: [{ id: "law", name: "Legal", lead: null }],
        people: [{ id: "vic", name: "Vic", email, team: "law" }],
      });
    await vicAt("vic@acme.test");
    await api.onboarding.savePlan({ start, days: 14 });
    await adminCommands().setAgreements({
      processing: true,
      assessment: true,
      council: "none",
    });
    await store.releaseDue(morning(start));
    await store.deliverMail(Date.parse(morning(start)));
    await vicAt("vic@acme-mail.test");
    const own = await store.remindDue(morning(start, 3));
    const { roster: listed } = await store.view();
    await store.nudge(
      listed?.teams[0]?.id ?? "",
      { type: "system" },
      morning(start, 3)
    );
    await store.deliverMail(Date.parse(morning(start, 3)));
    /** What the admin and staff are told of Vic's mail. */
    const told = async () => {
      const links = await api.onboarding.links();
      const snapshot = await adminSnapshot();
      return {
        admin: links.find((link) => link.person === "vic")?.mailFailed,
        staff:
          snapshot.links.find((link) => link.person === "vic")?.failedMail
            ?.kind ?? null,
      };
    };
    const before = await told();
    await adminCommands().sendMailAgain("vic");
    await store.deliverMail(Date.parse(morning(start, 3)));
    const after = await told();
    expect({
      own,
      tried: mail.tried.map(whichTo),
      before,
      after,
    }).toStrictEqual({
      own: [],
      tried: [
        ["vic@acme.test", "link"],
        ["vic@acme-mail.test", "reminder"],
        ["vic@acme-mail.test", "link"],
      ],
      before: { admin: true, staff: "link" },
      after: { admin: false, staff: null },
    });
  });

  it("send none where the deployment sends no mail: the links still go out, to be handed over, and nobody reads as a mail that failed", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const was = await setStoreEnv(store, { EMAIL: undefined });
    try {
      const lead = await store.releaseDue(morning(start));
      await interviewed(store, "lea", morning(start, 1));
      const team = await store.releaseDue(morning(start, 3));
      // Thursday: an update day.
      const update = await store.sendUpdate(morning(start, 3));
      const reminded = await store.remindDue(morning(start, 8));
      await store.deliverMail(Date.parse(morning(start, 8)));
      const links = await store.linksToSend();
      const campaign = await store.campaign(morning(start, 8));
      expect({
        lead,
        team,
        update,
        reminded,
        // Each link is the admin's to hand over: new, none failed.
        links: links.map((link) => [link.person, link.fresh, link.mailFailed]),
        bounced: campaign?.asks.filter(({ kind }) => kind === "mail"),
        log: await onboardingLog("mail", store),
      }).toStrictEqual({
        lead: ["lea"],
        team: ["sam", "sid", "pia"],
        update: false,
        // Staff remind by hand, which a reminder noted as sent would refuse.
        reminded: [],
        links: [
          ["lea", true, false],
          ["sam", true, false],
          ["sid", true, false],
          ["pia", true, false],
        ],
        bounced: [],
        log: [],
      });
    } finally {
      await setStoreEnv(store, was);
    }
  });

  it("leave a link handed over without mail the admin's to send once a sender comes: Grasp emails it only at their word, and never one they marked sent", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const by = { type: "system" } as const;
    const was = await setStoreEnv(store, { EMAIL: undefined });
    try {
      await store.releaseDue(morning(start));
      await interviewed(store, "lea", morning(start, 1));
      await store.releaseDue(morning(start, 3));
      // The admin sent Sam's themselves; then the deployment gets a sender.
      await store.linksTaken(["sam"], by);
      const mail = await captureMail(store);
      await store.deliverMail(Date.parse(morning(start, 3)));
      /** Whose links are still the admin's to send. */
      const toSend = async () => {
        const links = await store.linksToSend();
        return links.filter((link) => link.fresh).map((link) => link.person);
      };
      const before = await toSend();
      const sid = await store.correctAddress("sid", "sid@acme.test", by);
      const sam = await store.correctAddress("sam", "sam@acme.test", by);
      await store.deliverMail(Date.parse(morning(start, 3)));
      expect({
        before,
        sid,
        sam,
        sent: mail.sent.map(whichTo),
        after: await toSend(),
      }).toStrictEqual({
        before: ["lea", "sid", "pia"],
        sid: "sent",
        sam: "none_failed",
        sent: [["sid@acme.test", "link"]],
        after: ["lea", "pia"],
      });
    } finally {
      await setStoreEnv(store, was);
    }
  });

  it("go again on another day the admin picks where theirs never left for want of a sender, each link still whose it was, and nothing telling who started", async () => {
    const start = startMonday();
    const by = { type: "system" } as const;
    const store = await plannedStore(start);
    const stopped = "E_ACCOUNT_SUSPENDED";
    const mail = await captureMail(store, stopped, stopped, stopped);
    await store.releaseDue(morning(start));
    await store.deliverMail(Date.parse(morning(start)));
    await interviewed(store, "lea", morning(start, 1));
    await store.releaseDue(morning(start, 3));
    await store.deliverMail(Date.parse(morning(start, 3)));
    await store.linksTaken(["sam"], by);
    /** Everything the company's admin is told of the links, by person, but who they are. */
    const told = async () => {
      const links = await store.linksToSend();
      return Object.fromEntries(
        links.map(({ person: id, path, fresh, mailFailed, resends }) => [
          id,
          [path !== null, fresh, mailFailed, resends],
        ])
      );
    };
    /** Each link as it is kept: when it went out, and whose account opened it. */
    const kept = async () =>
      await runInDurableObject(store, (_instance, state) =>
        state.storage.sql
          .exec(
            "SELECT person, sent_at, user_id, reminded_at FROM links ORDER BY person"
          )
          .toArray()
      );
    const linksBefore = await kept();
    const failed = await told();
    // The same day again, for longer: nothing goes again.
    await store.savePlan({ start, days: 21 }, by);
    await store.releaseDue(morning(start, 4));
    const next = addDays(start, 7);
    await store.savePlan({ start: next, days: 14 }, by);
    const replanned = await told();
    await store.releaseDue(morning(next, -1));
    await store.deliverMail(Date.parse(morning(next, -1)));
    const ahead = mail.tried.length;
    await store.releaseDue(morning(next));
    await store.deliverMail(Date.parse(morning(next)));
    const leadAlone = mail.sent.map(whichTo);
    // Her team's map isn't drawn: they wait for it as they did the first time.
    await store.releaseDue(morning(next, 3));
    await store.deliverMail(Date.parse(morning(next, 3)));
    const sent = await told();
    const linksAfter = await kept();
    // The wait for a reminder counts from the mail that went, not from the link's first day.
    const reminded = [
      await store.remindDue(morning(next, 7)),
      await store.remindDue(morning(next, 8)),
    ];
    const open = [true, true, true, true];
    const byAdmin = [true, false, true, false];
    // Pia has no address: hers was never a mail of Grasp's.
    const byHand = [true, true, false, false];
    const gone = [true, false, false, false];
    expect({
      failed,
      replanned,
      ahead,
      leadAlone,
      mailed: mail.sent.map(whichTo),
      sent,
      same: linksAfter,
      reminded,
    }).toStrictEqual({
      // Lea finished her interview and Sid never began: told alike, before and after.
      failed: { lea: open, sam: byAdmin, sid: open, pia: byHand },
      replanned: { lea: open, sam: byAdmin, sid: open, pia: byHand },
      ahead: 3,
      leadAlone: [["lea@acme.test", "link"]],
      mailed: [
        ["lea@acme.test", "link"],
        ["sid@acme.test", "link"],
      ],
      sent: { lea: gone, sam: byAdmin, sid: gone, pia: byHand },
      same: linksBefore,
      reminded: [["sam"], ["sid"]],
    });
  });

  it("keep from someone who withdrew or deleted their interview the invitation sent again, and from the admin that they did, whether the sender fails again or not", async () => {
    const { api } = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    const by = { type: "system" } as const;
    const ids = ["wim", "dee", "sol"];
    const stopped = "E_ACCOUNT_SUSPENDED";
    const mail = await captureMail(store, stopped, stopped, stopped, stopped);
    await api.onboarding.confirmRoster({
      teams: [{ id: "hr", name: "People", lead: null }],
      people: ids.map((id) => ({
        id,
        name: id,
        email: `${id}@acme.test`,
        team: "hr",
      })),
    });
    const today = new Date().toISOString().slice(0, 10);
    await store.savePlan({ start: addDays(today, -1), days: 42 }, by);
    await adminCommands().setAgreements({
      processing: true,
      assessment: true,
      council: "none",
    });
    await store.releaseDue();
    await store.deliverMail();
    const wim = await openLink("wim");
    await participate(wim);
    await interviewOf(wim).withdraw();
    await interviewOf(await openLink("dee")).delete();
    /** What the admin is told of each, but who they are: the same for all. */
    const told = async () => {
      const links = await api.onboarding.links();
      return [
        ...new Set(
          links.map(({ fresh, mailFailed, resends }) =>
            JSON.stringify({ fresh, mailFailed, resends })
          )
        ),
      ];
    };
    /** Sends on the day `days` from now, picked by the admin. */
    const again = async (days: number) => {
      const start = addDays(today, days);
      await store.savePlan({ start, days: 14 }, by);
      await store.releaseDue(morning(start));
      await store.deliverMail(Date.parse(morning(start)));
      return await told();
    };
    const failedAgain = await again(7);
    const sent = await again(14);
    expect({
      failedAgain,
      sent,
      tried: mail.tried.slice(ids.length).map(whichTo),
    }).toStrictEqual({
      failedAgain: [
        JSON.stringify({ fresh: true, mailFailed: true, resends: true }),
      ],
      sent: [
        JSON.stringify({ fresh: false, mailFailed: false, resends: false }),
      ],
      tried: [
        ["sol@acme.test", "link"],
        ["sol@acme.test", "link"],
      ],
    });
  });

  it("settle withheld invitations with a peer's sender rejection, never a peer's recipient bounce or an old stopped state", async () => {
    const { api } = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    const by = { type: "system" } as const;
    const ids = ["iva", "leo", "max"];
    const stopped = "E_ACCOUNT_SUSPENDED";
    const mail = await captureMail(
      store,
      stopped,
      stopped,
      stopped,
      "E_SENDER_NOT_VERIFIED",
      "E_RECIPIENT_SUPPRESSED"
    );
    await api.onboarding.confirmRoster({
      teams: [{ id: "hr", name: "People", lead: null }],
      people: ids.map((id) => ({
        id,
        name: id,
        email: `${id}@acme.test`,
        team: "hr",
      })),
    });
    const today = new Date().toISOString().slice(0, 10);
    await store.savePlan({ start: addDays(today, -1), days: 42 }, by);
    await adminCommands().setAgreements({
      processing: true,
      assessment: true,
      council: "none",
    });
    await store.releaseDue();
    await store.deliverMail();
    const iva = await openLink("iva");
    await participate(iva);
    await interviewOf(iva).withdraw();
    await interviewOf(await openLink("leo")).delete();
    /** What the admin sees per person. */
    const states = async () => {
      const links = await api.onboarding.links();
      return Object.fromEntries(
        links
          .filter(({ person: id }) => ids.includes(id))
          .map(({ person: id, fresh, mailFailed, resends }) => [
            id,
            { fresh, mailFailed, resends },
          ])
      );
    };
    const again = async (days: number) => {
      const start = addDays(today, days);
      await store.savePlan({ start, days: 14 }, by);
      await store.releaseDue(morning(start));
      await store.deliverMail(Date.parse(morning(start)));
      return await states();
    };
    const unverified = await again(7);
    const bounced = await again(14);
    const { mailHeld } = await store.view();
    expect({
      unverifiedDistinct: new Set(
        Object.values(unverified).map((each) => JSON.stringify(each))
      ).size,
      unverified,
      bounced,
      mailHeld,
      tried: mail.tried.slice(ids.length).map(whichTo),
    }).toStrictEqual({
      unverifiedDistinct: 1,
      unverified: {
        iva: { fresh: true, mailFailed: true, resends: true },
        leo: { fresh: true, mailFailed: true, resends: true },
        max: { fresh: true, mailFailed: true, resends: true },
      },
      bounced: {
        iva: { fresh: false, mailFailed: false, resends: false },
        leo: { fresh: false, mailFailed: false, resends: false },
        max: { fresh: true, mailFailed: true, resends: false },
      },
      mailHeld: null,
      tried: [
        ["max@acme.test", "link"],
        ["max@acme.test", "link"],
      ],
    });
  });

  it("not infer a fresh failure from an earlier stopped send when only a withheld invitation is delivered", async () => {
    const { api } = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    const by = { type: "system" } as const;
    const mail = await captureMail(store, "E_ACCOUNT_SUSPENDED");
    await api.onboarding.confirmRoster({
      teams: [{ id: "hr", name: "People", lead: null }],
      people: [
        { id: "nina", name: "nina", email: "nina@acme.test", team: "hr" },
      ],
    });
    const today = new Date().toISOString().slice(0, 10);
    await store.savePlan({ start: addDays(today, -1), days: 42 }, by);
    await adminCommands().setAgreements({
      processing: true,
      assessment: true,
      council: "none",
    });
    await store.releaseDue();
    await store.deliverMail();
    const nina = await openLink("nina");
    await participate(nina);
    await interviewOf(nina).withdraw();
    const next = addDays(today, 7);
    await store.savePlan({ start: next, days: 14 }, by);
    await store.releaseDue(morning(next));
    await store.deliverMail(Date.parse(morning(next)));
    const links = await api.onboarding.links();
    const link = links.find(({ person: id }) => id === "nina");
    expect({
      tried: mail.tried.length,
      link: link && {
        fresh: link.fresh,
        mailFailed: link.mailFailed,
        resends: link.resends,
      },
    }).toStrictEqual({
      tried: 1,
      link: { fresh: false, mailFailed: false, resends: false },
    });
  });

  it("go again only once the admin confirmed the list, the lead's first, each written anew and once, though someone left the list and came back", async () => {
    const start = startMonday();
    const by = { type: "system" } as const;
    const store = await plannedStore(start);
    const stopped = "E_ACCOUNT_SUSPENDED";
    const mail = await captureMail(
      store,
      ...Array.from({ length: 4 }, () => stopped)
    );
    /** Releases and sends as the alarm does on `day`; whom it was tried for. */
    const on = async (day: string) => {
      const before = mail.tried.length;
      await store.releaseDue(day);
      await store.deliverMail(Date.parse(day));
      return mail.tried.slice(before).map(whichTo);
    };
    await on(morning(start));
    // Lea leaves the list and comes back: her new link's mail fails too.
    await store.saveRoster(listWith(null), by);
    await store.saveRoster(listWith("lea@acme.test"), by);
    await on(morning(start, 1));
    await on(morning(start, 4));
    const failed = mail.tried.length;
    // Her name is put right, and the team switched off and on, unconfirmed.
    const list = listWith("lea@acme.test");
    const renamed = {
      ...list,
      people: list.people.map((one) =>
        one.id === "lea" ? { ...one, name: "Leonie Berg" } : one
      ),
    };
    await store.saveRoster(
      {
        ...renamed,
        teams: renamed.teams.map((team) => ({ ...team, off: true })),
      },
      by
    );
    await store.saveRoster(renamed, by, { confirmed: false });
    const next = addDays(start, 7);
    await store.savePlan({ start: next, days: 21 }, by);
    const unconfirmed = await on(morning(next));
    await store.saveRoster(renamed, by);
    const confirmed = await on(morning(next));
    const letter = mail.sent[0]?.text ?? "";
    const closing = new Intl.DateTimeFormat("en", {
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    }).format(Date.parse(morning(next, 20)));
    // The admin sends the team's without waiting for her: theirs go again too.
    const opened = await store.openTeamLinks("sales", by, morning(next, 1));
    const later = await on(morning(next, 1));
    expect({
      failed,
      unconfirmed,
      confirmed,
      opened,
      anew: [
        letter.includes("Leonie"),
        letter.includes(`Open until ${closing}.`),
      ],
      later,
    }).toStrictEqual({
      failed: 4,
      unconfirmed: [],
      confirmed: [["lea@acme.test", "link"]],
      opened: ["sam", "sid"],
      anew: [true, true],
      later: [
        ["sam@acme.test", "link"],
        ["sid@acme.test", "link"],
      ],
    });
  });

  it("go again once for a day the admin picked though its hour had passed, and not for a plan that only runs longer", async () => {
    const start = startMonday();
    const by = { type: "system" } as const;
    const store = await plannedStore(start);
    const stopped = "E_ACCOUNT_SUSPENDED";
    const mail = await captureMail(store, stopped, stopped);
    /** Releases and sends at `time` on the day after the start; how many were tried by then. */
    const at = async (time: string) => {
      const now = `${addDays(start, 1)}T${time}:00.000Z`;
      await store.releaseDue(now);
      await store.deliverMail(Date.parse(now));
      return mail.tried.length;
    };
    const day = addDays(start, 1);
    const failed = await at("10:00");
    // At eleven they pick today, at the usual nine.
    const plan = { start: day, at: `${day}T09:00:00.000Z`, days: 14 };
    await store.savePlan(plan, by, `${day}T11:00:00.000Z`);
    const picked = await at("11:00");
    const after = await at("12:00");
    await store.savePlan({ ...plan, days: 21 }, by, `${day}T13:00:00.000Z`);
    const longer = await at("13:00");
    expect({ failed, picked, after, longer }).toStrictEqual({
      failed: 1,
      picked: 2,
      after: 2,
      longer: 2,
    });
  });

  it("retry an already-due held team too when the admin moves the first day onto it, while keeping holds, sent mail and duration-only edits", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const by = { type: "system" } as const;
    const teams = ["sales", "eng", "ops", "hr", "fin"];
    await store.saveRoster(
      {
        teams: teams.map((id) => ({
          id,
          name: id,
          does: "",
          off: false,
          lead: null,
        })),
        people: teams.map((id) => ({
          ...person(id, id),
          team: id,
          title: "",
          away: false,
        })),
      },
      by
    );
    const tue = addDays(start, 1);
    const wed = addDays(start, 2);
    const fri = addDays(start, 4);
    const plan = {
      start,
      days: 14,
      at: morning(start),
      later: {
        eng: morning(tue),
        ops: morning(wed),
        hr: morning(fri),
        fin: null,
      },
    };
    await store.savePlan(plan, by, morning(start, -1));
    const mail = await captureMail(
      store,
      "E_ACCOUNT_SUSPENDED",
      "sent",
      "E_ACCOUNT_SUSPENDED"
    );
    for (const day of [start, tue, wed]) {
      // oxlint-disable-next-line no-await-in-loop -- one day after another
      await store.releaseDue(morning(day));
      // oxlint-disable-next-line no-await-in-loop -- one day after another
      await store.deliverMail(Date.parse(morning(day)));
    }
    // Extending the plan without moving any start retries neither missed team.
    const wedNine = morning(wed).replace("T08", "T09");
    await store.savePlan({ ...plan, days: 21 }, by, wedNine);
    await store.releaseDue(wedNine);
    await store.deliverMail(Date.parse(wedNine));
    const afterExtend = mail.tried.length;
    // Moving the first day to today (Wednesday) after its hour keeps ops on the
    // same Wednesday moment; both sales and ops retry, while eng is not resent
    // and hr/fin stay held.
    const wedTen = morning(wed).replace("T08", "T10");
    await store.savePlan(
      { ...plan, days: 21, start: wed, at: morning(wed) },
      by,
      wedTen
    );
    await store.releaseDue(wedTen);
    await store.deliverMail(Date.parse(wedTen));
    expect({
      afterExtend,
      sent: mail.sent.map(whichTo),
      tried: mail.tried.length,
    }).toStrictEqual({
      afterExtend: 3,
      sent: [
        ["eng@acme.test", "link"],
        ["sales@acme.test", "link"],
        ["ops@acme.test", "link"],
      ],
      tried: 5,
    });
  });

  it("leave a link whose mail bounced while there was a sender the admin's to send once the sender is gone and they correct the address", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const mail = await captureMail(store, "E_RECIPIENT_SUPPRESSED");
    await store.releaseDue(morning(start));
    await store.deliverMail(Date.parse(morning(start)));
    const was = await setStoreEnv(store, { EMAIL: undefined });
    try {
      const corrected = await store.correctAddress(
        "lea",
        "lea@acme-mail.test",
        { type: "system" }
      );
      const links = await store.linksToSend();
      const lea = links.find((link) => link.person === "lea");
      expect({
        corrected,
        lea: [lea?.email, lea?.fresh, lea?.mailFailed],
        tried: mail.tried.length,
      }).toStrictEqual({
        corrected: "sent",
        lea: ["lea@acme-mail.test", true, false],
        tried: 1,
      });
    } finally {
      await setStoreEnv(store, was);
    }
  });

  it("drop what is still queued once the sender is gone, undoing what it marked, and send nothing stale when a sender is back", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const by = { type: "system" } as const;
    // Lea's link mail is held back by a quota, so no reminder follows it;
    // the admin's update waits for its day.
    await captureMail(store, "E_RATE_LIMIT_EXCEEDED");
    await store.releaseDue(morning(start));
    await store.deliverMail(Date.parse(morning(start)));
    const reminded = await store.remindDue(morning(start, 3));
    const update = await store.sendUpdate(morning(start, 3));
    const was = await setStoreEnv(store, { EMAIL: undefined });
    let lea: unknown[] = [];
    let byHand: string[] = [];
    try {
      await store.deliverMail(Date.parse(morning(start, 3)));
      const links = await store.linksToSend();
      const link = links.find((each) => each.person === "lea");
      lea = [link?.fresh, link?.mailFailed];
      // Her link never reached her: one by hand can.
      byHand = await store.remind(["lea"], by, morning(start, 3));
    } finally {
      await setStoreEnv(store, was);
    }
    // A sender again: nothing of what was queued goes, however late.
    const back = await captureMail(store);
    await store.deliverMail(Date.parse(morning(start, 30)));
    expect({
      reminded,
      update,
      lea,
      byHand,
      sent: back.tried.length,
      log: await onboardingLog("mail", store),
    }).toStrictEqual({
      reminded: [],
      update: true,
      // To send, not a mail that went or failed.
      lea: [true, false],
      byHand: ["lea"],
      sent: 0,
      log: [],
    });
  });

  it("go out at the alarm though releasing the links fails on its way, and the alarm is set again", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const mail = await captureMail(store);
    // Lea's link mail waits for its day: nothing sends it before the alarm.
    await store.releaseDue(morning(start));
    await store.deliverMail();
    const before = mail.sent.length;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(morning(start)));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const ran = await runInDurableObject(store, async (held, state) => {
      // Its Brain's regions, which the alarm would ask a model for.
      state.storage.sql.exec(
        "DELETE FROM draw_failures WHERE item = 'regions'"
      );
      await state.storage.deleteAlarm();
      // SAFETY: the onboarding's object is the store's (onboarding/object.ts).
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      const instance = objectIn(held) as Onboarding;
      vi.spyOn(instance, "releaseDue").mockRejectedValue(
        new Error("Releasing failed.")
      );
      let failed = "";
      try {
        await instance.alarm();
      } catch (error) {
        failed = String(error);
      }
      return { failed, armed: (await state.storage.getAlarm()) !== null };
    });

    expect({
      before,
      ...ran,
      sent: mail.sent.map(whichTo).filter(([to]) => to === "lea@acme.test"),
    }).toStrictEqual({
      before: 0,
      failed: "Error: Releasing failed.",
      armed: true,
      sent: [["lea@acme.test", "link"]],
    });
  });

  it("remind by themselves only those whose link reached them, by Grasp's mail or the admin's hand, once a sender came after the links went out", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const by = { type: "system" } as const;
    const was = await setStoreEnv(store, { EMAIL: undefined });
    try {
      await store.releaseDue(morning(start));
      await interviewed(store, "lea", morning(start, 1));
      await store.releaseDue(morning(start, 3));
      // The admin sent Sam's themselves; Sid's they never did.
      await store.linksTaken(["sam"], by);
    } finally {
      await setStoreEnv(store, was);
    }
    const mail = await captureMail(store);
    const reminded = await store.remindDue(morning(start, 8));
    await store.deliverMail(Date.parse(morning(start, 8)));
    expect({ reminded, sent: mail.sent.map(whichTo) }).toStrictEqual({
      reminded: ["sam"],
      sent: [["sam@acme.test", "reminder"]],
    });
  });

  it("let a link the admin handed over follow the list's address again once a reminder that never went is dropped for want of a sender", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const by = { type: "system" } as const;
    const was = await setStoreEnv(store, { EMAIL: undefined });
    await store.releaseDue(morning(start));
    await store.linksTaken(["lea"], by);
    await setStoreEnv(store, was);
    // A sender comes; Grasp's reminder to Lea is held back by a quota,
    // then the sender is gone and the reminder with it.
    await captureMail(store, "E_RATE_LIMIT_EXCEEDED");
    const reminded = await store.remindDue(morning(start, 3));
    await store.deliverMail(Date.parse(morning(start, 3)));
    const gone = await setStoreEnv(store, { EMAIL: undefined });
    try {
      await store.deliverMail(Date.parse(morning(start, 3)));
      await store.saveRoster(
        {
          teams: roster.teams.map((team) => ({
            does: "",
            off: false,
            ...team,
          })),
          people: roster.people.map((one) => ({
            email: "",
            title: "",
            away: false,
            ...one,
            ...(one.id === "lea" ? { email: "lea@acme-mail.test" } : {}),
          })),
        },
        by
      );
      expect({
        reminded,
        corrected: await store.interviewInvites("lea@acme-mail.test"),
        old: await store.interviewInvites("lea@acme.test"),
        // Grasp's reminder never went: one by hand can.
        byHand: await store.remind(["lea"], by, morning(start, 3)),
      }).toStrictEqual({
        reminded: ["lea"],
        corrected: true,
        old: false,
        byHand: ["lea"],
      });
    } finally {
      await setStoreEnv(store, gone);
    }
  });

  it("tell a link from the one someone had before they left the list: an old mail carried nothing of the new link", async () => {
    const start = startMonday();
    const store = await plannedStore(start);
    const by = { type: "system" } as const;
    // Lea's first link is mailed; she leaves the list and comes back.
    await captureMail(store);
    await store.releaseDue(morning(start));
    await store.deliverMail(Date.parse(morning(start)));
    await store.saveRoster(listWith(null), by);
    await store.saveRoster(listWith("lea@acme.test"), by);
    // Her new link's mail is held back by a quota; then the sender goes.
    await captureMail(store, "E_RATE_LIMIT_EXCEEDED");
    await store.releaseDue(morning(start, 1));
    await store.deliverMail(Date.parse(morning(start, 1)));
    const was = await setStoreEnv(store, { EMAIL: undefined });
    try {
      await store.deliverMail(Date.parse(morning(start, 1)));
      await store.saveRoster(listWith("lea@acme-mail.test"), by);
      const links = await store.linksToSend();
      const lea = links.find((link) => link.person === "lea");
      expect({
        out: lea?.path !== null,
        fresh: lea?.fresh,
        corrected: await store.interviewInvites("lea@acme-mail.test"),
        old: await store.interviewInvites("lea@acme.test"),
      }).toStrictEqual({
        out: true,
        fresh: true,
        corrected: true,
        old: false,
      });
    } finally {
      await setStoreEnv(store, was);
    }
  });

  it("remind a company of hundreds with work that grows with its size, not with its size squared", async () => {
    const { api } = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    await captureMail(store);
    const size = 300;
    const ids = Array.from({ length: size }, (_, index) => `big${index}`);
    await api.onboarding.confirmRoster({
      teams: [{ id: "big", name: "Operations", lead: null }],
      people: ids.map((id) => ({
        id,
        name: id,
        email: `${id}@acme.test`,
        team: "big",
      })),
    });
    const today = new Date().toISOString().slice(0, 10);
    await store.savePlan(
      { start: addDays(today, -1), days: 14 },
      { type: "system" }
    );
    await adminCommands().setAgreements({
      processing: true,
      assessment: true,
      council: "none",
    });
    await store.releaseDue();
    // Every link mail goes, fifty a delivery, at the outbox's pace: a
    // reminder follows only a link that reached its person.
    const from = Date.now();
    await deliverUntil(store, from, from + 60 * 60 * 1000);
    // The rows the store's own database reads while it reminds them all.
    const cursors: { rowsRead: number }[] = [];
    await runInDurableObject(store, (_instance, state) => {
      const { sql } = state.storage;
      const exec = sql.exec.bind(sql);
      Reflect.set(sql, "exec", (...args: Parameters<typeof exec>) => {
        const cursor = exec(...args);
        cursors.push(cursor);
        return cursor;
      });
    });
    const reminded = await store.remindDue(
      `${addDays(today, 5)}T08:00:00.000Z`
    );
    const rowsRead = cursors.reduce((sum, { rowsRead: n }) => sum + n, 0);
    // And the links the admin reads, every one with its mail's state.
    cursors.length = 0;
    const links = await store.linksToSend();
    const linkRows = cursors.reduce((sum, { rowsRead: n }) => sum + n, 0);
    await runInDurableObject(store, (_instance, state) => {
      Reflect.deleteProperty(state.storage.sql, "exec");
    });
    expect({
      reminded: reminded.length,
      // About 40 a person now; 640 a person when each one read the whole
      // roster and every interview again (2,000 people: millions of rows).
      withinBound: rowsRead < size * 100,
      links: links.length,
      // A few a person: never everyone's mail again for each one.
      linksWithinBound: linkRows < size * 20,
    }).toStrictEqual({
      reminded: size,
      withinBound: true,
      links: size,
      linksWithinBound: true,
    });
  });
});

describe("the onboarding's mail texts", () => {
  it("fill in every place in every language, and leave only the link to the outbox", () => {
    const words = {
      name: "Ana",
      company: "Acme",
      closes: "2026-10-30",
      replyTo: "ada@acme.test",
      origin: "https://acme.grasp.test",
    };
    const place = /\{[^}]*\}/u;
    const mails = interviewLocales.flatMap((locale) => [
      { locale, mail: linkMail({ ...words, locale, kind: "own" }), link: true },
      {
        locale,
        mail: linkMail({ ...words, locale, kind: "lead" }),
        link: true,
      },
      { locale, mail: reminderMail({ ...words, locale }), link: true },
      {
        locale,
        mail: updateMail({
          locale,
          origin: "https://acme.grasp.test",
          company: "Acme",
          closes: "2026-10-30",
          numbers: { asked: 17, talked: 11, leadsTalked: 2, leads: 3 },
        }),
        link: false,
      },
    ]);
    const wrong = mails.filter(({ mail, link }) => {
      const all = `${mail.subject}\n${mail.text}\n${mail.html}`;
      return (
        place.test(all.replaceAll("{{link}}", "")) ||
        mail.text.includes("{{link}}") !== link ||
        !mail.text.includes("30") ||
        (link && !mail.text.includes("Ana")) ||
        (!link &&
          !["17", "11", "2", "3"].every((count) => mail.text.includes(count)))
      );
    });
    expect(wrong.map(({ locale }) => locale)).toStrictEqual([]);
  });
});
