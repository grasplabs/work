import { addDays } from "@grasp-os/shared/admin/org-record";
import { errorPayloadSchema } from "@grasp-os/shared/errors";
import {
  interviewLeaveMaxBytes,
  interviewLeavePath,
} from "@grasp-os/shared/interview-leave";
import type { InterviewLeave } from "@grasp-os/shared/interview-leave";
import type {
  InterviewFact,
  InterviewProgress,
  InterviewSaved,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import {
  factRevision,
  participationNotice,
} from "@grasp-os/shared/interview-links";
import type { Roster } from "@grasp-os/shared/onboarding";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import noSenderDropped from "../src/db/onboarding/migrations/0054_no_sender_mail_dropped.sql";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { adminCommands } from "./admin-command.ts";
import { mockIdp } from "./idp.ts";
import {
  interviewOf,
  onTestDay,
  refusalOf,
  signedInAs,
  testDay,
  testDayStartsAt,
} from "./interview-link.ts";
import { captureMail, setStoreEnv } from "./mail-capture.ts";
import { clientOrigin } from "./sign-in-config.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  routed,
  signedIn,
  staffPerson,
  unique,
  whoami,
} from "./sign-in.ts";

// Everyone's own interview (src/onboarding/interview-rpc.ts), over core's
// connection (`CoreApi.interview`): it opens one person's interview, for
// the account signed in with the company's sign-in whose address it was
// sent to, while the interviews run, and nothing else. The cases of the
// threat model (GRA-307, GRA-1790), each tried here:
//
// - L1: an account with no interview opens nothing; no session is kept as
//   it is.
// - L2: the interviews' page gives no referrer and is kept by no cache.
// - L3: anyone else signed in, the admin among them, or nobody signed in,
//   gets nothing that was said, can neither save nor delete, and learns
//   nothing an account with no interview wouldn't; the interview belongs
//   to its account from the first opening, so a list edited afterwards, a
//   resend to another address or an account that opened first under
//   another address changes nothing; an interview sent to no address, or
//   to one shared by two on the list, opens for nobody; staff and another
//   site drive nothing.
// - L4: two tabs on the device never lose a save.
// - L5, L8: nothing opens before it went out, before the agreements, or
//   while the interviews are paused.
// - L6: after the last day nothing more is taken; deleting still works.
// - L7, L10: someone taken off the list has no interview, as an account
//   that never had one, and what they said is gone.
// - L9: a lost device costs nothing: they sign in on another one; staff
//   give a new start, after which their address opens it again.
// - L11: each connection counts its calls before anything is looked up,
//   and the store counts calls per interview.
// - P3: a save with anything but an interview in it is refused.
// - D3: a copy left open can't save a deleted interview back.
// - W7, and the company not learning who talked: the audit log gets
//   nothing of what anyone did in their interview.
//
// And the interview's side of read-back approval (GRA-329):
//
// - T1: taking part is kept with the notice it was for, its purpose and
//   audience; an older notice is refused.
// - T4: anyone else signed in, the admin too, can't take part, approve or
//   withdraw for them.
// - T5: withdrawing works whenever deleting does, and nobody takes part
//   again after it: not after a delete, nor a new start from staff.
// - T6: after the last day nothing is approved any more.
// - T7: taking part and withdrawing asked again answer as the first time.

const idp = mockIdp();

/** Words nobody else uses, to look for where they must not be. */
const sentinel = "Quillfeather ledger seventeen";

const dayMs = 24 * 60 * 60 * 1000;

/** Where someone's interview is, with what they said. */
const progress = (text = sentinel): InterviewProgress => ({
  person: "progress",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What did you do this morning?" },
    { from: "person", text, typed: true },
  ],
  facts: [{ id: "f1", tag: "step", text, record: text }],
  phase: "story",
  wants: "answer",
  startedAt: Date.now(),
  confirmed: 0,
  adding: false,
  addedAt: 0,
});

/** Everyone's address on the list: their id, at the company's domain. */
const emailOf = (person: string): string => `${person}@acme.test`;

/**
 * A fresh onboarding in the deployment's one store, running since
 * yesterday: Sales led by its lead, with one more; Ops, without a lead,
 * with two. Every interview due is out: the lead's and Ops's, not the
 * other Sales person's. Returns everyone's ids, and Oli signed in.
 */
const running = async () => {
  const store = onboardingStore(env);
  const id = unique();
  const ids = {
    lead: `lead-${id}`,
    member: `member-${id}`,
    oli: `oli-${id}`,
    ona: `ona-${id}`,
  };
  const roster: Roster = {
    teams: [
      { id: "sales", name: "Sales", lead: ids.lead, does: "", off: false },
      { id: "ops", name: "Ops", lead: null, does: "", off: false },
    ],
    people: [
      { id: ids.lead, name: "Lea Lund", team: "sales" },
      { id: ids.member, name: "Sam Berg", team: "sales" },
      { id: ids.oli, name: "Oli Olsen", team: "ops" },
      { id: ids.ona, name: "Ona Ek", team: "ops" },
    ].map((person) => ({
      ...person,
      email: emailOf(person.id),
      title: "",
      away: false,
    })),
  };
  const by = { type: "system" } as const;
  await store.setPaused(false, by);
  await store.saveRoster(roster, by);
  await store.savePlan({ start: addDays(testDay, -1), days: 14 }, by);
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  await store.releaseDue();
  return {
    store,
    ids,
    roster,
    // Oli, signed in with the company's sign-in as the address their
    // interview went to: what most of these tests open it as.
    me: await signedInAs(emailOf(ids.oli)),
  };
};

/**
 * Core's bindings, with every call to the onboarding's object and to the
 * Brain's stores noted, by binding and method, in `calls`.
 */
const watchedEnv = (): { env: Env; calls: string[] } => {
  const calls: string[] = [];
  const stubOf = (binding: string, stub: object): object =>
    new Proxy(stub, {
      get: (target, name): unknown => {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== "function") {
          return member;
        }
        return (...given: unknown[]): unknown => {
          calls.push(`${binding}.${String(name)}`);
          return Reflect.apply(member, target, given);
        };
      },
    });
  const namespaceOf = <T extends object>(binding: string, namespace: T): T =>
    new Proxy(namespace, {
      get: (target, name): unknown => {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== "function") {
          return member;
        }
        return (...given: unknown[]): unknown => {
          const made: unknown = Reflect.apply(member, target, given);
          if (typeof made !== "object" || made === null) {
            return made;
          }
          if (name === "jurisdiction") {
            return namespaceOf(binding, made);
          }
          return name === "get" || name === "getByName"
            ? stubOf(binding, made)
            : made;
        };
      },
    });
  return {
    env: {
      ...env,
      ONBOARDING: namespaceOf("onboarding", env.ONBOARDING),
      BRAIN_STORE: namespaceOf("brain", env.BRAIN_STORE),
    },
    calls,
  };
};

/** The interview whoever `cookie` signs in has, as the page reaches it. */
const interviewAs = (cookie: string, coreEnv: Env = env) =>
  interviewOf({ cookie }, coreEnv);

/** Opens the interview of whoever `cookie` signs in: what it opened. */
const opened = async (cookie: string): Promise<InterviewSession> =>
  await interviewAs(cookie).open();

/** Opening it, as `outcome` reads it: "ok", or the refusal's code. */
const openOutcome = async (cookie: string): Promise<string> =>
  await outcome(interviewAs(cookie).open());

/** Whatever a page someone changed sends as where its interview is: core reads it, not the test. */
const anyProgress = z.custom<InterviewProgress>();

/**
 * A save as the page sends it, `sent` whatever it holds: the page is the
 * browser's, and core reads what it sends as it would anything.
 */
const save = async (
  cookie: string,
  version: number,
  sent: unknown = progress(),
  page?: { id: string; save: number }
): Promise<InterviewSaved> =>
  await interviewAs(cookie).save({
    version,
    progress: anyProgress.parse(sent),
    ...(page === undefined ? {} : { page }),
  });

/** A save's answer when it was taken: kept or not (`saved`), or else its refusal's code. */
const saveOutcome = async (
  cookie: string,
  version: number,
  sent: unknown = progress()
): Promise<string> => await outcome(save(cookie, version, sent));

const remove = async (cookie: string) => await interviewAs(cookie).delete();

const takePart = async (
  cookie: string,
  notice: number = participationNotice.version
) => await interviewAs(cookie).participate(notice);

const withdraw = async (cookie: string) => await interviewAs(cookie).withdraw();

/** The approval of the fact `progress()` writes down, as it stands. */
const approvedFact = async () => [
  {
    id: "f1",
    revision: await factRevision({
      id: "f1",
      tag: "step",
      text: sentinel,
      record: sentinel,
    }),
  },
];

/** An approval of the fact `progress()` writes down, as it stands. */
const approveFact = async (cookie: string) =>
  await interviewAs(cookie).approve(await approvedFact());

/** A line marked as shared as how the team works, its words read back and kept the same. */
const sharedLine = (
  id: string,
  tag: InterviewFact["tag"],
  words: string
): InterviewFact => ({ id, tag, text: words, record: words, share: "team" });

/** Every value in the store's tables, as text. */
const storeText = async (): Promise<string> =>
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    const tables = state.storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\'"
      )
      .toArray()
      .map(({ name }) => name);
    return JSON.stringify(
      tables.map((table) =>
        state.storage.sql.exec(`SELECT * FROM "${table}"`).toArray()
      )
    );
  });

/** What the onboarding's own log says of someone. */
const staffLog = async (person: string): Promise<string[]> =>
  await runInDurableObject(onboardingStore(env), (_instance, state) =>
    state.storage.sql
      .exec<{ what: string }>(
        "SELECT what FROM events WHERE about = ? ORDER BY seq",
        person
      )
      .toArray()
      .map(({ what }) => what)
  );

/**
 * A farewell as the page sends it as it goes (`POST /api/interviews/leave`),
 * `sent` whatever it holds, from `origin`, with `cookie` if any: its status,
 * its refusal's code if any, and whether it is kept from a referrer and a
 * cache.
 */
const leave = async (
  cookie: string | undefined,
  sent: InterviewLeave | string,
  origin = clientOrigin
) => {
  const headers = new Headers({ origin, "content-type": "application/json" });
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  const answer = await routed(interviewLeavePath, {
    method: "POST",
    headers,
    body: typeof sent === "string" ? sent : JSON.stringify(sent),
  });
  const refused = errorPayloadSchema.safeParse(
    answer.status === 204 ? null : await answer.json()
  );
  return {
    status: answer.status,
    code: refused.data?.code,
    kept:
      answer.headers.get("referrer-policy") === "no-referrer" &&
      answer.headers.get("cache-control") === "no-store",
  };
};

/** Someone signed in with the company's sign-in to whom no interview was sent. */
const nobodysAccount = async (): Promise<string> =>
  await signedInAs(`nobody-${unique()}@acme.test`);

describe("an account with no interview", () => {
  beforeEach(onTestDay);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens nothing, the page gives no referrer and is kept by no cache, and the store keeps no session as it is (L1, L2)", async () => {
    const { me } = await running();
    const nobody = await nobodysAccount();
    const refused = await openOutcome(nobody);
    await opened(me);
    const page = await routed(interviewPagePath);
    expect({
      refused,
      referrer: page.headers.get("referrer-policy"),
      cache: page.headers.get("cache-control"),
    }).toStrictEqual({
      refused: "interview.not_found",
      referrer: "no-referrer",
      cache: "no-store",
    });
    const kept = await storeText();
    const token = me.split("=")[1]?.split(".")[0] ?? me;
    expect(kept.includes(token)).toBeFalsy();
  });
});

describe("someone's own interview", () => {
  beforeEach(onTestDay);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens for the account its address signs in, keeps what they say, and gives it back on another device they sign in on", async () => {
    const { ids, me } = await running();
    const first = await opened(me);
    await takePart(me);
    expect(first).toMatchObject({
      state: "open",
      name: "Oli",
      team: "Ops",
      lead: null,
      kind: "own",
      closed: false,
      progress: null,
      version: 0,
    });
    await expect(save(me, 0)).resolves.toStrictEqual({
      saved: true,
      version: 1,
    });
    // Signed in again, as on their phone: the same person, a new session.
    const phone = await signedInAs(emailOf(ids.oli));
    const back = await opened(phone);
    expect({
      newSession: phone !== me,
      version: back.version,
      said: back.progress?.lines[1]?.text,
    }).toStrictEqual({ newSession: true, version: 1, said: sentinel });
  });

  it("gives back their place in the read-back only when it was kept under the order its parts are read in now: otherwise it starts over", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    const reading = { ...progress(), wants: "readback", confirmed: 1 };
    // Kept by a page from before the order changed: it names no order.
    await save(me, 0, reading);
    const before = await opened(me);
    // Kept again by the page as it holds it now.
    await save(me, 1, { ...before.progress, confirmed: 1 });
    const now = await opened(me);
    expect({
      before: before.progress?.confirmed,
      now: now.progress?.confirmed,
      said: now.progress?.lines[1]?.text,
    }).toStrictEqual({ before: 0, now: 1, said: sentinel });
  });

  it("keeps the clock that leaves time away out of the minutes, and gives it back (GRA-1468)", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    const withClock = {
      ...progress(),
      seenAt: Date.now(),
      awayMs: 20 * 60 * 60_000,
    };
    await expect(save(me, 0, withClock)).resolves.toStrictEqual({
      saved: true,
      version: 1,
    });
    const back = await opened(me);
    expect({
      seenAt: back.progress?.seenAt,
      awayMs: back.progress?.awayMs,
    }).toStrictEqual({ seenAt: withClock.seenAt, awayMs: withClock.awayMs });
    // A clock that is no clock is refused whole, as anything else would be.
    await expect(
      saveOutcome(me, 1, { ...progress(), awayMs: -5 })
    ).resolves.toBe("interview.invalid");
  });

  it("gives anyone else, signed in or not, the admin too, nothing that was said, and nothing an account with no interview wouldn't get (L3)", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0);
    // The configured admin, and a team-mate, each signed in as themselves.
    const admin = await signedInAs("ada@acme.test");
    const mate = await signedInAs(`mate-${unique()}@acme.test`);
    const none = await refusalOf(interviewAs(await nobodysAccount()).open());
    const asked = {
      admin: await refusalOf(interviewAs(admin).open()),
      mate: await refusalOf(interviewAs(mate).open()),
      signedOut: await refusalOf(interviewAs("").open()),
    };
    expect(asked).toStrictEqual({
      admin: none,
      mate: none,
      signedOut: {
        code: "interview.sign_in",
        message: "Sign in with your work account to open your interview.",
      },
    });
    expect(none).toMatchObject({ code: "interview.not_found" });
    expect(JSON.stringify(asked)).not.toContain(sentinel);
    expect([
      await saveOutcome(admin, 1, progress("Overwritten")),
      await outcome(remove(mate)),
    ]).toStrictEqual(["interview.not_found", "interview.not_found"]);
    const mine = await opened(me);
    expect(JSON.stringify(mine)).toContain(sentinel);
  });

  it("is never someone else's for having opened first under another address: theirs isn't the one it went to (L3)", async () => {
    const { me } = await running();
    const forwarded = await signedInAs(`forwarded-${unique()}@acme.test`);
    const first = await openOutcome(forwarded);
    const mine = await opened(me);
    expect({ first, mine: mine.state }).toStrictEqual({
      first: "interview.not_found",
      mine: "open",
    });
  });

  it("stays the account's it first opened for, whatever the list says or a mail goes to afterwards (L3)", async () => {
    const { ids, roster, store, me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0);
    // The admin puts their own address on Oli's entry, and the invitation
    // goes out to it again.
    const theirs = `taker-${unique()}@acme.test`;
    await store.saveRoster(
      {
        ...roster,
        people: roster.people.map((person) =>
          person.id === ids.oli ? { ...person, email: theirs } : person
        ),
      },
      { type: "system" }
    );
    await store.remindDue(new Date(testDayStartsAt + 10 * dayMs).toISOString());
    const taker = await signedInAs(theirs);
    const taken = await openOutcome(taker);
    const mine = await opened(me);
    expect({
      taken,
      mine: mine.progress?.lines[1]?.text,
    }).toStrictEqual({
      taken: "interview.not_found",
      mine: sentinel,
    });
  });

  it("opens only the interview an account already holds, never another listed person's sent to its address since (L3)", async () => {
    const { ids, roster, store, me } = await running();
    await opened(me);
    // Oli's address moves to a new entry, Oli keeping another.
    const pia = `pia-${unique()}`;
    await store.saveRoster(
      {
        ...roster,
        people: [
          ...roster.people.map((person) =>
            person.id === ids.oli
              ? { ...person, email: `oli-new-${unique()}@acme.test` }
              : person
          ),
          {
            id: pia,
            name: "Pia Holm",
            email: emailOf(ids.oli),
            team: "ops",
            title: "",
            away: false,
          },
        ],
      },
      { type: "system" }
    );
    await store.releaseDue();
    const mine = await opened(me);
    const piaHeldBy = await runInDurableObject(store, (_instance, state) =>
      state.storage.sql
        .exec<{ account: string | null }>(
          "SELECT user_id AS account FROM links WHERE person = ?",
          pia
        )
        .toArray()
        .map(({ account }) => account)
    );
    expect({ mine: mine.name, piaHeldBy }).toStrictEqual({
      mine: "Oli",
      piaHeldBy: [null],
    });
  });

  it("opens for the address it went to though the list changed since, and never for the new one (L3)", async () => {
    const { ids, roster, store, me } = await running();
    const theirs = `taker-${unique()}@acme.test`;
    await store.saveRoster(
      {
        ...roster,
        people: roster.people.map((person) =>
          person.id === ids.oli ? { ...person, email: theirs } : person
        ),
      },
      { type: "system" }
    );
    const taker = await signedInAs(theirs);
    const taken = await openOutcome(taker);
    const mine = await opened(me);
    expect({ taken, mine: mine.state }).toStrictEqual({
      taken: "interview.not_found",
      mine: "open",
    });
  });

  it("opens an interview no mail carried, where the deployment sends none, for the address the list has now: a wrong one is put right by saving the list (L3)", async () => {
    const was = await setStoreEnv(onboardingStore(env), { EMAIL: undefined });
    try {
      const { ids, roster, store, me } = await running();
      const right = `right-${unique()}@acme.test`;
      await store.saveRoster(
        {
          ...roster,
          people: roster.people.map((person) =>
            person.id === ids.oli ? { ...person, email: right } : person
          ),
        },
        { type: "system" }
      );
      const wrong = await openOutcome(me);
      const theirs = await opened(await signedInAs(right));
      expect({ wrong, theirs: theirs.state }).toStrictEqual({
        wrong: "interview.not_found",
        theirs: "open",
      });
    } finally {
      await setStoreEnv(onboardingStore(env), was);
    }
  });

  it("opens, once the admin corrects the address of an invitation that bounced and the sender is gone since, for the corrected address alone (L3)", async () => {
    const store = onboardingStore(env);
    // Lea's invitation goes; Oli's bounces; Ona's goes.
    await captureMail(store, "sent", "E_RECIPIENT_SUPPRESSED", "sent");
    const { ids, me } = await running();
    await store.deliverMail();
    const right = `right-${unique()}@acme.test`;
    const was = await setStoreEnv(store, { EMAIL: undefined });
    try {
      await store.correctAddress(ids.oli, right, { type: "system" });
      const wrong = await openOutcome(me);
      const theirs = await opened(await signedInAs(right));
      expect({ wrong, theirs: theirs.state }).toStrictEqual({
        wrong: "interview.not_found",
        theirs: "open",
      });
    } finally {
      await setStoreEnv(store, was);
    }
  });

  it("opens, after the migration that takes away the mails never tried for want of a sender, for the address the list has now (L3)", async () => {
    const store = onboardingStore(env);
    const was = await setStoreEnv(store, { EMAIL: undefined });
    try {
      const { ids, roster, me } = await running();
      // As a deployment kept it before: Oli's invitation bound his
      // interview to the address it went to, then ended failed for want of
      // a sender.
      await runInDurableObject(store, (_instance, state) => {
        const [link] = state.storage.sql
          .exec<{ sentAt: string }>(
            "SELECT sent_at AS sentAt FROM links WHERE person = ?",
            ids.oli
          )
          .toArray();
        state.storage.sql.exec(
          "UPDATE links SET sent_to_email = ? WHERE person = ?",
          emailOf(ids.oli),
          ids.oli
        );
        state.storage.sql.exec(
          "INSERT INTO mail_outbox (key, about, to_address, mail, fill, state, attempts, next_at, queued_at, settled_at, reason) VALUES (?, ?, ?, '{}', ?, 'failed', 1, 0, ?, ?, 'mail.no_sender')",
          `link/${ids.oli}/${link?.sentAt ?? ""}`,
          ids.oli,
          emailOf(ids.oli),
          ids.oli,
          link?.sentAt ?? "",
          link?.sentAt ?? ""
        );
        for (const statement of noSenderDropped.split(
          "--> statement-breakpoint"
        )) {
          state.storage.sql.exec(statement);
        }
      });
      const right = `right-${unique()}@acme.test`;
      await store.saveRoster(
        {
          ...roster,
          people: roster.people.map((person) =>
            person.id === ids.oli ? { ...person, email: right } : person
          ),
        },
        { type: "system" }
      );
      const wrong = await openOutcome(me);
      const theirs = await opened(await signedInAs(right));
      expect({ wrong, theirs: theirs.state }).toStrictEqual({
        wrong: "interview.not_found",
        theirs: "open",
      });
    } finally {
      await setStoreEnv(store, was);
    }
  });

  it("opens for nobody while it was sent to no address, and for the address once the list has one (L3)", async () => {
    // Where the deployment sends no mail, nothing binds an interview to an
    // address: the list's counts, and Ona has none on it at first.
    const was = await setStoreEnv(onboardingStore(env), { EMAIL: undefined });
    try {
      const { ids, roster, store } = await running();
      await store.saveRoster(
        {
          ...roster,
          people: roster.people.map((person) =>
            person.id === ids.ona ? { ...person, email: "" } : person
          ),
        },
        { type: "system" }
      );
      const ona = await signedInAs(emailOf(ids.ona));
      const before = await openOutcome(ona);
      await store.saveRoster(
        {
          ...roster,
          people: roster.people.map((person) =>
            person.id === ids.ona
              ? { ...person, email: emailOf(ids.ona) }
              : person
          ),
        },
        { type: "system" }
      );
      const after = await opened(ona);
      expect({
        before,
        after: { state: after.state, name: after.name },
      }).toStrictEqual({
        before: "interview.not_found",
        after: { state: "open", name: "Ona" },
      });
    } finally {
      await setStoreEnv(onboardingStore(env), was);
    }
  });

  it("opens for neither of two on the list with the same address (L3)", async () => {
    const { ids, roster, store } = await running();
    const shared = `shared-${unique()}@acme.test`;
    await store.saveRoster(
      {
        ...roster,
        people: roster.people.map((person) =>
          person.id === ids.oli || person.id === ids.lead
            ? { ...person, email: shared }
            : person
        ),
      },
      { type: "system" }
    );
    const them = await signedInAs(shared);
    await expect(openOutcome(them)).resolves.toBe("interview.not_found");
  });

  it("drives nothing for a connection another site opened, nor for Grasp's staff", async () => {
    const { me } = await running();
    const fromElsewhere = await routed("/rpc", {
      headers: {
        upgrade: "websocket",
        origin: "https://elsewhere.example",
        cookie: me,
      },
    });
    const refused = errorPayloadSchema.safeParse(await fromElsewhere.json());
    const staff = await signedIn(idp, "grasp-staff", staffPerson());
    expect({
      fromElsewhere: [
        fromElsewhere.status,
        fromElsewhere.webSocket === null,
        refused.data?.code,
      ],
      staff: await openOutcome(staff),
      own: await openOutcome(me),
    }).toStrictEqual({
      fromElsewhere: [403, true, "request.forbidden"],
      staff: "interview.sign_in",
      own: "ok",
    });
  });

  it("takes the farewell a page sends as it goes: its last save, for its own account alone, from its own site, read no further than a farewell may be (L2, L3, L4)", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0);
    const last = { save: { version: 1, progress: progress("Last words") } };
    const admin = await signedInAs("ada@acme.test");
    const refusals = {
      elsewhere: await leave(me, last, "https://elsewhere.example"),
      nobody: await leave(undefined, last),
      admin: await leave(admin, last),
      empty: await leave(undefined, {}),
      unread: await leave(me, "{"),
      tooLong: await leave(me, {
        save: {
          version: 1,
          progress: progress("x".repeat(interviewLeaveMaxBytes)),
        },
      }),
    };
    const untouched = await opened(me);
    const own = await leave(me, last);
    const after = await opened(me);
    expect({
      refusals,
      untouched: [untouched.version, untouched.progress?.lines[1]?.text],
      own,
      after: [after.version, after.progress?.lines[1]?.text],
      ownAgain: await leave(me, last),
    }).toStrictEqual({
      refusals: {
        elsewhere: { status: 403, code: "request.forbidden", kept: true },
        nobody: { status: 401, code: "interview.sign_in", kept: true },
        admin: { status: 404, code: "interview.not_found", kept: true },
        empty: { status: 400, code: "interview.invalid", kept: true },
        unread: { status: 400, code: "interview.invalid", kept: true },
        tooLong: { status: 400, code: "interview.invalid", kept: true },
      },
      untouched: [1, sentinel],
      own: { status: 204, code: undefined, kept: true },
      after: [2, "Last words"],
      // Sent again from an older copy, as a second tab's: kept as it is.
      ownAgain: { status: 204, code: undefined, kept: true },
    });
  });

  it("approves what they agreed to in the save a farewell carries, that alone, and nothing of a save it refuses (T2, T3)", async () => {
    const { ids, store, me } = await running();
    await opened(me);
    await takePart(me);
    const agreed = sharedLine("f1", "step", "Opens the ticket.");
    const after = sharedLine("f2", "step", "Closes the ticket.");
    const completed: InterviewProgress = {
      ...progress(),
      person: "completed",
      facts: [agreed, after],
    };
    const kept = await leave(me, {
      save: { version: 0, progress: completed, agreed: ["f1"] },
    });
    const drawn = await store.drawInput(ids.oli);
    // From an older copy: refused, so what it says of the other line counts for nothing.
    const stale = await leave(me, {
      save: { version: 0, progress: completed, agreed: ["f1", "f2"] },
    });
    const still = await store.drawInput(ids.oli);
    expect({
      kept: kept.status,
      drawn: drawn?.facts,
      stale: stale.status,
      still: still?.facts,
    }).toStrictEqual({
      kept: 204,
      drawn: [{ tag: "step", record: "Opens the ticket." }],
      stale: 204,
      still: [{ tag: "step", record: "Opens the ticket." }],
    });
  });

  it("counts each connection's calls before anything is looked up: past sixty a minute it waits, however many interviews it asks for, and another doesn't (L11)", async () => {
    const { me } = await running();
    const watched = watchedEnv();
    const { core } = await openRpc(await nobodysAccount(), {
      coreEnv: watched.env,
    });
    const codes = [];
    for (let call = 0; call < 61; call += 1) {
      // A new interview asked for each time: the connection counts, not it.
      // oxlint-disable-next-line no-await-in-loop -- one call after another
      codes.push(await outcome(core.interview().open()));
    }
    const asked = watched.calls.length;
    const past = await outcome(core.interview().open());
    expect({
      sixtieth: codes[59],
      sixtyFirst: codes[60],
      past,
      askedPast: watched.calls.length - asked,
      other: await openOutcome(me),
    }).toStrictEqual({
      sixtieth: "interview.not_found",
      sixtyFirst: "interview.limited",
      past: "interview.limited",
      askedPast: 0,
      other: "ok",
    });
  });

  it("never loses a save to a second tab: the older copy is answered with the one kept (L4)", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0);
    const first = await save(me, 1, progress("First tab"));
    const second = await save(me, 1, progress("Second tab"));
    expect(first).toStrictEqual({ saved: true, version: 2 });
    expect(second.saved ? null : second.progress?.lines[1]?.text).toBe(
      "First tab"
    );
  });

  it("keeps a page's later save over a version its earlier save made that it never heard of, and nobody else's (L4)", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    const page = crypto.randomUUID();
    const saved = async (
      version: number,
      text: string,
      from?: { id: string; save: number }
    ) => await save(me, version, progress(text), from);
    // The page's first save lands; its answer, version 1, never reaches it.
    await saved(0, "First", { id: page, save: 1 });
    // Another tab of theirs at version 0, one naming no page, and the
    // page's first save again, as a replay.
    const elsewhere = await saved(0, "Elsewhere", {
      id: crypto.randomUUID(),
      save: 2,
    });
    const unnamed = await saved(0, "Unnamed");
    const replayed = await saved(0, "Replayed", { id: page, save: 1 });
    // The page closes with a line removed since: it goes on from its own.
    const closing = await saved(0, "Closing", { id: page, save: 2 });
    // Its first save, arriving late, after the closing one.
    const late = await saved(0, "Late", { id: page, save: 1 });
    // Brought back from the back/forward cache, it saves on from version 0.
    const restored = await saved(0, "Restored", { id: page, save: 3 });
    const kept = await opened(me);
    expect({
      elsewhere: elsewhere.saved,
      unnamed: unnamed.saved,
      replayed: replayed.saved,
      closing,
      late: late.saved,
      restored,
      kept: kept.progress?.lines[1]?.text,
    }).toStrictEqual({
      elsewhere: false,
      unnamed: false,
      replayed: false,
      closing: { saved: true, version: 2 },
      late: false,
      restored: { saved: true, version: 3 },
      kept: "Restored",
    });
  });

  it("never lets a page's later save go on over another tab's save (L4)", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    const page = crypto.randomUUID();
    await save(me, 0, progress(), { id: page, save: 1 });
    // Another tab saves over the version the page's save made.
    await save(me, 1, progress(), { id: crypto.randomUUID(), save: 1 });
    const overOther = await save(me, 0, progress(), { id: page, save: 2 });
    expect(overOther.saved).toBeFalsy();
  });

  it("never lets a page's later save save it back over a delete after its own save (L4, D3)", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    const page = crypto.randomUUID();
    await save(me, 0, progress(), { id: page, save: 1 });
    await remove(me);
    await expect(
      outcome(save(me, 0, progress(), { id: page, save: 2 }))
    ).resolves.toBe("interview.deleted");
    await expect(storeText()).resolves.not.toContain(sentinel);
  });

  it("refuses a save with anything but an interview in it (P3)", async () => {
    const { me } = await running();
    await opened(me);
    const good = progress();
    const wrong = [
      { ...good, approvedBy: "the boss" },
      { ...good, facts: [{ id: "f1", tag: "salary", text: "x", record: "x" }] },
      { ...good, lines: [{ from: "person", text: "a".repeat(4001) }] },
      { ...good, lines: [{ from: "boss", text: "Do as I say" }] },
    ];
    const codes = await Promise.all(
      wrong.map(async (sent) => await saveOutcome(me, 0, sent))
    );
    expect(codes).toStrictEqual(Array.from(wrong, () => "interview.invalid"));
  });
});

const caller = (person: string) => ({
  account: `account-${person}`,
  address: emailOf(person),
});

describe("when an interview opens", () => {
  beforeEach(onTestDay);
  afterEach(() => {
    vi.useRealTimers();
  });

  // No interview goes out before the agreements are in, and once one did
  // they stay as agreed (onboarding.test.ts): one out without them can't be.
  it("opens nothing before it went out (L5)", async () => {
    const { ids } = await running();
    // The lead hasn't talked: their team's other interviews wait. Not yet
    // sent, it was sent to nobody, so it opens for nobody.
    const member = await signedInAs(emailOf(ids.member));
    await expect(openOutcome(member)).resolves.toBe("interview.not_found");
  });

  it("takes nothing while the interviews are paused, and opens again after (L8)", async () => {
    const { store, me } = await running();
    await opened(me);
    await takePart(me);
    const { userId } = await whoami(me);
    // Pause on the same object while the save hashes its facts. A save
    // already under way must respect the pause too.
    const saving = await runInDurableObject(store, async (instance) => {
      const pending = instance.saveInterview(userId, 0, progress());
      instance.setPaused(true, { type: "system" });
      return await pending;
    });
    const paused = [await openOutcome(me), await saveOutcome(me, 0)];
    await store.setPaused(false, { type: "system" });
    const resumed = await save(me, 0);
    expect({
      during: saving.ok ? saving.value : saving.code,
      paused,
      resumed: resumed.saved,
    }).toStrictEqual({
      during: "interview.paused",
      paused: ["interview.paused", "interview.paused"],
      resumed: true,
    });
  });

  it("takes nothing more after the last day, and can still be deleted (L6)", async () => {
    const { store, me } = await running();
    await opened(me);
    await saveOutcome(me, 0);
    await store.savePlan(
      { start: addDays(testDay, -20), days: 14 },
      { type: "system" }
    );
    const closed = await opened(me);
    const late = await saveOutcome(me, 1);
    const deleted = await outcome(remove(me));
    expect({ closed: closed.closed, late, deleted }).toStrictEqual({
      closed: true,
      late: "interview.closed",
      deleted: "ok",
    });
  });

  it("adds and deletes for 7 days after they first approved, then only reads", async () => {
    const { ids, me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0, { ...progress(), person: "completed" });
    /** As if they first approved `days` days ago. */
    const approvedAgo = async (days: number): Promise<void> => {
      await runInDurableObject(onboardingStore(env), (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE interview_states SET completed_at = ? WHERE person = ?",
          new Date(Date.now() - days * dayMs).toISOString(),
          ids.oli
        );
      });
    };
    await approvedAgo(7);
    const lastDay = await opened(me);
    const added = await saveOutcome(me, lastDay.version);
    await approvedAgo(8);
    const after = await opened(me);
    const late = await saveOutcome(me, after.version);
    const deleted = await outcome(remove(me));
    expect({
      lastDay: { readOnly: lastDay.readOnly, added },
      after: {
        readOnly: after.readOnly,
        closed: after.closed,
        read: (after.progress?.lines.length ?? 0) > 0,
        late,
        deleted,
      },
    }).toStrictEqual({
      lastDay: { readOnly: false, added: "ok" },
      after: {
        readOnly: true,
        closed: false,
        read: true,
        late: "interview.closed",
        deleted: "interview.closed",
      },
    });
    await expect(storeText()).resolves.toContain(sentinel);
  });

  it("answers someone taken off the list as an account that never had an interview, and forgets what they said (L7, L10)", async () => {
    const { store, ids, me } = await running();
    await opened(me);
    await saveOutcome(me, 0);
    const view = await store.view();
    const roster = view.roster ?? { teams: [], people: [] };
    await store.saveRoster(
      {
        ...roster,
        people: roster.people.filter(({ id }) => id !== ids.oli),
      },
      { type: "system" }
    );
    const gone = await refusalOf(interviewAs(me).open());
    const never = await refusalOf(interviewAs(await nobodysAccount()).open());
    expect(gone).toStrictEqual(never);
    await expect(storeText()).resolves.not.toContain(sentinel);
  });

  it("counts calls per interview: past sixty a minute an interview waits, the others don't (L11)", async () => {
    const { store, ids } = await running();
    const now = new Date(testDayStartsAt + 60 * 60 * 1000).toISOString();
    const answers = [];
    for (let call = 0; call < 61; call += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one call after another
      answers.push(await store.openInterview(caller(ids.oli), now));
    }
    const other = await store.openInterview(caller(ids.lead), now);
    expect({
      sixtieth: answers[59]?.ok,
      sixtyFirst: answers[60]?.ok === false ? answers[60].code : "ok",
      other: other.ok,
    }).toStrictEqual({
      sixtieth: true,
      sixtyFirst: "interview.limited",
      other: true,
    });
  });

  it("counts each turn of an interview once against its sixty calls a minute", async () => {
    const { store, ids } = await running();
    const now = new Date(testDayStartsAt + 2 * 60 * 60 * 1000).toISOString();
    const account = `account-${ids.oli}`;
    // Opened once: one call.
    await store.openInterview({ account, address: emailOf(ids.oli) }, now);
    const codes: string[] = [];
    for (let turn = 0; turn < 60; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      const answer = await store.turnContext(account, now);
      codes.push(answer.ok ? "ok" : answer.code);
    }
    // Calls 2 to 60 are turns; the sixty-first call, the last turn, waits.
    expect({
      limitedAt: codes.indexOf("interview.limited"),
    }).toStrictEqual({ limitedAt: 59 });
  });

  it("never counts someone else's calls against an interview: theirs answer as an account's with none, call after call, and its person is never held up (L3, L11)", async () => {
    const { me } = await running();
    await opened(me);
    const admin = await signedInAs("ada@acme.test");
    const nobody = await nobodysAccount();
    const theirs = [];
    const nobodys = [];
    for (let call = 0; call < 61; call += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one call after another
      theirs.push(await refusalOf(interviewAs(admin).open()));
      // oxlint-disable-next-line no-await-in-loop -- one call after another
      nobodys.push(await refusalOf(interviewAs(nobody).open()));
    }
    expect({
      last: theirs.at(-1),
      mine: await openOutcome(me),
    }).toStrictEqual({ last: nobodys.at(-1), mine: "ok" });
  });

  it("does no more for someone else than for an account with no interview: the same calls to the onboarding, none to the Brain, whatever they ask (L3)", async () => {
    const { me } = await running();
    // Oli's interview is under way, approved, and so in the Brain.
    await opened(me);
    await takePart(me);
    await save(me, 0);
    await approveFact(me);
    const admin = await signedInAs("ada@acme.test");
    const nobody = await nobodysAccount();
    const facts = await approvedFact();
    const asks = [
      async (interview: ReturnType<typeof interviewAs>) =>
        await interview.save({ version: 1, progress: progress() }),
      async (interview: ReturnType<typeof interviewAs>) =>
        await interview.delete(),
      async (interview: ReturnType<typeof interviewAs>) =>
        await interview.approve(facts),
      async (interview: ReturnType<typeof interviewAs>) =>
        await interview.withdraw(),
    ];
    const callsOf = async (cookie: string) => {
      const answers: { code: string; calls: string[] }[] = [];
      for (const ask of asks) {
        const watched = watchedEnv();
        // oxlint-disable-next-line no-await-in-loop -- one ask after another
        const code = await outcome(ask(interviewAs(cookie, watched.env)));
        answers.push({ code, calls: watched.calls });
      }
      return answers;
    };
    const theirs = await callsOf(admin);
    expect({
      theirs,
      brain: theirs
        .flatMap(({ calls }) => calls)
        .filter((call) => call.startsWith("brain.")),
    }).toStrictEqual({ theirs: await callsOf(nobody), brain: [] });
    expect(theirs.map(({ code }) => code)).toStrictEqual(
      Array.from(asks, () => "interview.not_found")
    );
  });
});

describe("deleting and starting again", () => {
  beforeEach(onTestDay);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("deletes at once, and no copy from before, saved or not, can save it back after a new start (D3)", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0);
    const deleted = await remove(me);
    const empty = await opened(me);
    // A tab that saved before the delete, and one that never saved.
    const back = await saveOutcome(me, 1);
    const unsaved = await saveOutcome(me, 0);
    // Taking part went with the delete: they agree again before anything new is kept.
    await takePart(me);
    const fresh = await saveOutcome(me, empty.version, progress("A new start"));
    // Once the new start is saved, the old copies still can't overwrite it.
    const stale = await save(me, 1);
    const kept = await opened(me);
    expect({
      deleted,
      progress: empty.progress,
      back,
      unsaved,
      fresh,
      stale: stale.saved,
      kept: kept.progress?.lines[1]?.text,
    }).toStrictEqual({
      deleted: { deleted: true },
      progress: null,
      back: "interview.deleted",
      unsaved: "interview.deleted",
      fresh: "ok",
      stale: false,
      kept: "A new start",
    });
    await expect(storeText()).resolves.not.toContain(sentinel);
  });

  it("leads everyone on the roster to the interviews' page, where theirs opens, and nobody else anywhere", async () => {
    const { store, ids } = await running();
    const link = await store.linkOf(ids.ona);
    const first = await opened(await signedInAs(emailOf(ids.ona)));
    expect({
      link,
      state: first.state,
      name: first.name,
    }).toStrictEqual({ link: interviewPagePath, state: "open", name: "Ona" });
    await expect(store.linkOf("nobody")).resolves.toBeNull();
  });

  it("gives a new start from Grasp's admin, after which it opens for its address again, and for no one else (L9)", async () => {
    const { ids, me } = await running();
    await opened(me);
    await saveOutcome(me, 0);
    await adminCommands().newStart(ids.oli);
    const stranger = await signedInAs(`stranger-${unique()}@acme.test`);
    const refused = await openOutcome(stranger);
    const fresh = await opened(me);
    expect({ refused, fresh: fresh.progress }).toStrictEqual({
      refused: "interview.not_found",
      fresh: null,
    });
  });
});

describe("taking part, approving and withdrawing", () => {
  beforeEach(onTestDay);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps who took part, to which notice, for what and whom, and answers the same when asked again (T1, T7)", async () => {
    const { ids, me } = await running();
    await opened(me);
    const old = await outcome(takePart(me, participationNotice.version + 1));
    const before = await opened(me);
    const first = await takePart(me);
    const again = await takePart(me);
    await save(me, 0);
    const after = await opened(me);
    const kept = await runInDurableObject(
      onboardingStore(env),
      (_instance, state) =>
        state.storage.sql
          .exec(
            "SELECT notice, purpose, audience, withdrawn_at FROM participations WHERE person = ?",
            ids.oli
          )
          .toArray()
    );
    expect({
      old,
      before: before.progress,
      same: JSON.stringify(first) === JSON.stringify(again),
      told: after.progress?.told,
      kept,
    }).toStrictEqual({
      old: "interview.notice_changed",
      before: null,
      same: true,
      told: true,
      kept: [
        {
          notice: participationNotice.version,
          purpose: participationNotice.purpose,
          audience: participationNotice.audience,
          withdrawn_at: null,
        },
      ],
    });
  });

  it("lets nobody else signed in, the admin too, take part, approve or withdraw for them (T4)", async () => {
    const { me } = await running();
    await opened(me);
    // Where their interview is, with nothing they said in it yet: kept before they take part.
    await save(me, 0, { ...progress(), lines: [], facts: [] });
    const admin = await signedInAs("ada@acme.test");
    expect([
      await outcome(takePart(admin)),
      await outcome(approveFact(admin)),
      await outcome(withdraw(admin)),
    ]).toStrictEqual([
      "interview.not_found",
      "interview.not_found",
      "interview.not_found",
    ]);
    const mine = await opened(me);
    expect({
      told: mine.progress?.told,
      withdrawn: mine.withdrawn,
    }).toStrictEqual({ told: false, withdrawn: false });
  });

  it("withdraws once, whenever deleting works, keeps what was said theirs to read, and takes no one back after (T5, T7)", async () => {
    const { store, me } = await running();
    await opened(me);
    const unagreed = await outcome(withdraw(me));
    await takePart(me);
    await save(me, 0);
    await store.setPaused(true, { type: "system" });
    const first = await withdraw(me);
    const again = await withdraw(me);
    await store.setPaused(false, { type: "system" });
    const read = await opened(me);
    const back = await outcome(takePart(me));
    const deleted = await outcome(remove(me));
    expect({
      unagreed,
      same: JSON.stringify(first) === JSON.stringify(again),
      withdrawn: read.withdrawn,
      said: read.progress?.lines[1]?.text,
      told: read.progress?.told,
      back,
      deleted,
    }).toStrictEqual({
      unagreed: "interview.not_participating",
      same: true,
      withdrawn: true,
      said: sentinel,
      told: false,
      back: "interview.withdrawn",
      deleted: "ok",
    });
  });

  it.each([
    ["deleting it themselves", "delete"],
    ["a new start from Grasp's admin", "newStart"],
  ] as const)(
    "keeps a withdrawal final through %s: nobody takes part again (T5)",
    async (_, how) => {
      const { ids, store, me } = await running();
      await opened(me);
      await takePart(me);
      await save(me, 0);
      await withdraw(me);
      await (how === "delete"
        ? remove(me)
        : store.newStart(ids.oli, { type: "system" }));
      const read = await opened(me);
      expect({
        withdrawn: read.withdrawn,
        back: await outcome(takePart(me)),
      }).toStrictEqual({ withdrawn: true, back: "interview.withdrawn" });
    }
  );

  it("keeps no mark of someone who withdrew once they leave the roster", async () => {
    const { ids, store, me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0);
    await withdraw(me);
    const marks = async () =>
      await runInDurableObject(onboardingStore(env), (_instance, state) =>
        state.storage.sql
          .exec(
            "SELECT withdrawn_at FROM participations WHERE person = ?",
            ids.oli
          )
          .toArray()
      );
    const before = await marks();
    const { roster } = await store.view();
    await store.saveRoster(
      {
        teams: roster?.teams ?? [],
        people: (roster?.people ?? []).filter(({ id }) => id !== ids.oli),
      },
      { type: "system" }
    );
    expect({ before: before.length, after: await marks() }).toStrictEqual({
      before: 1,
      after: [],
    });
  });

  it("approves nothing after the last day: what wasn't approved stays theirs alone (T6)", async () => {
    const { ids, store, me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0);
    await store.savePlan(
      { start: addDays(testDay, -20), days: 14 },
      { type: "system" }
    );
    expect({
      late: await outcome(approveFact(me)),
      drawn: await store.drawInput(ids.oli),
    }).toStrictEqual({ late: "interview.closed", drawn: null });
  });

  it("binds where each line goes: an approval naming a line shared that was saved only counted anonymously approves nothing, and approved as saved it tells the team nothing (GRA-1987)", async () => {
    const { ids, store, me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0);
    const forged = await interviewAs(me).approve([
      {
        id: "f1",
        revision: await factRevision({
          id: "f1",
          tag: "step",
          text: sentinel,
          record: sentinel,
          share: "team",
        }),
      },
    ]);
    const afterForged = await store.drawInput(ids.oli);
    const honest = await outcome(approveFact(me));
    expect({
      forged: forged.approved,
      afterForged,
      honest,
      drawn: await store.drawInput(ids.oli),
    }).toStrictEqual({
      forged: false,
      afterForged: null,
      honest: "ok",
      drawn: null,
    });
  });

  it("never shares a line only used to know whom to ask: in someone's own interview, who does the work and the work they say they do instead reach no team result, whatever the line says (GRA-1987)", async () => {
    const { ids, store, me } = await running();
    await opened(me);
    await takePart(me);
    const facts = [
      sharedLine("f1", "step", "Opens the ticket."),
      sharedLine("f2", "who", "Sam does the billing."),
      sharedLine("f3", "work", "Handles the billing instead."),
    ];
    const saved = await saveOutcome(me, 0, { ...progress(), facts });
    const approved = await outcome(
      interviewAs(me).approve(
        await Promise.all(
          facts.map(async (fact) => ({
            id: fact.id,
            revision: await factRevision(fact),
          }))
        )
      )
    );
    const drawn = await store.drawInput(ids.oli);
    expect({ saved, approved, drawn: drawn?.facts }).toStrictEqual({
      saved: "ok",
      approved: "ok",
      drawn: [{ tag: "step", record: "Opens the ticket." }],
    });
  });

  it("records nothing new in an interview whose taking part was agreed to an older notice, never agreed to, or withdrawn, as a turn refuses, yet takes out, withdraws and deletes (GRA-1987)", async () => {
    const { ids, me } = await running();
    // Their lead never agreed to take part: what she says isn't kept either.
    const lea = await signedInAs(emailOf(ids.lead));
    await opened(lea);
    const unagreed = await saveOutcome(lea, 0);
    const leaKept = await opened(lea);
    await opened(me);
    await takePart(me);
    await save(me, 0);
    // They agreed to what the interview said before it changed.
    await runInDurableObject(onboardingStore(env), (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE participations SET notice = ? WHERE person = ?",
        participationNotice.version - 1,
        ids.oli
      );
    });
    const typed = `${sentinel} more`;
    const more: InterviewProgress = {
      ...progress(),
      lines: [
        ...progress().lines,
        { from: "person", text: typed, typed: true },
      ],
    };
    const recorded = await saveOutcome(me, 1, more);
    const moved = await saveOutcome(me, 1, {
      ...progress(),
      facts: [
        {
          id: "f1",
          tag: "step",
          text: sentinel,
          record: sentinel,
          share: "team",
        },
      ],
    });
    const rated = await saveOutcome(me, 1, { ...progress(), rating: 2 });
    const kept = await opened(me);
    const takenOut = await saveOutcome(me, 1, {
      ...progress(),
      facts: [
        { id: "f1", tag: "step", text: sentinel, record: sentinel, out: true },
      ],
    });
    const withdrew = await outcome(withdraw(me));
    const afterWithdrawing = await saveOutcome(me, 2, more);
    const withdrawnKept = await opened(me);
    const deleted = await outcome(remove(me));
    expect({
      unagreed,
      leaKept: leaKept.progress,
      recorded,
      moved,
      rated,
      kept: kept.progress?.lines.map(({ text }) => text),
      rating: kept.progress?.rating,
      takenOut,
      withdrew,
      afterWithdrawing,
      withdrawnKept: withdrawnKept.progress?.lines.map(({ text }) => text),
      deleted,
    }).toStrictEqual({
      // As a turn or an approval refuses it (`#participating`).
      unagreed: "interview.not_participating",
      leaKept: null,
      recorded: "interview.notice_changed",
      moved: "interview.notice_changed",
      rated: "interview.notice_changed",
      kept: ["What did you do this morning?", sentinel],
      rating: undefined,
      takenOut: "ok",
      withdrew: "ok",
      afterWithdrawing: "interview.withdrawn",
      withdrawnKept: ["What did you do this morning?", sentinel],
      deleted: "ok",
    });
  });

  it("keeps what they write with their rating beside their interview: only once finished, through a save without it, and gone with the interview", async () => {
    const { ids, store, me } = await running();
    const give = async (feedback: string) =>
      await interviewAs(me).giveFeedback(feedback);
    await opened(me);
    await takePart(me);
    await save(me, 0);
    const early = await outcome(give("Too early"));
    await save(me, 1, {
      ...progress(),
      person: "completed",
      rating: 4,
    });
    const given = await give(`  ${sentinel}  `);
    // A save after it, as the release before saves: the interview alone.
    const resaved = await saveOutcome(me, 2, {
      ...progress(),
      person: "completed",
      rating: 5,
    });
    const read = await opened(me);
    const { interviews } = await store.adminFacts();
    const admin = interviews.find(({ person }) => person === ids.oli);
    await remove(me);
    const left = await storeText();
    expect({
      early,
      given,
      resaved,
      read: [read.feedback, read.progress?.rating],
      admin: admin?.feedback,
      // Deleting takes it, with everything else they said.
      left: left.includes(sentinel),
    }).toStrictEqual({
      early: "interview.invalid",
      given: { feedback: sentinel },
      resaved: "ok",
      read: [sentinel, 5],
      admin: sentinel,
      left: false,
    });
  });

  it("asks again before anything new once the interview is deleted: taking part goes with it", async () => {
    const { me } = await running();
    await opened(me);
    await takePart(me);
    await save(me, 0);
    await remove(me);
    const read = await opened(me);
    expect({
      told: read.progress?.told ?? false,
      approve: await outcome(approveFact(me)),
    }).toStrictEqual({
      told: false,
      approve: "interview.not_participating",
    });
  });
});

describe("what the company learns", () => {
  beforeEach(onTestDay);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("finds nothing of what anyone did in their interview in the audit log; only staff's log has it (W7)", async () => {
    const { ids, me } = await running();
    const { userId } = await whoami(me);
    const events = await auditedDuring(async () => {
      await opened(me);
      await takePart(me);
      await save(me, 0, { ...progress(), person: "completed" });
      await approveFact(me);
      await withdraw(me);
      await remove(me);
    });
    const text = JSON.stringify(events);
    expect([
      text.includes(ids.oli),
      text.includes(userId),
      text.includes(sentinel),
    ]).toStrictEqual([false, false, false]);
    await expect(staffLog(ids.oli)).resolves.toStrictEqual([
      "mail.link.sent",
      "interview.opened",
      "interview.participated",
      "interview.started",
      "interview.completed",
      "interview.approved",
      // In their own Brain from now on: noted here alone, which only staff
      // read (GRA-1790).
      "interview.in_brain",
      "interview.withdrawn",
      "interview.deleted",
    ]);
  });
});
