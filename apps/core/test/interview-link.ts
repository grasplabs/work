import { errorPayloadSchema } from "@grasp-os/shared/errors";
import {
  factRevision,
  participationNotice,
} from "@grasp-os/shared/interview-links";
import type {
  InterviewApi,
  InterviewApproval,
  InterviewFact,
  InterviewParticipation,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import type { Roster } from "@grasp-os/shared/onboarding";
import type { CoreApi } from "@grasp-os/shared/rpc";
import type { RpcStub } from "capnweb";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import { z } from "zod";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { platformMistralKey } from "./connect-providers.ts";
import { createIdp } from "./fake-idp.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  entraPerson,
  openRpc,
  refusalCode,
  signedIn,
  unique,
  whoami,
} from "./sign-in.ts";

// What the tests of an interview share (interview-voice.test.ts,
// interview-agreement.test.ts): someone's interview, opened over core's
// connection (`CoreApi.interview`) signed in with the company's sign-in as
// the person it was sent to, and the organization's provider with
// Stephen's two models, faked behind connect (test/model-provider.ts).

/**
 * The models the organization chose for these tests, its default first:
 * what reads and draws what an interview wrote down. The interview itself
 * runs on neither.
 */
export const interviewModels = [
  "anthropic/claude-sonnet-4-5",
  "anthropic/claude-opus-4-8",
] as const;

const dayMs = 24 * 60 * 60 * 1000;

/** A provider request, as far as these tests read it: its model. */
const requestModel = z.object({ model: z.unknown() });

/** A plain route's refusal (speech, hear, transcription): its status and code. */
export const codeOf = async (response: Response) => {
  const parsed = errorPayloadSchema.safeParse(await response.json());
  return [response.status, parsed.success ? parsed.data.code : null];
};
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The day an onboarding test runs on (`onTestDay`), and the moment it
 * starts at, nine in the morning (UTC): what it seeds and what core reads
 * as today then never fall on two sides of midnight, as they could on the
 * real clock. Tomorrow's, not a calendar day of its own: the tests' staff
 * window (sign-in-config.ts) is open from a day before the real clock
 * until three days after it.
 */
export const testDay = isoDay(Date.now() + dayMs);
export const testDayStartsAt = Date.parse(`${testDay}T09:00:00.000Z`);

/**
 * The clock, core's too (its objects run in the tests' isolate), at
 * `testDayStartsAt`, running on from it. Undone with `vi.useRealTimers()`.
 */
export const onTestDay = (): void => {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: testDayStartsAt,
    shouldAdvanceTime: true,
  });
};

/**
 * Someone's interview as the page holds it: the session cookie of the
 * person signed in with the company's sign-in, which the browser sends with
 * the connection's upgrade (GRA-1790).
 */
export interface Device {
  cookie: string;
}

/** The IdP these sign-ins go through: one, so sign-ins side by side work. */
const interviewIdp = createIdp();

/** Sign-ins under way, and what answered core's calls before the first. */
const signingIn = { count: 0, before: globalThis.fetch };

/**
 * The session cookie of someone signed in through the company's sign-in
 * as `email`, end to end: core, the IdP (the fake one, answering only while
 * a sign-in is under way), back to core. The same address is the same
 * person at the IdP each time, so signing in again (on another device) is
 * them again.
 */
export const signedInAs = async (
  email: string,
  coreEnv: Env = env
): Promise<string> => {
  // Whatever answered before (a file's own IdP, say) answers again once
  // the last sign-in under way is done.
  if (signingIn.count === 0) {
    signingIn.before = globalThis.fetch;
    globalThis.fetch = interviewIdp.fetch;
  }
  signingIn.count += 1;
  const idp = interviewIdp;
  try {
    return await signedIn(
      idp,
      "microsoft",
      entraPerson(acmeTenant, "acme.test", {
        email,
        sub: `entra-sub-${email}`,
        oid: `entra-oid-${email}`,
        name: email.split("@")[0],
      }),
      { coreEnv }
    );
  } finally {
    signingIn.count -= 1;
    if (signingIn.count === 0) {
      globalThis.fetch = signingIn.before;
    }
  }
};

/**
 * `device`'s interview, as the page reaches it over core's connection
 * (`CoreApi.interview`): each call on a connection of its own, opened with
 * the device's cookie from the deployment's own page, as a page that
 * loads again opens one. A refusal is thrown with its code (`refusalOf`).
 */
export const interviewOf = (
  device: Device,
  coreEnv: Env = env
): InterviewApi => {
  const on = async <T>(
    call: (interview: ReturnType<RpcStub<CoreApi>["interview"]>) => Promise<T>
  ): Promise<T> => {
    const { core } = await openRpc(
      device.cookie === "" ? undefined : device.cookie,
      { coreEnv }
    );
    try {
      return await call(core.interview());
    } finally {
      core[Symbol.dispose]();
    }
  };
  return {
    open: async () => await on(async (interview) => await interview.open()),
    save: async (save) =>
      await on(async (interview) => await interview.save(save)),
    delete: async () => await on(async (interview) => await interview.delete()),
    participate: async (notice) =>
      await on(async (interview) => await interview.participate(notice)),
    approve: async (facts) =>
      await on(async (interview) => await interview.approve(facts)),
    withdraw: async () =>
      await on(async (interview) => await interview.withdraw()),
    remindLater: async (at) =>
      await on(async (interview) => await interview.remindLater(at)),
    giveFeedback: async (feedback) =>
      await on(async (interview) => await interview.giveFeedback(feedback)),
    cards: async () => await on(async (interview) => await interview.cards()),
    openVoice: async (open) =>
      await on(async (interview) => await interview.openVoice(open)),
    closeVoice: async (pass) => {
      await on(async (interview) => {
        await interview.closeVoice(pass);
      });
    },
  };
};

/** A refusal, as the page reads it: its code and what it says. */
export interface Refusal {
  code: string;
  message: string;
}

/**
 * What `call` was refused with (`Refusal`), or "ok" when it answered: for a
 * test that compares refusals whole.
 */
export const refusalOf = async (
  call: Promise<unknown>
): Promise<Refusal | "ok"> => {
  try {
    await call;
    return "ok";
  } catch (error) {
    return {
      code: refusalCode(error),
      message: error instanceof Error ? error.message : String(error),
    };
  }
};

/**
 * The address `person`'s link went to, which signs in to open it: as the
 * store keeps it once a mail carried the link, else the list's.
 */
export const sentToOf = async (person: string): Promise<string> => {
  const store = onboardingStore(env);
  const sent = await runInDurableObject(store, (_instance, state) =>
    state.storage.sql
      .exec<{ to: string | null }>(
        'SELECT sent_to_email AS "to" FROM links WHERE person = ?',
        person
      )
      .toArray()
  );
  const { roster } = await store.view();
  return (
    sent[0]?.to ?? roster?.people.find(({ id }) => id === person)?.email ?? ""
  );
};

/** The account an interview's session is for: what the store names it by. */
export const accountOf = async ({ cookie }: Device): Promise<string> => {
  const { userId } = await whoami(cookie);
  return userId;
};

/**
 * The interview whoever `cookie` signs in has, opened as the page opens it
 * first: what it answered, and the interview as the page holds it. Throws
 * its refusal.
 */
export const openedAs = async (
  cookie: string
): Promise<{ session: InterviewSession; link: Device }> => {
  const device: Device = { cookie };
  return { session: await interviewOf(device).open(), link: device };
};

/** They agree to take part, to the notice as it is now (or `notice`). */
export const participate = async (
  device: Device,
  notice: number = participationNotice.version
): Promise<InterviewParticipation> =>
  await interviewOf(device).participate(notice);

/** Each fact not taken out, at its revision as it stands: what approving it names. */
export const revisionsOf = async (
  facts: readonly InterviewFact[]
): Promise<{ id: string; revision: string }[]> =>
  await Promise.all(
    facts
      .filter(({ out }) => out !== true)
      .map(async (fact) => ({
        id: fact.id,
        revision: await factRevision(fact),
      }))
  );

/** They approve `facts` as they stand: each at its revision. */
export const approve = async (
  device: Device,
  facts: readonly InterviewFact[]
): Promise<InterviewApproval> =>
  await interviewOf(device).approve(await revisionsOf(facts));

/**
 * What a page does once someone agreed to the read-back: takes part, if it
 * didn't yet, and approves the facts it marked agreed, as they stand.
 */
export const approveAgreed = async (
  device: Device,
  facts: readonly InterviewFact[]
): Promise<void> => {
  await participate(device);
  // Only what is still in it: a fact taken out is approved by no one.
  const agreed = facts.filter(
    ({ agreed: yes, out }) => yes === true && out !== true
  );
  if (agreed.length > 0) {
    await approve(device, agreed);
  }
};

/**
 * A fresh onboarding running since yesterday, with one person (`name`,
 * `title`) in one team (`team`, which they lead when `leads`, with
 * `colleagues` in it) whose interview went out, opened signed in as them,
 * and who agreed to take part unless `participating` is false: their
 * interview as the page holds it (`link`), and who they are.
 */
export const openedFor = async ({
  participating = true,
  name = "Oli Olsen",
  team = "Ops",
  title = "",
  leads = false,
  colleagues = [],
}: {
  participating?: boolean;
  name?: string;
  team?: string;
  title?: string;
  leads?: boolean;
  colleagues?: readonly { name: string; title: string }[];
} = {}) => {
  const store = onboardingStore(env);
  const person = `oli-${unique()}`;
  // An address of their own, holding nothing of their id on the list.
  const email = `person-${unique()}@acme.test`;
  const roster: Roster = {
    teams: [
      {
        id: "ops",
        name: team,
        lead: leads ? person : null,
        does: "",
        off: false,
      },
    ],
    people: [
      {
        id: person,
        name,
        team: "ops",
        email,
        title,
        away: false,
      },
      ...colleagues.map((colleague) => {
        const id = `colleague-${unique()}`;
        return {
          id,
          name: colleague.name,
          team: "ops",
          email: `${id}@acme.test`,
          title: colleague.title,
          away: false,
        };
      }),
    ],
  };
  const by = { type: "system" } as const;
  await store.setPaused(false, by);
  await store.saveRoster(roster, by);
  await store.savePlan({ start: isoDay(Date.now() - dayMs), days: 14 }, by);
  await store.setAgreements(
    { processing: true, assessment: true, council: "none" },
    by
  );
  await store.releaseDue();
  const { link: device } = await openedAs(await signedInAs(email));
  if (participating) {
    await participate(device);
  }
  return { link: device, person };
};

/** The same, as the page holds it: the session (`Device`). */
export const opened = async () => {
  const { link } = await openedFor();
  return link;
};

/** The model a request went to, by its id in pi's catalog. */
export const modelOf = ({ body }: SentRequest): unknown =>
  requestModel.safeParse(body).data?.model;

/**
 * What `run` returns while the organization's provider answers each
 * request as `respond` says, from those so far; once `run` is done, it
 * answers none.
 */
export const answeringWith = async <T>(
  respond: (
    requests: readonly SentRequest[]
  ) => ProviderReply | undefined | Promise<ProviderReply | undefined>,
  run: () => Promise<T>
) => {
  let done = false;
  const fake = await answeringProvider(
    async (requests) => (done ? undefined : await respond(requests)),
    { models: interviewModels, platformKeys: [platformMistralKey] }
  );
  try {
    return { requests: fake.requests, result: await run() };
  } finally {
    done = true;
  }
};

/** What `run` returns while the organization's provider answers with `replies`. */
export const answering = async <T>(
  replies: ProviderReply[],
  run: () => Promise<T>
) => await answeringWith(() => replies.shift(), run);

/** What the onboarding counted of interviews for `model`: calls and tokens read. */
export const countedFor = async (model: string) => {
  const rows = await onboardingStore(env).usage();
  const of = rows.filter(
    (row) => row.purpose === "interviews" && row.model === model
  );
  return {
    calls: of.reduce((sum, { calls }) => sum + calls, 0),
    tokensIn: of.reduce((sum, { tokensIn }) => sum + tokensIn, 0),
  };
};

/**
 * Holds the store's own alarm for a test that draws what is due and gives
 * a team to the brain itself, step by step, as the alarm would (`drawNext`,
 * `intakeNext`). Agreeing, deleting or drawing sets the alarm half a second
 * on, and on a slow runner it got there first: it drew outside the test's
 * faked provider, so the drawing failed and waited a minute to be tried
 * again, or it took a provider reply queued for the test's own drawing, or
 * its `model.call` landed amid the test's audit events, or it
 * gave the team to the brain before the test did. Deleting the alarm isn't
 * enough: the next agreement or drawing sets it again.
 *
 * An alarm already going when the hold begins runs on: one that fired
 * between two tests, after the previous one's hold was lifted (each file's
 * `mockIdp` restores every spy after each test), reached its own intake
 * amid the next test and took that test's team. So the hold ends with the
 * held alarm run once: workerd runs one alarm of an object at a time, so
 * that run starts only once any alarm going before it has ended. The
 * alarm is then set as it was.
 */
export const holdAlarmOf = async (
  store: ReturnType<typeof onboardingStore>
): Promise<void> => {
  const { held, runs, set } = await runInDurableObject(
    store,
    async (instance, state) => {
      const spy = vi.spyOn(instance, "alarm").mockResolvedValue();
      const at = await state.storage.getAlarm();
      // Long past, whatever a test's clock says (the onboarding's are a
      // day on, `onTestDay`); workerd takes no time before 1.
      await state.storage.setAlarm(1);
      return { held: spy, runs: spy.mock.calls.length, set: at };
    }
  );
  await expect
    .poll(() => held.mock.calls.length, { timeout: 30_000 })
    .toBeGreaterThan(runs);
  if (set !== null) {
    await runInDurableObject(store, async (_instance, state) => {
      await state.storage.setAlarm(set);
    });
  }
};

/**
 * Runs the deployment's store's alarm as its timer would, its hold lifted
 * first: whether one was set.
 */
export const runHeldAlarm = async (): Promise<boolean> => {
  const store = onboardingStore(env);
  await runInDurableObject(store, (instance) => {
    vi.spyOn(instance, "alarm").mockRestore();
  });
  return await runDurableObjectAlarm(store);
};

/** Holds the deployment's store's alarm (`holdAlarmOf`). */
export const holdAlarm = async (): Promise<void> => {
  await holdAlarmOf(onboardingStore(env));
};

/**
 * Takes arranging the Brain's teams into regions (GRA-1993) out of the
 * store's way: every staff list a test saves owes it, and the store's
 * alarm would ask the model for it, for a test that tries something else
 * the alarm does.
 */
export const noRegionsOwed = async (): Promise<void> => {
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    state.storage.sql.exec("DELETE FROM draw_failures WHERE item = 'regions'");
  });
};

/**
 * Takes every review owed out of the store's way (GRA-2604): each agreed
 * interview owes one, and the store's alarm would ask the model for it,
 * for a test that tries something else the alarm does. Each is noted as
 * given up, as one that kept failing is.
 */
export const noReviewsOwed = async (): Promise<void> => {
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    state.storage.sql.exec(
      `INSERT OR REPLACE INTO draw_failures (item, tries, after)
       SELECT 'review:' || person, 0, '9999-12-31T00:00:00.000Z'
       FROM interview_states
       WHERE agreed_at IS NOT NULL
         AND person NOT IN (SELECT person FROM interview_reviews)`
    );
  });
};

/** A day on: past every wait before a failed drawing or intake is tried again, and every clock a test moves on. */
const pastEveryWaitMs = 24 * 60 * 60 * 1000;

/** Most things earlier tests of a file leave due: more is a test that keeps making work. */
const leftDueMax = 200;

/**
 * Holds the store's alarm (`holdAlarm`), and moves what earlier tests of
 * the file left due out of this test's way. Tests share the one store, and
 * a drawing, intake or review that failed waits a minute before it is
 * tried again: on a slow runner it came due amid a later test, and was the
 * one that test's `drawNext`, `intakeNext` or `reviewNext` took
 * (GRA-1974). Each is tried once here, as by a clock a day on, with no
 * model answering: it fails and waits past the test, or is done or given
 * up. From then on only what the test makes due is drawn, taken in or
 * reviewed. A failed run of the company's
 * opinions is forgotten too: its wait held up the next test's run.
 */
export const aloneInTheStore = async (): Promise<void> => {
  await holdAlarm();
  const store = onboardingStore(env);
  const later = Date.now() + pastEveryWaitMs;
  // No reply queued: every model call fails.
  const settled = await answering([], async () => {
    for (let round = 0; round < leftDueMax; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as the alarm takes them
      const drew = await store.drawNext(later);
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as the alarm takes them
      const took = await store.intakeNext(later);
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as the alarm takes them
      const reviewed = await store.reviewNext(later);
      if (drew === null && took === null && reviewed === null) {
        return true;
      }
    }
    return false;
  });
  if (!settled.result) {
    throw new Error(`Earlier tests left more than ${leftDueMax} things due.`);
  }
  await runInDurableObject(store, (_instance, state) => {
    state.storage.sql.exec("DELETE FROM draw_failures WHERE item = 'opinions'");
    // A proposal's back-off an alarm between two tests left, asked with
    // no model answering: it would set this test's alarm.
    state.storage.sql.exec(
      "DELETE FROM draw_failures WHERE item LIKE 'propose:%'"
    );
  });
};

/**
 * Deletes the alarm a test left set, while the store's own alarm is still
 * held (`aloneInTheStore`): in an `afterEach` of the test's own suite,
 * which runs before the file's (`mockIdp`) lifts the hold with the test's
 * spies. Left set, it went off between two tests, with no model
 * answering, and left a proposal's back-off for the next.
 */
const noAlarmLeft = async (): Promise<void> => {
  await runInDurableObject(onboardingStore(env), async (_instance, state) => {
    await state.storage.deleteAlarm();
  });
};

/**
 * Each test of the suite it is called in alone in the store
 * (`aloneInTheStore`), and no alarm one left set going off after it
 * (`noAlarmLeft`).
 */
export const eachAloneInTheStore = (): void => {
  beforeEach(aloneInTheStore);
  afterEach(noAlarmLeft);
};
